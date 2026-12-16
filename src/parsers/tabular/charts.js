// Chart-level computations on the typed sample (and the exact per-bucket sums of big tables):
// best measure/dimension/date, time series, grouped aggregates, correlation matrix, strongest-pair scatter.
import { NAME_HINTS, bucketStart, dateGrain, groupAggregate, rankGroups, etaSquared, correlationMatrix, scatterSample, linearTrend, pearson } from "./stats.js";
import { bucketsFromSample, bucketsFromExact, pointsOf, dateResolution, trimPartialEdges, findGaps, findHoles, periodChange, peakVerdict, unevenBuckets, seasonalityOf } from "./series.js";
import { scanPairs, findDerived, isDerivedPair, isSignificant, linkStrength } from "./relations.js";

const isNumeric = (c) => c.type === "integer" || c.type === "decimal";
const MONEY_UNITS = new Set(["EUR", "USD", "GBP", "CHF", "JPY", "AUD", "CAD"]);
const PRIMARY = /(revenue|sales|amount|turnover|total|umsatz|betrag|profit|gewinn)/i;
const MAX_PAIR_COLUMNS = 60;

const isAdditive = (c) => NAME_HINTS.additive.test(c.name) && !NAME_HINTS.stock.test(c.name);

/**
 * How suitable a numeric column is as THE measure of a table. Business meaning comes first (revenue, salary, visitors);
 * ratings, percentages and scores come last; codes (status, year, id) never. Spread only breaks ties.
 */
function meaningScore(c) {
  if (NAME_HINTS.notMeasure.test(c.name)) return -6;
  if (NAME_HINTS.weakMeasure.test(c.name) || c.unit === "%") return -3;
  const business = NAME_HINTS.measure.test(c.name) || MONEY_UNITS.has(c.unit);
  const primary = PRIMARY.test(c.name) ? 1 : 0;
  const stock = NAME_HINTS.stock.test(c.name) ? -2 : 0;
  return (business ? 4 : 0) + primary + stock;
}

export function measureScore(c) {
  const s = c.stats;
  if (!s || s.count < 3 || s.min === s.max) return -Infinity;
  const cv = s.mean ? Math.abs((s.std || 0) / s.mean) : 0;
  const additive = isAdditive(c) ? 0.5 : 0;
  return 1 - c.missingShare + meaningScore(c) + additive - (c.discrete ? 1 : 0) + 0.3 * Math.min(1, cv);
}

/** The `k` best measures, best first. */
export function rankMeasures(columns, k = 4) {
  return columns
    .filter(isNumeric)
    .map((c) => ({ c, score: measureScore(c) }))
    .filter((x) => x.score > -Infinity && x.score > -2)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map((x) => x.c);
}

export function pickMeasure(columns) {
  return rankMeasures(columns, 1)[0] || null;
}

function dimensionScore(c, rows) {
  if (c.type !== "categorical" && c.type !== "boolean") return -Infinity;
  if (c.distinct < 2 || c.distinct > 30 || c.nonNull < rows * 0.5 || c.nonNull / c.distinct < 2) return -Infinity;
  let score = (NAME_HINTS.dimension.test(c.name) ? 2 : 0) + (1 - c.missingShare) - Math.abs(c.distinct - 6) / 30;
  if (c.type === "boolean") score -= 0.5;
  return score;
}

export function pickDimension(columns, rows, exclude = null, alsoExclude = []) {
  let best = null;
  let bestScore = -Infinity;
  for (const c of columns) {
    if (c === exclude || alsoExclude.includes(c.index)) continue;
    const sc = dimensionScore(c, rows);
    if (sc > bestScore) {
      best = c;
      bestScore = sc;
    }
  }
  return best;
}

export function pickDate(columns) {
  let best = null;
  let bestScore = -Infinity;
  for (const c of columns) {
    if (c.type !== "date" || !c.dates || c.dates.max === c.dates.min) continue;
    const sc = c.dates.n + (NAME_HINTS.date.test(c.name) ? c.dates.n * 0.2 : 0);
    if (sc > bestScore) {
      best = c;
      bestScore = sc;
    }
  }
  return best;
}

