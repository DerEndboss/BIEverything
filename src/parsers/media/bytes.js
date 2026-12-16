// Pure byte statistics: histogram, entropy, blocks, strings, hex dump, Hilbert byte map. No DOM.
import { tr, msg } from "../../i18n/core.js";
import { fin, listJoin } from "./util.js";
import { encodeIndexedPng } from "./png.js";

export function histogramOf(bytes, hist = new Float64Array(256)) {
  const n = bytes.length;
  for (let i = 0; i < n; i += 1) hist[bytes[i]] += 1;
  return hist;
}

/** Shannon entropy in bits per byte (0 for empty input, never NaN). */
export function entropyOfHistogram(hist, total) {
  if (!total) return 0;
  let h = 0;
  for (let i = 0; i < 256; i += 1) {
    const c = hist[i];
    if (c > 0) h -= (c / total) * Math.log2(c / total);
  }
  return fin(Math.max(0, h));
}

export function entropyOf(bytes) {
  return entropyOfHistogram(histogramOf(bytes), bytes.length);
}

/** Chi-square statistic of the byte distribution against a uniform one (255 degrees of freedom). */
export function chiSquareOfHistogram(hist, total) {
  if (!total) return 0;
  const expected = total / 256;
  let chi = 0;
  for (let i = 0; i < 256; i += 1) chi += ((hist[i] - expected) ** 2) / expected;
  return fin(chi);
}

export function distinctValues(hist) {
  let n = 0;
  for (let i = 0; i < 256; i += 1) if (hist[i] > 0) n += 1;
  return n;
}

/** Counts by class: nul, control (incl. whitespace), text (0x20-0x7e), high (0x7f-0xfe), ff. */
export function classCounts(hist) {
  const c = { nul: hist[0], control: 0, text: 0, high: 0, ff: hist[255] };
  for (let i = 1; i < 32; i += 1) c.control += hist[i];
  for (let i = 32; i < 127; i += 1) c.text += hist[i];
  for (let i = 127; i < 255; i += 1) c.high += hist[i];
  return c;
}

const expectedCache = new Map();

/**
 * Expected measured entropy (bits per byte) of `n` uniformly random bytes. A short block of random data never reaches 8 bits:
 * 390 random bytes average about 7.45. Exact (binomial) up to 4096 bytes, the large-sample approximation above.
 */
export function expectedRandomEntropy(n) {
  if (n <= 1) return 0;
  if (n > 4096) return 8 - 255 / (2 * n * Math.LN2);
  if (expectedCache.has(n)) return expectedCache.get(n);
  const lnFact = [0];
  for (let i = 1; i <= n; i += 1) lnFact.push(lnFact[i - 1] + Math.log(i));
  const p = 1 / 256;
  let cLogC = 0;
  for (let c = 2; c <= n; c += 1) {
    const pmf = Math.exp(lnFact[n] - lnFact[c] - lnFact[n - c] + c * Math.log(p) + (n - c) * Math.log(1 - p));
    cLogC += pmf * c * Math.log2(c);
  }
  const value = Math.log2(n) - (256 / n) * cLogC;
  expectedCache.set(n, value);
  return value;
}

/** Entropy above which a block of `length` bytes counts as compressed or random: 7.4, lowered for short blocks that cannot reach it. */
export function denseThreshold(length) {
  return Math.min(7.4, expectedRandomEntropy(length) - 0.3);
}

/** True for a block whose entropy is as high as random or compressed data of that length. */
export function isDenseBlock(block) {
  return block.entropy > denseThreshold(block.end - block.start);
}

/** Entropy per block over the data. Returns [{start, end, entropy, zero, text}] with `blocks` entries (fewer for tiny inputs). */
export function blockProfile(bytes, blocks = 128) {
  const n = bytes.length;
  if (n === 0) return [];
  const count = Math.max(1, Math.min(blocks, Math.floor(n / 16) || 1));
  const out = [];
  const hist = new Float64Array(256);
  for (let b = 0; b < count; b += 1) {
    const start = Math.floor((b * n) / count);
    const end = Math.floor(((b + 1) * n) / count);
    hist.fill(0);
    for (let i = start; i < end; i += 1) hist[bytes[i]] += 1;
    const len = end - start;
    let text = 0;
    for (let v = 32; v < 127; v += 1) text += hist[v];
    text += hist[9] + hist[10] + hist[13];
    out.push({ start, end, entropy: entropyOfHistogram(hist, len), zero: len ? hist[0] / len : 0, text: len ? text / len : 0 });
  }
  return out;
}

