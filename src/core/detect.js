// detectKind: magic bytes first, then file extension, then content sniffing. Only the head bytes are needed.
//
// Result: { kind, mime, label, ext, family, detectedExt, source, encoding?, lang? }
//   kind        one of KINDS in profile.js: tabular|pdf|text|image|audio|video|archive|binary|empty
//   ext         the extension of the file NAME (lowercase, may be "")
//   detectedExt canonical extension of the detected format (may differ from ext: a renamed file)
//   family      finer type: png, jpeg, gif, webp, svg, zip, docx, xlsx, pptx, odt, epub, jar, apk, gz, tar, 7z, rar,
//               mp3, wav, flac, ogg, m4a, mp4, mov, webm, mkv, sqlite, elf, pe, macho, wasm, font, csv, tsv, ndjson,
//               json, xml, html, markdown, yaml, code, log, plain, ...
//   source      'magic' | 'extension' | 'content' | 'empty'
// Recommended head size: 8192 bytes or more (tar needs 262, zip classification profits from more).

import { msg, tr } from "../i18n/core.js";

const bytesOf = (...codes) => codes;
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));

/** A label with holes: kept as template + values until finish() words it in the current language. */
function named(info, labelKey, labelVars) {
  return { ...info, labelKey, labelVars };
}

function make(kind, mime, label, detectedExt, family) {
  return { kind, mime, label, detectedExt, family: family || detectedExt };
}

const img = (mime, label, ext, family) => make("image", mime, label, ext, family);
const aud = (mime, label, ext, family) => make("audio", mime, label, ext, family);
const vid = (mime, label, ext, family) => make("video", mime, label, ext, family);
const arc = (mime, label, ext, family) => make("archive", mime, label, ext, family);
const bin = (mime, label, ext, family) => make("binary", mime, label, ext, family);

/** Signature table: { sig, off, info }. Checked in order, first hit wins. */
const SIGNATURES = [
  { sig: ascii("%PDF-"), off: 0, info: make("pdf", "application/pdf", msg("PDF document"), "pdf") },
  { sig: bytesOf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), off: 0, info: img("image/png", msg("PNG image"), "png") },
  { sig: bytesOf(0xff, 0xd8, 0xff), off: 0, info: img("image/jpeg", msg("JPEG image"), "jpg", "jpeg") },
  { sig: ascii("GIF87a"), off: 0, info: img("image/gif", msg("GIF image"), "gif") },
  { sig: ascii("GIF89a"), off: 0, info: img("image/gif", msg("GIF image"), "gif") },
  { sig: ascii("8BPS"), off: 0, info: img("image/vnd.adobe.photoshop", msg("Photoshop document"), "psd") },
  { sig: bytesOf(0x49, 0x49, 0x2a, 0x00), off: 0, info: img("image/tiff", msg("TIFF image"), "tiff") },
  { sig: bytesOf(0x4d, 0x4d, 0x00, 0x2a), off: 0, info: img("image/tiff", msg("TIFF image"), "tiff") },
  { sig: ascii("DDS "), off: 0, info: img("image/vnd.ms-dds", msg("DirectDraw surface texture"), "dds") },
  { sig: bytesOf(0xff, 0x0a), off: 0, info: img("image/jxl", msg("JPEG XL image"), "jxl") },
  { sig: bytesOf(0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20), off: 0, info: img("image/jxl", msg("JPEG XL image"), "jxl") },
  { sig: bytesOf(0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20), off: 0, info: img("image/jp2", msg("JPEG 2000 image"), "jp2") },
  { sig: bytesOf(0x00, 0x00, 0x02, 0x00), off: 0, info: img("image/x-icon", msg("Windows cursor"), "cur", "ico") },
  { sig: ascii("fLaC"), off: 0, info: aud("audio/flac", msg("FLAC audio"), "flac") },
  { sig: ascii("MThd"), off: 0, info: aud("audio/midi", msg("MIDI sequence"), "mid", "midi") },
  { sig: ascii("#!AMR"), off: 0, info: aud("audio/amr", msg("AMR audio"), "amr") },
  { sig: bytesOf(0x46, 0x4c, 0x56, 0x01), off: 0, info: vid("video/x-flv", msg("Flash video"), "flv") },
  { sig: bytesOf(0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11), off: 0, info: vid("video/x-ms-asf", msg("Windows Media (ASF)"), "wmv", "asf") },
  { sig: ascii("PK\x05\x06"), off: 0, info: arc("application/zip", msg("ZIP archive (empty)"), "zip") },
  { sig: bytesOf(0x1f, 0x8b), off: 0, info: arc("application/gzip", msg("GZIP compressed data"), "gz") },
  { sig: ascii("BZh"), off: 0, check: (h) => h[3] >= 0x31 && h[3] <= 0x39, info: arc("application/x-bzip2", msg("BZIP2 compressed data"), "bz2") },
  { sig: bytesOf(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00), off: 0, info: arc("application/x-xz", msg("XZ compressed data"), "xz") },
  { sig: bytesOf(0x28, 0xb5, 0x2f, 0xfd), off: 0, info: arc("application/zstd", msg("Zstandard compressed data"), "zst") },
  { sig: bytesOf(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c), off: 0, info: arc("application/x-7z-compressed", msg("7-Zip archive"), "7z") },
  { sig: ascii("Rar!\x1a\x07"), off: 0, info: arc("application/vnd.rar", msg("RAR archive"), "rar") },
  { sig: ascii("MSCF"), off: 0, info: arc("application/vnd.ms-cab-compressed", msg("Cabinet archive"), "cab") },
  { sig: ascii("!<arch>\n"), off: 0, info: arc("application/x-archive", msg("Unix ar archive"), "a", "ar") },
  { sig: ascii("ustar"), off: 257, info: arc("application/x-tar", msg("TAR archive"), "tar") },
  { sig: bytesOf(0x7f, 0x45, 0x4c, 0x46), off: 0, info: bin("application/x-elf", msg("ELF executable"), "elf") },
  { sig: bytesOf(0x00, 0x61, 0x73, 0x6d), off: 0, info: bin("application/wasm", msg("WebAssembly module"), "wasm") },
  { sig: ascii("SQLite format 3\0"), off: 0, info: bin("application/vnd.sqlite3", msg("SQLite database"), "sqlite") },
  { sig: bytesOf(0xfe, 0xed, 0xfa, 0xce), off: 0, info: bin("application/x-mach-binary", msg("Mach-O binary (32-bit)"), "macho") },
  { sig: bytesOf(0xfe, 0xed, 0xfa, 0xcf), off: 0, info: bin("application/x-mach-binary", msg("Mach-O binary (64-bit)"), "macho") },
  { sig: bytesOf(0xce, 0xfa, 0xed, 0xfe), off: 0, info: bin("application/x-mach-binary", msg("Mach-O binary (32-bit)"), "macho") },
  { sig: bytesOf(0xcf, 0xfa, 0xed, 0xfe), off: 0, info: bin("application/x-mach-binary", msg("Mach-O binary (64-bit)"), "macho") },
  { sig: ascii("wOFF"), off: 0, info: bin("font/woff", msg("WOFF web font"), "woff", "font") },
  { sig: ascii("wOF2"), off: 0, info: bin("font/woff2", msg("WOFF2 web font"), "woff2", "font") },
  { sig: ascii("OTTO"), off: 0, check: sfntTables, info: bin("font/otf", msg("OpenType font (CFF)"), "otf", "font") },
  { sig: ascii("ttcf"), off: 0, info: bin("font/collection", msg("TrueType font collection"), "ttc", "font") },
  { sig: ascii("true"), off: 0, check: sfntTables, info: bin("font/ttf", msg("TrueType font"), "ttf", "font") },
  { sig: bytesOf(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1), off: 0, info: bin("application/x-ole-storage", msg("Legacy Office (OLE2) document"), "doc", "ole") },
  { sig: ascii("dex\n03"), off: 0, info: bin("application/vnd.android.dex", msg("Android Dalvik executable"), "dex") },
];

