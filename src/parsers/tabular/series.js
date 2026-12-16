// Time-series logic: buckets from the row sample or from the exact per-bucket sums, partial edge buckets,
// gaps, the fitted trend, peaks and seasonality. A "bucket" is {x, sum, count, rows, max}:
// sum/count/max cover the rows that have a number, rows counts every row that has a date.
import { bucketStart, DAY, sig, fin, pearson, quantileSorted, sortedCopy } from "./stats.js";

const HOUR = 3600000;

/** Start of the bucket after the one that starts at `start`. */
export function bucketEnd(start, grain) {
  if (grain === "hour") return start + HOUR;
  if (grain === "day") return start + DAY;
  if (grain === "week") return start + 7 * DAY;
  const d = new Date(start);
  const step = { month: 1, quarter: 3, year: 12 }[grain];
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + step, 1);
}

function addTo(map, key, v, hasValue) {
  let cell = map.get(key);
  if (!cell) {
    cell = { x: key, sum: 0, count: 0, rows: 0, max: -Infinity };
    map.set(key, cell);
  }
  cell.rows++;
  if (!hasValue) return;
  cell.sum += v;
  cell.count++;
  if (v > cell.max) cell.max = v;
}

const byX = (a, b) => a.x - b.x;

/** Buckets from the typed sample. `vals` null counts rows. Rows without a number are skipped when a measure is given. */
export function bucketsFromSample(ms, vals, grain) {
  const map = new Map();
  for (let i = 0; i < ms.length; i++) {
    if (!Number.isFinite(ms[i])) continue;
    const v = vals ? vals[i] : 1;
    if (!Number.isFinite(v)) continue;
    addTo(map, bucketStart(ms[i], grain), v, true);
  }
  return [...map.values()].sort(byX);
}

/** Buckets from the exact per-hour/day cells of a streamed table. `mIdx` -1 counts rows. */
export function bucketsFromExact(exact, mIdx, grain) {
  const m = exact.measureIdxs.length;
  const map = new Map();
  for (const [key, cell] of exact.buckets) {
    const x = bucketStart(key, grain);
    let b = map.get(x);
    if (!b) {
      b = { x, sum: 0, count: 0, rows: 0, max: -Infinity };
      map.set(x, b);
    }
    b.rows += cell[0];
    if (mIdx < 0) {
      b.sum += cell[0];
      b.count += cell[0];
      b.max = 1;
    } else if (cell[1 + mIdx] > 0) {
      b.sum += cell[1 + m + mIdx];
      b.count += cell[1 + mIdx];
      b.max = Math.max(b.max, cell[1 + 2 * m + mIdx]);
    }
  }
  return [...map.values()].filter((b) => (mIdx < 0 ? b.rows > 0 : b.count > 0)).sort(byX);
}

function valueOf(b, agg, scale) {
  if (agg === "count") return b.count * scale;
  if (agg === "mean") return b.sum / b.count;
  return b.sum * scale;
}

export function pointsOf(buckets, agg, scale = 1) {
  return buckets.map((b) => ({ x: b.x, y: sig(valueOf(b, agg, scale), 6) }));
}

/** Compatibility helper: aggregate a measure per time bucket straight from arrays. Empty buckets are left out. */
export function timeSeries(ms, vals, { grain, agg = "sum", scale = 1 }) {
  return pointsOf(bucketsFromSample(ms, vals, grain), agg, scale);
}

// ---------------- coverage of the edge buckets ----------------

function medianStep(values) {
  const uniq = [...new Set(Array.from(values).filter(Number.isFinite))].sort((a, b) => a - b);
  if (uniq.length < 2) return 0;
  const gaps = Float64Array.from({ length: uniq.length - 1 }, (_, i) => uniq[i + 1] - uniq[i]);
  return quantileSorted(sortedCopy(gaps), 0.5);
}

/**
 * How finely the dates are recorded: whole days (date only) or timestamps, and the typical step between distinct dates
 * (a weekly or monthly table has one row per week/month, so its last bucket is complete with a single row).
 */
export function dateResolution(values) {
  let midnight = true;
  for (let i = 0; i < values.length && midnight; i++) if (Number.isFinite(values[i]) && values[i] % DAY !== 0) midnight = false;
  const step = medianStep(values.length > 60000 ? Array.from(values).slice(0, 60000) : values);
  return { unit: Math.max(midnight ? DAY : 0, step), dateOnly: midnight };
}

/**
 * Drop first/last buckets that the data covers by less than `minCoverage` of their length: a Monday-start week that
 * holds one Sunday, or an hour that ends after five minutes. They would read as a collapse that never happened.
 */
