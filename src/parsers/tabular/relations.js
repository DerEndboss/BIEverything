// Relationships between numeric columns: Pearson and Spearman over all pairs, significance with a multiple-
// comparison correction, and detection of columns that are simply arithmetic of two others (revenue = units x price).
import { pearson, sig } from "./stats.js";
import { dec } from "./format.js";

const PAIR_ROWS = 30000;
const DERIVED_ROWS = 2000;
const TOLERANCE = 0.01;

/** Average ranks (ties share their mean rank); NaN stays NaN. */
export function rankTransform(values) {
  const idx = [];
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) idx.push(i);
  idx.sort((a, b) => values[a] - values[b]);
  const out = new Float64Array(values.length).fill(NaN);
  for (let s = 0; s < idx.length; ) {
    let e = s;
    while (e + 1 < idx.length && values[idx[e + 1]] === values[idx[s]]) e++;
    const rank = (s + e) / 2 + 1;
    for (let k = s; k <= e; k++) out[idx[k]] = rank;
    s = e + 1;
  }
  return out;
}

function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const poly = -z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))));
  const r = t * Math.exp(poly);
  return x >= 0 ? r : 2 - r;
}

/** Two-sided p-value of a correlation r from n pairs (Fisher z, normal approximation; honest enough for n >= 10). */
export function correlationP(r, n) {
  if (r === null || !(n > 3)) return 1;
  const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, r))) * Math.sqrt(n - 3);
  return Math.min(1, erfc(Math.abs(z) / Math.SQRT2));
}

function subsample(columns, rows) {
  const n = columns[0].values.length;
  if (n <= rows) return columns.map((c) => c.values);
  const step = n / rows;
  const idx = Int32Array.from({ length: rows }, (_, k) => Math.floor(k * step));
  return columns.map((c) => Float64Array.from(idx, (i) => c.values[i]));
}

/** All pairs of the given columns: {i, j, r, rho, n, p} with p taken from the rank correlation. */
export function scanPairs(columns) {
  if (columns.length < 2) return [];
  const data = subsample(columns, PAIR_ROWS);
  const ranks = data.map(rankTransform);
  const pairs = [];
  for (let i = 0; i < columns.length; i++) {
    for (let j = i + 1; j < columns.length; j++) {
      const lin = pearson(data[i], data[j]);
      if (lin.r === null || lin.n < 10) continue;
      const rank = pearson(ranks[i], ranks[j]);
      const rho = rank.r === null ? 0 : rank.r;
      pairs.push({ i, j, r: lin.r, rho, n: lin.n, p: correlationP(rho, lin.n) });
    }
  }
  return pairs;
}

function completeRows(cols, limit) {
  const n = cols[0].values.length;
  const rows = [];
  for (let i = 0; i < n && rows.length < limit; i++) if (cols.every((c) => Number.isFinite(c.values[i]))) rows.push(i);
  return rows;
}

function median(list) {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : Infinity;
}

function relativeError(c, rows, fn) {
  const errs = [];
  for (const i of rows) {
    const target = c.values[i];
    if (target === 0) continue;
    errs.push(Math.abs(target - fn(i)) / Math.abs(target));
  }
  if (errs.length < 20) return { err: Infinity, share: 0 };
  return { err: median(errs), share: errs.filter((e) => e < TOLERANCE).length / errs.length };
}

function varies(c) {
  return c.stats && c.stats.min !== c.stats.max;
}

/** A sum only counts as arithmetic when both terms are a real part of the total (not 0.6 added to 150). */
function bothMatter(c, a, b) {
  return Math.abs(a.stats.median) > 0.05 * Math.abs(c.stats.median) && Math.abs(b.stats.median) > 0.05 * Math.abs(c.stats.median);
}

function tryProduct(c, a, b, rows) {
  const { err, share } = relativeError(c, rows, (i) => a.values[i] * b.values[i]);
  return err < TOLERANCE ? { result: c.name, factors: [a.name, b.name], op: "x", share, indexes: [c.index, a.index, b.index] } : null;
}

function trySum(c, a, b, rows) {
  if (a.stats.min < 0 || b.stats.min < 0 || !bothMatter(c, a, b)) return null;
  const { err, share } = relativeError(c, rows, (i) => a.values[i] + b.values[i]);
  return err < TOLERANCE ? { result: c.name, factors: [a.name, b.name], op: "+", share, indexes: [c.index, a.index, b.index] } : null;
}