/** Sum for additive-looking measures (revenue, quantity ...), mean otherwise. */
export function aggregationFor(measure) {
  if (!measure) return "count";
  if (measure.unit === "%") return "mean";
  return isAdditive(measure) ? "sum" : "mean";
}

export function scaleFor(collected) {
  return collected.sampleExact ? 1 : collected.rows / Math.max(1, collected.sample.length);
}

// ---------------- time series ----------------

function exactUsable(collected, dateCol, grain) {
  const e = collected.exact;
  if (!e || !e.buckets || e.dateIdx !== dateCol.index || dateCol.dateMode) return null;
  if (dateCol.dateOrder === "dmy" && dateCol.dateAmbiguous > 0) return null;
  return e.hourly || grain !== "hour" ? e : null;
}

/** Buckets for the chosen grain and where they came from: "exact" (every row), "sample" (all rows are the sample) or "scaled". */
function bucketSource(collected, dateCol, measure, grain) {
  const e = exactUsable(collected, dateCol, grain);
  const mIdx = measure ? (e ? e.measureIdxs.indexOf(measure.index) : -1) : -1;
  if (e && (!measure || mIdx >= 0)) return { buckets: bucketsFromExact(e, measure ? mIdx : -1, grain), origin: "exact" };
  const buckets = bucketsFromSample(dateCol.values, measure ? measure.values : null, grain);
  return { buckets, origin: collected.sampleExact ? "sample" : "scaled" };
}

function monthlyOf(collected, dateCol, measure, range, resolution) {
  const src = bucketSource(collected, dateCol, measure, "month");
  return trimPartialEdges(src.buckets, "month", range, resolution).buckets;
}

function lowest(points) {
  return points.reduce((b, p) => (p.y < b.y ? p : b), points[0]);
}

/** Other buckets lifted by extra rows; not for a scaled sample, whose counts are estimates. */
function unevenOthers(src, buckets, agg, top) {
  return src.origin === "scaled" ? null : unevenBuckets(buckets, agg, top);
}

export function buildTimeSeries(dateCol, measure, collected) {
  const grain = dateGrain(dateCol.values);
  if (!grain || !dateCol.dates) return null;
  const agg = aggregationFor(measure);
  const src = bucketSource(collected, dateCol, measure, grain);
  const resolution = dateResolution(dateCol.values);
  const trimmed = trimPartialEdges(src.buckets, grain, dateCol.dates, resolution);
  if (trimmed.buckets.length < 3) return null;
  const estimated = src.origin === "scaled" && agg !== "mean";
  const points = pointsOf(trimmed.buckets, agg, src.origin === "scaled" ? scaleFor(collected) : 1);
  const verdict = peakVerdict(trimmed.buckets, agg);
  const peakIdx = points.reduce((bi, p, i) => (p.y > points[bi].y ? i : bi), 0);
  return {
    grain,
    agg,
    points,
    measure: measure ? measure.name : null,
    unit: measure ? measure.unit : "",
    estimated,
    origin: src.origin,
    change: periodChange(points),
    season: seasonalityOf(monthlyOf(collected, dateCol, measure, dateCol.dates, resolution), agg === "count" ? "sum" : agg),
    peak: { ...points[peakIdx], stands: verdict.stands && src.origin !== "scaled", oneRow: verdict.oneRow, uneven: verdict.uneven },
    low: lowest(points),
    droppedEdges: trimmed.dropped,
    unevenOthers: unevenOthers(src, trimmed.buckets, agg, verdict.top),
    gaps: findGaps(trimmed.buckets, grain),
    holes: findHoles(trimmed.buckets, grain),
  };
}

