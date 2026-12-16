// The analysis theatre's byte stream: a real sample of the dropped file (see byte-sample.js) flows into a core as
// square "pixels", one particle per byte, coloured by byte class exactly like the report's byte map. When the analysis
// is done the particles condense into a five-lane class ribbon, which is the hand-off into the report.
// Canvas 2D only, DPR aware, paused while the tab is hidden, one static frame under prefers-reduced-motion.
// Import-safe: nothing touches the DOM until createStream() runs.
import { byteClass, filePosition } from "./byte-sample.js";
import { railFraction } from "./stage-rail.js";

const FALLBACK = {
  classes: [[74, 90, 130], [46, 168, 155], [76, 141, 255], [232, 163, 61], [197, 204, 220]], // = report BYTE_CLASSES
  accent: [219, 98, 190],
  dim: [154, 163, 186],
};
export const DEFAULT_STREAM_PALETTE = FALLBACK;

const LIFETIME_S = 2.6;
const SPEED_IN = 150;
const SPEED_GAIN = 420;
const SWIRL = 260;
const SIZES = [2.6, 3, 3.2, 3.8, 4.2];
const LANE_H = 11;
const COLUMN_PX = 3.2;
const FORM_S = 0.62;
const FORM_SPREAD_S = 0.2;
const FADE_S = 0.5;
const MAX_FRAME_S = 0.05;
const MAX_DPR = 1.5;
const SLOW_FRAME_S = 0.034;
const SLOW_FRAMES = 24;
const MIN_QUALITY = 0.45;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

/** Evenly spaced class lanes for the hand-off ribbon: lane `k` of five, centred on `centreY`. */
export function laneY(k, centreY) {
  return centreY + (k - 2) * LANE_H;
}

/**
 * The ribbon the particles condense into, measured from the sample: for each of `columns` slices of the sample, which
 * byte classes occur and how strongly. Returns five lists (one per class) of {col, a}: a dot per slice where the
 * class occurs, brighter the larger its share of the slice.
 */
export function planRibbon(bytes, columns) {
  const lanes = [[], [], [], [], []];
  if (!bytes || bytes.length === 0 || columns < 1) return lanes;
  for (let c = 0; c < columns; c += 1) {
    const from = Math.floor((c * bytes.length) / columns);
    const to = Math.max(from + 1, Math.floor(((c + 1) * bytes.length) / columns));
    const counts = [0, 0, 0, 0, 0];
    for (let i = from; i < to; i += 1) counts[byteClass(bytes[i])] += 1;
    counts.forEach((n, k) => {
      if (n > 0) lanes[k].push({ col: c, a: clamp(0.35 + (n / (to - from)) * 1.1, 0.35, 1) });
    });
  }
  return lanes;
}

/** A point just outside the viewport border, uniformly along the perimeter. `u` in [0, 1). */
export function edgePoint(w, h, u, margin = 16) {
  const perimeter = 2 * (w + h);
  let d = u * perimeter;
  if (d < w) return { x: d, y: -margin };
  d -= w;
  if (d < h) return { x: w + margin, y: d };
  d -= h;
  if (d < w) return { x: w - d, y: h + margin };
  return { x: -margin, y: h - (d - w) };
}

function newParticle() {
  return { alive: false, x: 0, y: 0, vx: 0, vy: 0, rad: 0, rad0: 1, ang: 0, cls: 0, idx: 0, age: 0, tx: 0, ty: 0, sx: 0, sy: 0, ta: 1, delay: 0, t: 0, mode: "flow" };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{reducedMotion?: boolean, palette?: object, getCore?: () => ({x:number,y:number,r:number}|null)}} [options]
 */
