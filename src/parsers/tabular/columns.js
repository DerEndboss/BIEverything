// Turns the streaming accumulators + row sample into typed column profiles.
import { decideType, resolveDateOrder, numericDateMode, numericStatsSorted, histogramSorted, sortedCopy, topN, fin } from "./stats.js";
import { parseNumber, parseDate, serialToMs, isNullToken, SHAPE } from "./values.js";
import { isoDateTime, unitFromName } from "./format.js";

const isDate = (v) => Object.prototype.toString.call(v) === "[object Date]";

function cellNumber(v, dc) {
  if (typeof v === "number") return v;
  if (typeof v === "string") return parseNumber(v, dc);
  return NaN;
}

function modeToMs(n, mode) {
  if (mode === "serial") return serialToMs(n);
  if (mode === "epoch_s") return n * 1000;
  return n;
}

function cellMs(v, dec, dc) {
  if (isDate(v)) return v.getTime();
  if (v === null || v === undefined) return NaN;
  if (dec.mode) {
    const n = cellNumber(v, dc);
    return Number.isFinite(n) ? modeToMs(n, dec.mode) : NaN;
  }
  return typeof v === "string" ? parseDate(v, dec.order) : NaN;
}

function textLabel(v, type, numeric01) {
  const t = v.trim();
  if (isNullToken(t)) return null;
  return type === "boolean" && !numeric01 ? t.toLowerCase() : t;
}

function cellLabel(v, type, numeric01) {
  if (v === null || v === undefined) return null;
  if (isDate(v)) return v.toISOString();
  if (typeof v === "string") return textLabel(v, type, numeric01);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  return JSON.stringify(v);
}

export function typedNumbers(sample, j, dc) {
  const out = new Float64Array(sample.length);
  for (let i = 0; i < sample.length; i++) out[i] = cellNumber(sample[i][j], dc);
  return out;
}

export function typedDates(sample, j, dec, dc) {
  const out = new Float64Array(sample.length);
  for (let i = 0; i < sample.length; i++) out[i] = cellMs(sample[i][j], dec, dc);
  return out;
}

export function typedLabels(sample, j, type, numeric01) {
  const out = new Array(sample.length);
  for (let i = 0; i < sample.length; i++) out[i] = cellLabel(sample[i][j], type, numeric01);
  return out;
}

function numericProfile(values, acc, exact) {
  const sorted = sortedCopy(values);
  const stats = numericStatsSorted(sorted);
  if (!stats) return { stats: null, sorted };
  if (!exact) {
    stats.min = acc.min;
    stats.max = acc.max;
    stats.mean = fin(acc.mean);
    stats.std = fin(acc.std);
    stats.count = acc.numCount;
    // The fences come from the sample, so only the share is measured; the count is that share applied to all rows.
    const o = stats.outliers;
    const f = acc.numCount / sorted.length;
    stats.outliers = { count: Math.round(o.count * f), low: Math.round(o.low * f), high: Math.round(o.high * f), share: o.share, approx: true };
  }
  return { stats, sorted };
}

function dateProfile(values) {
  let min = Infinity;
  let max = -Infinity;
  let n = 0;
  const flags = { dateOnly: true, monthly: true };
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    n++;
    if (v < min) min = v;
    if (v > max) max = v;
    if (flags.dateOnly) trackResolution(v, flags);
  }
  return n ? { min, max, n, dateOnly: flags.dateOnly, monthly: flags.dateOnly && flags.monthly } : null;
}

/** Whole days only? First of the month only? Both stay true until one value says otherwise. */
function trackResolution(v, flags) {
  if (v % 86400000 !== 0) flags.dateOnly = false;
  else if (flags.monthly && new Date(v).getUTCDate() !== 1) flags.monthly = false;
}