export function buildCountSeries(dateCol, collected) {
  const grain = dateGrain(dateCol.values);
  if (!grain || !dateCol.dates) return null;
  const src = bucketSource(collected, dateCol, null, grain);
  const trimmed = trimPartialEdges(src.buckets, grain, dateCol.dates, dateResolution(dateCol.values));
  const points = pointsOf(trimmed.buckets, "count", src.origin === "scaled" ? scaleFor(collected) : 1);
  return points.length >= 2 ? { grain, points } : null;
}

// ---------------- groups ----------------

function exactGroups(collected, dim, measure) {
  const e = collected.exact;
  if (!e) return null;
  const k = e.dimIdxs.indexOf(dim.index);
  const mIdx = measure ? e.measureIdxs.indexOf(measure.index) : -1;
  if (k < 0 || !e.groups[k] || (measure && mIdx < 0)) return null;
  const m = e.measureIdxs.length;
  return [...e.groups[k].entries()].map(([label, cell]) => (mIdx < 0
    ? { label, count: cell[0], sum: cell[0] }
    : { label, count: cell[1 + mIdx], sum: cell[1 + m + mIdx] }));
}

function rankedGroups(dim, measure, collected, agg) {
  const exact = exactGroups(collected, dim, measure);
  if (exact) return { g: rankGroups(exact, { agg, top: 8, scale: 1 }), scaled: false };
  const scaled = !collected.sampleExact;
  const scale = scaled ? scaleFor(collected) : 1;
  return { g: groupAggregate(dim.labels, measure ? measure.values : null, { agg, top: 8, scale }), scaled };
}

export function buildGroups(dim, measure, collected) {
  const agg = aggregationFor(measure);
  const { g, scaled } = rankedGroups(dim, measure, collected, agg);
  if (g.items.length < 2) return null;
  const eta2 = measure && agg === "mean" ? etaSquared(dim.labels, measure.values) : null;
  return { dimension: dim.name, measure: measure ? measure.name : null, unit: measure ? measure.unit : "", agg, estimated: scaled && agg !== "mean", eta2, ...g };
}

// ---------------- correlation ----------------

