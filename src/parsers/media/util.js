// Small pure helpers shared by the media-binary modules. Import-safe in a Worker and on the main thread.
import { tr, num, fixed, locale } from "../../i18n/core.js";

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Finite number or the fallback (keeps NaN/Infinity out of profiles). */
export function fin(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

export function round(v, digits = 2) {
  const f = 10 ** digits;
  return Math.round(fin(v) * f) / f || 0; // "|| 0" turns -0 into 0
}

export function fmtInt(n) {
  return num(Math.round(fin(n)));
}

/** A rounded number inside a sentence: like `${round(v, digits)}`, with the decimal sign of the current language. */
export function dec(v, digits = 2) {
  return num(round(v, digits), { maximumFractionDigits: digits, useGrouping: false });
}

/** "a, b, c" with the list separator of the current language. */
export function listJoin(items) {
  return items.join(tr(", "));
}

/** Two complete sentences in a row (some languages put no space between them). */
export function sentences(first, second) {
  return tr("{first} {second}", { first, second });
}

/** English puts "A"/"An" in front of a measured value; the other languages take the value as it is. */
export function withArticle(text) {
  return locale() === "en-US" ? `${articleCap(text)} ${text}` : text;
}

/** Lower-cases a label for the middle of an English sentence. Other languages keep it as written (German nouns). */
export function lowerEn(text) {
  return locale() === "en-US" ? text.toLowerCase() : text;
}

// Same labels and the same 1024 base as the rest of the app (the file box, the document reports): "139 KB" everywhere.
const UNITS = ["B", "KB", "MB", "GB", "TB"];
/** 1536 -> "1.5 KB" */
export function humanBytes(n) {
  let v = Math.max(0, fin(n));
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) { v /= 1024; i += 1; }
  const digits = i === 0 || v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${fixed(v, digits)} ${UNITS[i]}`;
}

export function fmtDuration(seconds) {
  const s = Math.max(0, fin(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s - h * 3600 - m * 60;
  const secText = fixed(sec, s < 60 ? 2 : 0).padStart(s < 60 ? 5 : 2, "0");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${secText}`;
  return `${m}:${secText}`;
}

/** "5.00 s" under a minute, otherwise 1:05 style. For sentences (KPI tiles use fmtDuration). */
export function fmtSeconds(seconds) {
  const s = Math.max(0, fin(seconds));
  if (s >= 60) return fmtDuration(s);
  return tr("{n} s", { n: fixed(s, s < 10 ? 2 : 1) });
}

/** Megapixels: one decimal from 10, two from 0.1, three below that, "<0.001" for icons. */
export function fmtMegapixels(mp) {
  if (mp >= 10) return round(mp, 1);
  if (mp >= 0.1) return round(mp, 2);
  return mp >= 0.001 ? round(mp, 3) : `<${dec(0.001, 3)}`;
}

/** "a" or "an" in front of a word or number by its first sound ("an 800 x 600", "a 1,500 x 1,000", "a HEIC", "an SVG"). */
export function article(word) {
  const w = String(word).trim();
  const digits = /^\d[\d,]*/.exec(w);
  if (digits) {
    const n = digits[0].replace(/,/g, "");
    return n[0] === "8" || (/^1[18]/.test(n) && n.length % 3 === 2) ? "an" : "a";
  }
  if (/^[A-Z0-9]{2,}\b/.test(w)) return /^(HEI|FLAC)/.test(w) || !/^[AEFHILMNORSX]/.test(w) ? "a" : "an";
  return /^[aeiou]/i.test(w) ? "an" : "a";
}

/** `article()` for the start of a sentence: "A" or "An". */
export function articleCap(word) {
  const a = article(word);
  return a[0].toUpperCase() + a.slice(1);
}