function tryDerived(c, a, b) {
  const rows = completeRows([c, a, b], DERIVED_ROWS);
  return tryProduct(c, a, b, rows) || trySum(c, a, b, rows);
}

// A third factor that is a fraction or a percentage: revenue = qty x price x (1 - discount).
const MODIFIERS = [
  { op: "x (1 -", unit: 1, fn: (d) => 1 - d },
  { op: "x (1 +", unit: 1, fn: (d) => 1 + d },
  { op: "x", unit: 1, fn: (d) => d },
  { op: "x (1 -", unit: 100, fn: (d) => 1 - d / 100 },
  { op: "x (1 +", unit: 100, fn: (d) => 1 + d / 100 },
];

function isFractionLike(d, unit) {
  const s = d.stats;
  return s && s.min >= 0 && s.max <= unit && s.max > 0 && (unit === 1 || s.max > 1);
}

function tryTriple(c, a, b, d) {
  const rows = completeRows([c, a, b, d], DERIVED_ROWS);
  for (const m of MODIFIERS) {
    if (!isFractionLike(d, m.unit)) continue;
    const { err, share } = relativeError(c, rows, (i) => a.values[i] * b.values[i] * m.fn(d.values[i]));
    if (err < TOLERANCE) return { result: c.name, factors: [a.name, b.name, d.name], op: m.op, scale: m.unit, share, indexes: [c.index, a.index, b.index, d.index] };
  }
  return null;
}

function derivedOf(cols, c) {
  const others = cols.filter((x) => x !== c);
  for (let x = 0; x < others.length; x++) {
    for (let y = x + 1; y < others.length; y++) {
      const hit = tryDerived(c, others[x], others[y]);
      if (hit) return hit;
    }
  }
  return tripleOf(others, c);
}

function tripleOf(others, c) {
  for (let x = 0; x < others.length; x++) {
    for (let y = x + 1; y < others.length; y++) {
      for (const d of others) {
        if (d === others[x] || d === others[y]) continue;
        const hit = tryTriple(c, others[x], others[y], d);
        if (hit) return hit;
      }
    }
  }
  return null;
}

/** Columns that are an exact product or sum of two other columns (or a product with a (1 - fraction) factor): arithmetic, not findings. */
export function findDerived(columns) {
  const cols = columns.slice(0, 12).filter(varies);
  const found = [];
  for (const c of cols) {
    const hit = derivedOf(cols, c);
    if (hit) found.push(hit);
  }
  return found;
}

/** Is the pair (by column index) one of an arithmetic result and one of its factors? */
export function isDerivedPair(derived, a, b) {
  return derived.some((d) => (d.indexes[0] === a && d.indexes.includes(b)) || (d.indexes[0] === b && d.indexes.includes(a)));
}

/** The p-value test alone: survives a Bonferroni correction over all tested pairs and has >= 30 rows. Says nothing about strength. */
export function isSignificant(pair, tested) {
  return pair.n >= 30 && pair.p < 0.05 / Math.max(1, tested);
}

export const STRONG_RHO = 0.3;
const NEGLIGIBLE_RHO = 0.1;

/** How a pair reads: "strong" (significant and |rho| >= 0.3), "weak" (significant, 0.1 to 0.3), "negligible" (significant but < 0.1) or "chance". */
export function linkStrength(pair, tested) {
  if (!isSignificant(pair, tested)) return "chance";
  const rho = Math.abs(pair.rho);
  if (rho >= STRONG_RHO) return "strong";
  return rho >= NEGLIGIBLE_RHO ? "weak" : "negligible";
}

/** r with two decimals and never "-0.00". */
export function fmtR(r) {
  return dec(Math.abs(r) < 0.005 ? "0.00" : r.toFixed(2));
}

/** Slope of y on x in a unit a reader can hold: "each extra 10 units goes with about +350 revenue". */
export function readableSlope(slope, xSpread) {
  if (!(xSpread > 0) || !Number.isFinite(slope)) return null;
  const raw = xSpread / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.7) || mag * 10;
  return { step, change: sig(slope * step, 3) };
}