function asciiText(bytes, start, end) {
  let text = "";
  for (let i = start; i < end; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}

const WORD_RUN = /[A-Za-z]{4,}/g;
const VOWEL = /[aeiouy]/i;
const WORDY_CHAR = /[A-Za-z0-9 ._\-/:=,@]/;
const WORDY_SHARE = 0.85;
const MAX_CAMEL_FLIPS = 1; // "getValue" has one lower-to-upper step, "oSMeE" (random bytes) has three

/** A run of letters that can be a word or an identifier: it has a vowel and at most one lower-to-upper case step. */
function isWordLike(run) {
  if (!VOWEL.test(run)) return false;
  const flips = run.match(/[a-z](?=[A-Z])/g);
  return (flips ? flips.length : 0) <= MAX_CAMEL_FLIPS;
}

/**
 * True for a printable run that reads like text rather than like compressed bytes that happen to be printable:
 * a run of 4+ letters with a vowel in it, and almost nothing but letters, digits and the usual path/word punctuation.
 * "/lib64/ld-linux-x86-64.so.2" passes, "s'2frY'I'8L" does not.
 */
export function isPlausibleString(text) {
  const runs = text.match(WORD_RUN);
  if (!runs || !runs.some(isWordLike)) return false;
  let wordy = 0;
  for (const ch of text) if (WORDY_CHAR.test(ch)) wordy += 1;
  return wordy / text.length >= WORDY_SHARE;
}

/**
 * Longest printable ASCII runs. Returns {strings:[{text,length,offset,count}], total, unique}.
 * `plausible` keeps only runs that read like text (see isPlausibleString); the counts then cover those runs only.
 */
const STRING_DEFAULTS = { minLength: 6, top: 25, maxUnique: 60000, plausible: false };

export function extractStrings(bytes, options = {}) {
  const { minLength, top, maxUnique, plausible } = { ...STRING_DEFAULTS, ...options };
  const found = new Map();
  let total = 0;
  for (const [start, end] of printableRuns(bytes, minLength)) {
    const text = asciiText(bytes, start, end);
    if (plausible && !isPlausibleString(text)) continue;
    total += 1;
    const prev = found.get(text);
    if (prev) prev.count += 1;
    else if (found.size < maxUnique) found.set(text, { text, length: text.length, offset: start, count: 1 });
  }
  const strings = [...found.values()].sort((a, b) => b.length - a.length || a.offset - b.offset).slice(0, top);
  return { strings, total, unique: found.size, minLength, plausible };
}

const isPrintable = (b) => (b >= 32 && b < 127) || b === 9;

/** [start, end) of every run of printable ASCII (tab included) that is at least `minLength` bytes long. */
function* printableRuns(bytes, minLength) {
  let start = -1;
  for (let i = 0; i <= bytes.length; i += 1) {
    const printable = i < bytes.length && isPrintable(bytes[i]);
    if (printable && start < 0) start = i;
    if (!printable && start >= 0) {
      if (i - start >= minLength) yield [start, i];
      start = -1;
    }
  }
}

/** Classic hex dump rows: [{offset:"0000", hex:"89 50 ..", ascii:".PNG"}] */
export function hexDumpRows(bytes, rows = 4, width = 16) {
  const out = [];
  for (let r = 0; r < rows && r * width < bytes.length; r += 1) {
    const slice = bytes.subarray(r * width, (r + 1) * width);
    const hex = Array.from(slice, (b) => b.toString(16).padStart(2, "0"));
    const ascii = Array.from(slice, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : "."));
    out.push({ offset: (r * width).toString(16).padStart(4, "0"), hex: hex.join(" "), ascii: ascii.join("") });
  }
  return out;
}

// -------------------------------------------------------------- Hilbert byte map

function hilbertXY(n, d) {
  let x = 0;
  let y = 0;
  let t = d;
  for (let s = 1; s < n; s *= 2) {
    const rx = 1 & (t >> 1);
    const ry = 1 & (t ^ rx);
    if (ry === 0) {
      if (rx === 1) { x = s - 1 - x; y = s - 1 - y; }
      [x, y] = [y, x];
    }
    x += s * rx;
    y += s * ry;
    t >>= 2;
  }
  return [x, y];
}

