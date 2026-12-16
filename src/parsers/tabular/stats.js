// Pure statistics for the tabular parser. No DOM, no side effects, JSON-safe results
// (non-finite numbers become null).
import { ColumnAcc } from "./accumulate.js";
import { SHAPE } from "./values.js";

export { parseNumber, parseDate, serialToMs, isNullToken } from "./values.js";
export { ColumnAcc } from "./accumulate.js";

export const DAY = 86400000;

/** null for NaN/Infinity so profiles stay JSON clean. */
export function fin(x) {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

/** Round to `d` significant digits (keeps embedded profiles small). */
export function sig(x, d = 5) {
  if (typeof x !== "number" || !Number.isFinite(x) || x === 0) return x;
  return Number(x.toPrecision(d));
}

export function sortedCopy(values) {
  const out = new Float64Array(values.length);
  let k = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === "number" && Number.isFinite(v)) out[k++] = v;
  }
  const trimmed = out.subarray(0, k);
  trimmed.sort();
  return trimmed;
}

/** Linear-interpolated quantile (type 7) of an ascending array. */
export function quantileSorted(sorted, p) {
  const n = sorted.length;
  if (n === 0) return null;
  if (n === 1) return sorted[0];
  const h = (n - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(h);
  const hi = Math.min(n - 1, lo + 1);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

function moments(sorted, mean) {
  let m2 = 0;
  let m3 = 0;
  for (let i = 0; i < sorted.length; i++) {
    const d = sorted[i] - mean;
    m2 += d * d;
    m3 += d * d * d;
  }
  return { m2, m3 };
}

function welfordMean(sorted) {
  let mean = 0;
  for (let i = 0; i < sorted.length; i++) mean += (sorted[i] - mean) / (i + 1);
  return mean;
}

function outlierCount(sorted, lowFence, highFence) {
  let low = 0;
  let high = 0;
  for (let i = 0; i < sorted.length && sorted[i] < lowFence; i++) low++;
  for (let i = sorted.length - 1; i >= 0 && sorted[i] > highFence; i--) high++;
  return { count: low + high, low, high };
}

/** Descriptive statistics of an ascending Float64Array. Returns null for an empty input. */
export function numericStatsSorted(sorted) {
  const n = sorted.length;
  if (n === 0) return null;
  const mean = welfordMean(sorted);
  const { m2, m3 } = moments(sorted, mean);
  const std = n > 1 ? Math.sqrt(m2 / (n - 1)) : 0;
  const popStd = Math.sqrt(m2 / n);
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;
  const lowFence = q1 - 1.5 * iqr;
  const highFence = q3 + 1.5 * iqr;
  const out = outlierCount(sorted, lowFence, highFence);
  return {
    count: n,
    min: sorted[0],
    max: sorted[n - 1],
    mean: fin(mean),
    median: quantileSorted(sorted, 0.5),
    std: fin(std),
    q1,
    q3,
    iqr: fin(iqr),
    skew: n > 2 && popStd > 0 ? fin(m3 / n / (popStd * popStd * popStd)) : null,
    lowFence: fin(lowFence),
    highFence: fin(highFence),
    outliers: { ...out, share: out.count / n, approx: false },
  };
}

export function numericStats(values) {
  return numericStatsSorted(sortedCopy(values));
}

function binWidthFD(sorted, iqr) {
  const n = sorted.length;
  if (!(iqr > 0)) return 0;
  return (2 * iqr) / Math.cbrt(n);
}

function windowOf(sorted) {
  const lo = sorted[0];
  const hi = sorted[sorted.length - 1];
  const p1 = quantileSorted(sorted, 0.01);
  const p99 = quantileSorted(sorted, 0.99);
  if (p99 > p1 && hi - lo > 10 * (p99 - p1)) return { lo: p1, hi: p99, clipped: true };
  return { lo, hi, clipped: false };
}

function chooseBinCount(sorted, win, maxBins, integer) {
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const span = win.hi - win.lo;
  const w = binWidthFD(sorted, q3 - q1);
  const sturges = Math.ceil(Math.log2(sorted.length) + 1);
  let k = w > 0 && Number.isFinite(span / w) ? Math.ceil(span / w) : sturges;
  const rule = w > 0 ? "freedman-diaconis" : "sturges";
  if (integer && span + 1 <= maxBins) return { k: span + 1, rule: "integer" };
  k = Math.min(maxBins, Math.max(5, k));
  return { k, rule };
}

function fillBins(sorted, win, k, width) {
  const bins = Array.from({ length: k }, (_, i) => ({ x0: win.lo + i * width, x1: win.lo + (i + 1) * width, count: 0 }));
  let below = 0;
  let above = 0;
  for (let i = 0; i < sorted.length; i++) {
    const x = sorted[i];
    if (x < win.lo) below++;
    else if (x > win.hi) above++;
    else bins[Math.min(k - 1, Math.floor((x - win.lo) / width))].count++;
  }
  return { bins, below, above };
}

/** Histogram of an ascending Float64Array. Freedman-Diaconis (Sturges fallback), clipped to p1..p99 for extreme tails. */
export function histogramSorted(sorted, { maxBins = 40, integer = false } = {}) {
  const n = sorted.length;
  if (n === 0) return { bins: [], binWidth: 0, window: null, rule: "none" };
  const lo = sorted[0];
  const hi = sorted[n - 1];
  if (lo === hi) return { bins: [{ x0: lo, x1: hi, count: n }], binWidth: 0, window: null, rule: "constant" };
  const win = windowOf(sorted);
  const { k: k0, rule } = chooseBinCount(sorted, win, maxBins, integer);
  let k = k0;
  let width = (win.hi - win.lo) / k;
  if (rule === "integer") width = 1;
  else if (integer) {
    width = Math.max(1, Math.ceil((win.hi - win.lo + 1) / k));
    k = Math.ceil((win.hi - win.lo + 1) / width);
  }
  const { bins, below, above } = fillBins(sorted, win, k, width);
  return {
    bins: bins.map((b) => ({ x0: sig(b.x0, 6), x1: sig(b.x1, 6), count: b.count })),
    binWidth: width,
    window: win.clipped ? { lo: win.lo, hi: win.hi, below, above } : null,
    rule,
  };
}

export function histogram(values, opts) {
  return histogramSorted(sortedCopy(values), opts);
}

/** Top-N entries with an "Other" remainder. `entries` is a Map or an array of [label, count]. */
export function topN(entries, n = 8) {
  const list = (entries instanceof Map ? [...entries.entries()] : [...entries]).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  const total = list.reduce((s, e) => s + e[1], 0);
  const top = list.slice(0, n);
  const rest = list.slice(n);
  const otherCount = rest.reduce((s, e) => s + e[1], 0);
  return {
    total,
    distinct: list.length,
    items: top.map(([label, count]) => ({ label, count, share: total ? count / total : 0 })),
    other: rest.length ? { count: otherCount, distinct: rest.length, share: total ? otherCount / total : 0 } : null,
  };
}

function pairSums(x, y) {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < x.length; i++) {
    if (Number.isFinite(x[i]) && Number.isFinite(y[i])) {
      n++;
      sx += x[i];
      sy += y[i];
    }
  }
  return { n, mx: n ? sx / n : 0, my: n ? sy / n : 0 };
}

/** Pearson correlation over pairwise-complete observations; r is null when undefined. */
export function pearson(x, y) {
  const { n, mx, my } = pairSums(x, y);
  if (n < 3) return { r: null, n, slope: null, intercept: null };
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < x.length; i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) continue;
    const dx = x[i] - mx;
    const dy = y[i] - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const denom = Math.sqrt(sxx * syy);
  if (!(denom > 0) || !Number.isFinite(denom)) return { r: null, n, slope: null, intercept: null };
  const r = Math.max(-1, Math.min(1, sxy / denom));
  const slope = sxy / sxx;
  return { r: fin(r), n, slope: fin(slope), intercept: fin(my - slope * mx) };
}

