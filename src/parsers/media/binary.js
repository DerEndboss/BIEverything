// The two "no special parser" stories: generic binary (DNA promoted into the Story tab) and the 0-byte file.
import { gzipSync, deflateSync } from "fflate";
import { section } from "../../core/profile.js";
import { dnaParts, computeDna } from "../dna.js";
import { detectKind, hasUtf16Name } from "../../core/detect.js";
import { headerFacts } from "./headers.js";
import { readHead } from "./dnacore.js";
import { isPlausibleString } from "./bytes.js";
import { tr, msg, fixed } from "../../i18n/core.js";
import { makeSource, readSlice, humanBytes, fmtInt, round, nameParts, fileInfoOf, withArticle, lowerEn, listJoin, sentences, percentSplit, defang, savedText, savedValue } from "./util.js";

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
    [t.empty, msg("{share}% empty padding")], [t.text, msg("{share}% readable text")], [t.structured, msg("{share}% structured binary")], [t.dense, msg("{share}% compressed or random-looking data")],
  ];
  const shares = percentSplit(parts.map(([n]) => n));
  const shown = parts.map(([n, label], i) => (n > 0 ? tr(label, { share: shares[i] }) : null)).filter(Boolean);
  const blocks = f.blocks.length || 1;
  return shown.length ? tr("Of {blocks} blocks: {parts}.", { blocks, parts: listJoin(shown) }) : tr("Of {blocks} blocks: nothing.", { blocks });
}

const MEDIA_KINDS = new Set(["image", "audio", "video"]);

/** True when the magic bytes name a media format that this report could not decode: entropy is then no way to describe it. */
function undecodedMedia(info, opts) {
  return MEDIA_KINDS.has(opts.kind) && info.source === "magic";
}

/** Entropy labels as they read inside a sentence; only English can derive them by lowercasing. */
const MEANING_IN_SENTENCE = { text: msg("text-like"), mixed: msg("mixed binary"), dense: msg("dense") };
function meaningInSentence(meaning) {
  const key = MEANING_IN_SENTENCE[meaning.tier];
  return key ? tr(key) : lowerEn(tr(meaning.label));
}

function headlineFor(f, info, opts = {}, ole = null) {
  const size = humanBytes(f.size);
  if (ole) return ole.headline;
  const vars = { size: withArticle(size), label: lowerEn(tr(info.label)), meaning: meaningInSentence(f.meaning), e: fixed(round(f.entropy, 2), 2) };
  if (undecodedMedia(info, opts)) return tr("{size} {label} that could not be decoded in this browser. The byte statistics below are measured: {e} bits of entropy per byte.", vars);
  if (f.meaning.tier === "random") return tr("{size} file with no recoverable structure: {e} bits of entropy per byte, the signature of compressed, encrypted or random data.", vars);
  if (f.meaning.tier === "constant" || f.meaning.tier === "sparse") return tr("{size} {label} made mostly of repetition: only {e} bits of entropy per byte.", vars);
  return tr("{size} {label}: {meaning}, {e} bits of entropy per byte.", vars);
}

const IDENTIFIED = {
  magic: msg("Identified as {label} from its magic bytes."),
  extension: msg("Identified as {label} from its file name."),
  content: msg("Identified as {label} from its content."),
};

function identificationInsights(info) {
  if (info.family === "unknown") return [{ text: tr("No known signature: treated as raw binary data."), tone: "info" }];
  const out = [{ text: tr(IDENTIFIED[info.source] || IDENTIFIED.content, { label: tr(info.label) }), tone: info.mismatch ? "warning" : "info" }];
  if (info.mismatch) out.push({ text: tr("The extension .{ext} does not match the bytes: this is {label}.", { ext: info.ext, label: tr(info.label) }), tone: "warning" });
  return out;
}

const RANDOM_LOOKING_ENTROPY = 7.5; // bits per byte: printable runs this dense are chance, not text

/** A strings insight is only honest when the data is not noise and at least one listed string reads like text. */
function stringsWorthMentioning(f) {
  return f.entropy < RANDOM_LOOKING_ENTROPY && f.strings.strings.some((s) => isPlausibleString(s.text));
}

function deflateText(f) {
  const saved = f.compress.saved;
  if (f.meaning.tier === "random" || saved < 0.03) return tr("Deflate cannot shrink it: that is what compressed or encrypted data looks like.");
  const vars = { saved: savedText(saved).replace(/^>/, "") };
  return saved > 0.9995 ? tr("Deflate shrinks it by more than {saved}.", vars) : tr("Deflate shrinks it by about {saved}.", vars);
}