// ---------- content classifiers that need more than a fixed signature ----------

function sfntTables(h) {
  const n = h.length >= 6 ? (h[4] << 8) | h[5] : 0;
  return n > 0 && n < 64;
}

function detectRiff(h) {
  if (!matches(h, 0, ascii("RIFF"))) return null;
  const form = String.fromCharCode(h[8], h[9], h[10], h[11]);
  if (form === "WEBP") return img("image/webp", msg("WebP image"), "webp");
  if (form === "WAVE") return aud("audio/wav", msg("WAV audio"), "wav");
  if (form === "AVI ") return vid("video/x-msvideo", msg("AVI video"), "avi");
  const info = bin("application/octet-stream", `RIFF container (${form.trim() || "unknown"})`, "riff");
  return form.trim() ? named(info, msg("RIFF container ({form})"), { form: form.trim() }) : named(info, msg("RIFF container (unknown)"));
}

const FTYP_IMAGE = { heic: msg("HEIC image"), heix: msg("HEIC image"), hevc: msg("HEIC image"), mif1: msg("HEIF image"), msf1: msg("HEIF image"), avif: msg("AVIF image"), avis: msg("AVIF image") };
const FTYP_AUDIO = ["m4a ", "m4b ", "m4p ", "f4a "];

function detectFtyp(h) {
  if (!matches(h, 4, ascii("ftyp"))) return null;
  const brand = String.fromCharCode(h[8], h[9], h[10], h[11]);
  if (FTYP_IMAGE[brand]) return img(brand.startsWith("av") ? "image/avif" : "image/heic", FTYP_IMAGE[brand], brand.startsWith("av") ? "avif" : "heic");
  if (FTYP_AUDIO.includes(brand.toLowerCase())) return aud("audio/mp4", msg("M4A audio"), "m4a");
  if (brand === "qt  ") return vid("video/quicktime", msg("QuickTime video"), "mov");
  if (brand.startsWith("3g")) return vid("video/3gpp", msg("3GPP video"), "3gp");
  return vid("video/mp4", msg("MP4 video"), "mp4");
}