function cellKey(v) {
  if (typeof v === "string") return v.trim();
  if (isDate(v)) return v.toISOString();
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** Distinct count of a column whose live tracker overflowed: exact when every row is in memory, else the HyperLogLog estimate. */
function distinctOf(acc, collected, j) {
  if (!acc.overflow) return { distinct: acc.map.size, exact: true };
  if (acc.provenUnique) return { distinct: acc.n, exact: true };
  if (!collected.sampleExact) return { distinct: acc.distinct, exact: false };
  const seen = new Set();
  for (const row of collected.sample) {
    const v = row[j];
    if (v === null || v === undefined || (typeof v === "string" && isNullToken(v.trim()))) continue;
    const key = cellKey(v);
    seen.add(key.length > 200 ? key.slice(0, 200) : key);
  }
  return { distinct: seen.size, exact: true };
}

function baseProfile(acc, j, collected, dec) {
  const rows = collected.rows;
  const nonNull = acc.n;
  const d = distinctOf(acc, collected, j);
  return {
    index: j,
    name: acc.name,
    type: dec.type,
    discrete: !!dec.discrete,
    conflicts: dec.conflicts || 0,
    nonNull,
    missing: acc.missing,
    missingShare: rows ? acc.missing / rows : 0,
    distinct: d.distinct,
    distinctCapped: !d.exact,
    uniqueShare: nonNull ? Math.min(1, d.distinct / nonNull) : 0,
    repeats: d.exact ? Math.max(0, nonNull - d.distinct) : null,
    unit: acc.unit,
    zeroLead: acc.zeroLead,
    numericLike: acc.n > 0 && acc.numVotes === acc.n,
    avgLen: acc.votes[5] ? acc.textLen / acc.votes[5] : null,
    maxLen: acc.maxLen,
    stats: null,
    hist: null,
    dates: null,
    top: null,
    values: null,
    labels: null,
    approx: false,
  };
}

function finishNumeric(p, collected, acc, j) {
  p.values = typedNumbers(collected.sample, j, collected.decimalComma);
  const { stats, sorted } = numericProfile(p.values, acc, collected.sampleExact);
  p.stats = stats;
  p.approx = !collected.sampleExact;
  if (stats) p.hist = histogramSorted(sorted, { integer: p.type === "integer" });
  if (stats) p.top = topN(acc.map, 10);
}

function finishDate(p, collected, dec, j) {
  p.values = typedDates(collected.sample, j, dec, collected.decimalComma);
  p.dates = dateProfile(p.values);
  const acc = collected.accs[j];
  p.dateAmbiguous = acc.ambiguous;
  if (!dec.mode && acc.dmax >= acc.dmin && !(dec.order === "dmy" && acc.ambiguous > 0)) p.dates = { ...p.dates, min: acc.dmin, max: acc.dmax, n: acc.votes[SHAPE.DATE] };
  p.dateOrder = dec.order;
  p.dateOrderAssumed = !!dec.assumed;
  p.dateMode = dec.mode || null;
  p.approx = !collected.sampleExact;
}

function finishCategorical(p, collected, acc, j, dec) {
  p.labels = typedLabels(collected.sample, j, p.type, dec.numeric01);
  p.top = topN(acc.map, 10);
  if (p.type === "boolean" && !dec.numeric01) p.top = foldBooleanTop(acc);
}

function foldBooleanTop(acc) {
  const map = new Map();
  for (const [k, c] of acc.map) {
    const label = k.toLowerCase();
    map.set(label, (map.get(label) || 0) + c);
  }
  return topN(map, 10);
}

function detectType(acc) {
  const dec = decideType(acc, acc.name);
  const numeric = dec.type === "integer" || dec.type === "decimal" || (dec.type === "id" && acc.numVotes === acc.n);
  if (numeric) {
    // a column that carries a unit (seconds from hh:mm:ss, a currency, a percent) is a measure, never a date serial
    const mode = acc.unit ? null : numericDateMode(acc.name, acc.min, acc.max, { ordered: acc.ordered, integers: acc.ints === acc.numCount });
    if (mode) return { ...dec, type: "date", mode, conflicts: acc.n - acc.numVotes, ...resolveDateOrder(acc) };
  }
  return dec.type === "date" ? { ...dec, ...resolveDateOrder(acc) } : dec;
}

/** Build the typed profile of one column. */
function finishByType(p, collected, acc, j, dec) {
  if (p.type === "integer" || p.type === "decimal") {
    p.unit = p.unit || unitFromName(p.name);
    finishNumeric(p, collected, acc, j);
  } else if (p.type === "date") finishDate(p, collected, dec, j);
  else if (p.type === "categorical" || p.type === "boolean") finishCategorical(p, collected, acc, j, dec);
  else if (p.type === "id" || p.type === "text" || p.type === "constant") p.top = topN(acc.map, 3);
}

export function profileColumn(collected, j) {
  const acc = collected.accs[j];
  const dec = detectType(acc);
  const p = baseProfile(acc, j, collected, dec);
  finishByType(p, collected, acc, j, dec);
  return p;
}

export function profileColumns(collected) {
  return collected.accs.map((_, j) => profileColumn(collected, j));
}

const MAX_CELL_CHARS = 300;

const cut = (t) => (t.length > MAX_CELL_CHARS ? `${t.slice(0, MAX_CELL_CHARS)}...` : t);

function displayTyped(v, col, dc) {
  if (col.type === "date") {
    const ms = cellMs(v, { mode: col.dateMode, order: col.dateOrder }, dc);
    return Number.isFinite(ms) ? isoDateTime(ms) : cut(String(v));
  }
  const n = cellNumber(v, dc);
  return Number.isFinite(n) ? n : cut(String(v));
}

function displayPlain(v, asText) {
  if (typeof v === "string") return cut(v);
  if (isDate(v)) return v.toISOString();
  if (typeof v === "number") return Number.isFinite(v) ? (asText ? String(v) : v) : null;
  return typeof v === "boolean" ? v : cut(JSON.stringify(v));
}

/** A cell as it appears in the embedded table: typed when it parses, the raw text when it does not. */
export function displayCell(v, col, dc) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" && isNullToken(v.trim())) return null;
  const typed = col.type === "integer" || col.type === "decimal" || col.type === "date" || (col.numericLike && col.type === "boolean");
  return typed ? displayTyped(v, col, dc) : displayPlain(v, col.type !== "boolean");
}
