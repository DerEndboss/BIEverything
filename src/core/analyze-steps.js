// Building blocks for the analyze orchestrator. Import-safe in a Web Worker and on the main thread.
// Parsers are loaded lazily (dynamic import) so the landing page never pays for pdf.js and friends.
import { KINDS } from "./profile.js";
import { fixed, getLang, num, tr } from "../i18n/core.js";

/** Files above this are not read whole: File DNA works from evenly spread slices instead. */
export const FULL_READ_LIMIT = 500 * 1024 * 1024;
export const SAMPLE_SLICES = 16;
export const SAMPLE_SLICE_SIZE = 2 * 1024 * 1024;
export const HEAD_BYTES = 64 * 1024;
const READ_CHUNK = 8 * 1024 * 1024;

/** kind -> which parser handles it and whether it may run in a Web Worker. */
const ROUTES = {
  tabular: { name: "tabular", worker: true, load: () => import("../parsers/tabular.js"), fn: "analyzeTabular" },
  text: { name: "document", worker: true, load: () => import("../parsers/document.js"), fn: "analyzeDocument" },
  archive: { name: "document", worker: true, load: () => import("../parsers/document.js"), fn: "analyzeDocument" },
  pdf: { name: "document", worker: false, load: () => import("../parsers/document.js"), fn: "analyzeDocument" },
  image: { name: "media", worker: false, load: () => import("../parsers/media.js"), fn: "analyzeMedia" },
  audio: { name: "media", worker: false, load: () => import("../parsers/media.js"), fn: "analyzeMedia" },
  video: { name: "media", worker: false, load: () => import("../parsers/media.js"), fn: "analyzeMedia" },
  binary: { name: "media", worker: true, load: () => import("../parsers/media.js"), fn: "analyzeMedia" },
  empty: { name: "media", worker: true, load: () => import("../parsers/media.js"), fn: "analyzeMedia" },
};

export function routeFor(kind) {
  return ROUTES[kind] || ROUTES.binary;
}

export function abortError() {
  const e = new Error("Analysis cancelled");
  e.name = "AbortError";
  return e;
}

export function isAbort(err) {
  return Boolean(err) && err.name === "AbortError";
}

export function throwIfAborted(signal) {
  if (signal && signal.aborted) throw abortError();
}

/** Error the UI maps to a designed message (code: 'unreadable'). */
export class AnalysisError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AnalysisError";
    this.code = code;
  }
}

export async function runParse(kind, file, ctx, info) {
  const route = routeFor(kind);
  const mod = await route.load();
  return mod[route.fn](file, ctx, info);
}

// ---------- formatting (in the language of the report; English keeps the exact toFixed rounding) ----------

