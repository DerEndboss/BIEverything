// The two "no special parser" stories: generic binary (DNA promoted into the Story tab) and the 0-byte file.
import { gzipSync, deflateSync } from "fflate";
import { section } from "../../core/profile.js";
import { dnaParts, computeDna } from "../dna.js";
import { detectKind, hasUtf16Name } from "../../core/detect.js";
import { headerFacts } from "./headers.js";
import { readHead } from "./dnacore.js";
import { isPlausibleString } from "./bytes.js";
import { makeSource, readSlice, humanBytes, fmtInt, round, nameParts, fileInfoOf, articleCap, percentSplit, defang, savedText, savedValue } from "./util.js";

function retag(sec, prefix, span) {
  if (!sec) return null;
  return { ...sec, id: sec.id.replace(/^dna-/, `${prefix}-`), span: span || sec.span };
}

function pct(part, total) {
  return total ? Math.round((part / total) * 100) : 0;
}

export function structureSummary(f) {
  const t = f.composition;
  const parts = [
    [t.empty, "empty padding"], [t.text, "readable text"], [t.structured, "structured binary"], [t.dense, "compressed or random-looking data"],
  ];
  const shares = percentSplit(parts.map(([n]) => n));
  const text = parts.map(([n, label], i) => (n > 0 ? `${shares[i]}% ${label}` : null)).filter(Boolean).join(", ");
  return `Of ${f.blocks.length || 1} blocks: ${text || "nothing"}.`;
}

const MEDIA_KINDS = new Set(["image", "audio", "video"]);

/** True when the magic bytes name a media format that this report could not decode: entropy is then no way to describe it. */
function undecodedMedia(info, opts) {
  return MEDIA_KINDS.has(opts.kind) && info.source === "magic";
}

function headlineFor(f, info, opts = {}, ole = null) {
  const size = humanBytes(f.size);
  const e = round(f.entropy, 2).toFixed(2);
  const label = info.label.toLowerCase();
  if (ole) return ole.headline(size);
  if (undecodedMedia(info, opts)) return `${articleCap(size)} ${size} ${label} that could not be decoded in this browser. The byte statistics below are measured: ${e} bits of entropy per byte.`;
  if (f.meaning.tier === "random") return `${articleCap(size)} ${size} file with no recoverable structure: ${e} bits of entropy per byte, the signature of compressed, encrypted or random data.`;
  if (f.meaning.tier === "constant" || f.meaning.tier === "sparse") return `${articleCap(size)} ${size} ${label} made mostly of repetition: only ${e} bits of entropy per byte.`;
  return `${articleCap(size)} ${size} ${label}: ${f.meaning.label.toLowerCase()}, ${e} bits of entropy per byte.`;
}

function identificationInsights(info) {
  if (info.family === "unknown") return [{ text: "No known signature: treated as raw binary data.", tone: "info" }];
  const how = info.source === "magic" ? "from its magic bytes" : info.source === "extension" ? "from its file name" : "from its content";
  const out = [{ text: `Identified as ${info.label} ${how}.`, tone: info.mismatch ? "warning" : "info" }];
  if (info.mismatch) out.push({ text: `The extension .${info.ext} does not match the bytes: this is ${info.label}.`, tone: "warning" });
  return out;
}

const RANDOM_LOOKING_ENTROPY = 7.5; // bits per byte: printable runs this dense are chance, not text

/** A strings insight is only honest when the data is not noise and at least one listed string reads like text. */
function stringsWorthMentioning(f) {
  return f.entropy < RANDOM_LOOKING_ENTROPY && f.strings.strings.some((s) => isPlausibleString(s.text));
}