/** Linear trend of y on x: {slope, intercept, r} or null. */
export function linearTrend(x, y) {
  const p = pearson(x, y);
  if (p.r === null || p.slope === null) return null;
  return { slope: sig(p.slope, 6), intercept: sig(p.intercept, 6), r: Math.round(p.r * 1000) / 1000 };
}

/** Pairwise Pearson matrix for up to `cap` columns ({name, values}). Undefined cells are null. */
export function correlationMatrix(cols, cap = 12) {
  const use = cols.slice(0, cap);
  const k = use.length;
  const values = Array.from({ length: k }, () => Array(k).fill(null));
  const pairs = [];
  for (let i = 0; i < k; i++) {
    for (let j = i; j < k; j++) {
      const p = i === j ? { r: constantFree(use[i].values) ? 1 : null, n: use[i].values.length } : pearson(use[i].values, use[j].values);
      const r = p.r === null ? null : Math.round(p.r * 1000) / 1000;
      values[i][j] = r;
      values[j][i] = r;
      if (i !== j && r !== null) pairs.push({ i, j, r, n: p.n });
    }
  }
  return { names: use.map((c) => c.name), values, pairs };
}

function constantFree(v) {
  let first = null;
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) continue;
    if (first === null) first = v[i];
    else if (v[i] !== first) return true;
  }
  return false;
}

