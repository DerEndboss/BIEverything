// The living background: a lattice of square "pixels" on springs. It bends toward the pointer, ripples on taps,
// surges while a file is dragged over the page, implodes-and-shocks on drop, and swirls inward while a file is analysed.
// Canvas 2D only, DPR aware, pauses while the tab is hidden, one static frame under prefers-reduced-motion.
// Everything here is import-safe: no DOM access until createField() runs.

const SPRING = 55;
const DAMPING = 7.5;
const MAX_NODES = 1700;
const RING_PUSH = 9000;
const POINTER_LIVE_S = 2.5; // how long after the last pointer move the field counts as "being played with"
const SLEEP_AFTER_S = 20; // an untouched, idle page stops animating altogether (battery) and wakes on any interaction
const AMBIENT_FPS = 30; // nothing but the slow drift is moving: half the frames look identical and cost half as much

const MODES = {
  idle: { radius: 170, pull: 820, flare: 0 },
  drag: { radius: 340, pull: 3400, flare: 1 },
  work: { radius: 160, pull: 500, flare: 0.55 },
};

export const DEFAULT_PALETTE = { line: [34, 42, 61], dot: [139, 147, 168], accent: [219, 98, 190] };

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a, b, t) {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

function rgba(c, a) {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

function buildGrid(w, h) {
  const step = Math.max(28, Math.sqrt((w * h) / MAX_NODES));
  const cols = Math.ceil(w / step) + 2;
  const rows = Math.ceil(h / step) + 2;
  const n = cols * rows;
  const rx = new Float32Array(n);
  const ry = new Float32Array(n);
  const offX = (w - (cols - 1) * step) / 2;
  const offY = (h - (rows - 1) * step) / 2;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      rx[r * cols + c] = offX + c * step;
      ry[r * cols + c] = offY + r * step;
    }
  }
  const z = () => new Float32Array(n);
  return { w, h, step, cols, rows, n, rx, ry, ox: z(), oy: z(), vx: z(), vy: z(), px: z(), py: z(), pe: z() };
}

function pullToward(g, i, a, dt) {
  const dx = a.x - (g.rx[i] + g.ox[i]);
  const dy = a.y - (g.ry[i] + g.oy[i]);
  const d2 = dx * dx + dy * dy;
  if (d2 > a.radius * a.radius) return;
  const d = Math.sqrt(d2) || 1;
  const falloff = (1 - d / a.radius) ** 2;
  const lens = d < 26 ? d / 26 : 1; // nodes ring around the cursor instead of collapsing onto it
  const f = a.pull * falloff * lens * dt;
  g.vx[i] += (dx / d) * f;
  g.vy[i] += (dy / d) * f;
}

function ringPush(g, i, ring, dt) {
  const dx = g.rx[i] + g.ox[i] - ring.x;
  const dy = g.ry[i] + g.oy[i] - ring.y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const band = (d - ring.r) / 20;
  if (band > 3 || band < -3) return;
  const f = Math.exp(-band * band) * ring.power * (1 - ring.age / ring.life) * RING_PUSH * dt;
  g.vx[i] += (dx / d) * f;
  g.vy[i] += (dy / d) * f;
}

function inwardWave(g, i, centre, t, strength, dt) {
  const dx = g.rx[i] - centre.x;
  const dy = g.ry[i] - centre.y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const reach = Math.exp(-((d / (0.55 * centre.span)) ** 2));
  const f = Math.sin(d * 0.05 + t * 5) * strength * reach * dt;
  g.vx[i] += (dx / d) * f;
  g.vy[i] += (dy / d) * f;
}

function integrate(g, i, t, dt) {
  const ax = Math.sin(t * 0.55 + g.ry[i] * 0.012 + g.rx[i] * 0.004) * 2.6;
  const ay = Math.cos(t * 0.47 + g.rx[i] * 0.012) * 2.6;
  g.vx[i] += (-SPRING * (g.ox[i] - ax) - DAMPING * g.vx[i]) * dt;
  g.vy[i] += (-SPRING * (g.oy[i] - ay) - DAMPING * g.vy[i]) * dt;
  g.ox[i] += g.vx[i] * dt;
  g.oy[i] += g.vy[i] * dt;
}

function project(g) {
  for (let i = 0; i < g.n; i += 1) {
    g.px[i] = g.rx[i] + g.ox[i];
    g.py[i] = g.ry[i] + g.oy[i];
    g.pe[i] = clamp01(Math.hypot(g.ox[i], g.oy[i]) / 38);
  }
}

