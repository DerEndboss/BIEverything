// Streaming accumulators: one pass over the rows, exact counters, capped distinct maps,
// a deterministic reservoir sample of rows and a hash set for duplicate rows.
import { tr } from "../../i18n/core.js";
import { SHAPE, classify, reg } from "./values.js";

const KEY_LIMIT = 200;

/** Deterministic PRNG so the same file always yields the same sample (and the same report). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How many rows we keep in memory for chart-level work, depending on the width of the table. */
export function sampleCapFor(ncols) {
  return Math.min(250000, Math.max(5000, Math.floor(4000000 / Math.max(1, ncols))));
}

export function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** HyperLogLog (4096 registers, about 1.6% error): a distinct-count estimate for columns past the exact tracking cap. */
export class Hll {
  constructor() {
    this.m = 4096;
    this.regs = new Uint8Array(this.m);
  }

  add(str) {
    this.addHash(hash32(str));
  }

  addHash(h) {
    const idx = h >>> 20;
    const w = (h << 12) >>> 0;
    const rank = w === 0 ? 21 : Math.clz32(w) + 1;
    if (rank > this.regs[idx]) this.regs[idx] = rank;
  }

  estimate() {
    let sum = 0;
    let zeros = 0;
    for (let i = 0; i < this.m; i++) {
      sum += 2 ** -this.regs[i];
      if (this.regs[i] === 0) zeros++;
    }
    const raw = (0.7213 / (1 + 1.079 / this.m)) * this.m * this.m / sum;
    return raw <= 2.5 * this.m && zeros > 0 ? Math.round(this.m * Math.log(this.m / zeros)) : Math.round(raw);
  }
}

/**
 * Exact counts of distinct text values, a Map<string, number> in spirit. Chrome hashes every fresh string again on each
 * Map lookup (about 0.4 microseconds a cell, the biggest single cost of a big CSV), so the lookup goes through our own
 * 32-bit hash into a number-keyed Map; equal hashes are told apart by comparing the strings. Insertion order is kept.
 */
export class KeyCounter {
  constructor() {
    this.byHash = new Map();
    this.list = [];
  }

  get size() {
    return this.list.length;
  }

  /** The entry of `key` ({key, count, next}) or undefined. */
  find(key, h) {
    for (let e = this.byHash.get(h); e !== undefined; e = e.next) if (e.key === key) return e;
    return undefined;
  }

  add(key, h) {
    const entry = { key, count: 1, next: this.byHash.get(h) };
    this.byHash.set(h, entry);
    this.list.push(entry);
  }

  get(key) {
    const e = this.find(key, hash32(key));
    return e ? e.count : undefined;
  }

  *keys() {
    for (const e of this.list) yield e.key;
  }

  *entries() {
    for (const e of this.list) yield [e.key, e.count];
  }

  [Symbol.iterator]() {
    return this.entries();
  }
}

export class ColumnAcc {
  constructor(name, { decimalComma = false, maxDistinct = 20000 } = {}) {
    this.name = name;
    this.dc = decimalComma;
    this.maxDistinct = maxDistinct;
    this.votes = [0, 0, 0, 0, 0, 0];
    this.n = 0;
    this.missing = 0;
    this.map = new KeyCounter();
    this.overflow = false;
    this.overflowAtN = 0;
    this.hll = null;
    this.units = null;
    this.forcedUnit = "";
    this.zeroLead = 0;
    this.prevNum = -Infinity;
    this.increasing = true;
    this.ordered = true;
    this.lastNum = NaN;
    this.lastKey = "";
    this.lastShape = SHAPE.NULL;
    this.dmin = Infinity;
    this.dmax = -Infinity;
    this.dateLike = 0;
    this.numCount = 0;
    this.mean = 0;
    this.m2 = 0;
    this.min = Infinity;
    this.max = -Infinity;
    this.sum = 0;
    this.onlyZeroOne = true;
    this.prevInt = null;
    this.seq = 0;
    this.ints = 0;
    this.dmyEv = 0;
    this.mdyEv = 0;
    this.ambiguous = 0;
    this.textLen = 0;
    this.maxLen = 0;
    this.withSpace = 0;
  }

