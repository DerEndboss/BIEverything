// Container-level facts for images, straight from the bytes: dimensions, frames, bit depth, progressive etc.
// Works without any decoder, so it is also the fallback when the browser cannot decode a format.
import { u16, u32, asciiAt, listJoin } from "./util.js";
import { tr, trn, msg } from "../../i18n/core.js";
import { readPngChunks } from "./png.js";
import { boxes } from "./mp4.js";

const PNG_COLOR = { 0: msg("greyscale"), 2: msg("truecolour"), 3: msg("indexed palette"), 4: msg("greyscale + alpha"), 6: msg("truecolour + alpha") };
const PNG_META_CHUNKS = [["tEXt", msg("text notes")], ["iTXt", msg("text notes")], ["zTXt", msg("text notes")], ["eXIf", "EXIF"], ["iCCP", msg("ICC colour profile")], ["sRGB", msg("sRGB marker")], ["gAMA", msg("gamma")], ["cHRM", msg("chromaticities")], ["pHYs", msg("pixel density")]];

/** Names of the metadata chunks that are present, each once. */
function pngMetaNames(types) {
  return [...new Set(PNG_META_CHUNKS.filter(([t]) => types.includes(t)).map(([, name]) => tr(name)))];
}

export function pngMeta(b) {
  const parsed = readPngChunks(b);
  if (!parsed) return null;
  const { width, height, depth, colorType, interlace } = parsed.header;
  return {
    width, height, bitDepth: depth, colorMode: PNG_COLOR[colorType] ? tr(PNG_COLOR[colorType]) : tr("type {id}", { id: colorType }), interlaced: interlace === 1,
    hasAlpha: colorType === 4 || colorType === 6 || Boolean(parsed.trns), frames: parsed.frames > 0 ? parsed.frames : 1, animated: parsed.frames > 1,
    truncated: !parsed.ended, segments: pngMetaNames(parsed.types),
  };
}

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const SUBSAMPLING = { 0x11: "4:4:4", 0x21: "4:2:2", 0x12: "4:4:0", 0x22: "4:2:0", 0x41: "4:1:1", 0x14: "4:1:0" };

// Zigzag position of each natural-order index, and the IJG reference luminance table (JPEG Annex K), used to estimate the quality setting.
const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const STD_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];

function ijgTable(quality) {
  const scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
  return STD_LUMA.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
}

/**
 * Quality setting (1-100) of a JPEG whose first quantisation table follows the standard IJG scaling (libjpeg, browsers, PIL, ImageMagick, most phones).
 * `exact` is false when the best match still differs: the encoder used its own tables.
 */
export function estimateJpegQuality(table) {
  if (!table || table.length !== 64) return null;
  const natural = new Array(64);
  table.forEach((v, i) => { natural[ZIGZAG[i]] = v; });
  let best = { quality: 0, error: Infinity };
  for (let q = 1; q <= 100; q += 1) {
    const ref = ijgTable(q);
    const error = natural.reduce((n, v, i) => n + Math.abs(v - ref[i]), 0);
    if (error < best.error) best = { quality: q, error };
  }
  return { quality: best.quality, exact: best.error === 0 };
}

function jpegSegmentEnd(b, pos) {
  const marker = b[pos + 1];
  if (marker === 0xff) return pos + 1;
  if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) return pos + 2;
  return pos + 2 + u16(b, pos + 2, false);
}

const JPEG_APP_IDS = [[0xe0, "JFIF", "JFIF"], [0xe1, "Exif", "EXIF"], [0xe1, "http://ns.adobe.com", "XMP"], [0xe2, "ICC_PROFILE", msg("ICC colour profile")], [0xe2, "MPF", msg("multi-picture data")], [0xed, "Photoshop", msg("Photoshop resources")]];

function jpegAppName(b, pos, marker) {
  const id = asciiAt(b, pos + 4, 20);
  const hit = JPEG_APP_IDS.find(([m, prefix]) => m === marker && id.startsWith(prefix));
  return hit ? tr(hit[2]) : null;
}