export function createStream(canvas, { reducedMotion = false, palette = FALLBACK, getCore } = {}) {
  const ctx = canvas && canvas.getContext ? canvas.getContext("2d") : null;
  const noop = { setSample() {}, setProgress() {}, setPalette() {}, condense() {}, fadeOut(done) { if (done) done(); }, resize() {}, destroy() {} };
  if (!ctx) return noop;

  let w = 1;
  let h = 1;
  let pal = palette;
  let sample = null;
  let progress = 0;
  let pool = [];
  let core = { x: 0, y: 0, r: 60 };
  let rafId = 0;
  let last = 0;
  let clock = 0;
  let nextIdx = 0;
  let emit = 0;
  let glow = 0;
  let phase = "flow"; // flow | condense | fade
  let phaseAt = 0;
  let alpha = 1;
  let onGone = null;
  let gone = false;
  let quality = 1; // drops in steps when frames run long (slow GPU, huge screen): fewer particles, lower pixel density
  let slow = 0;

  function measure() {
    w = Math.max(1, window.innerWidth);
    h = Math.max(1, window.innerHeight);
    const dpr = Math.min(Math.max(1, MAX_DPR * quality), window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = getCore ? getCore() : null;
    core = c && c.r > 0 ? c : { x: w * 0.5, y: h * 0.45, r: Math.min(w, h) * 0.12 };
    const wanted = clamp(Math.round(((w * h) / 620) * quality), 300, 2200);
    if (pool.length !== wanted) pool = Array.from({ length: wanted }, newParticle);
  }

  function spawn(p) {
    const e = edgePoint(w, h, Math.random());
    p.alive = true;
    p.mode = "flow";
    p.rad0 = Math.max(core.r * 3, Math.hypot(e.x - core.x, e.y - core.y));
    p.rad = p.rad0;
    p.ang = Math.atan2(e.y - core.y, e.x - core.x);
    p.idx = nextIdx % sample.bytes.length;
    nextIdx += 1;
    p.cls = byteClass(sample.bytes[p.idx]);
    p.age = 0;
    p.vx = 0;
    p.vy = 0;
    place(p, 0);
  }

  function place(p, dt) {
    const px = p.x;
    const py = p.y;
    p.x = core.x + Math.cos(p.ang) * p.rad;
    p.y = core.y + Math.sin(p.ang) * p.rad;
    if (dt > 0) {
      p.vx = (p.x - px) / dt;
      p.vy = (p.y - py) / dt;
    }
  }

  function advanceFlow(p, dt) {
    const prog = 1 - p.rad / p.rad0;
    const scale = clamp(w / 1440, 0.7, 1.25);
    p.rad -= (SPEED_IN + SPEED_GAIN * prog * prog) * scale * dt;
    p.ang += (SWIRL * scale * dt) / Math.max(p.rad, core.r);
    p.age += dt;
    if (p.rad <= core.r * 0.92) {
      p.alive = false;
      glow = Math.min(1, glow + 0.035);
      return;
    }
    place(p, dt);
  }

  function advanceForm(p, dt) {
    p.t += dt;
    const u = clamp((p.t - p.delay) / FORM_S, 0, 1);
    const e = ease(u);
    p.x = p.sx + (p.tx - p.sx) * e;
    p.y = p.sy + (p.ty - p.sy) * e;
    p.vx = 0;
    p.vy = 0;
    p.age = 9;
  }

  function emitFlow(dt) {
    if (!sample) return;
    emit += (pool.length / LIFETIME_S) * dt;
    for (let i = 0; i < pool.length && emit >= 1; i += 1) {
      if (!pool[i].alive) {
        spawn(pool[i]);
        emit -= 1;
      }
    }
    emit = Math.min(emit, 4);
  }

  function step(dt) {
    clock += dt;
    glow *= Math.max(0, 1 - dt * 2.2);
    if (phase === "flow") emitFlow(dt);
    for (const p of pool) {
      if (!p.alive) continue;
      if (p.mode === "flow") advanceFlow(p, dt);
      else advanceForm(p, dt);
    }
    if (phase === "fade") alpha = clamp(1 - (clock - phaseAt) / FADE_S, 0, 1);
  }

  function drawCore() {
    const { x, y, r } = core;
    const f = railFraction(progress);
    const halo = ctx.createRadialGradient(x, y, r * 0.2, x, y, r * 1.9);
    halo.addColorStop(0, rgba(pal.accent, 0.045 + glow * 0.14));
    halo.addColorStop(1, rgba(pal.accent, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(x - r * 2, y - r * 2, r * 4, r * 4);
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(pal.dim, 0.35);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgba(pal.accent, 0.95);
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i += 1) {
      const a = -Math.PI / 2 + (i / 5) * Math.PI * 2;
      ctx.strokeStyle = i / 5 <= f ? rgba(pal.accent, 0.95) : rgba(pal.dim, 0.55);
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * (r - 6), y + Math.sin(a) * (r - 6));
      ctx.lineTo(x + Math.cos(a) * (r + 7), y + Math.sin(a) * (r + 7));
      ctx.stroke();
    }
    drawFileMap();
  }

  /** The outer ring is the file itself: one arc per sampled window at its real position, a dot at the byte being read. */
  function drawFileMap() {
    if (!sample) return;
    const { x, y, r } = core;
    const ring = r + 16;
    const at = (frac) => -Math.PI / 2 + frac * Math.PI * 2;
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgba(pal.dim, 0.5);
    for (const win of sample.windows) {
      const a0 = at(win.offset / sample.fileSize);
      const a1 = Math.max(a0 + 0.035, at((win.offset + win.length) / sample.fileSize));
      ctx.beginPath();
      ctx.arc(x, y, ring, a0, a1);
      ctx.stroke();
    }
    const head = at(filePosition(sample, nextIdx % sample.bytes.length));
    ctx.fillStyle = rgba(pal.accent, 1);
    ctx.fillRect(x + Math.cos(head) * ring - 3, y + Math.sin(head) * ring - 3, 6, 6);
  }

  function drawParticles() {
    for (let k = 0; k < 5; k += 1) {
      const colour = pal.classes[k];
      const size = SIZES[k];
      ctx.fillStyle = rgba(colour, 1);
      for (const p of pool) {
        if (!p.alive || p.cls !== k) continue;
        const prog = p.mode === "flow" ? 1 - p.rad / p.rad0 : 1;
        const a = (p.mode === "flow" ? Math.min(1, p.age * 2.4) * (0.4 + 0.6 * prog) : p.ta) * alpha;
        ctx.globalAlpha = a;
        ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
        if (p.mode === "flow") {
          ctx.globalAlpha = a * 0.4;
          ctx.fillRect(p.x - p.vx * 0.022 - size / 2, p.y - p.vy * 0.022 - size / 2, size, size);
          ctx.globalAlpha = a * 0.18;
          ctx.fillRect(p.x - p.vx * 0.045 - size / 2, p.y - p.vy * 0.045 - size / 2, size, size);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  /** The ring stays while the particles flow, dims out while they condense, and is gone for the fade. */
  function coreAlpha() {
    if (phase === "flow") return 1;
    return phase === "condense" ? clamp(1 - (clock - phaseAt) / 0.35, 0, 1) : 0;
  }

  function paint() {
    ctx.clearRect(0, 0, w, h);
    const a = coreAlpha();
    if (a > 0) {
      ctx.globalAlpha = a;
      drawCore();
      ctx.globalAlpha = 1;
    }
    drawParticles();
  }

  /** Steps quality down when the machine cannot keep up. Only while flowing: the ribbon hand-off must not lose particles. */
  function adapt(rawDt) {
    if (phase !== "flow") return;
    slow = rawDt > SLOW_FRAME_S ? slow + 1 : Math.max(0, slow - 1);
    if (slow < SLOW_FRAMES || quality <= MIN_QUALITY) return;
    quality = Math.max(MIN_QUALITY, quality * 0.7);
    slow = 0;
    measure();
    prewarm(0.7);
  }

  function frame(now) {
    const t = now / 1000;
    rafId = requestAnimationFrame(frame);
    const raw = last ? t - last : 0.016;
    const dt = Math.min(MAX_FRAME_S, raw);
    last = t;
    adapt(raw);
    step(dt);
    paint();
    if (phase === "fade" && alpha <= 0) finish();
  }

  function finish() {
    gone = true;
    stop();
    ctx.clearRect(0, 0, w, h);
    if (onGone) onGone();
    onGone = null;
  }

  function start() {
    if (reducedMotion || rafId || document.hidden || gone) return;
    last = 0;
    rafId = requestAnimationFrame(frame);
  }

  function stop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  /** Fills the field with particles already on their way in, so the stream is dense from the first frame. */
  function prewarm(share) {
    if (!sample) return;
    for (const p of pool) {
      if (p.alive || Math.random() > share) continue;
      spawn(p);
      p.rad = p.rad0 * (0.12 + 0.88 * Math.random());
      p.age = 1;
      place(p, 0);
    }
  }

  function renderStatic() {
    if (!sample) {
      ctx.clearRect(0, 0, w, h);
      drawCore();
      return;
    }
    prewarm(0.55);
    paint();
  }

  /** Hand each particle a dot of the ribbon: same class first, the rest are spawned at the core and fly out to their dot. */
  function assign() {
    const x0 = Math.max(24, w * 0.05);
    const columns = Math.max(8, Math.floor((w - 2 * x0) / COLUMN_PX));
    const centre = clamp(h * 0.4, 130, h - 130);
    const lanes = planRibbon(sample.bytes, columns).map((dots) => dots.sort(() => Math.random() - 0.5));
    const target = (k, dot) => ({ x: x0 + (dot.col + 0.5) * COLUMN_PX, y: laneY(k, centre) + (Math.random() - 0.5) * (LANE_H - 3), a: dot.a });
    const spare = [];
    for (const p of pool) {
      if (!p.alive) {
        spare.push(p);
        continue;
      }
      const dot = lanes[p.cls].pop();
      if (!dot) {
        p.alive = false;
        continue;
      }
      send(p, target(p.cls, dot), p.x, p.y);
    }
    lanes.forEach((dots, k) => {
      for (const dot of dots) {
        const p = spare.pop();
        if (!p) return;
        p.alive = true;
        p.cls = k;
        send(p, target(k, dot), core.x + (Math.random() - 0.5) * core.r, core.y + (Math.random() - 0.5) * core.r);
      }
    });
  }

  function send(p, t, sx, sy) {
    p.mode = "form";
    p.sx = sx;
    p.sy = sy;
    p.tx = t.x;
    p.ty = t.y;
    p.ta = t.a;
    p.t = 0;
    p.delay = Math.random() * FORM_SPREAD_S;
  }

  function onVisibility() {
    if (document.hidden) stop();
    else start();
  }

  function onResize() {
    measure();
    if (reducedMotion) renderStatic();
  }

  window.addEventListener("resize", onResize, { passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  measure();

  return {
    setSample(next) {
      sample = next && next.bytes && next.bytes.length ? next : null;
      nextIdx = 0;
      measure();
      if (reducedMotion) renderStatic();
      else {
        prewarm(0.85);
        start();
      }
    },
    setProgress(p) {
      progress = clamp(p, 0, 1);
      if (reducedMotion) renderStatic();
    },
    setPalette(next) {
      pal = next;
      if (reducedMotion) renderStatic();
    },
    condense() {
      if (reducedMotion || phase !== "flow" || !sample) return;
      phase = "condense";
      phaseAt = clock;
      assign();
    },
    fadeOut(done) {
      onGone = done || null;
      if (reducedMotion || gone || !rafId) {
        finish();
        return;
      }
      phase = "fade";
      phaseAt = clock;
    },
    resize: onResize,
    destroy() {
      stop();
      gone = true;
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
