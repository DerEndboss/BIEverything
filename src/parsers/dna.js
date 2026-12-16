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
import { dataUrlFromBytes, humanBytes, fmtInt, round, dec, listJoin, sentences, lowerEn, nameParts, fileInfoOf, defang, donutCentre, savedValue } from "./media/util.js";
import { tr, msg, locale } from "../i18n/core.js";

export { computeDna } from "./media/dnacore.js";

export function formatDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return tr("unknown");
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: "short", timeZone: "UTC" }).format(d);
  return `${weekday} ${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

function shortHash(sha) {
  return sha ? `${sha.slice(0, 8)}…${sha.slice(-8)}` : tr("not computed");
}

function kpiSection(f) {
  const empty = f.size === 0;
  const c = f.compress;
  return section("kpis", "dna-kpis", tr("File DNA"), {
    subtitle: f.sampled ? tr("Bytes measured on a {size} sample spread over the file; hash covers all of it", { size: humanBytes(f.sampleBytes) }) : tr("Measured on every byte of the file"),
    span: 12,
    items: [
      { label: tr("Size"), value: humanBytes(f.size), hint: tr("{n} bytes exactly", { n: fmtInt(f.size) }) },
      { label: "SHA-256", value: shortHash(f.sha256), hint: f.hashNote ? tr(f.hashNote) : tr("full hash in the fingerprint card") },
      { label: tr("Detected type"), value: tr(f.detected.label), hint: f.detected.mime },
      { label: tr("Entropy"), value: round(f.entropy, 3), unit: tr("bits/byte"), hint: tr("{meaning}, maximum is 8", { meaning: tr(f.meaning.label) }) },
      {
        label: tr("Compressibility"),
        value: empty ? 0 : savedValue(c.saved),
        unit: "%",
        hint: empty ? tr("nothing to compress") : tr("deflate saves this on {size} of the file", { size: humanBytes(c.sampleSize) }),
      },
      { label: tr("Distinct byte values"), value: `${f.distinct} / 256`, hint: empty ? tr("no bytes at all") : tr("of the 256 possible") },
    ],
  });
}

function extensionVerdict(f, name) {
  const parts = nameParts(name);
  const byName = detectKind({ name, size: 1 });
  if (!parts.ext) return { says: tr("no extension"), verdict: tr("No extension: the type comes from the content alone.") };
  if (f.size === 0) return { says: tr(byName.label), verdict: tr("Claims to be {label}, but there is no content to claim it with.", { label: lowerEn(tr(byName.label)) }) };
  if (f.detected.mismatch) return { says: tr(byName.label), verdict: tr("Mismatch: the bytes are {actual}, not {claimed}.", { actual: tr(f.detected.label), claimed: tr(byName.label) }) };
  return { says: byName.family === "unknown" ? `.${parts.ext}` : tr(byName.label), verdict: tr("Extension and content agree.") };
}

const ENCODING_LABELS = { ascii: msg("UTF-8 (every byte is plain ASCII)"), "utf-8": "UTF-8", "utf-16le": msg("UTF-16 little-endian"), "utf-16be": msg("UTF-16 big-endian"), "windows-1252": msg("Windows-1252 (not valid UTF-8)") };
const SOURCE_LABELS = { magic: msg("magic"), extension: msg("extension"), content: msg("content"), empty: msg("empty") };

/** One wording for the text encoding, the same one the text report uses: plain ASCII is UTF-8. */
export function encodingLabel(encoding) {
  return ENCODING_LABELS[encoding] ? tr(ENCODING_LABELS[encoding]) : String(encoding).toUpperCase();
}

function identitySection(f, info) {
  const pairs = [
    { k: "SHA-256", v: f.sha256 || tr("not computed") },
    { k: tr("Size"), v: tr("{n} bytes ({size})", { n: fmtInt(f.size), size: humanBytes(f.size) }) },
    { k: tr("Format"), v: `${tr(f.detected.label)} (${f.detected.mime})` },
    { k: tr("Identified by"), v: tr(SOURCE_LABELS[f.detected.source] || String(f.detected.source)) },
  ];
  if (f.detected.encoding) pairs.push({ k: tr("Text encoding"), v: encodingLabel(f.detected.encoding) });
  if (f.size > 0) {
    pairs.push({ k: tr("Byte distribution"), v: tr("chi-square {chi} (a perfectly random file lands near 255)", { chi: dec(f.chi, 1) }) });
    pairs.push({ k: tr("Mean entropy"), v: tr("{e} of 8 bits per byte", { e: dec(f.entropy, 4) }) });
  }
  if (info.mime && info.mime !== f.detected.mime) pairs.push({ k: tr("Browser-reported MIME"), v: info.mime });
  if (f.sampled) pairs.push({ k: tr("Sampling"), v: tr("entropy, histogram, strings and map use {sample} spread over {total}", { sample: humanBytes(f.sampleBytes), total: humanBytes(f.size) }) });
  if (f.hashNote) pairs.push({ k: tr("Hash note"), v: tr(f.hashNote) });
  return section("keyvalue", "dna-fingerprint", tr("Fingerprint"), { span: 8, pairs, insight: f.size === 0 ? tr("This is the SHA-256 of nothing. Every empty file on Earth has exactly this hash.") : undefined });
}

function lengthText(length, odd) {
  return odd ? tr("{n} characters, {odd} non-ASCII", { n: length, odd }) : tr("{n} characters", { n: length });
}

function nameSection(f, info) {
  const parts = nameParts(info.name);
  const v = extensionVerdict(f, info.name);
  const odd = [...parts.base].filter((c) => c.charCodeAt(0) > 127).length;
  const pairs = [
    { k: tr("File name"), v: parts.base || tr("(none)") },
    { k: tr("Stem"), v: parts.stem || tr("(none)") },
    { k: tr("Extension"), v: parts.ext ? `.${parts.extChain}` : tr("none") },
    { k: tr("Length"), v: lengthText(parts.base.length, odd) },
    { k: tr("Hidden file"), v: parts.base.startsWith(".") ? tr("yes (starts with a dot)") : tr("no") },
    { k: tr("Extension says"), v: v.says },
    { k: tr("Verdict"), v: v.verdict },
    { k: tr("Last modified"), v: formatDate(info.lastModified) },
  ];
  return section("keyvalue", "dna-name", tr("Name anatomy"), { span: 4, pairs, insight: f.detected.mismatch ? v.verdict : undefined });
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
  return section("bar", "dna-histogram", tr("Byte values"), {
    subtitle: tr("All 256 byte values grouped in eights (hex ranges)"), orientation: "v", span: 8, valueLabel: f.sampled ? tr("Bytes in sample") : tr("Bytes"), data,
    focus: peakGroup(data), insight: tr("{share}% of the bytes are printable ASCII or control characters; {distinct} of 256 values occur at all.", { share, distinct: f.distinct }),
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
  const data = BYTE_CLASSES.map((c) => ({ label: tr(c.label), value: f.classes[c.key], color: c.color })).filter((d) => d.value > 0);
  const centres = new Map(BYTE_CLASSES.map((c) => [tr(c.label), tr(c.centre)]));
  return section("donut", "dna-classes", tr("Byte classes"), {
    span: 4, data, ...donutCentre(data, tr("bytes"), (d) => centres.get(d.label)),
    subtitle: tr("Same colours as the byte map"),
  });
}

function entropyLineSection(f) {
  const points = f.blocks.map((b) => ({ x: Math.round((b.start + b.end) / 2), y: round(b.entropy, 3) }));
  const high = f.blocks.filter(isDenseBlock).length;
  const low = f.blocks.filter((b) => b.entropy < 1).length;
  const blocks = f.blocks.length;
  return section("line", "dna-entropy", tr("Entropy across the file"), {
    subtitle: f.sampled ? tr("{blocks} blocks, bits per byte at each position (sampled)", { blocks }) : tr("{blocks} blocks, bits per byte at each position", { blocks }), span: 12, xType: "linear", xLabel: tr("Position in file (bytes)"), yLabel: tr("bits per byte"), area: true,
    series: [{ name: tr("Entropy"), points }],
    insight: tr("{high} of {blocks} blocks look compressed or random (entropy as high as random data of the same block size), {low} are nearly constant (below 1 bit/byte).", { high, blocks, low }),
  });
}

function pixelText(f) {
  if (f.map.bytesPerCell < 1) return f.sampled ? tr("Each pixel is one byte of the sample.") : tr("Each pixel is one byte of the file.");
  const n = fmtInt(Math.round(f.map.bytesPerCell));
  return f.sampled ? tr("Each pixel is about {n} byte(s) of the sample.", { n }) : tr("Each pixel is about {n} byte(s) of the file.", { n });
}

function mapSection(f) {
  if (!f.map) return null;
  const legend = listJoin(BYTE_CLASSES.map((c) => tr("{colour} {name}", { colour: tr(c.word), name: tr(c.short) })));
  return section("image", "dna-bytemap", tr("Byte map"), {
    subtitle: tr("Hilbert curve: neighbouring bytes stay neighbours"), span: 8,
    dataUrl: dataUrlFromBytes(f.map.png, "image/png"),
    alt: tr("Hilbert curve byte map of the file. Colours: {legend}.", { legend }),
    caption: sentences(pixelText(f), byteMapKey()),
  });
}

function hexSection(f) {
  if (!f.size) return null;
  const rows = f.hexRows.map((r) => ({ k: r.offset, v: `${r.hex}   ${defang(r.ascii)}` }));
  return section("keyvalue", "dna-header", tr("Magic header"), { subtitle: tr("First 64 bytes"), span: 6, pairs: [{ k: tr("Signature"), v: tr(f.detected.label) }, ...rows] });
}

// [composition key, label, donut centre caption]
const BLOCK_KINDS = [
  ["empty", msg("Empty (zeros)"), msg("empty")],
  ["text", msg("Text-like"), msg("text-like")],
  ["structured", msg("Structured binary"), msg("structured")],
  ["dense", msg("Compressed or random"), msg("random-like")],
];

function compositionSection(f) {
  if (!f.size) return null;
  const t = f.composition;
  const data = BLOCK_KINDS.filter(([key]) => t[key] > 0).map(([key, label]) => ({ label: tr(label), value: t[key] }));
  const centres = new Map(BLOCK_KINDS.map(([, label, centre]) => [tr(label), tr(centre)]));
  return section("donut", "dna-composition", tr("What the blocks look like"), { span: 6, data, ...donutCentre(data, tr("blocks"), (d) => centres.get(d.label)) });
}

function clip(text, n = 160) {
  return defang(text.length > n ? `${text.slice(0, n)}…` : text);
}

function stringsNote(f, shown) {
  const vars = { shown, unique: fmtInt(f.strings.unique), min: f.strings.minLength };
  if (f.strings.plausible) return f.sampled ? tr("The {shown} longest of {unique} distinct text-like printable ASCII strings ({min}+ characters; runs that are mostly symbols are skipped) found in the sample.", vars) : tr("The {shown} longest of {unique} distinct text-like printable ASCII strings ({min}+ characters; runs that are mostly symbols are skipped).", vars);
  return f.sampled ? tr("The {shown} longest of {unique} distinct printable ASCII strings ({min}+ characters) found in the sample.", vars) : tr("The {shown} longest of {unique} distinct printable ASCII strings ({min}+ characters).", vars);
}

function stringsSection(f) {
  if (!f.strings.strings.length) return null;
  const rows = f.strings.strings.map((s) => ({ text: clip(s.text), length: s.length, offset: s.offset, count: s.count }));
  return section("table", "dna-strings", tr("Longest printable strings"), {
    span: 12,
    columns: [
      { key: "text", label: tr("String"), type: "string" },
      { key: "length", label: tr("Length"), type: "number", align: "right" },
      { key: "offset", label: tr("First at byte"), type: "number", align: "right" },
      { key: "count", label: tr("Times"), type: "number", align: "right" },
    ],
    rows, totalRows: f.strings.unique,
    note: stringsNote(f, rows.length),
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
  return section("gauge", "dna-entropy-gauge", tr("Entropy"), {
    span: 4, value: Math.min(1, Math.max(0, f.entropy / 8)), label: tr("{e} of 8 bits per byte", { e: dec(f.entropy, 2) }), insight: tr(f.meaning.text),
  });
}

/** Individual builders, reused by the binary story tab (media/binary.js). */
export const dnaParts = {
  histogramSection, classesSection, entropyLineSection, mapSection, hexSection, compositionSection, stringsSection, kpiSection, identitySection, nameSection,
};