function jpegFrame(b, pos) {
  const comps = b[pos + 9];
  const hv = comps === 3 && b[pos + 14] === 0x11 && b[pos + 17] === 0x11 ? SUBSAMPLING[b[pos + 11]] : null;
  return {
    height: u16(b, pos + 5, false), width: u16(b, pos + 7, false), bitDepth: b[pos + 4], colorMode: trn(comps, "{n} component", "{n} components", { n: comps }),
    progressive: b[pos + 1] === 0xc2, subsampling: hv || null,
  };
}

/** True when an end-of-image marker follows the scan data (searched from the end: files may carry trailers after it). */
function jpegHasEnd(b, from) {
  for (let i = b.length - 2; i > from; i -= 1) if (b[i] === 0xff && b[i + 1] === 0xd9) return true;
  return false;
}

function jpegDensity(b, pos) {
  const units = b[pos + 11];
  const x = u16(b, pos + 12, false);
  if (units === 1) return x;
  return units === 2 ? Math.round(x * 2.54) : 0;
}

/** Folds one JPEG segment into `meta`. Returns true at the start of the scan data (SOS). */
function jpegSegment(b, pos, meta) {
  const marker = b[pos + 1];
  if (SOF.has(marker) && !meta.width) Object.assign(meta, jpegFrame(b, pos));
  if (marker === 0xdb && !("quality" in meta)) meta.quality = b[pos + 4] >> 4 === 0 ? estimateJpegQuality(Array.from(b.subarray(pos + 5, pos + 69))) : null;
  if (marker === 0xe0 && !meta.dpi) meta.dpi = jpegDensity(b, pos);
  const name = jpegAppName(b, pos, marker);
  if (name && !meta.segments.includes(name)) meta.segments.push(name);
  return marker === 0xda;
}

/** JPEG container facts. `complete` says `b` holds the whole file, which is needed to judge whether it ends early. */
export function jpegMeta(b, complete = true) {
  const meta = { frames: 1, hasAlpha: false, segments: [] };
  let pos = 2;
  let scan = -1;
  while (pos + 9 < b.length && scan < 0) {
    if (b[pos] !== 0xff) { pos += 1; continue; }
    if (jpegSegment(b, pos, meta)) scan = pos;
    pos = jpegSegmentEnd(b, pos);
  }
  if (!meta.width) return null;
  meta.truncated = complete && (scan < 0 || !jpegHasEnd(b, scan));
  return meta;
}

function skipSubBlocks(b, start) {
  let pos = start;
  while (pos < b.length && b[pos] !== 0) pos += b[pos] + 1;
  return pos + 1;
}

function gifImage(b, pos, meta, delay) {
  meta.frames += 1;
  meta.durationMs += delay;
  const local = b[pos + 9];
  return skipSubBlocks(b, pos + 10 + (local & 0x80 ? 3 * 2 ** ((local & 7) + 1) : 0) + 1);
}

function gifExtension(b, pos, meta, state) {
  const label = b[pos + 1];
  if (label === 0xf9) {
    state.delay = u16(b, pos + 4) * 10 || 100;
    if (b[pos + 3] & 1) meta.hasAlpha = true;
  }
  if (label === 0xff && asciiAt(b, pos + 3, 11) === "NETSCAPE2.0") meta.loops = u16(b, pos + 16);
  return skipSubBlocks(b, pos + 2);
}

/** Walks GIF blocks: size, frame count, total duration (ms) and loop count. Needs the whole file for a full count. */
export function gifMeta(b) {
  if (b.length < 13) return null;
  const meta = { width: u16(b, 6), height: u16(b, 8), frames: 0, durationMs: 0, loops: null, hasAlpha: false, colorMode: tr("indexed palette (256 colours at most)") };
  const state = { delay: 0 };
  let pos = 13 + (b[10] & 0x80 ? 3 * 2 ** ((b[10] & 7) + 1) : 0);
  while (pos < b.length && b[pos] !== 0x3b) {
    if (b[pos] === 0x2c) pos = gifImage(b, pos, meta, state.delay);
    else if (b[pos] === 0x21) pos = gifExtension(b, pos, meta, state);
    else break;
  }
  meta.animated = meta.frames > 1;
  meta.truncated = b[Math.min(pos, b.length - 1)] !== 0x3b;
  return meta;
}