function detectEbml(h) {
  if (!matches(h, 0, bytesOf(0x1a, 0x45, 0xdf, 0xa3))) return null;
  const probe = latin1(h, 0, Math.min(h.length, 128));
  if (probe.includes("webm")) return vid("video/webm", msg("WebM video"), "webm");
  return vid("video/x-matroska", msg("Matroska video"), "mkv");
}

function detectOgg(h) {
  if (!matches(h, 0, ascii("OggS"))) return null;
  const probe = latin1(h, 0, Math.min(h.length, 128));
  if (probe.includes("OpusHead")) return aud("audio/ogg", msg("Ogg Opus audio"), "opus", "ogg");
  if (probe.includes("theora")) return vid("video/ogg", msg("Ogg Theora video"), "ogv", "ogg");
  if (probe.includes("vorbis")) return aud("audio/ogg", msg("Ogg Vorbis audio"), "ogg");
  if (probe.includes("FLAC")) return aud("audio/ogg", msg("Ogg FLAC audio"), "oga", "ogg");
  return aud("audio/ogg", msg("Ogg container"), "ogg");
}

// MPEG audio bitrate tables (kbit/s) indexed [version-class][layer-1][index]; version-class 0 = MPEG1, 1 = MPEG2/2.5.
const MPEG_BITRATES = [
  [[0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]],
  [[0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]],
];
const MPEG_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function mpegHeaderFields(h, o) {
  if (o + 4 > h.length || h[o] !== 0xff || (h[o + 1] & 0xe0) !== 0xe0) return null;
  const version = (h[o + 1] >> 3) & 3;
  const layer = 4 - ((h[o + 1] >> 1) & 3);
  const bitrateIdx = h[o + 2] >> 4;
  const rateIdx = (h[o + 2] >> 2) & 3;
  const bad = version === 1 || layer === 4 || bitrateIdx === 0 || bitrateIdx === 15 || rateIdx === 3;
  return bad ? null : { version, layer, bitrateIdx, rateIdx, pad: (h[o + 2] >> 1) & 1 };
}

/** Length of the MPEG audio frame at `o`, or 0 when the header is invalid. */
export function mpegFrameLength(h, o) {
  const f = mpegHeaderFields(h, o);
  if (!f) return 0;
  const bitrate = MPEG_BITRATES[f.version === 3 ? 0 : 1][f.layer - 1][f.bitrateIdx] * 1000;
  const rate = MPEG_RATES[f.version][f.rateIdx];
  if (f.layer === 1) return (Math.floor((12 * bitrate) / rate) + f.pad) * 4;
  const slots = f.layer === 3 && f.version !== 3 ? 72 : 144;
  return Math.floor((slots * bitrate) / rate) + f.pad;
}

function hasFrameSync(h) {
  const utf16Bom = h[1] === 0xfe && h[3] === 0; // UTF-16LE byte order mark followed by ASCII text
  return h.length >= 4 && h[0] === 0xff && (h[1] & 0xe0) === 0xe0 && !utf16Bom;
}

function detectFrameSync(h) {
  if (!hasFrameSync(h)) return null;
  if (((h[1] >> 1) & 3) === 0) return (h[1] & 0xf6) === 0xf0 ? aud("audio/aac", msg("AAC audio (ADTS)"), "aac") : null;
  const len = mpegFrameLength(h, 0);
  const chained = len > 0 && (len + 4 > h.length || mpegFrameLength(h, len) > 0);
  return chained ? aud("audio/mpeg", msg("MP3 audio"), "mp3") : null;
}

function detectAudioFrame(h) {
  if (matches(h, 0, ascii("ID3"))) return aud("audio/mpeg", msg("MP3 audio"), "mp3");
  const sync = detectFrameSync(h);
  if (sync) return sync;
  const aiff = matches(h, 0, ascii("FORM")) && ["AIFF", "AIFC"].includes(latin1(h, 8, 4));
  return aiff ? aud("audio/aiff", msg("AIFF audio"), "aiff") : null;
}

function detectBmpIco(h) {
  if (matches(h, 0, ascii("BM")) && h.length >= 18 && [12, 40, 52, 56, 64, 108, 124].includes(le32(h, 14))) {
    return img("image/bmp", msg("BMP image"), "bmp");
  }
  if (matches(h, 0, bytesOf(0, 0, 1, 0)) && h.length >= 6 && le16(h, 4) > 0 && le16(h, 4) < 256) {
    return img("image/x-icon", msg("Windows icon"), "ico");
  }
  return null;
}

function detectPe(h) {
  if (!matches(h, 0, ascii("MZ")) || h.length < 64 || le32(h, 60) >= 1 << 24) return null;
  const pe = le32(h, 60);
  const isPe = pe > 0 && pe + 4 <= h.length && matches(h, pe, ascii("PE\0\0"));
  return bin("application/vnd.microsoft.portable-executable", isPe ? msg("Windows executable (PE)") : msg("DOS/Windows executable (MZ)"), "exe", "pe");
}

