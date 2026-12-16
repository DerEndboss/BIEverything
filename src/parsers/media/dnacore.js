// Measures the raw bytes of ANY file: hash, entropy, histogram, blocks, compressibility, strings, byte map.
// Everything here is real measurement; large inputs are sampled and said so (the hash is always over the whole file).
import { deflateSync } from "fflate";
import { detectKind } from "../../core/detect.js";
import { tr, msg } from "../../i18n/core.js";
import {
  histogramOf, entropyOfHistogram, chiSquareOfHistogram, distinctValues, classCounts, blockProfile,
  extractStrings, hexDumpRows, byteMapPng, isDenseBlock,
} from "./bytes.js";
import { createSha256, sha256Hex, SHA256_EMPTY } from "./sha256.js";
import { makeSource, throwIfAborted, fin } from "./util.js";

export const FULL_LIMIT = 64 * 1024 * 1024; // up to here every byte is measured
export const HASH_LIMIT = 2 * 1024 * 1024 * 1024; // beyond this the SHA-256 is skipped (and said so)
const SAMPLE_CHUNK = 64 * 1024;
const SAMPLE_CHUNKS = 256; // 16 MB sample for big files
const HEAD_BYTES = 65536;
const COMPRESS_SAMPLE = 1024 * 1024;
const HASH_STEP = 8 * 1024 * 1024;

const cache = new WeakMap();