export function trimPartialEdges(buckets, grain, range, resolution, minCoverage = 0.7) {
  const out = { buckets, dropped: [] };
  if (!range || buckets.length < 5) return out;
  const first = buckets[0];
  const last = buckets[buckets.length - 1];
  const firstLen = bucketEnd(first.x, grain) - first.x;
  const lastLen = bucketEnd(last.x, grain) - last.x;
  // A bucket is only "partial" when the rows come more often than the bucket is long: a table with one row on the
  // 15th of every month is complete in its first and last month alike.
  const firstCover = finerThan(resolution, firstLen) ? (bucketEnd(first.x, grain) - range.min) / firstLen : 1;
  const lastCover = finerThan(resolution, lastLen) ? (range.max + resolution.unit - last.x) / lastLen : 1;
  let lo = 0;
  let hi = buckets.length;
  if (firstCover < minCoverage) {
    lo = 1;
    out.dropped.push({ side: "first", x: first.x, coverage: firstCover });
  }
  if (lastCover < minCoverage) {
    hi--;
    out.dropped.push({ side: "last", x: last.x, coverage: lastCover });
  }
  if (hi - lo < 3) return { buckets, dropped: [] };
  out.buckets = buckets.slice(lo, hi);
  return out;
}

/** Do the rows come at least twice per bucket (daily data in a month, hourly in a day)? Only then can an edge be partial. */
function finerThan(resolution, bucketLen) {
  return resolution.unit * 2 <= bucketLen;
}

const GRAIN_LEN = { hour: HOUR, day: DAY, week: 7 * DAY, month: 30.4375 * DAY, quarter: 91.3125 * DAY, year: 365.25 * DAY };

/** Stretches where buckets are missing: more than three typical steps and at least two empty buckets. */
export function findGaps(buckets, grain) {
  if (buckets.length < 6) return [];
  const steps = Float64Array.from({ length: buckets.length - 1 }, (_, i) => buckets[i + 1].x - buckets[i].x);
  const typical = Math.max(GRAIN_LEN[grain] * 0.9, quantileSorted(sortedCopy(steps), 0.5));
  const gaps = [];
  // A stretch only counts as a gap when random scatter at this density would almost never produce it.
  const chance = ((buckets[buckets.length - 1].x - buckets[0].x) / steps.length) * Math.log(20 * buckets.length);
  for (let i = 0; i < steps.length; i++) {
    const missing = Math.round(steps[i] / typical) - 1;
    if (steps[i] > 3 * typical && steps[i] > chance && missing >= 2) gaps.push({ from: buckets[i].x, to: buckets[i + 1].x, missing, after: bucketEnd(buckets[i].x, grain) });
  }
  return gaps.sort((a, b) => b.missing - a.missing);
}

/**
 * Empty buckets inside the range of a series that is otherwise dense (week grain and coarser; hours and days are too
 * often empty by nature). They are not counted as zero: the line connects across them and totals skip them.
 */
export function findHoles(buckets, grain) {
  if (buckets.length < 6 || grain === "hour" || grain === "day") return [];
  const holes = [];
  for (let i = 0; i + 1 < buckets.length; i++) {
    let x = bucketEnd(buckets[i].x, grain);
    while (x < buckets[i + 1].x && holes.length <= buckets.length) {
      holes.push(x);
      x = bucketEnd(x, grain);
    }
  }
  return holes.length > 0 && holes.length <= buckets.length * 0.2 ? holes : [];
}

// ---------------- trend, peak ----------------

/**
 * Relative change of the fitted trend line from the first to the last bucket, fitted against real time
 * (buckets with no rows are missing, not zero, so index-based fits would bend the slope).
 */
export function periodChange(points) {
  if (points.length < 6) return null;
  const x = points.map((p) => p.x);
  const y = points.map((p) => p.y);
  const t = pearson(x, y);
  if (t.r === null) return null;
  const first = t.intercept + t.slope * x[0];
  const last = t.intercept + t.slope * x[x.length - 1];
  if (!(Math.abs(first) > 0)) return null;
  return { pct: fin((last - first) / Math.abs(first)), r: t.r };
}

/** Robust z-score of `value` against `values`: (value - median) / (1.4826 * MAD). Infinity when the spread is zero but the value is higher. */
function robustZ(values, value) {
  const ys = sortedCopy(values);
  const med = quantileSorted(ys, 0.5);
  const dev = sortedCopy(Array.from(ys, (y) => Math.abs(y - med)));
  const mad = quantileSorted(dev, 0.5) * 1.4826;
  if (mad > 0) return (value - med) / mad;
  return value > med ? Infinity : 0;
}

/** Robust z-score of the highest point. */
export function peakStrength(points) {
  if (points.length < 8) return 0;
  const ys = points.map((p) => p.y);
  return robustZ(ys, ys.reduce((m, y) => (y > m ? y : m), -Infinity));
}

const FEW_ROWS = 5;

/**
 * A sum bucket that holds clearly more rows than the typical bucket, when buckets hold only a few rows each. Then it is
 * a calendar accident (a 30-day cadence puts two periods into one month and none into the next), not a higher level.
 * Returns {rows, typical} or null.
 */
export function unevenRows(buckets, top, agg) {
  if (agg !== "sum" || buckets.length < 8) return null;
  const typical = quantileSorted(sortedCopy(buckets.map((b) => b.count)), 0.5);
  if (typical > FEW_ROWS || top.count < typical * 1.5 || top.count - typical < 1) return null;
  return { rows: top.count, typical };
}