function detectPeOrJava(h) {
  const pe = detectPe(h);
  if (pe) return pe;
  if (!matches(h, 0, bytesOf(0xca, 0xfe, 0xba, 0xbe))) return null;
  if (h.length >= 8 && be16(h, 6) >= 45) return bin("application/java-vm", msg("Java class file"), "class", "java-class");
  return bin("application/x-mach-binary", msg("Mach-O universal binary"), "macho");
}

const ZIP_ENTRY_NAME_LIMIT = 400;

/** Names of the local file headers found in the head (best effort). */
export function zipEntryNames(h) {
  const names = [];
  let pos = nextLocalHeader(h, 0);
  while (pos >= 0 && pos + 30 <= h.length && names.length < ZIP_ENTRY_NAME_LIMIT) {
    const flags = le16(h, pos + 6);
    const csize = le32(h, pos + 18);
    const nameLen = le16(h, pos + 26);
    const dataStart = pos + 30 + nameLen + le16(h, pos + 28);
    if (pos + 30 + nameLen > h.length) break;
    names.push(latin1(h, pos + 30, nameLen));
    pos = nextLocalHeader(h, (flags & 8) === 0 && csize > 0 ? dataStart + csize : dataStart);
  }
  return names;
}

function nextLocalHeader(h, from) {
  for (let i = from; i + 4 <= h.length; i += 1) {
    if (h[i] === 0x50 && h[i + 1] === 0x4b && h[i + 2] === 3 && h[i + 3] === 4) return i;
  }
  return -1;
}

const OFFICE_FAMILIES = [
  ["word/", "docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", msg("Word document (DOCX)"), "archive"],
  ["xl/", "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", msg("Excel workbook (XLSX)"), "tabular"],
  ["ppt/", "pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", msg("PowerPoint deck (PPTX)"), "archive"],
];

const OPEN_DOC = {
  "application/vnd.oasis.opendocument.text": ["odt", msg("OpenDocument text (ODT)")],
  "application/vnd.oasis.opendocument.spreadsheet": ["ods", msg("OpenDocument spreadsheet (ODS)")],
  "application/vnd.oasis.opendocument.presentation": ["odp", msg("OpenDocument presentation (ODP)")],
  "application/epub+zip": ["epub", msg("EPUB e-book")],
};

function fromMimetypeEntry(h, names) {
  if (names[0] !== "mimetype") return null;
  const m = latin1(h, 30 + "mimetype".length, 80);
  const key = Object.keys(OPEN_DOC).find((k) => m.startsWith(k));
  if (!key) return null;
  const [ext, label] = OPEN_DOC[key];
  return arc(key, label, ext);
}

const ZIP_EXT = { docx: 0, xlsx: 1, pptx: 2 };

function classifyZip(h, name) {
  const names = zipEntryNames(h);
  const open = fromMimetypeEntry(h, names);
  if (open) return open;
  const fileExt = extOf(name);
  const hit = OFFICE_FAMILIES.find(([prefix]) => names.some((n) => n.startsWith(prefix)))
    || (fileExt in ZIP_EXT && names.some((n) => n === "[Content_Types].xml") ? OFFICE_FAMILIES[ZIP_EXT[fileExt]] : null);
  if (hit) return make(hit[4], hit[2], hit[3], hit[1]);
  if (names.some((n) => n.startsWith("META-INF/MANIFEST.MF") || n.endsWith(".class"))) {
    return arc("application/java-archive", msg("Java archive (JAR)"), "jar");
  }
  if (names.includes("AndroidManifest.xml")) return arc("application/vnd.android.package-archive", msg("Android package (APK)"), "apk");
  if (fileExt === "epub" && names[0] === "mimetype") return arc("application/epub+zip", msg("EPUB e-book"), "epub");
  return arc("application/zip", msg("ZIP archive"), "zip");
}

function detectZip(h, name) {
  return matches(h, 0, ascii("PK\x03\x04")) ? classifyZip(h, name) : null;
}