function contentInsights(f, facts) {
  const out = [{ text: deflateText(f), tone: "info" }];
  const s = f.strings;
  if (stringsWorthMentioning(f)) out.push({ text: tr("{unique} distinct readable strings; the longest starts with \"{start}\".", { unique: fmtInt(s.unique), start: defang(s.strings[0].text.slice(0, 48)) }), tone: "info" });
  const zeros = pct(f.classes.nul, f.sampleBytes);
  if (zeros >= 20) out.push({ text: tr("{zeros}% of the bytes are zeros: padding or sparse structures.", { zeros }), tone: "info" });
  out.push({ text: structureSummary(f), tone: "info" });
  if (facts.length) out.push({ text: tr("Header read: {facts}.", { facts: listJoin(facts.slice(0, 3).map((p) => `${lowerEn(p.k)} ${defang(p.v)}`)) }), tone: "good" });
  return out;
}

function insightsFor(f, info, facts, ole) {
  const lead = { text: tr(f.meaning.text), tone: "info" };
  const first = ole ? [{ text: ole.insight, tone: ole.encrypted ? "warning" : "info" }, lead] : [lead];
  return [...first, ...identificationInsights(info), ...contentInsights(f, facts)].slice(0, 8);
}

function storyKpis(f, info) {
  const min = { min: f.strings.minLength };
  return section("kpis", "story-kpis", tr("At a glance"), {
    span: 12,
    items: [
      { label: tr("Size"), value: humanBytes(f.size), hint: tr("{n} bytes", { n: fmtInt(f.size) }) },
      { label: tr("Type"), value: tr(info.label), hint: info.mime },
      { label: tr("Entropy"), value: round(f.entropy, 3), unit: tr("bits/byte"), hint: tr(f.meaning.label) },
      { label: tr("Compressibility"), value: savedValue(f.compress.saved), unit: "%", hint: tr("deflate on a spread-out sample") },
      { label: tr("Zero bytes"), value: pct(f.classes.nul, f.sampleBytes), unit: "%" },
      { label: tr("Printable text"), value: pct(f.classes.text, f.sampleBytes), unit: "%" },
      { label: tr("Readable strings"), value: f.strings.unique, hint: f.strings.plausible ? tr("{min}+ characters that read like text", min) : tr("{min}+ printable characters", min) },
    ],
  });
}

function structureSection(f, info, facts) {
  const pairs = [...facts, { k: tr("Block structure"), v: structureSummary(f) }];
  if (info.family === "unknown") pairs.unshift({ k: tr("Format"), v: tr("No known signature: treated as raw binary data") });
  return section("keyvalue", "story-structure", tr("Structure hints"), { span: 6, pairs, subtitle: facts.length ? tr("Read from the {label} header", { label: tr(info.label) }) : tr("Guessed from the byte patterns") });
}

const OLE_READ_LIMIT = 32 * 1024 * 1024;

/** [stream name in the OLE directory, what the file is]. The first hit wins. */
const OLE_STREAMS = [
  ["EncryptedPackage", msg("Password-protected Office file")],
  ["WordDocument", msg("Word 97-2003 document (.doc)")],
  ["Workbook", msg("Excel 97-2003 workbook (.xls)")],
  ["PowerPoint Document", msg("PowerPoint 97-2003 presentation (.ppt)")],
  ["__properties_version1.0", msg("Outlook message (.msg)")],
  ["VisioDocument", msg("Visio drawing (.vsd)")],
];

const ENCRYPTION_ENTROPY = 7; // bits per byte from which a password-protected package really looks encrypted