/** The pair with the largest |r| (needs >= minN complete observations). */
export function strongestPair(matrix, minN = 10) {
  let best = null;
  for (const p of matrix.pairs) if (p.n >= minN && (!best || Math.abs(p.r) > Math.abs(best.r))) best = p;
  return best;
}

/** Evenly strided sample (<= max points) of pairwise-complete (x, y) observations. */
export function scatterSample(x, y, max = 1500) {
  const idx = [];
  for (let i = 0; i < x.length; i++) if (Number.isFinite(x[i]) && Number.isFinite(y[i])) idx.push(i);
  const step = idx.length > max ? idx.length / max : 1;
  const points = [];
  for (let k = 0; k < Math.min(max, idx.length); k++) {
    const i = idx[Math.floor(k * step)];
    points.push({ x: sig(x[i], 5), y: sig(y[i], 5) });
  }
  return { points, total: idx.length };
}

// ---- time ----

export const GRAINS = ["hour", "day", "week", "month", "quarter", "year"];
const GRAIN_MS = { hour: 3600000, day: DAY, week: 7 * DAY, month: 30.4375 * DAY, quarter: 91.3125 * DAY, year: 365.25 * DAY };

/** Start (epoch ms, UTC) of the bucket that contains `ms`. */
export function bucketStart(ms, grain) {
  if (grain === "hour") return Math.floor(ms / 3600000) * 3600000;
  const day = Math.floor(ms / DAY);
  if (grain === "day") return day * DAY;
  if (grain === "week") return (day - ((((day + 4) % 7) + 7) % 7 + 6) % 7) * DAY;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  if (grain === "month") return Date.UTC(y, m, 1);
  if (grain === "quarter") return Date.UTC(y, m - (m % 3), 1);
  return Date.UTC(y, 0, 1);
}

function distinctBuckets(ms, grain, limit) {
  const set = new Set();
  for (let i = 0; i < ms.length; i++) {
    if (!Number.isFinite(ms[i])) continue;
    set.add(bucketStart(ms[i], grain));
    if (set.size > limit) return null;
  }
  return set;
}

function spanOf(ms) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < ms.length; i++) {
    if (!Number.isFinite(ms[i])) continue;
    if (ms[i] < lo) lo = ms[i];
    if (ms[i] > hi) hi = ms[i];
  }
  return Number.isFinite(lo) ? { lo, hi } : null;
}