function contentInsights(f, facts) {
  const out = [];
  const c = f.compress;
  const flat = f.meaning.tier === "random" || c.saved < 0.03;
  out.push({ text: flat ? "Deflate cannot shrink it: that is what compressed or encrypted data looks like." : `Deflate shrinks it by ${c.saved > 0.9995 ? "more than" : "about"} ${savedText(c.saved).replace(/^>/, "")}.`, tone: "info" });
  const s = f.strings;
  if (stringsWorthMentioning(f)) out.push({ text: `${fmtInt(s.unique)} distinct readable strings; the longest starts with "${defang(s.strings[0].text.slice(0, 48))}".`, tone: "info" });
  const zeros = pct(f.classes.nul, f.sampleBytes);
  if (zeros >= 20) out.push({ text: `${zeros}% of the bytes are zeros: padding or sparse structures.`, tone: "info" });
  out.push({ text: structureSummary(f), tone: "info" });
  if (facts.length) out.push({ text: `Header read: ${facts.slice(0, 3).map((p) => `${p.k.toLowerCase()} ${defang(p.v)}`).join(", ")}.`, tone: "good" });
  return out;
}

function insightsFor(f, info, facts, ole) {
  const lead = { text: f.meaning.text, tone: "info" };
  const first = ole ? [{ text: ole.insight, tone: ole.encrypted ? "warning" : "info" }, lead] : [lead];
  return [...first, ...identificationInsights(info), ...contentInsights(f, facts)].slice(0, 8);
}

function storyKpis(f, info) {
  return section("kpis", "story-kpis", "At a glance", {
    span: 12,
    items: [
      { label: "Size", value: humanBytes(f.size), hint: `${fmtInt(f.size)} bytes` },
      { label: "Type", value: info.label, hint: info.mime },
      { label: "Entropy", value: round(f.entropy, 3), unit: "bits/byte", hint: f.meaning.label },
      { label: "Compressibility", value: savedValue(f.compress.saved), unit: "%", hint: "deflate on a spread-out sample" },
      { label: "Zero bytes", value: pct(f.classes.nul, f.sampleBytes), unit: "%" },
      { label: "Printable text", value: pct(f.classes.text, f.sampleBytes), unit: "%" },
      { label: "Readable strings", value: f.strings.unique, hint: f.strings.plausible ? `${f.strings.minLength}+ characters that read like text` : `${f.strings.minLength}+ printable characters` },
    ],
  });
}

function structureSection(f, info, facts) {
  const pairs = [...facts, { k: "Block structure", v: structureSummary(f) }];
  if (info.family === "unknown") pairs.unshift({ k: "Format", v: "No known signature: treated as raw binary data" });
  return section("keyvalue", "story-structure", "Structure hints", { span: 6, pairs, subtitle: facts.length ? `Read from the ${info.label} header` : "Guessed from the byte patterns" });
}

const OLE_READ_LIMIT = 32 * 1024 * 1024;

/** [stream name in the OLE directory, what the file is]. The first hit wins. */
const OLE_STREAMS = [
  ["EncryptedPackage", "Password-protected Office file"],
  ["WordDocument", "Word 97-2003 document (.doc)"],
  ["Workbook", "Excel 97-2003 workbook (.xls)"],
  ["PowerPoint Document", "PowerPoint 97-2003 presentation (.ppt)"],
  ["__properties_version1.0", "Outlook message (.msg)"],
  ["VisioDocument", "Visio drawing (.vsd)"],
];

const ENCRYPTION_ENTROPY = 7; // bits per byte from which a password-protected package really looks encrypted

/** What to say about each OLE2 kind. `dense` is true when the measured entropy matches encrypted data, so the report only claims that when it holds. */
function oleNote(label, dense) {
  if (label.startsWith("Password")) {
    const why = dense ? ", and its high entropy is the encryption itself." : ".";
    return {
      insight: `This is a password-protected Office file: an encrypted Office Open XML package inside an OLE2 container. Its contents cannot be read without the password${why}`,
      tail: `its contents cannot be read here without the password${why}`,
    };
  }
  if (label.startsWith("Excel")) {
    return {
      insight: "A legacy Excel workbook (BIFF format). This app reads .xlsx, not .xls: save it as .xlsx or CSV to analyse it as a table.",
      tail: "this app reads .xlsx and CSV, so save it in one of those formats to analyse it as a table.",
    };
  }
  return { insight: `An OLE2 compound file${label.includes("(") ? `: ${label}` : ""}. This app does not read its contents; the byte statistics below are measured.`, tail: "this app does not read its contents, but the byte statistics below are measured." };
}