/** What to say about each OLE2 kind. `dense` is true when the measured entropy matches encrypted data, so the report only claims that when it holds. */
function oleNote(label, dense, size) {
  const vars = { size: withArticle(size), label: tr(label) };
  if (label.startsWith("Password")) {
    return dense
      ? { insight: tr("This is a password-protected Office file: an encrypted Office Open XML package inside an OLE2 container. Its contents cannot be read without the password, and its high entropy is the encryption itself."), headline: tr("{size} password-protected Office file: its contents cannot be read here without the password, and its high entropy is the encryption itself.", vars) }
      : { insight: tr("This is a password-protected Office file: an encrypted Office Open XML package inside an OLE2 container. Its contents cannot be read without the password."), headline: tr("{size} password-protected Office file: its contents cannot be read here without the password.", vars) };
  }
  if (label.startsWith("Excel")) {
    return {
      insight: tr("A legacy Excel workbook (BIFF format). This app reads .xlsx, not .xls: save it as .xlsx or CSV to analyse it as a table."),
      headline: tr("{size} {label}: this app reads .xlsx and CSV, so save it in one of those formats to analyse it as a table.", vars),
    };
  }
  const insight = label.includes("(") ? tr("An OLE2 compound file: {label}. This app does not read its contents; the byte statistics below are measured.", vars) : tr("An OLE2 compound file. This app does not read its contents; the byte statistics below are measured.");
  return { insight, headline: tr("{size} {label}: this app does not read its contents, but the byte statistics below are measured.", vars) };
}

/** Names the contents of an OLE2 file from the stream names in its directory. Null when the file is not OLE2. */
async function oleStory(file, info, entropy, size) {
  if (info.family !== "ole" && info.family !== "ole-encrypted") return null;
  const bytes = await readSlice(file, 0, Math.min(file.size, OLE_READ_LIMIT));
  const hit = OLE_STREAMS.find(([name]) => hasUtf16Name(bytes, name));
  const label = hit ? hit[1] : info.labelEn || info.label;
  const note = oleNote(label, entropy >= ENCRYPTION_ENTROPY, humanBytes(size));
  const encrypted = label.startsWith("Password");
  return { label: tr(label), encrypted, tone: encrypted ? "warning" : "info", ...note };
}

const UNDECODED = {
  image: msg("The magic bytes identify the format, but this browser could not decode it, so no image analysis is shown."),
  audio: msg("The magic bytes identify the format, but this browser could not decode it, so no audio analysis is shown."),
  video: msg("The magic bytes identify the format, but this browser could not decode it, so no video analysis is shown."),
};

function calloutFor(f, info, opts, ole) {
  if (ole) return { headline: ole.label, body: sentences(ole.insight, structureSummary(f)) };
  const reading = sentences(tr(f.meaning.text), structureSummary(f));
  if (undecodedMedia(info, opts)) return { headline: tr("{label}: not decoded here", { label: tr(info.label) }), body: sentences(tr(UNDECODED[opts.kind]), reading) };
  return { headline: tr(f.meaning.label), body: reading };
}