export function webpMeta(b, complete = true) {
  const meta = webpHeader(b);
  if (meta && complete) meta.truncated = u32(b, 4) + 8 > b.length;
  return meta;
}

function webpHeader(b) {
  if (b.length < 30) return null;
  const kind = asciiAt(b, 12, 4);
  const base = { frames: 1, animated: false, hasAlpha: false, bitDepth: 8 };
  if (kind === "VP8X") {
    const flags = b[20];
    const meta = { ...base, width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)), hasAlpha: Boolean(flags & 0x10), animated: Boolean(flags & 0x02), colorMode: tr("extended (VP8X)") };
    if (meta.animated) meta.frames = countWebpFrames(b);
    return meta;
  }
  if (kind === "VP8 ") return { ...base, width: u16(b, 26) & 0x3fff, height: u16(b, 28) & 0x3fff, colorMode: tr("lossy (VP8)") };
  if (kind === "VP8L") {
    const bits = u32(b, 21);
    return { ...base, width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, hasAlpha: Boolean((bits >> 28) & 1), colorMode: tr("lossless (VP8L)") };
  }
  return null;
}

function countWebpFrames(b) {
  let pos = 12;
  let n = 0;
  while (pos + 8 <= b.length) {
    if (asciiAt(b, pos, 4) === "ANMF") n += 1;
    pos += 8 + u32(b, pos + 4) + (u32(b, pos + 4) & 1);
  }
  return Math.max(1, n);
}

export function bmpMeta(b, complete = true) {
  if (b.length < 30) return null;
  const headerSize = u32(b, 14);
  const width = headerSize === 12 ? u16(b, 18) : u32(b, 18) | 0;
  const rawH = headerSize === 12 ? u16(b, 20) : u32(b, 22) | 0;
  const declared = u32(b, 2);
  return {
    width: Math.abs(width), height: Math.abs(rawH), bitDepth: headerSize === 12 ? u16(b, 24) : u16(b, 28), depthUnit: "pixel", colorMode: tr("bitmap"), frames: 1, hasAlpha: false,
    truncated: complete && declared > b.length,
  };
}

export function icoMeta(b) {
  const count = u16(b, 4);
  const sizes = [];
  for (let i = 0; i < count && 6 + i * 16 + 16 <= b.length; i += 1) sizes.push(`${b[6 + i * 16] || 256}x${b[7 + i * 16] || 256}`);
  const first = sizes.length ? sizes[0].split("x").map(Number) : [0, 0];
  return { width: first[0], height: first[1], frames: count, colorMode: trn(count, "icon with {n} size: {sizes}", "icon with {n} sizes: {sizes}", { n: count, sizes: listJoin(sizes) }), hasAlpha: true };
}

export function psdMeta(b) {
  if (b.length < 26) return null;
  return { height: u32(b, 14, false), width: u32(b, 18, false), bitDepth: u16(b, 22, false), colorMode: tr("{n} channels", { n: u16(b, 12, false) }), frames: 1, hasAlpha: false };
}

/** SVG size from width/height attributes or the viewBox (text is a decoded head of the file). */
export function svgMeta(text) {
  const tag = /<svg\b[^>]*>/i.exec(text);
  if (!tag) return null;
  const attr = (name) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(tag[0]);
  const num = (m) => (m && /^[\d.]+(px)?$/.test(m[1].trim()) ? parseFloat(m[1]) : 0);
  let width = num(attr("width"));
  let height = num(attr("height"));
  const vb = attr("viewBox");
  if ((!width || !height) && vb) {
    const parts = vb[1].trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite)) { width = width || parts[2]; height = height || parts[3]; }
  }
  return { width, height, frames: 1, hasAlpha: true, colorMode: tr("vector"), vector: true };
}

const TIFF_COMPRESSION = { 1: msg("uncompressed"), 5: "LZW", 6: msg("old-style JPEG"), 7: "JPEG", 8: "Deflate", 32773: "PackBits", 34712: "JPEG 2000" };
const TIFF_PHOTOMETRIC = { 0: msg("greyscale (white is zero)"), 1: msg("greyscale"), 2: "RGB", 3: msg("indexed palette"), 4: msg("transparency mask"), 5: "CMYK", 6: "YCbCr", 8: "CIE Lab" };