const OLE_MAGIC = bytesOf(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
const OLE_MIME = "application/x-ole-storage";
const OOXML_EXT = new Set(["xlsx", "xlsm", "docx", "docm", "pptx", "pptm"]);

/** True when the bytes hold `text` as UTF-16LE: how OLE2 directories spell their stream names. */
export function hasUtf16Name(h, text) {
  const needle = Array.from(text, (c) => c.charCodeAt(0));
  const last = h.length - needle.length * 2;
  for (let i = 0; i <= last; i += 2) {
    let k = 0;
    while (k < needle.length && h[i + k * 2] === needle[k] && h[i + k * 2 + 1] === 0) k += 1;
    if (k === needle.length) return true;
  }
  return false;
}

/**
 * OLE2 (compound file) containers: .xls is a spreadsheet, a password-protected .xlsx/.docx/.pptx is an OLE2 wrapper around an
 * encrypted package ("EncryptedPackage" stream), everything else stays a legacy Office document.
 */
function detectOle(h, name) {
  if (!matches(h, 0, OLE_MAGIC)) return null;
  const ext = extOf(name);
  if (hasUtf16Name(h, "EncryptedPackage")) return bin(OLE_MIME, msg("Password-protected Office file"), OOXML_EXT.has(ext) ? ext : "xlsx", "ole-encrypted");
  if (ext === "xls") return make("tabular", "application/vnd.ms-excel", msg("Excel 97-2003 workbook"), "xls");
  return bin(OLE_MIME, msg("Legacy Office (OLE2) document"), "doc", "ole");
}

function detectMagic(h, name) {
  const specials = [detectRiff, detectFtyp, detectEbml, detectOgg, detectBmpIco, detectPeOrJava];
  for (const fn of specials) {
    const hit = fn(h);
    if (hit) return hit;
  }
  return detectZip(h, name) || detectOle(h, name) || detectBySignature(h);
}

function detectBySignature(h) {
  for (const s of SIGNATURES) if (matches(h, s.off, s.sig) && (!s.check || s.check(h))) return s.info;
  if (isTrueTypeHead(h)) return bin("font/ttf", msg("TrueType font"), "ttf", "font");
  return detectAudioFrame(h) || detectPdfLate(h);
}

function isTrueTypeHead(h) {
  return matches(h, 0, bytesOf(0, 1, 0, 0)) && h.length >= 12 && be16(h, 4) > 0 && be16(h, 4) < 64;
}

function detectPdfLate(h) {
  const probe = latin1(h, 0, Math.min(h.length, 1024));
  return probe.includes("%PDF-") ? make("pdf", "application/pdf", msg("PDF document"), "pdf") : null;
}

// ---------- byte helpers ----------
function matches(h, off, sig) {
  if (off + sig.length > h.length) return false;
  for (let i = 0; i < sig.length; i += 1) if (h[off + i] !== sig[i]) return false;
  return true;
}
function latin1(h, start, len) {
  let s = "";
  const end = Math.min(h.length, start + len);
  for (let i = start; i < end; i += 1) s += String.fromCharCode(h[i]);
  return s;
}
function le16(h, o) { return o + 2 <= h.length ? h[o] | (h[o + 1] << 8) : 0; }
function le32(h, o) { return o + 4 <= h.length ? (h[o] | (h[o + 1] << 8) | (h[o + 2] << 16) | (h[o + 3] << 24)) >>> 0 : 0; }
function be16(h, o) { return o + 2 <= h.length ? (h[o] << 8) | h[o + 1] : 0; }

function extOf(name) {
  const base = String(name || "").split(/[\\/]/).pop();
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

// ---------- text decoding and classification ----------

const CONTROL_OK = new Set([9, 10, 12, 13, 27]);

function controlRatio(h, len) {
  let bad = 0;
  for (let i = 0; i < len; i += 1) {
    const b = h[i];
    if (b === 0 || (b < 32 && !CONTROL_OK.has(b)) || b === 127) bad += 1;
  }
  return len ? bad / len : 0;
}

function utf16Guess(h, len) {
  if (len < 4) return null;
  const n = Math.min(len, 4096) & ~1;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < n; i += 2) {
    if (h[i] === 0) evenZero += 1;
    if (h[i + 1] === 0) oddZero += 1;
  }
  const half = n / 2;
  if (oddZero > half * 0.3 && evenZero < half * 0.05) return "utf-16le";
  if (evenZero > half * 0.3 && oddZero < half * 0.05) return "utf-16be";
  return null;
}

function bomEncoding(h) {
  if (matches(h, 0, bytesOf(0xef, 0xbb, 0xbf))) return ["utf-8", 3];
  if (matches(h, 0, bytesOf(0xff, 0xfe))) return ["utf-16le", 2];
  if (matches(h, 0, bytesOf(0xfe, 0xff))) return ["utf-16be", 2];
  return [null, 0];
}

function tryDecode(h, encoding, skip) {
  try {
    const dec = new TextDecoder(encoding, { fatal: true });
    return dec.decode(h.subarray(skip, Math.min(h.length, 65536)), { stream: true });
  } catch {
    return null;
  }
}

/** @returns {{text:string, encoding:string}|null}  null = not text */
export function decodeText(h) {
  if (!h || h.length === 0) return null;
  const len = Math.min(h.length, 65536);
  const [bom, skip] = bomEncoding(h);
  const enc16 = bom && bom.startsWith("utf-16") ? bom : utf16Guess(h, len);
  if (enc16) {
    const text = tryDecode(h, enc16, bom ? skip : 0);
    return text !== null ? { text, encoding: enc16 } : null;
  }
  return decodeEightBit(h, len, skip);
}

function decodeEightBit(h, len, skip) {
  const ratio = controlRatio(h, len);
  if (ratio > 0.02) return null;
  const utf8 = tryDecode(h, "utf-8", skip);
  if (utf8 !== null) return { text: utf8, encoding: isPureAscii(h, len) ? "ascii" : "utf-8" };
  if (ratio > 0.005) return null;
  return { text: new TextDecoder("windows-1252").decode(h.subarray(0, len)), encoding: "windows-1252" };
}

function isPureAscii(h, len) {
  for (let i = 0; i < len; i += 1) if (h[i] > 127) return false;
  return true;
}

const CODE_LANG = {
  js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JavaScript (JSX)", ts: "TypeScript", tsx: "TypeScript (TSX)",
  py: "Python", rb: "Ruby", go: "Go", rs: "Rust", java: "Java", kt: "Kotlin", swift: "Swift", c: "C", h: "C header",
  cpp: "C++", cc: "C++", hpp: "C++ header", cs: "C#", php: "PHP", sh: "Shell", bash: "Shell", zsh: "Shell", ps1: "PowerShell",
  bat: "Batch", sql: "SQL", lua: "Lua", r: "R", pl: "Perl", scala: "Scala", dart: "Dart", vue: "Vue", svelte: "Svelte",
  css: "CSS", scss: "SCSS", less: "Less", gd: "GDScript", tscn: "Godot scene", glsl: "GLSL", zig: "Zig", ex: "Elixir", hs: "Haskell",
};

const TEXT_EXT = {
  csv: ["csv", "tabular"], tsv: ["tsv", "tabular"], tab: ["tsv", "tabular"], ndjson: ["ndjson", "tabular"], jsonl: ["ndjson", "tabular"],
  json: ["json", "text"], geojson: ["json", "text"], map: ["json", "text"],
  html: ["html", "text"], htm: ["html", "text"], xhtml: ["html", "text"],
  xml: ["xml", "text"], rss: ["xml", "text"], atom: ["xml", "text"], xsd: ["xml", "text"], xsl: ["xml", "text"], plist: ["xml", "text"],
  md: ["markdown", "text"], markdown: ["markdown", "text"], mdx: ["markdown", "text"],
  txt: ["plain", "text"], text: ["plain", "text"], log: ["log", "text"], rtf: ["rtf", "text"], tex: ["tex", "text"],
  yaml: ["yaml", "text"], yml: ["yaml", "text"], toml: ["config", "text"], ini: ["config", "text"], cfg: ["config", "text"],
  conf: ["config", "text"], env: ["config", "text"], properties: ["config", "text"],
};

const FAMILY_MIME = {
  csv: ["text/csv", msg("CSV table")], tsv: ["text/tab-separated-values", msg("TSV table")], ndjson: ["application/x-ndjson", msg("NDJSON records")],
  json: ["application/json", "JSON"], html: ["text/html", msg("HTML document")], xml: ["application/xml", msg("XML document")],
  markdown: ["text/markdown", msg("Markdown text")], plain: ["text/plain", msg("Plain text")], log: ["text/plain", msg("Log file")],
  rtf: ["application/rtf", msg("Rich Text Format")], tex: ["application/x-tex", msg("TeX source")], yaml: ["application/yaml", "YAML"],
  config: ["text/plain", msg("Configuration file")], code: ["text/plain", msg("Source code")], svg: ["image/svg+xml", msg("SVG vector image")],
};

const firstChars = (text, n = 400) => text.replace(/^\uFEFF/, "").trimStart().slice(0, n);

function jsonShape(text) {
  const t = firstChars(text, 2000);
  if (t[0] === "[") {
    const next = t.slice(1).trimStart()[0];
    return next === "{" ? "array-of-objects" : "array";
  }
  return t[0] === "{" ? "object" : null;
}

function looksNdjson(text, truncated) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (truncated) lines.pop();
  if (lines.length < 2) return false;
  return lines.slice(0, 20).every((l) => /^\{.*\}\s*$/.test(l));
}