/** Best time grain: the finest one with <= maxBuckets buckets that is at least `minOccupancy` filled. */
export function dateGrain(ms, { maxBuckets = 240, minOccupancy = 0.5 } = {}) {
  const span = spanOf(ms);
  if (!span) return null;
  for (const grain of GRAINS) {
    const set = distinctBuckets(ms, grain, maxBuckets);
    if (!set) continue;
    const possible = Math.floor((span.hi - span.lo) / GRAIN_MS[grain]) + 1;
    if (set.size >= 2 && set.size / possible >= minOccupancy) return grain;
  }
  return span.hi === span.lo ? "day" : "year";
}

function aggregate(cell, agg, scale) {
  if (agg === "count") return cell.count * scale;
  if (agg === "mean") return cell.sum / cell.count;
  return cell.sum * scale;
}

// ---- grouping ----

function collectGroups(labels, vals) {
  const map = new Map();
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    const v = vals ? vals[i] : 1;
    if (label === null || label === undefined || !Number.isFinite(v)) continue;
    const cell = map.get(label);
    if (cell) {
      cell.sum += v;
      cell.count++;
    } else map.set(label, { sum: v, count: 1 });
  }
  return map;
}

/** Rank groups ({label, count, sum}) by their aggregate; the top groups, the rest as Other. */
export function rankGroups(groups, { agg = "count", top = 8, scale = 1 } = {}) {
  const all = groups.map((c) => ({ label: c.label, count: c.count, sum: c.sum, value: aggregate(c, agg, scale) }));
  all.sort((a, b) => b.value - a.value);
  const items = all.slice(0, top).map((g) => ({ label: g.label, value: sig(g.value, 6), count: g.count }));
  const rest = all.slice(top);
  let other = null;
  if (rest.length) {
    const cell = rest.reduce((s, g) => ({ sum: s.sum + g.sum, count: s.count + g.count }), { sum: 0, count: 0 });
    other = { value: sig(aggregate(cell, agg, scale), 6), count: cell.count, distinct: rest.length };
  }
  const totalValue = all.reduce((s, g) => s + g.value, 0);
  const totalCount = all.reduce((s, g) => s + g.count, 0);
  return { items, other, groups: all.length, totalValue, totalCount };
}

/** Aggregate `vals` per label. agg: sum | mean | count. Top groups by value, the rest as Other. */
export function groupAggregate(labels, vals, { agg = "count", top = 8, scale = 1 } = {}) {
  const map = collectGroups(labels, vals);
  return rankGroups([...map.entries()].map(([label, c]) => ({ label, count: c.count, sum: c.sum })), { agg, top, scale });
}

/** Share of the variance of `vals` that the group labels explain (eta squared, 0..1); null when it cannot be told. */
export function etaSquared(labels, vals) {
  const map = new Map();
  let n = 0;
  let total = 0;
  let totalSq = 0;
  for (let i = 0; i < labels.length; i++) {
    const v = vals[i];
    if (labels[i] === null || labels[i] === undefined || !Number.isFinite(v)) continue;
    const cell = map.get(labels[i]) || { n: 0, sum: 0 };
    cell.n++;
    cell.sum += v;
    map.set(labels[i], cell);
    n++;
    total += v;
    totalSq += v * v;
  }
  if (n < 10 || map.size < 2) return null;
  const grand = total / n;
  const ssTotal = totalSq - n * grand * grand;
  if (!(ssTotal > 0)) return null;
  let ssBetween = 0;
  for (const c of map.values()) ssBetween += c.n * (c.sum / c.n - grand) ** 2;
  return Math.max(0, Math.min(1, ssBetween / ssTotal));
}

// ---- quality ----

/** Data-quality score 0..1 from measured shares (each part is also returned for transparency). */
export function qualityScore({ rows, cols, missingCells, dupRows, conflictCells, nonNullCells, ragged, outlierCells, numericCells, emptyCols }) {
  if (!rows || !cols) return { score: 0, parts: { completeness: 0, uniqueness: 0, consistency: 0, outliers: 0, structure: 0 } };
  const completeness = 1 - missingCells / (rows * cols);
  const uniqueness = 1 - dupRows / rows;
  const consistency = nonNullCells ? 1 - conflictCells / nonNullCells : 1;
  const outShare = numericCells ? outlierCells / numericCells : 0;
  const outliers = 1 - Math.min(1, Math.max(0, outShare - 0.02) * 10);
  const structure = 1 - Math.min(1, ragged / rows + 0.5 * (emptyCols / cols));
  const parts = { completeness, uniqueness, consistency, outliers, structure };
  const score = 0.4 * completeness + 0.2 * uniqueness + 0.2 * consistency + 0.1 * outliers + 0.1 * structure;
  return { score: Math.max(0, Math.min(1, score)), parts };
}