function concat(parts, total) {
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

/** Evenly spread chunks (always including the very start and very end) -> one sample buffer. */
async function readSample(source, signal) {
  const size = source.size;
  const parts = [];
  let total = 0;
  for (let i = 0; i < SAMPLE_CHUNKS; i += 1) {
    throwIfAborted(signal);
    const start = i === SAMPLE_CHUNKS - 1 ? size - SAMPLE_CHUNK : Math.floor((i * (size - SAMPLE_CHUNK)) / (SAMPLE_CHUNKS - 1));
    const part = await source.read(start, start + SAMPLE_CHUNK);
    parts.push(part);
    total += part.length;
  }
  return concat(parts, total);
}

async function hashBlob(blob, onProgress, signal) {
  const source = makeSource(blob);
  const hasher = createSha256();
  for (let pos = 0; pos < source.size; pos += HASH_STEP) {
    throwIfAborted(signal);
    hasher.update(await source.read(pos, Math.min(source.size, pos + HASH_STEP)));
    if (onProgress) onProgress(Math.min(1, (pos + HASH_STEP) / source.size));
  }
  return hasher.hex();
}

/** The SHA-256 always covers the whole file. Possible when we have all bytes in memory or can stream the Blob. */
async function computeHash(plan, onProgress, signal) {
  const { size, source, data, blob } = plan;
  if (size === 0) return { sha256: SHA256_EMPTY, hashNote: null };
  if (!plan.sampled) return { sha256: await sha256Hex(source.bytes || data), hashNote: null };
  if (size > HASH_LIMIT) return { sha256: null, hashNote: msg("SHA-256 skipped: the file is larger than 2 GB.") };
  if (source.bytes && source.bytes.length === size) return { sha256: await sha256Hex(source.bytes), hashNote: null };
  if (blob && blob.size === size) return { sha256: await hashBlob(blob, onProgress, signal), hashNote: null };
  return { sha256: null, hashNote: msg("SHA-256 not computed: only a sample of the file was available.") };
}

/** Deflate a spread-out sample: a cheap, honest compressibility estimate. */
export function compressibility(data) {
  if (data.length === 0) return { sampleSize: 0, compressedSize: 0, ratio: 1, saved: 0 };
  let sample = data;
  if (data.length > COMPRESS_SAMPLE) {
    const parts = [];
    const piece = COMPRESS_SAMPLE / 16;
    for (let i = 0; i < 16; i += 1) {
      const start = Math.floor((i * (data.length - piece)) / 15);
      parts.push(data.subarray(start, start + piece));
    }
    sample = concat(parts, COMPRESS_SAMPLE);
  }
  const compressedSize = deflateSync(sample, { level: 6 }).length;
  const ratio = compressedSize / sample.length;
  return { sampleSize: sample.length, compressedSize, ratio: fin(ratio, 1), saved: Math.max(0, fin(1 - ratio)) };
}

/** Plain reading of the entropy (bits per byte) and the chi-square statistic. `label` and `text` are msg() keys: results are cached per file, so callers run tr() on them. */
export function describeEntropy(entropy, chi, size) {
  if (size === 0) return { tier: "empty", label: msg("Nothing"), text: msg("No bytes, no entropy. There is nothing to be uncertain about.") };
  if (entropy < 0.5) return { tier: "constant", label: msg("Almost constant"), text: msg("Near zero entropy: the file is almost entirely one repeated value, typically padding or a blank container.") };
  if (entropy < 3.5) return { tier: "sparse", label: msg("Highly repetitive"), text: msg("Low entropy: strongly repetitive or sparse data, like a table of small numbers, padding or a simple bitmap.") };
  if (entropy < 5.6) return { tier: "text", label: msg("Text-like"), text: msg("Medium entropy: typical of human-readable text, markup or structured records.") };
  if (entropy < 6.9) return { tier: "mixed", label: msg("Mixed binary"), text: msg("Medium-high entropy: typical of executable code, mixed binary formats and lightly compressed data.") };
  if (entropy < 7.9) return { tier: "dense", label: msg("Dense"), text: msg("High entropy: probably compressed data (such as a media codec or archive stream) with some structure left.") };
  const uniform = chi > 190 && chi < 330;
  return {
    tier: "random",
    label: msg("Looks random"),
    text: uniform
      ? msg("Very high entropy and an almost perfectly even byte distribution: probably compressed or encrypted, or plain random noise.")
      : msg("Very high entropy: probably compressed or encrypted data."),
  };
}

/** Classify blocks to describe the structure: empty, text-like, structured binary, compressed/random. */
export function blockComposition(blocks) {
  const tally = { empty: 0, text: 0, structured: 0, dense: 0 };
  for (const b of blocks) {
    if (b.zero > 0.95) tally.empty += 1;
    else if (b.text > 0.85 && b.entropy < 6) tally.text += 1;
    else if (isDenseBlock(b)) tally.dense += 1;
    else tally.structured += 1;
  }
  return tally;
}

export async function readHead(source, n = HEAD_BYTES) {
  return source.read(0, Math.min(n, source.size));
}

/** Decide what bytes to measure: all of them, a sample we draw, or a sample the caller already drew. */
async function planRead(source, opts) {
  const external = opts.sampled === true && Number.isFinite(opts.size) && opts.size >= source.size;
  const size = external ? opts.size : source.size;
  const sampled = external || size > FULL_LIMIT;
  let data;
  if (size === 0) data = new Uint8Array(0);
  else if (external) data = await source.read(0, source.size);
  else data = sampled ? await readSample(source, opts.signal) : await source.read(0, size);
  return { size, sampled, data, source, blob: opts.blob || null };
}

const TEXT_LIKE_SHARE = 0.9;
const RANDOM_ENTROPY = 7.5;
const RANDOM_MIN_STRING = 8;

/**
 * Text-like data keeps every printable run. In anything else the runs are filtered for plausibility, and in random-looking data
 * (compressed or encrypted) a run must be longer, because short printable stretches occur there by chance alone.
 */
export function stringOptions(hist, entropy, total) {
  const classes = classCounts(hist);
  const textShare = total ? (classes.text + classes.control) / total : 0;
  if (textShare >= TEXT_LIKE_SHARE) return {};
  return entropy > RANDOM_ENTROPY ? { plausible: true, minLength: RANDOM_MIN_STRING } : { plausible: true };
}

async function measure(source, info, opts) {
  const { onProgress, signal } = opts;
  const plan = await planRead(source, opts);
  const { size, sampled, data } = plan;
  if (onProgress) onProgress(0.2, tr("Reading bytes"), { bytes: size });
  throwIfAborted(signal);
  const hist = histogramOf(data);
  const total = data.length;
  const blocks = blockProfile(data, 128);
  const { sha256, hashNote } = await computeHash(plan, (f) => onProgress && onProgress(0.2 + f * 0.5, tr("Hashing"), { bytes: Math.round(f * size) }), signal);
  const head = data.subarray(0, Math.min(HEAD_BYTES, data.length));
  const detected = opts.detected || detectKind({ name: info.name, size, type: info.mime }, head);
  const entropy = entropyOfHistogram(hist, total);
  const chi = chiSquareOfHistogram(hist, total);
  const scale = size / Math.max(1, total);
  return {
    size, sampled, sampleBytes: total, sha256, hashNote, detected,
    entropy, chi, distinct: distinctValues(hist), hist: Array.from(hist), classes: classCounts(hist),
    blocks: blocks.map((b) => ({ ...b, start: Math.floor(b.start * scale), end: Math.floor(b.end * scale) })),
    compress: compressibility(data), strings: extractStrings(data, stringOptions(hist, entropy, total)), head: Array.from(data.subarray(0, 64)),
    hexRows: hexDumpRows(data, 4), map: total ? byteMapPng(data) : null,
    meaning: describeEntropy(entropy, chi, size),
    composition: blockComposition(blocks),
  };
}

function isBlob(x) {
  return Boolean(x) && typeof x === "object" && typeof x.slice === "function" && Number.isFinite(x.size) && !ArrayBuffer.isView(x);
}

function cacheKey(input, blob) {
  if (blob) return blob;
  return input && typeof input === "object" ? input : null;
}

/**
 * Measure a file once; later calls for the same File/bytes object reuse the result.
 * @param input  Uint8Array | ArrayBuffer | Blob
 * @param info   {name, mime}
 * @param opts   {onProgress, signal, detected, sampled, size, blob}  sampled+size: `input` is a sample of a larger file
 */
export function computeDna(input, info = {}, opts = {}) {
  const blob = opts.blob || (isBlob(input) ? input : null);
  const key = cacheKey(input, blob);
  if (key && cache.has(key)) return cache.get(key);
  const source = makeSource(input);
  const work = measure(source, { name: info.name || "", mime: info.mime || "", size: source.size }, { ...opts, blob });
  if (key) {
    cache.set(key, work);
    work.catch(() => cache.delete(key));
  }
  return work;
}