function countDelimiter(line, d) {
  let n = 0;
  let quoted = false;
  for (const c of line) {
    if (c === '"') quoted = !quoted;
    else if (c === d && !quoted) n += 1;
  }
  return n;
}

/** Returns the delimiter when the lines look like a table, else null. */
export function sniffDelimiter(text, truncated, minLines = 2) {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (truncated) lines.pop();
  const sample = lines.slice(0, 40);
  if (sample.length < minLines) return null;
  let best = null;
  let bestScore = 0;
  for (const d of [",", "\t", ";", "|"]) {
    const counts = sample.map((l) => countDelimiter(l, d));
    const modal = mode(counts);
    const share = counts.filter((c) => c === modal).length / counts.length;
    const needed = sample.length >= 3 ? 1 : 2;
    if (modal >= needed && share >= 0.9 && modal * share > bestScore) { best = d; bestScore = modal * share; }
  }
  return best;
}

function mode(arr) {
  const freq = new Map();
  for (const v of arr) freq.set(v, (freq.get(v) || 0) + 1);
  let best = 0;
  let bestN = -1;
  for (const [v, n] of freq) if (n > bestN || (n === bestN && v > best)) { best = v; bestN = n; }
  return best;
}

const LOG_LINE = /^\s*(\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|\[?\d{2}\/\w{3}\/\d{4}|\w{3}\s+\d{1,2} \d{2}:\d{2}:\d{2})/;

function looksLog(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 30);
  return lines.length >= 3 && lines.filter((l) => LOG_LINE.test(l)).length / lines.length >= 0.6;
}

function looksMarkdown(text) {
  return /^#{1,6} \S/m.test(text) || /^```/m.test(text) || /\[[^\]]+\]\([^)]+\)/.test(text) || /^\s*[-*] \S.*\n\s*[-*] \S/m.test(text);
}