const tiffName = (name) => (name ? tr(name) : undefined);

/** TIFF directory entry values: SHORT or LONG, first value only. */
function tiffValue(b, entryAt, le) {
  const type = u16(b, entryAt + 2, le);
  if (type === 3) return u16(b, entryAt + 8, le);
  return type === 4 ? u32(b, entryAt + 8, le) : 0;
}

function tiffEntries(b, ifd, le) {
  const out = {};
  const count = Math.min(u16(b, ifd, le), 256);
  for (let i = 0; i < count && ifd + 2 + i * 12 + 12 <= b.length; i += 1) out[u16(b, ifd + 2 + i * 12, le)] = tiffValue(b, ifd + 2 + i * 12, le);
  return { tags: out, next: u32(b, ifd + 2 + count * 12, le) };
}

function tiffFormat(t) {
  return { bitDepth: t[258] && t[258] < 64 ? t[258] : undefined, colorMode: tiffName(TIFF_PHOTOMETRIC[t[262]]), compression: tiffName(TIFF_COMPRESSION[t[259]]) };
}

function tiffPages(b, firstNext, le) {
  let pages = 1;
  for (let next = firstNext; next > 0 && next < b.length && pages < 64; pages += 1) next = tiffEntries(b, next, le).next;
  return pages;
}

/** TIFF (little or big endian, classic format): size, compression, colour model and page count from the image file directories. */
export function tiffMeta(b) {
  if (b.length < 16) return null;
  const le = b[0] === 0x49;
  if (u16(b, 2, le) !== 42) return null;
  const first = tiffEntries(b, u32(b, 4, le), le);
  const t = first.tags;
  if (!t[256] || !t[257]) return null;
  return { width: t[256], height: t[257], frames: tiffPages(b, first.next, le), animated: false, hasAlpha: [2, 4].includes(t[277]), ...tiffFormat(t) };
}

function heifProperties(b) {
  const meta = boxes(b, 0, b.length).find((x) => x.type === "meta");
  const iprp = meta && boxes(b, meta.start + 4, meta.end).find((x) => x.type === "iprp");
  const ipco = iprp && boxes(b, iprp.start, iprp.end).find((x) => x.type === "ipco");
  return ipco ? boxes(b, ipco.start, ipco.end) : [];
}

/** HEIF/HEIC/AVIF: the largest `ispe` (image spatial extent) in the meta box is the full picture; `irot` swaps the axes. */
export function heifMeta(b) {
  const props = heifProperties(b);
  const sizes = props.filter((x) => x.type === "ispe").map((x) => ({ width: u32(b, x.start + 4, false), height: u32(b, x.start + 8, false) }));
  if (!sizes.length) return null;
  const big = sizes.reduce((a, c) => (c.width * c.height > a.width * a.height ? c : a));
  const irot = props.find((x) => x.type === "irot");
  const turned = Boolean(irot) && (b[irot.start] & 3) % 2 === 1;
  const codec = props.some((x) => x.type === "hvcC") ? "HEVC" : props.some((x) => x.type === "av1C") ? "AV1" : "";
  return { width: turned ? big.height : big.width, height: turned ? big.width : big.height, frames: 1, hasAlpha: false, colorMode: codec ? tr("{codec}-coded", { codec }) : undefined, brand: asciiAt(b, 8, 4).trim() };
}

const READERS = { png: pngMeta, jpeg: jpegMeta, gif: gifMeta, webp: webpMeta, bmp: bmpMeta, ico: icoMeta, psd: psdMeta, tiff: tiffMeta, heic: heifMeta, avif: heifMeta };

/**
 * Container facts for the image family, or null when the bytes cannot be read.
 * `complete` says that `bytes` is the whole file (only then can a missing end marker mean "cut off").
 */
export function imageMeta(family, bytes, text = "", complete = true) {
  try {
    if (family === "svg") return svgMeta(text);
    const reader = READERS[family];
    return reader ? reader(bytes, complete) : null;
  } catch {
    return null;
  }
}