function strokeLevel(ctx, g, pick, color, width) {
  ctx.beginPath();
  const { cols, rows } = g;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      if (c < cols - 1) segment(ctx, g, i, i + 1, pick);
      if (r < rows - 1) segment(ctx, g, i, i + cols, pick);
    }
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function segment(ctx, g, a, b, pick) {
  if (pick(Math.max(g.pe[a], g.pe[b]))) {
    ctx.moveTo(g.px[a], g.py[a]);
    ctx.lineTo(g.px[b], g.py[b]);
  }
}

function drawDots(ctx, g, pal, flare) {
  ctx.fillStyle = rgba(pal.dot, 0.5);
  for (let i = 0; i < g.n; i += 1) if (g.pe[i] < 0.1) ctx.fillRect(g.px[i] - 0.75, g.py[i] - 0.75, 1.5, 1.5);
  ctx.fillStyle = rgba(mix(pal.dot, pal.accent, 0.5 + flare * 0.3), 0.9);
  for (let i = 0; i < g.n; i += 1) {
    const e = g.pe[i];
    if (e >= 0.1) {
      const s = 1.6 + e * 3.2;
      ctx.fillRect(g.px[i] - s / 2, g.py[i] - s / 2, s, s);
    }
  }
}

function drawLattice(ctx, g, pal, flare) {
  strokeLevel(ctx, g, (e) => e < 0.12, rgba(pal.line, 0.8), 1);
  strokeLevel(ctx, g, (e) => e >= 0.12 && e < 0.5, rgba(mix(pal.line, pal.accent, 0.55), 0.9), 1);
  strokeLevel(ctx, g, (e) => e >= 0.5, rgba(pal.accent, 0.4 + flare * 0.45), 1.25);
  drawDots(ctx, g, pal, flare);
}

