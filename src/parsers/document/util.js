// Small shared helpers for the document parsers. Pure functions, no DOM access.

import { tr, num, fixed, getLang } from "../../i18n/core.js";

export const MB = 1024 * 1024;

export function fmtInt(n) {
  return Number.isFinite(n) ? num(Math.round(n)) : "0";
}

/** Display form of x.toFixed(d): rounded like toFixed, written with the decimal mark of the current language. */
export function dec(x, d) {
  return fixed(Number(x.toFixed(d)), d);
}

export function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${dec(v, v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${units[i]}`;
}

export function fmtDuration(minutes) {
  if (!(minutes > 0)) return tr("0 min");
  if (minutes < 1) return tr("{n} s", { n: Math.max(1, Math.round(minutes * 60)) });
  if (minutes < 90) return tr("{n} min", { n: Math.round(minutes) });
  return tr("{n} h", { n: dec(minutes / 60, 1) });
}

export function fmtPct(x, digits = 0) {
  return Number.isFinite(x) ? `${dec(x * 100, digits)}%` : "0%";
}

export function plural(n, one, many = `${one}s`) {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

// Letters whose spoken name starts with a vowel sound: "an HTML", "an SQL", "an XML", "an FLAC".
const VOWEL_LETTERS = new Set("AEFHILMNORSX");
const A_EXCEPTIONS = /^(one|once|uni|use|usu|uti|eu|ubi|ura|uro|rar$)/i;
const AN_EXCEPTIONS = /^(hour|honest|honou?r|heir)/i;

const WORD_ACRONYMS = /^(ZIP|TAR|JAR|WAR|RAR|GZIP|LOG|APK|CAB|ISO|DEB|RPM|PDF|CSV|JSON|PNG|JPEG|GIF|WAV|MP3|MP4)$/;

function acronymArticle(word) {
  return VOWEL_LETTERS.has(word[0]) ? "an" : "a";
}

function isLetterAcronym(word) {
  return /^[A-Z0-9]{2,5}$/.test(word) && !/^[0-9]/.test(word) && !WORD_ACRONYMS.test(word);
}

/** "a" or "an" for the first word of `phrase` ("an English text", "a ZIP archive", "an EPUB e-book"). */
export function article(phrase) {
  const word = String(phrase || "").trim().split(/\s+/)[0] || "";
  if (word === "") return "a";
  if (/^[0-9]/.test(word)) return /^(?:8[\d,]*|1[18](?=[,\-\s]|$))/.test(word) ? "an" : "a";
  if (isLetterAcronym(word)) return acronymArticle(word);
  if (AN_EXCEPTIONS.test(word)) return "an";
  return !A_EXCEPTIONS.test(word) && /^[aeiou]/i.test(word) ? "an" : "a";
}

/** "A"/"An" + phrase, sentence-initial capital. */
export function withArticle(phrase, capital = true) {
  const a = article(phrase);
  return `${capital ? a[0].toUpperCase() + a.slice(1) : a} ${phrase}`;
}

/** A container or format label for a sentence: with its article in English, the bare translated name otherwise. */
export function namedLabel(label, capital = true) {
  return getLang() === "en" ? withArticle(label, capital) : tr(label);
}

/**
 * How much smaller (or larger) `packed` is than `total`: "3.28× smaller", "16% larger".
 * Returns "" when a ratio makes no sense (an empty side).
 */
export function sizeChange(total, packed) {
  if (!(total > 0) || !(packed > 0)) return "";
  const r = total / packed;
  if (r >= 1.005) return tr("{ratio}\u00d7 smaller", { ratio: dec(r, r >= 10 ? 0 : 2) });
  if (r > 0.995) return tr("the same size");
  return tr("{pct} larger", { pct: fmtPctSigned(packed / total - 1) });
}

function fmtPctSigned(x) {
  const v = Math.abs(x) * 100;
  return `${dec(v, v >= 10 ? 0 : 1)}%`;
}

export function safeDiv(a, b) {
  return b > 0 && Number.isFinite(a / b) ? a / b : 0;
}

export function extOf(name) {
  const m = /\.([A-Za-z0-9_+-]{1,12})$/.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}

/** Like extOf, but a leading-dot name without a second dot (".hidden", ".bashrc") has no extension. */
export function fileExt(name) {
  const base = baseName(name);
  return base.lastIndexOf(".") <= 0 ? "" : extOf(base);
}

export function baseName(name) {
  return String(name || "").split(/[\\/]/).pop();
}

export function truncate(s, n) {
  const str = String(s);
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
}

/** Replaces NaN/Infinity/undefined deep inside a profile so JSON never silently nulls a value. Throws when globalThis.__DOC_STRICT__ is set (tests). */
export function sanitize(value) {
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    if (globalThis.__DOC_STRICT__) throw new Error("non-finite number in profile");
    return 0; // last-resort guard; tests run strict so real bugs surface there
  }
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = sanitize(v);
    return out;
  }
  return value;
}

export function throwIfAborted(ctx) {
  if (ctx && ctx.signal && ctx.signal.aborted) {
    const err = new Error(tr("Analysis cancelled"));
    err.name = "AbortError";
    throw err;
  }
}

export function progress(ctx, fraction, message, counters) {
  if (ctx && typeof ctx.onProgress === "function") {
    ctx.onProgress(Math.min(1, Math.max(0, fraction)), message, counters);
  }
}

/** Reads a Blob range as bytes. Works in workers, main thread and jsdom. */
export async function readBytes(blob, start = 0, end = blob.size) {
  const part = blob.slice(start, end);
  if (typeof part.arrayBuffer === "function") return new Uint8Array(await part.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(part);
  });
}

/** Percentile from an integer histogram (index = value). */
export function histPercentile(hist, total, p) {
  if (total <= 0) return 0;
  const target = total * p;
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return hist.length - 1;
}

const NICE = [1, 2, 5];
export function niceWidth(range, maxBins) {
  const raw = Math.max(1, range / maxBins);
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of NICE) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}

/** Equal-width histogram bins from an integer histogram array (index = value). */
export function binIntHistogram(hist, maxValue, maxBins = 24) {
  const width = niceWidth(maxValue + 1, maxBins);
  const bins = [];
  for (let x0 = 0; x0 <= maxValue; x0 += width) {
    let count = 0;
    for (let v = x0; v < x0 + width && v < hist.length; v++) count += hist[v];
    bins.push({ x0, x1: x0 + width, count });
  }
  return bins;
}

export function kpi(label, value, extra = {}) {
  return { label, value: typeof value === "number" ? sanitize(value) : value, ...extra };
}

export function keyvalue(pairs) {
  return pairs.filter((p) => p.v !== undefined && p.v !== null && p.v !== "").map((p) => ({ k: p.k, v: String(p.v) }));
}

/** Runs fn, returns `fallback` when it throws. Keeps try/catch blocks out of complex functions. */
export function attempt(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}

export async function attemptAsync(fn, fallback) {
  try { return await fn(); } catch { return fallback; }
}
