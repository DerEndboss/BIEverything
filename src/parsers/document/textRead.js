// Chunked, encoding-aware reading of a Blob (or in-memory bytes) into a text accumulator.

import { tr, msg } from "../../i18n/core.js";
import { MB, readBytes, throwIfAborted, progress } from "./util.js";

const CHUNK = 4 * MB;
export const MAX_SCAN_BYTES = 128 * MB;

const BOMS = [
  { sig: [0xef, 0xbb, 0xbf], label: "utf-8", name: msg("UTF-8 (BOM)") },
  { sig: [0xff, 0xfe], label: "utf-16le", name: "UTF-16 LE" },
  { sig: [0xfe, 0xff], label: "utf-16be", name: "UTF-16 BE" },
];

const DETECT_BYTES = 256 * 1024;

/** True when `bytes` are well-formed UTF-8 (an incomplete multi-byte character at the very end is tolerated). */
export function isValidUtf8(bytes) {
  let end = bytes.length;
  let back = 0;
  while (back < 3 && end > 0 && (bytes[end - 1] & 0xc0) === 0x80) { end--; back++; }
  if (end > 0 && bytes[end - 1] >= 0xc0 && back < 3) end--; // a lead byte whose continuation bytes were cut off
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end));
    return true;
  } catch {
    return false;
  }
}

/**
 * Picks the text encoding: a BOM wins; otherwise UTF-8 when the start is valid UTF-8, else Windows-1252
 * (the common legacy single-byte encoding; a guess, labelled as such). Binary-looking data stays UTF-8.
 */
export function detectEncoding(head) {
  for (const b of BOMS) {
    if (b.sig.every((v, i) => head[i] === v)) return { label: b.label, bom: b.sig.length, name: b.name };
  }
  if (head.length > 0 && textQuality(head) < 0.01 && !isValidUtf8(head)) {
    return { label: "windows-1252", bom: 0, name: msg("Windows-1252 (assumed: not valid UTF-8)") };
  }
  return { label: "utf-8", bom: 0, name: "UTF-8" };
}

/** Share of NUL bytes and replacement characters: a cheap "is this really text" check. */
export function textQuality(bytes) {
  let nul = 0;
  const n = Math.min(bytes.length, 65536);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) nul++;
  return n ? nul / n : 0;
}

function byteGetter(source) {
  if (source instanceof Uint8Array) return async (a, b) => source.subarray(a, b);
  return (a, b) => readBytes(source, a, b);
}

function invalidShare(str) {
  const sample = str.slice(0, 65536);
  return (sample.match(/\uFFFD/g) || []).length / Math.max(1, sample.length);
}

function readPlan(source, opts) {
  const total = source.size ?? source.length;
  return {
    total, limit: Math.min(total, opts.maxBytes ?? MAX_SCAN_BYTES), collect: total <= (opts.collectMax ?? 0),
    base: opts.base ?? 0, span: opts.span ?? 1, message: opts.message ?? tr("Reading text"),
  };
}

async function readLoop(get, plan, enc, acc, ctx, out) {
  const decoder = new TextDecoder(enc.label, { fatal: false });
  const parts = [];
  let off = enc.bom;
  while (off < plan.limit) {
    throwIfAborted(ctx);
    const bytes = await get(off, Math.min(off + CHUNK, plan.limit));
    if (bytes.length === 0) break;
    const str = decoder.decode(bytes, { stream: true });
    if (out.head.length < 8192) out.head += str.slice(0, 8192 - out.head.length);
    if (off === enc.bom) out.replacement = invalidShare(str);
    acc.feed(str, bytes.length);
    if (plan.collect) parts.push(str);
    off += bytes.length;
    progress(ctx, plan.base + (off / Math.max(1, plan.total)) * plan.span, plan.message, { bytes: off });
  }
  const tail = decoder.decode();
  if (tail) { acc.feed(tail, 0); parts.push(tail); }
  return { off, text: plan.collect ? parts.join("") : null };
}

/**
 * Feeds `source` (Blob or Uint8Array) into `acc`. Optionally collects the whole text when it is small
 * enough (`collectMax` bytes) for structured parsing. Always returns the first ~8k characters as `head`.
 */
export async function readIntoAccumulator(source, acc, ctx = {}, opts = {}) {
  const plan = readPlan(source, opts);
  const get = byteGetter(source);
  const first = await get(0, Math.min(plan.limit, DETECT_BYTES));
  const enc = detectEncoding(first);
  const out = { head: "", encoding: enc.name, replacement: 0, nulShare: textQuality(first) };
  const { off, text } = await readLoop(get, plan, enc, acc, ctx, out);
  return { ...out, text, scanned: off, truncated: off < plan.total };
}