const CODE_START = /^(#!|import |export |from \w+ import |def |class |function |const |let |var |#include|package |using |public |fn |SELECT |CREATE TABLE)/m;

function markupFamily(t) {
  if (/^<svg[\s>]/i.test(t) || (/^<\?xml/i.test(t) && /<svg[\s>]/i.test(t))) return "svg";
  if (/^<!doctype html|^<html[\s>]/i.test(t)) return "html";
  if (/^<\?xml|^<[A-Za-z][\w:-]*[\s>]/.test(t)) return /<(html|body|div|p|head)[\s>]/i.test(t) ? "html" : "xml";
  return null;
}

function contentFamily(text, truncated) {
  const t = firstChars(text);
  const shape = jsonShape(text);
  if (shape === "array-of-objects") return "json-array";
  if (shape) return looksNdjson(text, truncated) ? "ndjson" : "json";
  const markup = markupFamily(t);
  if (markup) return markup;
  const delimiter = sniffDelimiter(text, truncated);
  if (delimiter) return delimiter === "\t" ? "tsv" : "csv";
  if (looksLog(text)) return "log";
  if (CODE_START.test(t)) return "code";
  if (looksMarkdown(text)) return "markdown";
  return "plain";
}

const TABULAR_FAMILIES = new Set(["csv", "tsv", "ndjson", "json-array"]);

function textInfo(family, name, decoded, extraLang) {
  const [mime, label] = FAMILY_MIME[family] || FAMILY_MIME.plain;
  let kind = "text";
  if (TABULAR_FAMILIES.has(family)) kind = "tabular";
  else if (family === "svg") kind = "image";
  const realFamily = family === "json-array" ? "json" : family;
  const info = make(kind, mime, label, realFamily === "plain" ? "txt" : realFamily, realFamily);
  if (family === "json-array") Object.assign(info, { label: msg("JSON array of records"), detectedExt: "json" });
  if (decoded) info.encoding = decoded.encoding;
  return extraLang ? sourceLabel(Object.assign(info, { lang: extraLang })) : info;
}

function sourceLabel(info) {
  return named(Object.assign(info, { label: `${info.lang} source code` }), msg("{lang} source code"), { lang: info.lang });
}

function classifyByExtensionAndContent(name, decoded, truncated) {
  const ext = extOf(name);
  const text = decoded.text;
  const mapped = TEXT_EXT[ext];
  if (ext === "svg" && markupFamily(firstChars(text)) === "svg") return textInfo("svg", name, decoded);
  if (CODE_LANG[ext]) return textInfo("code", name, decoded, CODE_LANG[ext]);
  if (mapped) return fromMappedExt(mapped[0], text, truncated, name, decoded);
  const family = contentFamily(text, truncated);
  const info = textInfo(family, name, decoded);
  if (family === "code") info.lang = guessLang(text);
  return info.lang ? sourceLabel(info) : info;
}

function fromMappedExt(family, text, truncated, name, decoded) {
  if (family === "json") {
    const shape = jsonShape(text);
    if (shape === "array-of-objects") return textInfo("json-array", name, decoded);
    if (shape === "object" && looksNdjson(text, truncated)) return textInfo("ndjson", name, decoded);
    return textInfo("json", name, decoded);
  }
  if (family === "csv") {
    const d = sniffDelimiter(text, truncated, 1);
    return textInfo(d === "\t" ? "tsv" : "csv", name, decoded);
  }
  return textInfo(family, name, decoded);
}

function guessLang(text) {
  if (/^#!.*\b(python|python3)\b/.test(text) || /^\s*def \w+\(.*\):/m.test(text)) return "Python";
  if (/^#!.*\b(bash|sh|zsh)\b/.test(text)) return "Shell";
  if (/^#!.*\bnode\b/.test(text) || /\b(const|let) \w+ = /.test(text)) return "JavaScript";
  if (/^#include\b/m.test(text)) return "C/C++";
  if (/^package \w+/m.test(text) && /\bfunc\b/.test(text)) return "Go";
  return "";
}

// ---------- extension-only fallback (no head bytes available) ----------

const EXT_ONLY = {
  png: img("image/png", msg("PNG image"), "png"), jpg: img("image/jpeg", msg("JPEG image"), "jpg", "jpeg"), jpeg: img("image/jpeg", msg("JPEG image"), "jpg", "jpeg"),
  gif: img("image/gif", msg("GIF image"), "gif"), webp: img("image/webp", msg("WebP image"), "webp"), bmp: img("image/bmp", msg("BMP image"), "bmp"),
  svg: img("image/svg+xml", msg("SVG vector image"), "svg"), avif: img("image/avif", msg("AVIF image"), "avif"),
  mp3: aud("audio/mpeg", msg("MP3 audio"), "mp3"), wav: aud("audio/wav", msg("WAV audio"), "wav"), flac: aud("audio/flac", msg("FLAC audio"), "flac"),
  ogg: aud("audio/ogg", msg("Ogg audio"), "ogg"), m4a: aud("audio/mp4", msg("M4A audio"), "m4a"), opus: aud("audio/ogg", msg("Opus audio"), "opus", "ogg"),
  mp4: vid("video/mp4", msg("MP4 video"), "mp4"), mov: vid("video/quicktime", msg("QuickTime video"), "mov"), webm: vid("video/webm", msg("WebM video"), "webm"),
  mkv: vid("video/x-matroska", msg("Matroska video"), "mkv"), avi: vid("video/x-msvideo", msg("AVI video"), "avi"),
  pdf: make("pdf", "application/pdf", msg("PDF document"), "pdf"), zip: arc("application/zip", msg("ZIP archive"), "zip"),
  xlsx: make("tabular", OFFICE_FAMILIES[1][2], OFFICE_FAMILIES[1][3], "xlsx"),
  docx: arc(OFFICE_FAMILIES[0][2], OFFICE_FAMILIES[0][3], "docx"), pptx: arc(OFFICE_FAMILIES[2][2], OFFICE_FAMILIES[2][3], "pptx"),
};

function fromExtensionOnly(name, mimeHint) {
  const ext = extOf(name);
  if (EXT_ONLY[ext]) return { ...EXT_ONLY[ext] };
  if (TEXT_EXT[ext] || CODE_LANG[ext]) {
    const family = CODE_LANG[ext] ? "code" : TEXT_EXT[ext][0];
    return textInfo(family, name, null, CODE_LANG[ext]);
  }
  if (!ext) return bin(mimeHint || "application/octet-stream", msg("Unknown file"), "bin", "unknown");
  return named(bin(mimeHint || "application/octet-stream", `${ext.toUpperCase()} file`, ext, "unknown"), msg("{ext} file"), { ext: ext.toUpperCase() });
}

// ---------- public API ----------

function finish(info, name, source, size, mimeHint) {
  const ext = extOf(name);
  const { labelKey, labelVars, ...rest } = info;
  const out = { ...rest, ext, source, label: tr(labelKey || info.label, labelVars) };
  // readers that match on the wording of the type use the English label
  if (out.label !== info.label) out.labelEn = info.label;
  if (!out.mime) out.mime = mimeHint || "application/octet-stream";
  if (source === "magic" && size > 0) out.mismatch = isMismatch(ext, info);
  return out;
}

function isMismatch(ext, info) {
  if (!ext || !info.detectedExt) return false;
  const aliases = { jpg: "jpeg", jpeg: "jpg", tif: "tiff", tiff: "tif", htm: "html", mid: "midi", midi: "mid", yml: "yaml" };
  const known = new Set([info.detectedExt, info.family, aliases[info.detectedExt]].filter(Boolean));
  if (known.has(ext)) return false;
  if (["zip", "ole", "ole-encrypted", "riff", "font"].includes(info.family)) return false;
  return ext in EXT_ONLY || ext in TEXT_EXT || ext in CODE_LANG;
}

/**
 * @param {{name?:string,size?:number,type?:string}} file  File, Blob or a plain {name,size}
 * @param {Uint8Array} [head]  first bytes of the file (8 KiB or more recommended)
 * @returns {{kind:string,mime:string,label:string,ext:string,family:string,detectedExt:string,source:string}}
 */
export function detectKind(file, head) {
  const name = (file && file.name) || "";
  const mimeHint = (file && file.type) || "";
  const bytes = toBytes(head);
  const size = sizeOf(file, bytes);
  if (size === 0 && !bytes) {
    const empty = { kind: "empty", mime: mimeHint || "application/octet-stream", label: msg("Empty file"), detectedExt: "", family: "empty" };
    return finish(empty, name, "empty", 0, mimeHint);
  }
  if (!bytes) return finish(fromExtensionOnly(name, mimeHint), name, "extension", size, mimeHint);
  return detectFromBytes(bytes, name, size, mimeHint);
}

function toBytes(head) {
  if (!head || !head.length) return null;
  return head instanceof Uint8Array ? head : new Uint8Array(head);
}

function sizeOf(file, bytes) {
  if (file && Number.isFinite(file.size)) return file.size;
  return bytes ? bytes.length : 0;
}

function detectFromBytes(bytes, name, size, mimeHint) {
  const magic = detectMagic(bytes, name);
  if (magic) return finish({ ...magic }, name, "magic", size, mimeHint);
  const decoded = decodeText(bytes);
  if (!decoded) return finish(binaryFallback(name, mimeHint), name, "content", size, mimeHint);
  const info = classifyByExtensionAndContent(name, decoded, size > bytes.length);
  const ext = extOf(name);
  return finish(info, name, ext in TEXT_EXT || ext in CODE_LANG ? "extension" : "content", size, mimeHint);
}

function binaryFallback(name, mimeHint) {
  const ext = extOf(name);
  const known = EXT_ONLY[ext];
  // A known extension on unrecognised binary bytes: believe the name only for opaque media (e.g. headerless audio).
  if (known && (known.kind === "audio" || known.kind === "video")) return { ...known };
  if (!ext) return bin(mimeHint || "application/octet-stream", msg("Binary data"), "bin", "unknown");
  return named(bin(mimeHint || "application/octet-stream", `Binary data (.${ext})`, ext, "unknown"), msg("Binary data (.{ext})"), { ext });
}
