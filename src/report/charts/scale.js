// Scales, nice ticks, time ticks and decimation. Pure functions, no DOM.
import { isNum, fmtTimeTick } from "../format.js";

/** Round to one decimal (compact SVG coordinates). */
export function r1(n) {
  return Math.round(n * 10) / 10;
}

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/** Min / max of finite numbers; null when there are none. */
export function extent(values) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!isNum(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo === Infinity ? null : [lo, hi];
}

function niceStep(raw) {
  const exp = Math.floor(Math.log10(raw));
  const f = raw / 10 ** exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * 10 ** exp;
}

function ticksBetween(lo, hi, step) {
  const out = [];
  const n = Math.round((hi - lo) / step);
  for (let i = 0; i <= n; i += 1) out.push(Number((lo + i * step).toPrecision(12)));
  return out;
}

/** Nice linear scale covering [min, max] with about `count` ticks. */
export function niceScale(min, max, count = 5) {
  let lo = isNum(min) ? min : 0;
  let hi = isNum(max) ? max : 1;
  if (lo > hi) [lo, hi] = [hi, lo];
  if (lo === hi) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.1;
    lo -= pad;
    hi += pad;
  }
  const step = niceStep((hi - lo) / Math.max(1, count - 1));
  const nlo = Math.floor(lo / step + 1e-9) * step;
  const nhi = Math.ceil(hi / step - 1e-9) * step;
  return { min: nlo, max: nhi, step, ticks: ticksBetween(nlo, nhi, step) };
}

/** Linear mapping from domain to range. Degenerate domains map to the range middle. */
export function linear(d0, d1, r0, r1v) {
  const span = d1 - d0;
  if (!span) return () => (r0 + r1v) / 2;
  return (v) => r0 + ((v - d0) / span) * (r1v - r0);
}

// ---- time ticks (UTC, calendar aware) ------------------------------------------------------
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FIXED_STEPS = [SEC, 5 * SEC, 15 * SEC, 30 * SEC, MIN, 5 * MIN, 15 * MIN, 30 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY];
const MONTH_STEPS = [1, 3, 6, 12, 24, 60, 120, 240, 600];

function monthTicks(t0, t1, months) {
  const d = new Date(t0);
  let y = d.getUTCFullYear();
  let m = months >= 12 ? 0 : Math.floor(d.getUTCMonth() / months) * months;
  if (months >= 12) y = Math.floor(y / (months / 12)) * (months / 12);
  const out = [];
  for (let guard = 0; guard < 400; guard += 1) {
    const t = Date.UTC(y, m, 1);
    if (t > t1) break;
    if (t >= t0) out.push(t);
    m += months;
    y += Math.floor(m / 12);
    m %= 12;
  }
  return out;
}

function fixedTicks(t0, t1, step) {
  const out = [];
  for (let t = Math.ceil(t0 / step) * step; t <= t1 && out.length < 400; t += step) out.push(t);
  return out;
}

/** Calendar-aware ticks: { ticks:number[], stepMs:number, label:(ms)=>string }. */
export function timeTicks(t0, t1, maxCount = 6) {
  const span = Math.max(1, t1 - t0);
  const target = span / Math.max(2, maxCount);
  const fixed = FIXED_STEPS.find((s) => s >= target);
  if (fixed) {
    const ticks = fixedTicks(t0, t1, fixed);
    return { ticks, stepMs: fixed, label: (ms) => fmtTimeTick(ms, fixed) };
  }
  const months = MONTH_STEPS.find((m) => m * 30.44 * DAY >= target) || 1200;
  const stepMs = months * 30.44 * DAY;
  return { ticks: monthTicks(t0, t1, months), stepMs, label: (ms) => fmtTimeTick(ms, stepMs) };
}

// ---- decimation ----------------------------------------------------------------------------
/** Largest-Triangle-Three-Buckets: keeps real points, preserves shape. points = [{x,y}] sorted by x. */
export function lttb(points, threshold) {
  const n = points.length;
  if (threshold >= n || threshold < 3) return points;
  const out = [points[0]];
  const every = (n - 2) / (threshold - 2);
  let a = 0;
  for (let i = 0; i < threshold - 2; i += 1) {
    a = pickBucket(points, i, every, a);
    out.push(points[a]);
  }
  out.push(points[n - 1]);
  return out;
}

function bucketAverage(points, from, to) {
  let sx = 0;
  let sy = 0;
  const end = Math.min(to, points.length);
  for (let j = from; j < end; j += 1) {
    sx += points[j].x;
    sy += points[j].y;
  }
  const len = Math.max(1, end - from);
  return [sx / len, sy / len];
}

function pickBucket(points, i, every, prevIdx) {
  const from = Math.floor((i + 1) * every) + 1;
  const to = Math.floor((i + 2) * every) + 1;
  const [ax, ay] = bucketAverage(points, from, to);
  const start = Math.floor(i * every) + 1;
  const stop = Math.min(Math.floor((i + 1) * every) + 1, points.length - 1);
  const p = points[prevIdx];
  let best = start;
  let bestArea = -1;
  for (let j = start; j < stop; j += 1) {
    const area = Math.abs((p.x - ax) * (points[j].y - p.y) - (p.x - points[j].x) * (ay - p.y));
    if (area > bestArea) {
      bestArea = area;
      best = j;
    }
  }
  return best;
}

/** Evenly spaced sample of an array (deterministic). */
export function sampleEven(arr, max) {
  if (arr.length <= max) return arr;
  const out = [];
  for (let i = 0; i < max; i += 1) out.push(arr[Math.floor((i * (arr.length - 1)) / (max - 1))]);
  return out;
}