// ---- type inference ----

const ID_NAME = /(^|[^a-z])(id|uuid|guid|key|sku|code|nr|no|num|number|index|pk)([^a-z]|$)|id$/i;
const DATE_NAME = /(date|time|timestamp|datum|created|updated|zeit|day|epoch|unix|_at$|^dt$|^ts$|_ts$|^ts_|@timestamp|^t$)/i;
const IDENTIFIER_NAME = /(^|[^a-z])(zip|plz|postal|postcode|phone|tel|fax|iban|isbn|ean|upc|gtin|vin)([^a-z]|$)|(zip|plz)$/i;
const CODE_NAME = /(^|[^a-z])(status|code|level|class|grade|severity|priority|stage|tier|flag|kind)([^a-z]|$)|(status|level)$/i;
export const NAME_HINTS = {
  additive: /(revenue|sales|amount|total|qty|quantity|units|count|cost|profit|spend|income|volume|views|clicks|orders|visitors|sessions|signups|downloads|pageviews|budget|actual|expense|forecast|umsatz|menge|betrag|kosten|gewinn|sum)/i,
  // Stock quantities (a level at one moment): adding them over months double counts, so they are averaged instead.
  stock: /(headcount|employees|inventory|backlog|on_?hand|mitarbeiter|bestand)|(^|[^a-z])(fte|ftes|staff|stock|balance|capacity|open_?tickets)([^a-z]|$)/i,
  // Quantities a business tracks: the name alone says "this is a measure worth charting".
  measure: /(revenue|sales|amount|turnover|total|price|profit|cost|income|spend|volume|qty|quantity|units|salary|wage|visitors|sessions|signups|customers|users|downloads|views|clicks|latency|duration|weight|budget|actual|expense|forecast|umsatz|preis|betrag|kosten|gewinn|gehalt|menge)/i,
  // Ratios, ratings and scores: real columns, but rarely the thing a dashboard should lead with.
  weakMeasure: /(^|[^a-z])(pct|percent|percentage|ratio|rating|score|rate|share|conversion|discount|rank|grade|index)([^a-z]|$)|(_pct|pct)$/i,
  notMeasure: /(^|[^a-z])(lat|lon|lng|zip|postal|year|index|phone|plz|latitude|longitude|status|code|level|epoch|timestamp|ts|id)([^a-z]|$)|(status|code|level)$/i,
  dimension: /(region|category|segment|type|country|product|channel|status|department|city|state|group|class|kategorie|land|stadt|typ|brand|gender|plan|tier|level|team|host|service)/i,
  date: DATE_NAME,
  id: ID_NAME,
};

function distinctRatio(a) {
  if (a.overflow) return (a.maxDistinct + 1) / Math.max(1, a.overflowAtN);
  return a.distinct / Math.max(1, a.n);
}

function result(type, conflicts = 0, extra = {}) {
  return { type, conflicts, ...extra };
}

function looksLikeId(a, name, allInts) {
  if (!allInts || a.n < 20 || distinctRatio(a) < 0.98) return false;
  return ID_NAME.test(name) || a.seq / Math.max(1, a.ints) >= 0.9;
}


/** Digits that identify something (zip, phone, padded ids) rather than measure it: a short code list or an identifier. */
function identifierType(a, conflicts) {
  return !a.overflow && a.map.size <= 50 ? result("categorical", conflicts) : result("id", conflicts);
}