function corrCandidates(columns) {
  return columns
    .filter((c) => isNumeric(c) && c.stats && c.stats.count >= 3 && c.stats.min !== c.stats.max)
    .map((c) => ({ c, score: measureScore(c) }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c);
}

const nameOf = (c) => c.name;

/** Pair the strongest relation: x is the driver, y the measure (the better measure of the two). */
function orient(a, b, measure) {
  if (measure && b === measure) return [a, b];
  if (measure && a === measure) return [b, a];
  return measureScore(a) >= measureScore(b) ? [b, a] : [a, b];
}

function pairInfo(cands, pair, tested, derived) {
  const a = cands[pair.i];
  const b = cands[pair.j];
  const lin = pearson(a.values, b.values);
  const strength = linkStrength(pair, tested);
  return { ...pair, r: lin.r === null ? pair.r : lin.r, n: lin.n, a, b, tested, significant: isSignificant(pair, tested), strength, strong: strength === "strong", derived: isDerivedPair(derived, a.index, b.index) };
}

function pickPairs(cands, pairs, derived) {
  const usable = pairs.filter((p) => !isDerivedPair(derived, cands[p.i].index, cands[p.j].index));
  const ranked = usable.slice().sort((x, y) => Math.abs(y.rho) - Math.abs(x.rho));
  const best = ranked[0] || null;
  const second = best ? ranked.find((p) => p !== best && p.i !== best.i && p.j !== best.j && p.i !== best.j && p.j !== best.i) : null;
  return { best: best && pairInfo(cands, best, usable.length, derived), second: second && pairInfo(cands, second, usable.length, derived) };
}

const GRID_LEVELS = 12;

function levelsOf(values) {
  const set = new Set();
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) continue;
    set.add(values[i]);
    if (set.size > GRID_LEVELS) return null;
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Two columns that each take only a handful of distinct values (a 1-5 rating against a 0-20% discount) land on a few
 * dozen grid points, so a scatter is a pile of identical dots. Counting the rows per grid point shows the shape instead.
 */
export function discreteGrid(xv, yv) {
  const xs = levelsOf(xv);
  const ys = xs && levelsOf(yv);
  if (!ys || xs.length < 2 || ys.length < 2) return null;
  const xi = new Map(xs.map((v, i) => [v, i]));
  const yi = new Map(ys.map((v, i) => [v, i]));
  const counts = ys.map(() => xs.map(() => 0));
  let total = 0;
  for (let i = 0; i < xv.length; i++) {
    if (!Number.isFinite(xv[i]) || !Number.isFinite(yv[i])) continue;
    counts[yi.get(yv[i])][xi.get(xv[i])]++;
    total++;
  }
  return { xs, ys, counts, total };
}

export function buildCorrelation(columns, measure = null) {
  const all = corrCandidates(columns);
  const cands = all.slice(0, MAX_PAIR_COLUMNS);
  if (cands.length < 2) return null;
  const heat = cands.slice(0, 12);
  const matrix = correlationMatrix(heat.map((c) => ({ name: c.name, values: c.values })), 12);
  const derived = findDerived(cands);
  const { best, second } = pickPairs(cands, scanPairs(cands), derived);
  let scatter = null;
  if (best) {
    const [x, y] = orient(best.a, best.b, measure);
    const sample = scatterSample(x.values, y.values, 1500);
    scatter = { x: x.name, y: y.name, ...sample, trend: linearTrend(x.values, y.values), xSpread: x.stats.std, r: best.r, n: best.n, grid: discreteGrid(x.values, y.values) };
  }
  return { matrix, best, second, derived, scatter, used: heat.length, candidates: cands.length, numeric: all.length, names: cands.map(nameOf) };
}

// ---------------- events by class (logs) ----------------

const EVENT_NAME = /(level|severity|status|result|outcome|state|class|type|kind)/i;

/** A small categorical column that classifies events (level, status, severity): rows per time bucket can be split by it. */
export function pickEventDimension(columns, rows, exclude = null) {
  const ok = columns.filter((c) => c !== exclude && c.type === "categorical" && c.distinct >= 2 && c.distinct <= 6 && c.nonNull >= rows * 0.5 && EVENT_NAME.test(c.name));
  return ok.sort((a, b) => a.distinct - b.distinct)[0] || null;
}

function countsPerBucket(dateCol, dim, grain) {
  const perLabel = new Map();
  for (let i = 0; i < dateCol.values.length; i++) {
    const ms = dateCol.values[i];
    const label = dim.labels[i];
    if (!Number.isFinite(ms) || label === null || label === undefined) continue;
    const key = bucketStart(ms, grain);
    const m = perLabel.get(label) || new Map();
    m.set(key, (m.get(key) || 0) + 1);
    perLabel.set(label, m);
  }
  return perLabel;
}

/** Rows per time bucket for the 4 most frequent classes, over the same buckets as the main series. */
export function buildEventSeries(dateCol, dim, collected, mainSeries) {
  const grain = mainSeries ? mainSeries.grain : dateGrain(dateCol.values);
  if (!grain || !mainSeries) return null;
  const xs = mainSeries.points.map((p) => p.x);
  const [lo, hi] = [xs[0], xs[xs.length - 1]];
  const scale = scaleFor(collected);
  const series = [...countsPerBucket(dateCol, dim, grain).entries()]
    .sort((a, b) => [...b[1].values()].reduce((s, v) => s + v, 0) - [...a[1].values()].reduce((s, v) => s + v, 0))
    .slice(0, 4)
    .map(([label, m]) => ({ name: String(label), points: xs.map((x) => ({ x, y: (m.get(x) || 0) * scale })) }));
  if (series.length < 2 || xs.length < 3) return null;
  return { grain, dimension: dim.name, series, estimated: scale !== 1, range: [lo, hi] };
}