/**
 * Every bucket (except `skip`, normally the peak that has its own sentence) that holds clearly more rows than the typical
 * one and sums above the median bucket: each of them is lifted by the calendar, not by a higher level.
 * Returns {typical, items: [{x, rows, sum}]} or null.
 */
export function unevenBuckets(buckets, agg, skip = null) {
  if (agg !== "sum" || buckets.length < 8) return null;
  const typical = quantileSorted(sortedCopy(buckets.map((b) => b.count)), 0.5);
  if (typical > FEW_ROWS) return null;
  const medianSum = quantileSorted(sortedCopy(buckets.map((b) => b.sum)), 0.5);
  const items = buckets
    .filter((b) => b !== skip && b.count >= typical * 1.5 && b.count - typical >= 1 && b.sum > medianSum)
    .map((b) => ({ x: b.x, rows: b.count, sum: b.sum }));
  return items.length ? { typical, items } : null;
}

/**
 * One row carries the bucket: at least three rows, that row is more than half of the sum and more than two rows' fair
 * share, and it is at least twice the largest row of a typical bucket. Two rows per period, or one big row in every
 * period, are a plain trend and never an "one row" finding.
 */
function carriedByOneRow(buckets, top, agg) {
  if (agg !== "sum" || !(top.sum > 0) || top.count < 3) return false;
  if (!(top.max / top.sum > Math.max(0.5, 2 / top.count))) return false;
  const others = buckets.filter((b) => b !== top && Number.isFinite(b.max)).map((b) => b.max);
  return others.length === 0 || top.max >= 2 * quantileSorted(sortedCopy(others), 0.5);
}

/**
 * Is the highest bucket a real peak? It must stand far above the usual level (the highest of N noisy buckets is always
 * above the median), one single row must not be most of it, and when the buckets hold few rows it must also stand out
 * per row, not just because it caught more rows than its neighbours.
 */
export function peakVerdict(buckets, agg) {
  const points = buckets.map((b) => ({ x: b.x, y: valueOf(b, agg, 1) }));
  const top = buckets[points.reduce((bi, p, i) => (p.y > points[bi].y ? i : bi), 0)];
  const z = peakStrength(points);
  const needed = Math.max(6, Math.sqrt(2 * Math.log(Math.max(2, points.length))) + 3);
  const oneRow = carriedByOneRow(buckets, top, agg);
  const uneven = unevenRows(buckets, top, agg);
  const perRow = uneven && top.count > 0 ? top.sum / top.count : null;
  const perRowZ = uneven ? robustZ(buckets.map((b) => (b.count > 0 ? b.sum / b.count : 0)), perRow) : Infinity;
  const stands = z >= needed && !oneRow && perRowZ >= needed;
  return { top, z, stands, oneRow, uneven: uneven && !stands ? { ...uneven, perRow } : null };
}

// ---------------- seasonality ----------------

function peaksByYear(monthly, agg) {
  const years = new Map();
  for (const b of monthly) {
    const d = new Date(b.x);
    const y = d.getUTCFullYear();
    const v = valueOf(b, agg, 1);
    const rec = years.get(y) || { months: 0, best: -Infinity, month: -1, sum: 0, byMonth: new Map() };
    rec.months++;
    rec.sum += v;
    rec.byMonth.set(d.getUTCMonth(), v);
    if (v > rec.best) {
      rec.best = v;
      rec.month = d.getUTCMonth();
    }
    years.set(y, rec);
  }
  return [...years.values()].filter((r) => r.months >= 10).map((r) => ({ ...r, lift: r.sum > 0 ? r.best / (r.sum / r.months) : 0 }));
}

function monthLift(peaks, month) {
  const lifts = peaks.filter((p) => p.byMonth.has(month) && p.sum > 0).map((p) => p.byMonth.get(month) / (p.sum / p.months));
  return lifts.length ? lifts.reduce((s, v) => s + v, 0) / lifts.length : 0;
}

/**
 * Does the monthly maximum land in the same calendar month year after year? Measured, not assumed.
 * `every` is true only when it did in all full years; `lift` is how much that month exceeds an average month of its year.
 */
export function seasonalityOf(monthly, agg = "sum") {
  const peaks = peaksByYear(monthly, agg);
  if (peaks.length < 2) return null;
  const tally = new Array(12).fill(0);
  for (const p of peaks) if (p.lift >= 1.15) tally[p.month]++;
  const month = tally.indexOf(Math.max(...tally));
  const hits = tally[month];
  if (hits < 2 || hits < Math.ceil(peaks.length * 0.6)) return null;
  return { month, hits, years: peaks.length, every: hits === peaks.length, lift: Math.round(monthLift(peaks, month) * 10) / 10 };
}

export function seasonality(ms, vals, agg = "sum") {
  return seasonalityOf(bucketsFromSample(ms, vals, "month"), agg);
}