  trackDistinct() {
    const raw = reg.text;
    const key = raw.length > KEY_LIMIT ? raw.slice(0, KEY_LIMIT) : raw;
    this.lastKey = key;
    const h = hash32(key);
    const hit = this.map.find(key, h);
    if (hit !== undefined) hit.count++;
    else if (this.map.size < this.maxDistinct) this.map.add(key, h);
    else this.trackOverflow(h);
  }

  /** Past the cap: new keys feed a HyperLogLog (seeded with every key tracked so far) instead of the exact map. */
  trackOverflow(h) {
    if (!this.overflow) {
      this.overflow = true;
      this.overflowAtN = this.n;
      this.hll = new Hll();
      for (const k of this.map.keys()) this.hll.add(k);
    }
    this.hll.addHash(h);
  }

  addUnit() {
    if (!this.units) this.units = new Map();
    this.units.set(reg.unit, (this.units.get(reg.unit) || 0) + 1);
  }

  addNumber(x, isInt) {
    this.numCount++;
    this.lastNum = x;
    if (x <= this.prevNum) {
      this.increasing = false;
      if (x < this.prevNum) this.ordered = false;
    }
    this.prevNum = x;
    const d = x - this.mean;
    this.mean += d / this.numCount;
    this.m2 += d * (x - this.mean);
    this.sum += x;
    if (x < this.min) this.min = x;
    if (x > this.max) this.max = x;
    if (!isInt) return;
    if (x !== 0 && x !== 1) this.onlyZeroOne = false;
    this.ints++;
    if (this.prevInt !== null && x === this.prevInt + 1) this.seq++;
    this.prevInt = x;
  }

  addDate() {
    const ms = reg.num;
    this.lastNum = ms;
    if (ms < this.dmin) this.dmin = ms;
    if (ms > this.dmax) this.dmax = ms;
    if (reg.dmy) this.dmyEv++;
    if (reg.mdy) this.mdyEv++;
    if (reg.ambiguous) this.ambiguous++;
  }

  addText() {
    if (reg.zeroLead) this.zeroLead++;
    const len = reg.text.length;
    this.textLen += len;
    if (len > this.maxLen) this.maxLen = len;
    if (reg.text.indexOf(" ") > 0) this.withSpace++;
  }

  add(v) {
    const shape = classify(v, this.dc);
    this.lastShape = shape;
    if (shape === SHAPE.NULL) {
      this.missing++;
      return;
    }
    this.n++;
    this.votes[shape]++;
    this.trackDistinct();
    if (shape <= SHAPE.DEC) {
      this.addNumber(reg.num, shape === SHAPE.INT);
      if (reg.unit) this.addUnit();
    } else if (shape === SHAPE.DATE) this.addDate();
    else if (shape === SHAPE.TEXT) this.addText();
    else this.onlyZeroOne = false;
  }

  /** Exact below the tracking cap, a HyperLogLog estimate above it (a strictly increasing column is provably all distinct). */
  get distinct() {
    if (!this.overflow) return this.map.size;
    if (this.provenUnique) return this.n;
    return Math.min(this.n, Math.max(this.map.size, this.hll.estimate()));
  }

  get provenUnique() {
    return this.increasing && this.numCount === this.n && this.n > 1;
  }

  /** The dominant currency/percent/duration unit of a numeric column ("" when mixed or absent). */
  get unit() {
    if (this.forcedUnit) return this.forcedUnit;
    if (!this.units || this.numCount === 0) return "";
    let best = "";
    let count = 0;
    for (const [u, c] of this.units) if (c > count) [best, count] = [u, c];
    return count / this.numCount >= 0.6 ? best : "";
  }

  get numVotes() {
    return this.votes[SHAPE.INT] + this.votes[SHAPE.DEC];
  }

  get std() {
    return this.numCount > 1 ? Math.sqrt(this.m2 / (this.numCount - 1)) : 0;
  }
}

function isBlank(c) {
  return c === null || c === undefined || (typeof c === "string" && c.trim() === "");
}

export function isEmptyRow(row) {
  for (let i = 0; i < row.length; i++) if (!isBlank(row[i])) return false;
  return true;
}