function decimals(v, places) {
  return getLang() === "en" ? v.toFixed(places) : fixed(v, places);
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${decimals(v, v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${units[i]}`;
}

export function formatInt(n) {
  return Number.isFinite(n) ? num(Math.round(n)) : String(n);
}

// ---------- reading ----------

export async function readHead(file) {
  try {
    return new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  } catch (cause) {
    throw new AnalysisError("unreadable", tr("The browser could not read \"{name}\": {reason}", { name: file.name, reason: shortMessage(cause) }));
  }
}

/** Evenly spaced slice offsets for a file that is too large to read whole. */
export function sliceOffsets(size, count = SAMPLE_SLICES, sliceSize = SAMPLE_SLICE_SIZE) {
  if (size <= count * sliceSize) return [0];
  const last = size - sliceSize;
  return Array.from({ length: count }, (_, i) => Math.round((last * i) / (count - 1)));
}

async function readWhole(file, ctx) {
  const out = new Uint8Array(file.size);
  let done = 0;
  while (done < file.size) {
    throwIfAborted(ctx.signal);
    const end = Math.min(file.size, done + READ_CHUNK);
    out.set(new Uint8Array(await file.slice(done, end).arrayBuffer()), done);
    done = end;
    ctx.onProgress?.(done / file.size, tr("Reading every byte"), { bytesRead: done });
  }
  return { bytes: out, meta: { sampled: false, size: file.size, sampleBytes: file.size, slices: 1 } };
}

async function readSampled(file, ctx) {
  const offsets = sliceOffsets(file.size);
  const parts = [];
  let total = 0;
  for (let i = 0; i < offsets.length; i += 1) {
    throwIfAborted(ctx.signal);
    const part = new Uint8Array(await file.slice(offsets[i], offsets[i] + SAMPLE_SLICE_SIZE).arrayBuffer());
    parts.push(part);
    total += part.length;
    ctx.onProgress?.((i + 1) / offsets.length, tr("Sampling slices"), { bytesRead: total });
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return { bytes, meta: { sampled: true, size: file.size, sampleBytes: total, slices: offsets.length } };
}

/** Bytes handed to fileDna(). Whole file up to FULL_READ_LIMIT, otherwise spread slices (meta.sampled = true). */
export async function readForDna(file, ctx) {
  try {
    return file.size > FULL_READ_LIMIT ? await readSampled(file, ctx) : await readWhole(file, ctx);
  } catch (cause) {
    if (isAbort(cause)) throw cause;
    throw new AnalysisError("unreadable", tr("The browser could not read \"{name}\": {reason}", { name: file.name, reason: shortMessage(cause) }));
  }
}

export async function runDna(file, ctx) {
  const { bytes, meta } = await readForDna(file, ctx);
  const mod = await import("../parsers/dna.js");
  const sections = await mod.fileDna(bytes, file, meta);
  return { sections: Array.isArray(sections) ? sections : [], meta };
}

// ---------- honest fallbacks ----------

export function shortMessage(err) {
  const raw = err && err.message ? String(err.message) : String(err || "");
  const line = raw.split("\n")[0].trim();
  if (!line) return tr("an unknown problem");
  return line.length > 180 ? `${line.slice(0, 177)}...` : line;
}

export function describeDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return tr("unknown");
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

/** DNA tab content that is always true even when the DNA parser is missing or failed. */
export function basicDnaSections(file, info, why) {
  const pairs = [
    { k: tr("Name"), v: file.name },
    { k: tr("Size"), v: tr("{n} bytes ({size})", { n: formatInt(file.size), size: formatBytes(file.size) }) },
    { k: tr("Type reported by the browser"), v: file.type || tr("none") },
    { k: tr("Detected as"), v: info && info.label ? info.label : tr("unknown") },
    { k: tr("Last modified"), v: describeDate(file.lastModified) },
  ];
  const sections = [{ id: "dna-basic", type: "keyvalue", title: tr("What the browser knows"), span: 12, pairs }];
  if (why) {
    sections.push({
      id: "dna-note",
      type: "callout",
      title: tr("Deep fingerprint unavailable"),
      span: 12,
      tone: "warning",
      headline: tr("The byte-level fingerprint could not be computed."),
      body: why,
    });
  }
  return sections;
}

/** Keeps the detected kind (an unreadable XML file stays text) so the report eyebrow matches what was found. */
function fallbackKind(file, info) {
  if (file.size === 0) return "empty";
  return info && KINDS.includes(info.kind) ? info.kind : "binary";
}

function fallbackBody(file, label, reason) {
  if (file.size === 0) return tr("The file has 0 bytes. There is nothing to read, so every count is exactly zero.");
  return tr("The reader for {label} stopped before it could finish ({reason}). The file itself was not changed or uploaded. Below is everything that can be measured from the outside.", { label, reason });
}

function fallbackSections(file, info, reason) {
  const empty = file.size === 0;
  const label = (info && info.label) || tr("unknown type");
  return [
    {
      id: "fallback-callout",
      type: "callout",
      title: empty ? tr("Nothing here") : tr("Partial result"),
      span: 12,
      tone: empty ? "empty" : "warning",
      headline: empty ? tr("0 bytes. 0 of everything.") : tr("The deep analysis could not complete."),
      body: fallbackBody(file, label, reason),
    },
    {
      id: "fallback-kpis",
      type: "kpis",
      title: tr("Measured from the outside"),
      span: 12,
      items: [
        { label: tr("Size"), value: formatBytes(file.size), hint: tr("{n} bytes", { n: formatInt(file.size) }) },
        { label: tr("Detected as"), value: label },
        { label: tr("Extension"), value: (info && info.ext) || tr("none") },
      ],
    },
  ];
}

/** A valid PartialProfile that says honestly what happened. Never contains a stack trace. */
export function fallbackPartial(file, info, err) {
  const empty = file.size === 0;
  const reason = shortMessage(err);
  const label = (info && info.label) || tr("unknown type");
  const insights = [{ text: tr("{size} on disk, detected as {label}.", { size: formatBytes(file.size), label }), tone: "info" }];
  if (!empty) insights.push({ text: tr("Reader stopped: {reason}.", { reason }), tone: "warning" });
  return {
    kind: fallbackKind(file, info),
    headline: empty
      ? tr("This file contains exactly nothing. Here is the proof.")
      : tr("\"{name}\" resisted a deep read, so this report sticks to measured facts.", { name: file.name }),
    insights,
    tabs: [{ id: "story", title: tr("Overview"), sections: fallbackSections(file, info, reason) }],
    notes: empty ? [] : [tr("The {label} reader failed: {reason}.", { label, reason })],
  };
}

function fileFacts(file, info) {
  const facts = {
    name: file.name,
    size: file.size,
    mime: info.mime || file.type || "application/octet-stream",
    ext: info.ext || "",
  };
  // a missing date stays missing: 0 would be shown as 1970-01-01
  if (Number.isFinite(file.lastModified) && file.lastModified > 0) facts.lastModified = file.lastModified;
  return facts;
}

function profileDefaults(partial, file, info) {
  const label = info.label || tr("file");
  return {
    kind: file.size === 0 ? "empty" : partial.kind || info.kind,
    title: partial.title || file.name,
    subtitle: partial.subtitle || `${info.label || tr("File")} · ${formatBytes(file.size)}`,
    headline: partial.headline || tr("{name} is a {size} {label}.", { name: file.name, size: formatBytes(file.size), label }),
    insights: Array.isArray(partial.insights) ? partial.insights : [],
  };
}

/** Fills version/file/title/subtitle defaults and appends the File DNA tab. */
export function assembleProfile(partial, file, info, dna) {
  const notes = [...(partial.notes || []), ...(dna.notes || [])];
  const tabs = (partial.tabs || []).filter((t) => t && t.id !== "dna");
  const profile = {
    version: 1,
    file: fileFacts(file, info),
    ...profileDefaults(partial, file, info),
    tabs: [...tabs, { id: "dna", title: tr("File DNA"), sections: dna.sections }],
  };
  if (notes.length) profile.notes = notes;
  // additive contract field: the id of the signature chart. The shell never reads or reorders it, it only carries it on.
  if (typeof partial.heroSection === "string") profile.heroSection = partial.heroSection;
  return profile;
}

export function dnaNotes(meta) {
  if (!meta || !meta.sampled) return [];
  return [
    tr("This file is {size}, too large to hold in browser memory. File DNA (entropy, byte histogram, strings) was computed from {slices} evenly spread slices totalling {sample}; the checksum covers only those slices.", { size: formatBytes(meta.size), slices: meta.slices, sample: formatBytes(meta.sampleBytes) }),
  ];
}