/** Names the contents of an OLE2 file from the stream names in its directory. Null when the file is not OLE2. */
async function oleStory(file, info, entropy) {
  if (info.family !== "ole" && info.family !== "ole-encrypted") return null;
  const bytes = await readSlice(file, 0, Math.min(file.size, OLE_READ_LIMIT));
  const hit = OLE_STREAMS.find(([name]) => hasUtf16Name(bytes, name));
  const label = hit ? hit[1] : info.label;
  const note = oleNote(label, entropy >= ENCRYPTION_ENTROPY);
  const encrypted = label.startsWith("Password");
  return { label, encrypted, tone: encrypted ? "warning" : "info", insight: note.insight, headline: (size) => `${articleCap(size)} ${size} ${label.replace(/^Password/, "password")}: ${note.tail}` };
}

function calloutFor(f, info, opts, ole) {
  if (ole) return { headline: ole.label, body: `${ole.insight} ${structureSummary(f)}` };
  if (undecodedMedia(info, opts)) return { headline: `${info.label}: not decoded here`, body: `The magic bytes identify the format, but this browser could not decode it, so no ${opts.kind} analysis is shown. ${f.meaning.text} ${structureSummary(f)}` };
  return { headline: f.meaning.label, body: `${f.meaning.text} ${structureSummary(f)}` };
}

/** Generic binary story. `opts.kind` overrides the reported kind, `opts.notes` adds caveats (used by the media fallbacks). */
export async function analyzeBinary(file, ctx = {}, info = detectKind(file), opts = {}) {
  const meta = fileInfoOf(file);
  const f = await computeDna(file, meta, { detected: info, onProgress: ctx.onProgress, signal: ctx.signal });
  const head = await readHead(makeSource(file), 256);
  const facts = headerFacts(info.family, head, f.size);
  const ole = await oleStory(file, info, f.entropy);
  const shown = ole ? { ...info, label: ole.label } : info;
  const callout = section("callout", "story-callout", "What is this?", { span: 12, tone: ole ? ole.tone : "info", ...calloutFor(f, info, opts, ole) });
  return {
    kind: opts.kind || "binary", title: meta.name, subtitle: `${shown.label} · ${humanBytes(f.size)}`,
    headline: headlineFor(f, shown, opts, ole), insights: insightsFor(f, shown, facts, ole),
    heroSection: "story-entropy",
    tabs: [{ id: "story", title: "Overview", sections: binarySections(f, shown, facts, callout) }], notes: binaryNotes(f, opts),
  };
}

function binarySections(f, shown, facts, callout) {
  const sections = [
    callout, storyKpis(f, shown), structureSection(f, shown, facts), retag(dnaParts.compositionSection(f), "story", 6),
    retag(dnaParts.entropyLineSection(f), "story", 12), retag(dnaParts.mapSection(f), "story", 6), retag(dnaParts.hexSection(f), "story", 6),
    retag(dnaParts.histogramSection(f), "story", 8), retag(dnaParts.classesSection(f), "story", 4), retag(dnaParts.stringsSection(f), "story", 12),
  ];
  return sections.filter(Boolean);
}

function binaryNotes(f, opts) {
  const notes = [...(opts.notes || [])];
  if (f.sampled) notes.push("This file is larger than 64 MB: entropy, histogram, strings and byte map use a 16 MB sample spread over the whole file. The SHA-256 covers every byte.");
  return notes;
}

// ------------------------------------------------------------------ the 0-byte file