/** Integer columns that are really codes or identifiers: a short code list (status, level) or digits that name something (zip). */
function integerCodeType(a, name, conflicts) {
  if (IDENTIFIER_NAME.test(name)) return identifierType(a, conflicts);
  const shortList = !a.overflow && a.map.size <= 10 && a.n >= 20;
  return shortList && CODE_NAME.test(name) ? result("categorical", conflicts) : null;
}

function numericType(a, name) {
  if (a.onlyZeroOne && a.distinct === 2 && a.ints === a.numCount) return result("boolean", 0, { numeric01: true });
  const allInts = a.votes[SHAPE.DEC] === 0;
  const conflicts = a.n - a.numVotes;
  if (looksLikeId(a, name, allInts)) return result("id", conflicts);
  const code = allInts ? integerCodeType(a, name, conflicts) : null;
  if (code) return code;
  return result(allInts ? "integer" : "decimal", conflicts, { discrete: allInts && !a.overflow && a.distinct <= 12 });
}

function textType(a) {
  const n = a.n;
  const textVotes = Math.max(1, a.votes[SHAPE.TEXT]);
  const avgLen = a.textLen / textVotes;
  const ratio = distinctRatio(a);
  if (!a.overflow && avgLen <= 80 && (a.distinct <= 50 || (ratio <= 0.2 && a.distinct <= 1000))) return result("categorical");
  if (ratio >= 0.98 && n >= 20 && avgLen <= 40 && a.withSpace / n < 0.3) return result("id");
  return result("text");
}

/** Decide the semantic type of a column from its streaming accumulator. */
function trivialType(a) {
  if (a.n === 0) return result("empty");
  if (!a.overflow && a.distinct === 1 && a.n >= 2) return result("constant");
  return a.votes[SHAPE.BOOL] / a.n >= 0.9 ? result("boolean", a.n - a.votes[SHAPE.BOOL]) : null;
}

export function decideType(a, name = a.name) {
  const n = a.n;
  const trivial = trivialType(a);
  if (trivial) return trivial;
  if (a.zeroLead > 0 && (a.numVotes + a.zeroLead) / n >= 0.9) return identifierType(a, 0);
  if (a.numVotes / n >= 0.9) return numericType(a, name);
  if (a.votes[SHAPE.DATE] / n >= 0.9) return result("date", n - a.votes[SHAPE.DATE]);
  return textType(a);
}

/** Day/month order for ambiguous slash dates, resolved by evidence (a part > 12 settles it). */
export function resolveDateOrder(a) {
  if (a.dmyEv > 0 && a.mdyEv === 0) return { order: "dmy", assumed: false };
  if (a.mdyEv > 0 && a.dmyEv === 0) return { order: "mdy", assumed: false };
  return { order: "mdy", assumed: a.ambiguous > 0 };
}

const EPOCH_RANGES = [["epoch_s", 946684800, 4.1e9], ["epoch_ms", 946684800000, 4.1e12]];

function rangeMode(min, max, allowSerial) {
  if (allowSerial && min >= 20000 && max <= 73000) return "serial";
  const hit = EPOCH_RANGES.find(([, lo, hi]) => min >= lo && max <= hi);
  return hit ? hit[0] : null;
}

/**
 * Numeric columns that are really dates (Excel serials, epoch seconds/ms). The header must say "date-ish" (date, ts,
 * @timestamp ...), or the column is a whole-number series that never goes back in time and lies in the epoch range:
 * a log's unnamed clock needs no hint, a counter that happens to sit between 2000 and 2099 in seconds would.
 */
export function numericDateMode(name, min, max, { ordered = false, integers = false } = {}) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  const named = DATE_NAME.test(name);
  if (!named && !(ordered && integers && max > min)) return null;
  return rangeMode(min, max, named);
}

/** Infer the type of an array of raw cell values (pure helper, mostly for tests and tools). */
export function inferType(values, { name = "", decimalComma = false } = {}) {
  const acc = new ColumnAcc(name, { decimalComma });
  for (const v of values) acc.add(v);
  return decideType(acc, name);
}
