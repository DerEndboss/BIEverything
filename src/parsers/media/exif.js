// EXIF reading via exifr (loaded lazily, so it only costs bytes when an image with metadata shows up).
// JPEG, TIFF, HEIC and AVIF carry EXIF in a way exifr finds itself; WebP ("EXIF" chunk) and PNG ("eXIf" chunk) are unwrapped here.
import { round, dec, asciiAt, u32, defang, listJoin } from "./util.js";
import { tr, msg, fixed } from "../../i18n/core.js";

const SKIP = /^(MakerNote|UserComment|ComponentsConfiguration|FileSource|SceneType|CFAPattern|PrintIM|ThumbnailImage|Padding|ExifToolVersion|GPS|latitude|longitude)/;

/** Families whose files are searched for EXIF at all. A format outside this list is never reported as "stripped". */
export const EXIF_FAMILIES = new Set(["jpeg", "tiff", "heic", "avif", "webp", "png"]);

function fmtShutter(v) {
  if (!Number.isFinite(v) || v <= 0) return null;
  return tr("{n} s", { n: v >= 1 ? dec(v, 1) : `1/${Math.round(1 / v)}` });
}

const pad2 = (n) => String(n).padStart(2, "0");

/**
 * EXIF stores "YYYY:MM:DD HH:MM:SS" as local wall-clock time without a zone. It is shown exactly as written, never routed through a
 * Date: that would shift it by the viewer's time zone offset.
 */
