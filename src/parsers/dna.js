// "File DNA": the last tab of EVERY report. Real measurements of the raw bytes, whatever the file is.
//   fileDna(input, fileInfo?, opts?) -> Promise<Section[]>
//     input     Uint8Array | ArrayBuffer | File | Blob
//     fileInfo  {name,size,mime,ext,lastModified}  (optional for File inputs)
//     opts      {onProgress(fraction,message,counters), signal, detected}  detected = a detectKind() result to reuse
// Files over 64 MB are sampled (16 MB spread over the file) for entropy/histogram/strings/byte map; the SHA-256
// always covers the whole file (streamed) and is skipped, with a note, above 2 GB.
import { section } from "../core/profile.js";
import { computeDna } from "./media/dnacore.js";
import { BYTE_CLASSES, byteMapKey, isDenseBlock } from "./media/bytes.js";
import { detectKind } from "../core/detect.js";
import { dataUrlFromBytes, humanBytes, fmtInt, round, nameParts, fileInfoOf, defang, donutCentre, savedValue } from "./media/util.js";

export { computeDna } from "./media/dnacore.js";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "unknown";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

function shortHash(sha) {
  return sha ? `${sha.slice(0, 8)}…${sha.slice(-8)}` : "not computed";
}

function kpiSection(f) {
  const empty = f.size === 0;
  const c = f.compress;
  return section("kpis", "dna-kpis", "File DNA", {
    subtitle: f.sampled ? `Bytes measured on a ${humanBytes(f.sampleBytes)} sample spread over the file; hash covers all of it` : "Measured on every byte of the file",
    span: 12,
    items: [
      { label: "Size", value: humanBytes(f.size), hint: `${fmtInt(f.size)} bytes exactly` },
      { label: "SHA-256", value: shortHash(f.sha256), hint: f.hashNote || "full hash in the fingerprint card" },
      { label: "Detected type", value: f.detected.label, hint: f.detected.mime },
      { label: "Entropy", value: round(f.entropy, 3), unit: "bits/byte", hint: `${f.meaning.label}, maximum is 8` },
      {
        label: "Compressibility",
        value: empty ? 0 : savedValue(c.saved),
        unit: "%",
        hint: empty ? "nothing to compress" : `deflate saves this on ${humanBytes(c.sampleSize)} of the file`,
      },
      { label: "Distinct byte values", value: `${f.distinct} / 256`, hint: empty ? "no bytes at all" : "of the 256 possible" },
    ],
  });
}

function extensionVerdict(f, name) {
  const parts = nameParts(name);
  const byName = detectKind({ name, size: 1 });
  if (!parts.ext) return { says: "no extension", verdict: "No extension: the type comes from the content alone." };
  if (f.size === 0) return { says: byName.label, verdict: `Claims to be ${byName.label.toLowerCase()}, but there is no content to claim it with.` };
  if (f.detected.mismatch) return { says: byName.label, verdict: `Mismatch: the bytes are ${f.detected.label}, not ${byName.label}.` };
  return { says: byName.family === "unknown" ? `.${parts.ext}` : byName.label, verdict: "Extension and content agree." };
}

const ENCODING_LABELS = { ascii: "UTF-8 (every byte is plain ASCII)", "utf-8": "UTF-8", "utf-16le": "UTF-16 little-endian", "utf-16be": "UTF-16 big-endian", "windows-1252": "Windows-1252 (not valid UTF-8)" };

/** One wording for the text encoding, the same one the text report uses: plain ASCII is UTF-8. */
export function encodingLabel(encoding) {
  return ENCODING_LABELS[encoding] || String(encoding).toUpperCase();
}

function identitySection(f, info) {
  const pairs = [
    { k: "SHA-256", v: f.sha256 || "not computed" },
    { k: "Size", v: `${fmtInt(f.size)} bytes (${humanBytes(f.size)})` },
    { k: "Format", v: `${f.detected.label} (${f.detected.mime})` },
    { k: "Identified by", v: f.detected.source },
  ];
  if (f.detected.encoding) pairs.push({ k: "Text encoding", v: encodingLabel(f.detected.encoding) });
  if (f.size > 0) {
    pairs.push({ k: "Byte distribution", v: `chi-square ${round(f.chi, 1)} (a perfectly random file lands near 255)` });
    pairs.push({ k: "Mean entropy", v: `${round(f.entropy, 4)} of 8 bits per byte` });
  }
  if (info.mime && info.mime !== f.detected.mime) pairs.push({ k: "Browser-reported MIME", v: info.mime });
  if (f.sampled) pairs.push({ k: "Sampling", v: `entropy, histogram, strings and map use ${humanBytes(f.sampleBytes)} spread over ${humanBytes(f.size)}` });
  if (f.hashNote) pairs.push({ k: "Hash note", v: f.hashNote });
  return section("keyvalue", "dna-fingerprint", "Fingerprint", { span: 8, pairs, insight: f.size === 0 ? "This is the SHA-256 of nothing. Every empty file on Earth has exactly this hash." : undefined });
}