const EMPTY_JOKES = {
  pdf: "Zero pages, zero words, zero fonts. A PDF needs at least a %PDF- header to count as a PDF; this one is a file-shaped hole.",
  document: "Zero paragraphs, zero typos, zero tracked changes. The most reviewed document that never needed a review.",
  tabular: "A table with zero rows and zero columns. The average of nothing is undefined, so we did not invent one.",
  image: "A picture of 0 x 0 pixels. Every colour in it is unanimously none.",
  audio: "Zero seconds of silence. Not even the quiet kind.",
  video: "Zero frames: the only video length that can never buffer.",
  archive: "An archive with nothing inside and nothing around it. Not even the packing slip.",
  text: "Zero lines, zero words, zero bugs.",
  other: "No bytes to count, so everything measures exactly zero.",
};

function jokeFor(name) {
  const claimed = detectKind({ name, size: 1 });
  if (claimed.family === "pdf") return [EMPTY_JOKES.pdf, claimed];
  if (["docx", "pptx", "odt", "epub"].includes(claimed.family)) return [EMPTY_JOKES.document, claimed];
  const table = { tabular: EMPTY_JOKES.tabular, image: EMPTY_JOKES.image, audio: EMPTY_JOKES.audio, video: EMPTY_JOKES.video, archive: EMPTY_JOKES.archive, text: EMPTY_JOKES.text };
  return [table[claimed.kind] || EMPTY_JOKES.other, claimed];
}

export async function analyzeEmpty(file, ctx = {}, info = null) {
  const meta = fileInfoOf(file);
  const f = await computeDna(file, meta, { detected: info || detectKind(file), onProgress: ctx.onProgress, signal: ctx.signal });
  const [joke, claimed] = jokeFor(meta.name);
  const parts = nameParts(meta.name);
  const gzipBytes = gzipSync(new Uint8Array(0)).length;
  const deflateBytes = deflateSync(new Uint8Array(0)).length;
  const callout = section("callout", "story-callout", "The finding", {
    span: 12, tone: "empty", headline: "This file contains exactly nothing. Here is the proof.", body: joke,
  });
  const kpis = section("kpis", "story-kpis", "Measured, not assumed", {
    span: 12,
    items: [
      { label: "Bytes", value: 0, hint: "size reported by the file system" },
      { label: "Distinct byte values", value: 0, hint: "of 256" },
      { label: "Entropy", value: 0, unit: "bits/byte" },
      { label: "Readable strings", value: 0 },
      { label: "Blocks to analyse", value: 0 },
      { label: "Gzip of nothing", value: gzipBytes, unit: "bytes", hint: "packing nothing makes it bigger" },
    ],
  });
  const proof = section("keyvalue", "story-proof", "The proof", {
    span: 12,
    pairs: [
      { k: "Size", v: "0 bytes" },
      { k: "SHA-256", v: f.sha256 },
      { k: "Same hash as", v: "every other empty file ever created" },
      { k: "Name claims", v: parts.ext ? `.${parts.extChain} (${claimed.family === "unknown" ? "unknown type" : claimed.label})` : "nothing (no extension)" },
      { k: "Content says", v: "no bytes, so no format can be recognised" },
      { k: "Deflate output for empty input", v: `${deflateBytes} bytes of pure container overhead` },
    ],
  });
  return {
    kind: "empty", title: meta.name, subtitle: "0 bytes · empty file", headline: "0 bytes. The purest dataset there is.",
    insights: [
      { text: "The file system reports a size of 0 bytes, and reading it returns no data: every count below is a measured zero, not an estimate.", tone: "info" },
      { text: `SHA-256 of nothing: ${f.sha256.slice(0, 16)}…, identical for every empty file.`, tone: "info" },
      { text: parts.ext ? `The name claims ${claimed.family === "unknown" ? `a .${parts.extChain} file` : claimed.label}, but there is no content to support it.` : "The name has no extension and there is no content, so no format can be inferred.", tone: "info" },
      { text: `Compressing nothing makes it bigger: gzip needs ${gzipBytes} bytes of its own.`, tone: "info" },
    ],
    tabs: [{ id: "story", title: "Overview", sections: [callout, kpis, proof] }],
    notes: ["Every number on this page was measured on a file with no content, so every count is a real zero."],
  };
}