/** Integer percentages of `values` that add up to exactly 100 (largest remainder). Zeros stay zero. */
export function percentSplit(values) {
  const total = values.reduce((a, b) => a + fin(b), 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((v) => (fin(v) / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length; k += 1, left -= 1) out[order[k][1]] += 1;
  return out;
}

/** Same idea with one decimal: values that add up to exactly 100 (shares of a whole). */
export function percentSplit1(values) {
  const total = values.reduce((a, b) => a + fin(b), 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((v) => (fin(v) / total) * 1000);
  const out = raw.map(Math.floor);
  let left = 1000 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length; k += 1, left -= 1) out[order[k][1]] += 1;
  return out.map((v) => v / 10);
}

/** Breaks "scheme://" so exported text never contains a literal URL (nothing is fetched, but scanners grep for it). */
export function defang(text) {
  return String(text).replace(/\b([a-z][a-z0-9+.-]{1,12}):\/\//gi, "$1:\u200b//").replace(/\bwww\./gi, "www\u200b.");
}

export function toHex(bytes, sep = "") {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += (i && sep ? sep : "") + bytes[i].toString(16).padStart(2, "0");
  return out;
}

export function asciiAt(bytes, start, len) {
  let out = "";
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

/** True when the bytes at `offset` equal the signature array. */
export function matchAt(bytes, offset, sig) {
  if (offset + sig.length > bytes.length) return false;
  for (let i = 0; i < sig.length; i += 1) if (bytes[offset + i] !== sig[i]) return false;
  return true;
}

export function u16(b, o, le = true) {
  if (o + 2 > b.length) return 0;
  return le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1];
}

export function u32(b, o, le = true) {
  if (o + 4 > b.length) return 0;
  const v = le
    ? b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)
    : (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  return v >>> 0;
}

export function u64(b, o, le = true) {
  const lo = u32(b, le ? o : o + 4, le);
  const hi = u32(b, le ? o + 4 : o, le);
  return hi * 4294967296 + lo;
}

/** Normalise any input to a Uint8Array view (no copy when possible). */
export function toU8(input) {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return null;
}

/** Read a byte range of a Blob/File with fallbacks (jsdom Blobs lack arrayBuffer in some versions). */
export async function readSlice(blob, start = 0, end = blob.size) {
  const part = blob.slice(start, end);
  if (typeof part.arrayBuffer === "function") return new Uint8Array(await part.arrayBuffer());
  if (typeof Response === "function") return new Uint8Array(await new Response(part).arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(part);
  });
}

/** A byte source over in-memory bytes or a Blob: { size, read(start, end) -> Promise<Uint8Array> }. */
export function makeSource(input) {
  const u8 = toU8(input);
  if (u8) return { size: u8.length, read: async (s = 0, e = u8.length) => u8.subarray(s, Math.min(e, u8.length)), bytes: u8 };
  if (input && typeof input.slice === "function" && Number.isFinite(input.size)) {
    return { size: input.size, read: (s = 0, e = input.size) => readSlice(input, s, Math.min(e, input.size)), blob: input };
  }
  return { size: 0, read: async () => new Uint8Array(0) };
}

export function base64FromBytes(bytes) {
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return btoa(bin);
}

export function dataUrlFromBytes(bytes, mime) {
  return `data:${mime};base64,${base64FromBytes(bytes)}`;
}

/** Split a file name into stem and extension(s). ".gitignore" is a stem without extension. */
export function nameParts(name = "") {
  const base = String(name).split(/[\\/]/).pop() || "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return { base, stem: base, ext: "", extChain: "" };
  const ext = base.slice(dot + 1).toLowerCase();
  const stem = base.slice(0, dot);
  const inner = stem.lastIndexOf(".");
  const innerExt = inner > 0 ? stem.slice(inner + 1).toLowerCase() : "";
  const chain = innerExt && /^[a-z0-9]{1,5}$/.test(innerExt) && ["tar", "min", "d", "backup"].includes(innerExt) ? `${innerExt}.${ext}` : ext;
  return { base, stem, ext, extChain: chain };
}

export function plural(n, word, pluralWord = `${word}s`) {
  return `${fmtInt(n)} ${n === 1 ? word : pluralWord}`;
}

export function throwIfAborted(signal) {
  if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
}

const firstText = (...values) => values.find((v) => typeof v === "string" && v) || "";

/** File-like or plain info -> {name,size,mime,ext,lastModified}. Accepts a File in either position. */
export function fileInfoOf(file, info) {
  const f = file || {};
  const i = info || {};
  const name = firstText(f.name, i.name) || tr("untitled");
  return {
    name,
    size: Number.isFinite(f.size) ? f.size : fin(i.size),
    mime: firstText(f.type, f.mime, i.type, i.mime) || "application/octet-stream",
    ext: i.ext || nameParts(name).ext,
    lastModified: f.lastModified || i.lastModified,
  };
}

/** Share of the total as a percentage text: "48%", or "6.4%" below 10% so small shares do not read as zero. */
export function shareText(part, total) {
  const share = total > 0 ? (part / total) * 100 : 0;
  return `${share < 10 && share > 0 ? dec(share, 1) : Math.round(share)}%`;
}

/**
 * The finding of a donut as its centre text: the largest part with its share ("48%", "midtones").
 * Contract addition: `centerValue` is the big centre text and `centerCaption` the words under it; a renderer without support
 * keeps drawing the total with `centerLabel`, which therefore always stays a true caption for the total (`unit`, e.g. "of pixels").
 * `name(item)` gives the short lower-case caption of a part (defaults to its label).
 */
export function donutCentre(data, unit, name = (d) => lowerEn(d.label)) {
  const parts = data.filter((d) => d.value > 0);
  const total = parts.reduce((n, d) => n + d.value, 0);
  if (!parts.length) return { centerLabel: unit };
  const lead = parts.reduce((a, b) => (b.value > a.value ? b : a));
  return { centerLabel: unit, centerValue: shareText(lead.value, total), centerCaption: name(lead) };
}

/** Deflate saving as text without rounding up to a claim: ">99.9%" instead of "100%" for a 2 GB run of zeros. */
export function savedText(saved) {
  const pct = clamp(saved, 0, 1) * 100;
  if (pct > 99.95) return `>${dec(99.9, 1)}%`;
  return `${dec(pct, pct >= 99 ? 1 : 0)}%`;
}

/** The same saving as a KPI value: a number, or ">99.9" when it is above that. */
export function savedValue(saved) {
  const pct = clamp(saved, 0, 1) * 100;
  return pct > 99.95 ? `>${dec(99.9, 1)}` : round(pct, 1);
}

/** The first of `ids` that exists among `sections`: the signature chart a report shows above the fold (`heroSection`). Undefined when none does. */
export function heroId(sections, ids) {
  const present = new Set(sections.filter(Boolean).map((s) => s.id));
  return ids.find((id) => present.has(id));
}