function cellText(c) {
  if (typeof c === "string") return c;
  if (c === null || c === undefined) return "";
  return Object.prototype.toString.call(c) === "[object Date]" ? String(c.getTime()) : String(c);
}

/** 53-bit row hash (two FNV-style 32-bit lanes) for duplicate detection. */
export function hashRow(row, width) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let j = 0; j < width; j++) {
    const s = cellText(row[j]);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619);
      h2 = Math.imul(h2 + c, 0x85ebca6b) ^ (h2 >>> 13);
    }
    h1 = Math.imul(h1 ^ 31, 16777619);
    h2 = Math.imul(h2 + 31, 0x85ebca6b) ^ (h2 >>> 13);
  }
  return (h1 >>> 0) * 2097152 + (h2 >>> 11);
}

/**
 * Create a streaming collector. `names` is a live array: readers may push new column names
 * (JSON keys discovered late) before pushing the row that uses them.
 */
export function createCollector({ names, decimalComma = false, headRows = 2000, dupCap = 2000000, maxRowsKept, countRagged = false, exactFactory = null, forcedUnits = {} } = {}) {
  const cap = maxRowsKept || sampleCapFor(names.length);
  const maxDistinct = Math.max(1000, Math.min(20000, Math.floor(2000000 / Math.max(1, names.length))));
  const opts = { decimalComma, maxDistinct };
  const accs = [];
  const head = [];
  const sample = [];
  const seen = new Set();
  const rng = mulberry32(20260101);
  const baseWidth = names.length;
  const st = { rows: 0, emptyRows: 0, ragged: 0, dupes: 0, dupCapped: false };
  let tracker = null;
  let exactTried = false;

  function grow(width) {
    while (accs.length < width) {
      const k = accs.length;
      if (names[k] === undefined) names[k] = tr("Column {n}", { n: k + 1 });
      const acc = new ColumnAcc(names[k], opts);
      if (forcedUnits[k]) acc.forcedUnit = forcedUnits[k];
      acc.missing = st.rows;
      accs.push(acc);
    }
  }

  function trackDup(row, width) {
    const h = hashRow(row, width);
    if (seen.has(h)) st.dupes++;
    else if (seen.size < dupCap) seen.add(h);
    else st.dupCapped = true;
  }

  function keep(row) {
    if (head.length < headRows) head.push(row);
    if (sample.length < cap) sample.push(row);
    else {
      const j = Math.floor(rng() * st.rows);
      if (j < cap) sample[j] = row;
    }
  }

  function trimTrailingBlanks(row) {
    if (row.length <= baseWidth) return;
    for (let i = baseWidth; i < row.length; i++) if (!isBlank(row[i])) return;
    row.length = baseWidth;
  }

  /** The table just outgrew the row sample: from here on, totals per time bucket and group are summed over every row. */
  function startExact() {
    tracker = exactFactory(accs, st.rows);
    if (tracker) for (const r of sample) tracker.ingestRaw(r, decimalComma);
  }

  function maybeStartExact() {
    if (!exactFactory || exactTried || st.rows !== cap) return;
    exactTried = true;
    startExact();
  }

  function push(row) {
    maybeStartExact();
    if (isEmptyRow(row)) {
      st.emptyRows++;
      return;
    }
    if (countRagged) {
      trimTrailingBlanks(row);
      if (row.length !== baseWidth) st.ragged++;
    }
    const width = Math.max(row.length, names.length);
    if (accs.length < width) grow(width);
    st.rows++;
    for (let j = 0; j < accs.length; j++) accs[j].add(row[j]);
    if (tracker) tracker.ingestLive(accs);
    trackDup(row, accs.length);
    keep(row);
  }

  function finish() {
    grow(names.length);
    for (let k = 0; k < accs.length; k++) if (names[k] === undefined) names[k] = tr("Column {n}", { n: k + 1 });
    return { ...st, names, accs, head, sample, cap, sampleExact: st.rows <= cap, decimalComma, exact: tracker ? tracker.result() : null };
  }

  return { push, finish, get rows() { return st.rows; } };
}
