// Compressed containers this tool does not unpack (xz, bzip2, zstd, 7-Zip, RAR, CAB, ar): an honest report from
// the header and the bytes. It never claims text statistics, because the bytes are compressed data.

import { section } from "../../core/profile.js";
import { tr, msg } from "../../i18n/core.js";
import { fmtBytes, fmtInt, dec, kpi, readBytes, throwIfAborted, progress, MB } from "./util.js";

const SAMPLE_SLICE = MB;
const SAMPLES = 16;

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 4294967296;
const startsWith = (b, sig) => sig.every((v, i) => b[i] === v);
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));

const XZ_CHECK = { 0: msg("none"), 1: "CRC32", 4: "CRC64", 10: "SHA-256" };

function xzFacts(b) {
  const known = XZ_CHECK[b[7] & 15];
  return [{ k: tr("Integrity check"), v: known ? tr(known) : tr("type {id}", { id: b[7] & 15 }) }];
}

function bzip2Facts(b) {
  const level = b[3] - 48;
  return [{ k: tr("Block size"), v: tr("{size} kB (level {level})", { size: level * 100, level }) }];
}

function zstdContentSize(b, off, len) {
  if (len === 1) return b[off];
  if (len === 2) return u16(b, off) + 256;
  return len === 4 ? u32(b, off) : u64(b, off);
}

function zstdFacts(b) {
  const fhd = b[4];
  const single = (fhd >> 5) & 1;
  const dictBytes = [0, 1, 2, 4][fhd & 3];
  const pairs = [{ k: tr("Content checksum"), v: (fhd >> 2) & 1 ? tr("yes") : tr("no") }];
  if (!single) pairs.push({ k: tr("Window size"), v: fmtBytes((2 ** (10 + (b[5] >> 3))) * (1 + (b[5] & 7) / 8)) });
  if (dictBytes > 0) pairs.push({ k: tr("Dictionary"), v: tr("uses a dictionary") });
  const fcsLen = [single ? 1 : 0, 2, 4, 8][fhd >> 6];
  const off = 5 + (single ? 0 : 1) + dictBytes;
  if (fcsLen > 0 && off + fcsLen <= b.length) pairs.push({ k: tr("Unpacked size (declared)"), v: fmtBytes(zstdContentSize(b, off, fcsLen)) });
  return pairs;
}

function sevenZipFacts(b, size) {
  const pairs = [{ k: tr("Format version"), v: `${b[6]}.${b[7]}` }];
  if (b.length >= 32) {
    const hdrOff = u64(b, 12); const hdrSize = u64(b, 20);
    pairs.push({ k: tr("Header database"), v: hdrSize === 0 ? tr("empty archive") : tr("{size} at offset {offset}", { size: fmtBytes(hdrSize), offset: fmtInt(32 + hdrOff) }) });
    pairs.push({ k: tr("Packed data before the header"), v: fmtBytes(Math.min(hdrOff, size)) });
  }
  return pairs;
}

function rarFacts(b) {
  const v5 = b[6] === 1 && b[7] === 0;
  return [{ k: tr("Format"), v: v5 ? "RAR 5" : tr("RAR 1.5 to 4") }];
}

function cabFacts(b) {
  if (b.length < 36) return [];
  return [{ k: tr("Declared size"), v: fmtBytes(u32(b, 8)) }, { k: tr("Folders"), v: fmtInt(u16(b, 26)) }, { k: tr("Files"), v: fmtInt(u16(b, 28)) }];
}

/** Members of a Unix ar archive (Debian packages are ar archives): [{name, size}]. */
export function listAr(b, max = 5000) {
  const out = [];
  let pos = 8;
  while (pos + 60 <= b.length && out.length < max) {
    const name = String.fromCharCode(...b.subarray(pos, pos + 16)).trim().replace(/\/$/, "");
    const size = parseInt(String.fromCharCode(...b.subarray(pos + 48, pos + 58)).trim(), 10);
    if (!Number.isFinite(size) || String.fromCharCode(b[pos + 58], b[pos + 59]) !== "`\n") break;
    out.push({ name, size });
    pos += 60 + size + (size % 2);
  }
  return out;
}

function arFacts(b) {
  const members = listAr(b);
  if (members.length === 0) return [];
  const names = members.slice(0, 6).map((m) => m.name).join(", ");
  return [{ k: tr("Members"), v: fmtInt(members.length) }, { k: tr("First members"), v: names }];
}

const FORMATS = [
  { id: "xz", label: msg("XZ compressed data"), sig: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], facts: xzFacts },
  { id: "bzip2", label: msg("BZIP2 compressed data"), sig: ascii("BZh"), facts: bzip2Facts },
  { id: "zstd", label: msg("Zstandard compressed data"), sig: [0x28, 0xb5, 0x2f, 0xfd], facts: zstdFacts },
  { id: "7z", label: msg("7-Zip archive"), sig: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], facts: sevenZipFacts },
  { id: "rar", label: msg("RAR archive"), sig: ascii("Rar!\x1a\x07"), facts: rarFacts },
  { id: "cab", label: msg("Cabinet archive"), sig: ascii("MSCF"), facts: cabFacts },
  { id: "ar", label: msg("Unix ar archive"), sig: ascii("!<arch>\n"), facts: arFacts },
  { id: "lz4", label: msg("LZ4 compressed data"), sig: [0x04, 0x22, 0x4d, 0x18], facts: () => [] },
  { id: "lzip", label: msg("Lzip compressed data"), sig: ascii("LZIP"), facts: () => [] },
];