/**
 * ONE table for the five byte classes. The Hilbert map, its legend, its caption and the "Byte classes" donut all read it,
 * so a class has the same colour and the same name everywhere. `color` is the brightest map level of the class and also
 * the donut colour; the hues are chosen to read on the dark card and on the light paper alike.
 */
export const BYTE_CLASSES = [
  { key: "nul", label: msg("Zero bytes"), short: msg("zeros"), centre: msg("zero bytes"), color: "#4a5a82", word: msg("slate") },
  { key: "control", label: msg("Control and whitespace"), short: msg("control and whitespace"), centre: msg("control"), color: "#2ea89b", word: msg("teal") },
  { key: "text", label: msg("Printable ASCII"), short: msg("printable text"), centre: msg("printable"), color: "#4c8dff", word: msg("blue") },
  { key: "high", label: msg("High bytes 0x7F-0xFE"), short: msg("high bytes"), centre: msg("high bytes"), color: "#e8a33d", word: msg("amber") },
  { key: "ff", label: msg("0xFF bytes"), short: "0xFF", centre: msg("0xFF bytes"), color: "#c5ccdc", word: msg("light grey") },
];
const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const CLASS_BASE = BYTE_CLASSES.map((c) => hexToRgb(c.color));
export const BYTE_MAP_LEGEND = BYTE_CLASSES.map((c) => ({ label: c.label, color: c.color }));

/** The map caption, generated from the class table so it can never disagree with the colours. */
export function byteMapKey() {
  const key = listJoin(BYTE_CLASSES.map((c) => `${tr(c.word)} = ${tr(c.short)}`));
  return tr("{key}; the brighter the shade, the more varied the bytes.", { key });
}

const LEVELS = 8;
export function byteMapPalette() {
  const pal = [[0, 0, 0]];
  for (const base of CLASS_BASE) {
    for (let l = 0; l < LEVELS; l += 1) {
      const f = 0.3 + (0.7 * l) / (LEVELS - 1);
      pal.push(base.map((c) => Math.round(c * f)));
    }
  }
  return pal;
}

function classOfByte(b) {
  if (b === 0) return 0;
  if (b < 32) return 1;
  if (b < 127) return 2;
  return b === 255 ? 4 : 3;
}

function cellIndex(bytes, start, len) {
  const samples = Math.min(len, 16);
  const step = len / samples;
  const counts = [0, 0, 0, 0, 0];
  const seen = new Set();
  for (let s = 0; s < samples; s += 1) {
    const v = bytes[Math.min(bytes.length - 1, start + Math.floor(s * step))];
    counts[classOfByte(v)] += 1;
    seen.add(v);
  }
  let cls = 0;
  for (let c = 1; c < 5; c += 1) if (counts[c] > counts[cls]) cls = c;
  const only = samples === 1 ? bytes[start] / 255 : (seen.size - 1) / (samples - 1);
  return 1 + cls * LEVELS + Math.min(LEVELS - 1, Math.floor(only * LEVELS));
}

/**
 * Hilbert-curve byte map as a PNG. The curve keeps neighbouring bytes next to each other, so
 * headers, text, compressed blocks and padding show up as distinct regions. Never needs a canvas.
 * @returns {{png:Uint8Array, side:number, bytesPerCell:number}}
 */
export function byteMapPng(bytes, { maxSide = 256, pixels = 512 } = {}) {
  const n = bytes.length;
  let side = 8;
  while (side < maxSide && side * side < n) side *= 2;
  const cells = side * side;
  const indices = new Uint8Array(cells);
  const perCell = n / cells;
  const used = Math.min(cells, n);
  for (let d = 0; d < used; d += 1) {
    const start = Math.floor(d * perCell);
    const len = Math.max(1, Math.floor((d + 1) * perCell) - start);
    const [x, y] = hilbertXY(side, d);
    indices[y * side + x] = n ? cellIndex(bytes, start, len) : 0;
  }
  const scale = Math.max(1, Math.floor(pixels / side));
  return { png: encodeIndexedPng(side, side, indices, byteMapPalette(), { transparentZero: true, scale }), side, bytesPerCell: perCell };
}