export function exifDateText(v) {
  if (v instanceof Date) {
    return Number.isNaN(v.getTime()) ? null : `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())} ${pad2(v.getHours())}:${pad2(v.getMinutes())}:${pad2(v.getSeconds())}`;
  }
  const m = typeof v === "string" ? /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(v.trim()) : null;
  return m && m[1] !== "0000" && m[2] !== "00" && m[3] !== "00" ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}` : null;
}

const STRINGIFY = {
  string: (v) => defang(exifDateText(v) || v.trim().slice(0, 160)) || null,
  number: (v) => (Number.isFinite(v) ? String(round(v, 4)) : null),
  boolean: (v) => (v ? tr("yes") : tr("no")),
};

function stringify(v) {
  if (v instanceof Date) return exifDateText(v);
  if (v instanceof Uint8Array) return v.length <= 8 && v.every((x) => x >= 32 && x < 127) ? String.fromCharCode(...v) : null;
  if (Array.isArray(v)) return v.length <= 8 && v.every((x) => typeof x === "number" || typeof x === "string") ? listJoin(v) : null;
  const fn = STRINGIFY[typeof v];
  return fn ? fn(v) : null;
}

function coordinateText(la, lo) {
  const vars = { lat: fixed(Math.abs(la), 2), lon: fixed(Math.abs(lo), 2) };
  if (la >= 0) return lo >= 0 ? tr("{lat}° N, {lon}° E", vars) : tr("{lat}° N, {lon}° W", vars);
  return lo >= 0 ? tr("{lat}° S, {lon}° E", vars) : tr("{lat}° S, {lon}° W", vars);
}

/** Latitude/longitude rounded to two decimals (about 1 km): exported reports get shared. */
export function roundedGps(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const la = round(lat, 2);
  const lo = round(lon, 2);
  return { lat: la, lon: lo, text: coordinateText(la, lo) };
}

const pick = (tags, keys) => keys.map(([k, label, fmt]) => {
  const raw = tags[k];
  const v = fmt ? fmt(raw) : stringify(raw);
  return v ? { k: tr(label), v } : null;
}).filter(Boolean);

/** Turn raw exifr output into report-ready groups. Pure, so it is testable without exifr. */
export function summarizeExif(tags) {
  if (!tags || typeof tags !== "object") return null;
  const camera = pick(tags, [
    ["Make", msg("Camera make")], ["Model", msg("Camera model")], ["LensModel", msg("Lens")], ["Software", msg("Software")], ["Artist", msg("Artist")], ["Copyright", msg("Copyright")],
  ]);
  const shot = pick(tags, [
    ["DateTimeOriginal", msg("Taken")], ["CreateDate", msg("Created")], ["ModifyDate", msg("Modified")], ["ExposureTime", msg("Shutter"), fmtShutter],
    ["FNumber", msg("Aperture"), (v) => (Number.isFinite(v) ? `f/${dec(v, 1)}` : null)], ["ISO", "ISO"],
    ["FocalLength", msg("Focal length"), (v) => (Number.isFinite(v) ? `${dec(v, 1)} mm` : null)],
    ["FocalLengthIn35mmFormat", msg("35 mm equivalent"), (v) => (Number.isFinite(v) ? `${dec(v, 0)} mm` : null)],
    ["ExposureProgram", msg("Exposure program")], ["MeteringMode", msg("Metering")], ["Flash", msg("Flash")], ["WhiteBalance", msg("White balance")], ["Orientation", msg("Orientation")],
  ]);
  const gps = roundedGps(tags.latitude, tags.longitude);
  const rows = [];
  for (const [key, value] of Object.entries(tags)) {
    const text = SKIP.test(key) ? null : stringify(value);
    if (text !== null && rows.length < 150) rows.push({ tag: key, value: text });
  }
  const taken = exifDateText(tags.DateTimeOriginal);
  return { camera, shot, gps, rows, takenAt: taken ? taken.slice(0, 10) : null, make: stringify(tags.Make), model: stringify(tags.Model), count: Object.keys(tags).length };
}

/** The TIFF-structured EXIF block of a WebP ("EXIF" chunk) or PNG ("eXIf" chunk) file, or null when the file has none. */
export function exifBlock(family, bytes) {
  if (family === "webp") return webpExif(bytes);
  if (family === "png") return pngExif(bytes);
  return null;
}

function unwrap(payload) {
  return payload.length > 6 && asciiAt(payload, 0, 4) === "Exif" ? payload.subarray(6) : payload;
}

function webpExif(b) {
  let pos = 12;
  while (pos + 8 <= b.length) {
    const size = u32(b, pos + 4);
    if (asciiAt(b, pos, 4) === "EXIF") return unwrap(b.subarray(pos + 8, Math.min(b.length, pos + 8 + size)));
    pos += 8 + size + (size & 1);
  }
  return null;
}

function pngExif(b) {
  let pos = 8;
  while (pos + 12 <= b.length) {
    const size = u32(b, pos, false);
    const type = asciiAt(b, pos + 4, 4);
    if (type === "eXIf") return b.subarray(pos + 8, Math.min(b.length, pos + 8 + size));
    if (type === "IEND") break;
    pos += 12 + size;
  }
  return null;
}

const PARSE_OPTIONS = {
  tiff: true, ifd0: true, exif: true, gps: true, interop: false, ifd1: false, xmp: false, icc: false, iptc: false, jfif: false,
  makerNote: false, userComment: false, translateKeys: true, translateValues: true, reviveValues: false, sanitize: true, mergeOutput: true,
};

async function parseWith(input) {
  const mod = await import("exifr");
  const exifr = mod.default || mod;
  const tags = await exifr.parse(input, PARSE_OPTIONS);
  return tags && Object.keys(tags).length ? summarizeExif(tags) : null;
}

async function readState(file, family, bytes) {
  const wrapped = family === "webp" || family === "png";
  const block = wrapped ? exifBlock(family, bytes || new Uint8Array(0)) : null;
  if (wrapped && !block) return { status: "none" };
  const exif = await parseWith(wrapped ? block : file);
  if (exif) return { status: "found", exif };
  return { status: block ? "unreadable" : "none" };
}

/**
 * Read EXIF/GPS. Resolves to one of three states, so the report never says "stripped" when it simply did not look:
 *   { status: "found", exif }   tags were read
 *   { status: "none" }          the container was searched and holds no EXIF
 *   { status: "unreadable" }    an EXIF block is there but could not be parsed
 * `bytes` is only needed for the WebP and PNG containers.
 */
export async function readExifState(file, family = "", bytes = null) {
  try {
    return await readState(file, family, bytes);
  } catch {
    return { status: "unreadable" };
  }
}

/** Read EXIF/GPS from a file. Returns null when there is none or it cannot be read. */
export async function readExif(input, family = "", bytes = null) {
  const state = await readExifState(input, family, bytes);
  return state.status === "found" ? state.exif : null;
}