function nameSection(f, info) {
  const parts = nameParts(info.name);
  const v = extensionVerdict(f, info.name);
  const odd = [...parts.base].filter((c) => c.charCodeAt(0) > 127).length;
  const pairs = [
    { k: "File name", v: parts.base || "(none)" },
    { k: "Stem", v: parts.stem || "(none)" },
    { k: "Extension", v: parts.ext ? `.${parts.extChain}` : "none" },
    { k: "Length", v: `${parts.base.length} characters${odd ? `, ${odd} non-ASCII` : ""}` },
    { k: "Hidden file", v: parts.base.startsWith(".") ? "yes (starts with a dot)" : "no" },
    { k: "Extension says", v: v.says },
    { k: "Verdict", v: v.verdict },
    { k: "Last modified", v: formatDate(info.lastModified) },
  ];
  return section("keyvalue", "dna-name", "Name anatomy", { span: 4, pairs, insight: f.detected.mismatch ? v.verdict : undefined });
}

function histogramSection(f) {
  const data = [];
  for (let g = 0; g < 32; g += 1) {
    let value = 0;
    for (let i = g * 8; i < g * 8 + 8; i += 1) value += f.hist[i];
    const lo = (g * 8).toString(16).padStart(2, "0");
    const hi = (g * 8 + 7).toString(16).padStart(2, "0");
    data.push({ label: `${lo}-${hi}`, value });
  }
  const text = f.classes.text + f.classes.control;
  const share = f.sampleBytes ? Math.round((text / f.sampleBytes) * 100) : 0;
  return section("bar", "dna-histogram", "Byte values", {
    subtitle: "All 256 byte values grouped in eights (hex ranges)", orientation: "v", span: 8, valueLabel: f.sampled ? "Bytes in sample" : "Bytes", data,
    focus: peakGroup(data), insight: `${share}% of the bytes are printable ASCII or control characters; ${f.distinct} of 256 values occur at all.`,
  });
}

const PEAK_OVER_MEAN = 2;

/** The one byte-value group that stands out (at least twice the average group), as a `focus`; undefined for a flat distribution such as noise. */
export function peakGroup(data) {
  const total = data.reduce((n, d) => n + d.value, 0);
  if (!total) return undefined;
  const index = data.reduce((best, d, i) => (d.value > data[best].value ? i : best), 0);
  return data[index].value >= PEAK_OVER_MEAN * (total / data.length) ? { index, label: data[index].label } : undefined;
}

function classesSection(f) {
  const data = BYTE_CLASSES.map((c) => ({ label: c.label, value: f.classes[c.key], color: c.color })).filter((d) => d.value > 0);
  const centres = new Map(BYTE_CLASSES.map((c) => [c.label, c.centre]));
  return section("donut", "dna-classes", "Byte classes", {
    span: 4, data, ...donutCentre(data, "bytes", (d) => centres.get(d.label)),
    subtitle: "Same colours as the byte map",
  });
}

function entropyLineSection(f) {
  const points = f.blocks.map((b) => ({ x: Math.round((b.start + b.end) / 2), y: round(b.entropy, 3) }));
  const high = f.blocks.filter(isDenseBlock).length;
  const low = f.blocks.filter((b) => b.entropy < 1).length;
  return section("line", "dna-entropy", "Entropy across the file", {
    subtitle: `${f.blocks.length} blocks, bits per byte at each position${f.sampled ? " (sampled)" : ""}`, span: 12, xType: "linear", xLabel: "Position in file (bytes)", yLabel: "bits per byte", area: true,
    series: [{ name: "Entropy", points }],
    insight: `${high} of ${f.blocks.length} blocks look compressed or random (entropy as high as random data of the same block size), ${low} are nearly constant (below 1 bit/byte).`,
  });
}