/** Generic binary story. `opts.kind` overrides the reported kind, `opts.notes` adds caveats (used by the media fallbacks). */
export async function analyzeBinary(file, ctx = {}, info = detectKind(file), opts = {}) {
  const meta = fileInfoOf(file);
  const f = await computeDna(file, meta, { detected: info, onProgress: ctx.onProgress, signal: ctx.signal });
  const head = await readHead(makeSource(file), 256);
  const facts = headerFacts(info.family, head, f.size);
  const ole = await oleStory(file, info, f.entropy, f.size);
  const shown = ole ? { ...info, label: ole.label } : info;
  const callout = section("callout", "story-callout", tr("What is this?"), { span: 12, tone: ole ? ole.tone : "info", ...calloutFor(f, info, opts, ole) });
  return {
    kind: opts.kind || "binary", title: meta.name, subtitle: `${tr(shown.label)} · ${humanBytes(f.size)}`,
    headline: headlineFor(f, shown, opts, ole), insights: insightsFor(f, shown, facts, ole),
    heroSection: "story-entropy",
    tabs: [{ id: "story", title: tr("Overview"), sections: binarySections(f, shown, facts, callout) }], notes: binaryNotes(f, opts),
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
  if (f.sampled) notes.push(tr("This file is larger than 64 MB: entropy, histogram, strings and byte map use a 16 MB sample spread over the whole file. The SHA-256 covers every byte."));
  return notes;
}

// ------------------------------------------------------------------ the 0-byte file

const EMPTY_JOKES = {
  pdf: msg("Zero pages, zero words, zero fonts. A PDF needs at least a %PDF- header to count as a PDF; this one is a file-shaped hole."),
  document: msg("Zero paragraphs, zero typos, zero tracked changes. The most reviewed document that never needed a review."),
  tabular: msg("A table with zero rows and zero columns. The average of nothing is undefined, so we did not invent one."),
  image: msg("A picture of 0 x 0 pixels. Every colour in it is unanimously none."),
  audio: msg("Zero seconds of silence. Not even the quiet kind."),
  video: msg("Zero frames: the only video length that can never buffer."),
  archive: msg("An archive with nothing inside and nothing around it. Not even the packing slip."),
  text: msg("Zero lines, zero words, zero bugs."),
  other: msg("No bytes to count, so everything measures exactly zero."),
};

function jokeFor(name) {
  const claimed = detectKind({ name, size: 1 });
  if (claimed.family === "pdf") return [EMPTY_JOKES.pdf, claimed];
  if (["docx", "pptx", "odt", "epub"].includes(claimed.family)) return [EMPTY_JOKES.document, claimed];
  const table = { tabular: EMPTY_JOKES.tabular, image: EMPTY_JOKES.image, audio: EMPTY_JOKES.audio, video: EMPTY_JOKES.video, archive: EMPTY_JOKES.archive, text: EMPTY_JOKES.text };
  return [table[claimed.kind] || EMPTY_JOKES.other, claimed];
}

function nameClaims(parts, claimed) {
  if (!parts.ext) return tr("nothing (no extension)");
  return `.${parts.extChain} (${claimed.family === "unknown" ? tr("unknown type") : tr(claimed.label)})`;
}

function nameClaimInsight(parts, claimed) {
  if (!parts.ext) return tr("The name has no extension and there is no content, so no format can be inferred.");
  if (claimed.family === "unknown") return tr("The name claims a .{ext} file, but there is no content to support it.", { ext: parts.extChain });
  return tr("The name claims {label}, but there is no content to support it.", { label: tr(claimed.label) });
}

export async function analyzeEmpty(file, ctx = {}, info = null) {
  const meta = fileInfoOf(file);
  const f = await computeDna(file, meta, { detected: info || detectKind(file), onProgress: ctx.onProgress, signal: ctx.signal });
  const [joke, claimed] = jokeFor(meta.name);
  const parts = nameParts(meta.name);
  const gzipBytes = gzipSync(new Uint8Array(0)).length;
  const deflateBytes = deflateSync(new Uint8Array(0)).length;
  const callout = section("callout", "story-callout", tr("The finding"), {
    span: 12, tone: "empty", headline: tr("This file contains exactly nothing. Here is the proof."), body: tr(joke),
  });
  const kpis = section("kpis", "story-kpis", tr("Measured, not assumed"), {
    span: 12,
    items: [
      { label: tr("Bytes"), value: 0, hint: tr("size reported by the file system") },
      { label: tr("Distinct byte values"), value: 0, hint: tr("of 256") },
      { label: tr("Entropy"), value: 0, unit: tr("bits/byte") },
      { label: tr("Readable strings"), value: 0 },
      { label: tr("Blocks to analyse"), value: 0 },
      { label: tr("Gzip of nothing"), value: gzipBytes, unit: tr("bytes"), hint: tr("packing nothing makes it bigger") },
    ],
  });
  const proof = section("keyvalue", "story-proof", tr("The proof"), {
    span: 12,
    pairs: [
      { k: tr("Size"), v: tr("0 bytes") },
      { k: "SHA-256", v: f.sha256 },
      { k: tr("Same hash as"), v: tr("every other empty file ever created") },
      { k: tr("Name claims"), v: nameClaims(parts, claimed) },
      { k: tr("Content says"), v: tr("no bytes, so no format can be recognised") },
      { k: tr("Deflate output for empty input"), v: tr("{n} bytes of pure container overhead", { n: deflateBytes }) },
    ],
  });
  return {
    kind: "empty", title: meta.name, subtitle: tr("0 bytes · empty file"), headline: tr("0 bytes. The purest dataset there is."),
    insights: [
      { text: tr("The file system reports a size of 0 bytes, and reading it returns no data: every count below is a measured zero, not an estimate."), tone: "info" },
      { text: tr("SHA-256 of nothing: {hash}…, identical for every empty file.", { hash: f.sha256.slice(0, 16) }), tone: "info" },
      { text: nameClaimInsight(parts, claimed), tone: "info" },
      { text: tr("Compressing nothing makes it bigger: gzip needs {n} bytes of its own.", { n: gzipBytes }), tone: "info" },
    ],
    tabs: [{ id: "story", title: tr("Overview"), sections: [callout, kpis, proof] }],
    notes: [tr("Every number on this page was measured on a file with no content, so every count is a real zero.")],
  };
}