const EXT_IDS = { xz: "xz", txz: "xz", bz2: "bzip2", tbz2: "bzip2", tbz: "bzip2", zst: "zstd", tzst: "zstd", "7z": "7z", rar: "rar", cab: "cab", a: "ar", ar: "ar", deb: "ar", lz4: "lz4", lz: "lzip" };

/** Which container is this? By magic bytes only; `ext` is used for a name hint when the bytes are not recognised. */
export function identifyContainer(head) {
  return FORMATS.find((f) => startsWith(head, f.sig)) || null;
}

export function isContainerExt(ext) { return ext in EXT_IDS; }

async function sampleBytes(file) {
  if (file.size <= SAMPLES * SAMPLE_SLICE) return readBytes(file);
  const parts = [];
  for (let i = 0; i < SAMPLES; i++) {
    const start = Math.floor(((file.size - SAMPLE_SLICE) * i) / (SAMPLES - 1));
    parts.push(await readBytes(file, start, start + SAMPLE_SLICE));
  }
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

function entropyOf(bytes) {
  const hist = new Float64Array(256);
  for (let i = 0; i < bytes.length; i++) hist[bytes[i]]++;
  let h = 0;
  for (const c of hist) if (c > 0) { const p = c / bytes.length; h -= p * Math.log2(p); }
  return h;
}

function nameHint(fileName) {
  return /\.(tar\.(xz|bz2|zst|lz4|lz)|t(xz|bz2|bz|zst))$/i.test(fileName);
}

function noticeBody(label, hinted) {
  if (hinted) return tr("This tool reads ZIP, TAR and GZIP archives. {label} is a compressed container, so there are no text or file statistics to show. Below is what the header and the bytes say. The file name suggests a TAR archive inside; that is a guess from the name, the stream was not unpacked.", { label });
  return tr("This tool reads ZIP, TAR and GZIP archives. {label} is a compressed container, so there are no text or file statistics to show. Below is what the header and the bytes say.", { label });
}

function entropyTexts(bits) {
  const value = dec(bits, 2);
  if (bits > 7.9) return { hint: tr("of 8; close to random, which is what well-compressed or encrypted data looks like"), insight: tr("Entropy is {bits} bits per byte (close to random, which is what well-compressed or encrypted data looks like).", { bits: value }) };
  if (bits > 7) return { hint: tr("of 8; high, typical for compressed data"), insight: tr("Entropy is {bits} bits per byte (high, typical for compressed data).", { bits: value }) };
  return { hint: tr("of 8; lower than compressed data usually is"), insight: tr("Entropy is {bits} bits per byte (lower than compressed data usually is).", { bits: value }) };
}

/**
 * @param {File} file
 * @param {{label?:string}} info  detectKind() result, used only for the label of an unrecognised container
 */
export async function analyzeContainer(file, ctx, info = {}) {
  const head = await readBytes(file, 0, Math.min(file.size, 4096));
  const fmt = identifyContainer(head);
  const label = tr(fmt ? fmt.label : info.label || msg("compressed container"));
  progress(ctx, 0.3, tr("Sampling bytes"), { bytes: file.size });
  const sample = await sampleBytes(file);
  throwIfAborted(ctx);
  const bits = entropyOf(sample);
  const facts = fmt ? attemptFacts(fmt, head, file.size) : [];
  const entropy = entropyTexts(bits);
  const sections = [
    section("callout", "c-notice", tr("Not unpacked"), {
      span: 12, tone: "info", headline: tr("{label}: the contents were not opened.", { label }),
      body: noticeBody(label, nameHint(file.name)),
    }),
    section("kpis", "c-kpis", tr("What the bytes say"), { span: 12, items: [
      kpi(tr("Format"), label), kpi(tr("Size"), fmtBytes(file.size)), kpi(tr("Entropy"), tr("{bits} bits/byte", { bits: dec(bits, 2) }), { hint: entropy.hint }),
      kpi(tr("Bytes sampled"), fmtBytes(sample.length), { hint: file.size > sample.length ? tr("evenly spread over the file") : tr("the whole file") }),
    ] }),
  ];
  if (facts.length) sections.push(section("keyvalue", "c-facts", tr("What the header declares"), { span: 6, pairs: facts }));
  return {
    kind: "archive", title: file.name, subtitle: tr("{label} · {size} · not unpacked", { label, size: fmtBytes(file.size) }),
    headline: tr("{label}, {size}: a compressed container whose contents were not unpacked.", { label, size: fmtBytes(file.size) }),
    insights: [
      { text: entropy.insight, tone: "info" },
      { text: tr("No text, word or file statistics are shown: the bytes are compressed data, and inventing numbers for them would be wrong."), tone: "info" },
      ...facts.slice(0, 2).map((f) => ({ text: tr("{key}: {value}.", { key: f.k, value: f.v }), tone: "info" })),
    ],
    tabs: [{ id: "story", title: tr("Overview"), sections }],
    notes: [tr("Only ZIP, TAR and GZIP archives are unpacked. The File DNA tab shows byte statistics of the whole file.")],
  };
}

function attemptFacts(fmt, head, size) {
  try { return fmt.facts(head, size); } catch { return []; }
}