function mapSection(f) {
  if (!f.map) return null;
  const legend = BYTE_CLASSES.map((c) => `${c.word} ${c.short}`).join(", ");
  return section("image", "dna-bytemap", "Byte map", {
    subtitle: "Hilbert curve: neighbouring bytes stay neighbours", span: 8,
    dataUrl: dataUrlFromBytes(f.map.png, "image/png"),
    alt: `Hilbert curve byte map of the file. Colours: ${legend}.`,
    caption: `Each pixel is ${f.map.bytesPerCell >= 1 ? `about ${fmtInt(Math.round(f.map.bytesPerCell))} byte(s)` : "one byte"} of ${f.sampled ? "the sample" : "the file"}. ${byteMapKey()}`,
  });
}

function hexSection(f) {
  if (!f.size) return null;
  const rows = f.hexRows.map((r) => ({ k: r.offset, v: `${r.hex}   ${defang(r.ascii)}` }));
  return section("keyvalue", "dna-header", "Magic header", { subtitle: "First 64 bytes", span: 6, pairs: [{ k: "Signature", v: f.detected.label }, ...rows] });
}

const BLOCK_CENTRES = { "Empty (zeros)": "empty", "Text-like": "text-like", "Structured binary": "structured", "Compressed or random": "random-like" };

function compositionSection(f) {
  if (!f.size) return null;
  const t = f.composition;
  const data = [["Empty (zeros)", t.empty], ["Text-like", t.text], ["Structured binary", t.structured], ["Compressed or random", t.dense]].filter((d) => d[1] > 0).map(([label, value]) => ({ label, value }));
  return section("donut", "dna-composition", "What the blocks look like", { span: 6, data, ...donutCentre(data, "blocks", (d) => BLOCK_CENTRES[d.label]) });
}

function clip(text, n = 160) {
  return defang(text.length > n ? `${text.slice(0, n)}…` : text);
}

function stringsSection(f) {
  if (!f.strings.strings.length) return null;
  const rows = f.strings.strings.map((s) => ({ text: clip(s.text), length: s.length, offset: s.offset, count: s.count }));
  return section("table", "dna-strings", "Longest printable strings", {
    span: 12,
    columns: [
      { key: "text", label: "String", type: "string" },
      { key: "length", label: "Length", type: "number", align: "right" },
      { key: "offset", label: "First at byte", type: "number", align: "right" },
      { key: "count", label: "Times", type: "number", align: "right" },
    ],
    rows, totalRows: f.strings.unique,
    note: `The ${rows.length} longest of ${fmtInt(f.strings.unique)} distinct ${f.strings.plausible ? "text-like " : ""}printable ASCII strings (${f.strings.minLength}+ characters${f.strings.plausible ? "; runs that are mostly symbols are skipped" : ""})${f.sampled ? " found in the sample" : ""}.`,
  });
}

/**
 * Sections of the "File DNA" tab. Never throws for odd input: a 0-byte file gets a short, honest version.
 * The shell calls fileDna(bytes, file, meta) where meta = {sampled, size, sampleBytes, slices} when `bytes` is a sample.
 */
function isNamedBlob(x) {
  return Boolean(x) && typeof x === "object" && typeof x.slice === "function" && !ArrayBuffer.isView(x);
}

export async function fileDna(input, fileInfo = {}, opts = {}) {
  const info = fileInfoOf(isNamedBlob(input) ? input : null, fileInfo);
  const f = await computeDna(input, info, { ...opts, blob: isNamedBlob(fileInfo) ? fileInfo : null });
  const sections = [kpiSection(f), entropyGauge(f), identitySection(f, info)];
  const body = f.size > 0;
  if (body) sections.push(histogramSection(f), classesSection(f), entropyLineSection(f), mapSection(f));
  // The name card sits beside the byte map (8 + 4), the magic header and the block mix share the next row (6 + 6).
  sections.push(nameSection(f, info));
  if (body) sections.push(hexSection(f), compositionSection(f), stringsSection(f));
  return sections.filter(Boolean);
}

function entropyGauge(f) {
  return section("gauge", "dna-entropy-gauge", "Entropy", {
    span: 4, value: Math.min(1, Math.max(0, f.entropy / 8)), label: `${round(f.entropy, 2)} of 8 bits per byte`, insight: f.meaning.text,
  });
}

/** Individual builders, reused by the binary story tab (media/binary.js). */
export const dnaParts = {
  histogramSection, classesSection, entropyLineSection, mapSection, hexSection, compositionSection, stringsSection, kpiSection, identitySection, nameSection,
};