export function createField(canvas, { reducedMotion = false, palette = DEFAULT_PALETTE } = {}) {
  const ctx = canvas.getContext ? canvas.getContext("2d") : null;
  if (!ctx) return { setMode() {}, setProgress() {}, setPalette() {}, shock() {}, destroy() {} };

  let grid = null;
  let dpr = 1;
  let mode = "idle";
  let progress = 0;
  let flare = 0;
  let pal = palette;
  let rafId = 0;
  let last = 0;
  let dragDepth = 0;
  let lastActive = performance.now() / 1000;
  let lastRing = 0;
  const pointer = { x: -9999, y: -9999, active: false, moved: 0 };
  const rings = [];

  function resize() {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    if (grid && grid.w === w && grid.h === h) return;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    grid = buildGrid(w, h);
    if (reducedMotion) renderStatic();
    else wake(); // resizing clears the canvas: an asleep field must draw again
  }

  function attractor(t) {
    const cfg = MODES[mode];
    if (pointer.active && t - pointer.moved < POINTER_LIVE_S) return { x: pointer.x, y: pointer.y, radius: cfg.radius, pull: cfg.pull };
    if (reducedMotion || mode === "work") return null;
    // no pointer (touch, idle): a slow virtual attractor keeps the field alive
    const x = grid.w * (0.5 + 0.34 * Math.sin(t * 0.31));
    const y = grid.h * (0.46 + 0.26 * Math.sin(t * 0.43 + 1.3));
    return { x, y, radius: cfg.radius * 0.9, pull: cfg.pull * 0.4 };
  }

  function addRing(x, y, power, speed = 520, life = 1.6) {
    rings.push({ x, y, r: 0, speed, power, life, age: 0 });
    if (rings.length > 8) rings.shift();
  }

  function advanceRings(dt) {
    for (let k = rings.length - 1; k >= 0; k -= 1) {
      const ring = rings[k];
      ring.age += dt;
      ring.r += ring.speed * dt;
      if (ring.age >= ring.life) rings.splice(k, 1);
    }
  }

  function simulate(t, dt) {
    const a = attractor(t);
    const centre = { x: grid.w / 2, y: grid.h / 2, span: Math.max(grid.w, grid.h) };
    const wave = mode === "work" ? 1500 * (0.4 + progress * 0.7) : 0;
    for (let i = 0; i < grid.n; i += 1) {
      if (a) pullToward(grid, i, a, dt);
      for (const ring of rings) ringPush(grid, i, ring, dt);
      if (wave) inwardWave(grid, i, centre, t, wave, dt);
      integrate(grid, i, t, dt);
    }
    advanceRings(dt);
    if (mode === "drag" && pointer.active && t - lastRing > 0.55) {
      lastRing = t;
      addRing(pointer.x, pointer.y, 0.4, 480, 1.3);
    }
    flare += (MODES[mode].flare - flare) * Math.min(1, dt * 5);
  }

  function paint() {
    ctx.clearRect(0, 0, grid.w, grid.h);
    project(grid);
    drawLattice(ctx, grid, pal, flare);
  }

  function renderStatic() {
    // a fixed, composed frame: one soft bump toward the upper right, no time dependence
    const a = { x: grid.w * 0.68, y: grid.h * 0.38, radius: 300, pull: 1 };
    for (let i = 0; i < grid.n; i += 1) {
      const dx = a.x - grid.rx[i];
      const dy = a.y - grid.ry[i];
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const w = d < a.radius ? (1 - d / a.radius) ** 2 : 0;
      grid.ox[i] = (dx / d) * w * 26;
      grid.oy[i] = (dy / d) * w * 26;
    }
    flare = MODES[mode].flare;
    paint();
  }

  /** Idle, no pointer, no ripples: only the ambient drift moves, so it may run at a low frame rate. */
  function isAmbient(t) {
    return mode === "idle" && rings.length === 0 && !(pointer.active && t - pointer.moved < POINTER_LIVE_S);
  }

  function frame(now) {
    const t = now / 1000;
    if (isAmbient(t) && t - lastActive > SLEEP_AFTER_S) {
      rafId = 0; // asleep: the last painted frame stays on screen
      return;
    }
    rafId = requestAnimationFrame(frame);
    if (last && (isAmbient(t) || mode === "work") && t - last < 1 / AMBIENT_FPS - 0.004) return;
    const dt = Math.min(0.05, last ? t - last : 0.016);
    last = t;
    simulate(t, dt);
    paint();
  }

  function start() {
    if (reducedMotion || rafId || document.hidden) return;
    last = 0;
    rafId = requestAnimationFrame(frame);
  }

  function stop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function nowSeconds() {
    return performance.now() / 1000;
  }

  /** Any interaction keeps the field awake and restarts it if it went to sleep. */
  function wake() {
    lastActive = nowSeconds();
    start();
  }

  function onPointer(e) {
    wake();
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
    pointer.moved = nowSeconds();
  }

  function onPointerDown(e) {
    onPointer(e);
    if (!reducedMotion) addRing(e.clientX, e.clientY, 0.55, 560, 1.2);
    if (e.pointerType === "touch") pointer.active = false;
  }

  function onPointerOut(e) {
    if (!e.relatedTarget) pointer.active = false;
  }

  function isFileDrag(e) {
    return Boolean(e.dataTransfer) && Array.from(e.dataTransfer.types || []).includes("Files");
  }

  function onDragEnter(e) {
    if (!isFileDrag(e)) return;
    wake();
    dragDepth += 1;
    setMode("drag");
  }

  function onDragOver(e) {
    if (isFileDrag(e)) onPointer(e);
  }

  function onDragLeave(e) {
    if (!isFileDrag(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setMode("idle");
  }

  function onDrop(e) {
    dragDepth = 0;
    if (!isFileDrag(e)) return;
    shock(e.clientX, e.clientY, 1);
    setMode("idle"); // the app switches to "work" once the analysis has really started
  }

  function shock(x, y, power = 1) {
    if (reducedMotion || !grid) return;
    wake();
    for (let i = 0; i < grid.n; i += 1) {
      const dx = x - grid.rx[i];
      const dy = y - grid.ry[i];
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      if (d < 320) {
        const f = (1 - d / 320) * 520 * power; // implode first, the ring then throws everything back out
        grid.vx[i] += (dx / d) * f;
        grid.vy[i] += (dy / d) * f;
      }
    }
    addRing(x, y, 1.1 * power, 950, 1.4);
  }

  function setMode(next) {
    if (!MODES[next] || next === mode) return;
    mode = next;
    wake();
    if (reducedMotion && grid) renderStatic();
  }

  function setProgress(p) {
    progress = clamp01(p);
  }

  function setPalette(next) {
    pal = next;
    if (reducedMotion && grid) renderStatic();
  }

  function onVisibility() {
    if (document.hidden) stop();
    else start();
  }

  const listeners = [
    ["pointermove", onPointer], ["pointerdown", onPointerDown], ["mouseout", onPointerOut],
    ["dragenter", onDragEnter], ["dragover", onDragOver], ["dragleave", onDragLeave], ["drop", onDrop],
    ["resize", resize],
  ];
  listeners.forEach(([name, fn]) => window.addEventListener(name, fn, { passive: true }));
  document.addEventListener("visibilitychange", onVisibility);
  resize();
  start();

  return {
    setMode, setProgress, setPalette, shock,
    destroy() {
      stop();
      listeners.forEach(([name, fn]) => window.removeEventListener(name, fn));
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
