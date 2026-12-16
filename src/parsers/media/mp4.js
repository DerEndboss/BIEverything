// ISO base media (MP4, M4A, MOV) container reader: duration, tracks, codecs, frame rate, tags. Pure, works on bytes.
import { u16, u32, u64, asciiAt, readSlice } from "./util.js";

const CODECS = {
  avc1: "H.264 (AVC)", avc3: "H.264 (AVC)", hvc1: "H.265 (HEVC)", hev1: "H.265 (HEVC)", av01: "AV1", vp09: "VP9", vp08: "VP8", mp4v: "MPEG-4 Visual",
  mp4a: "AAC", "ac-3": "Dolby Digital (AC-3)", "ec-3": "Dolby Digital Plus", Opus: "Opus", fLaC: "FLAC", alac: "Apple Lossless (ALAC)", sowt: "PCM", twos: "PCM", ".mp3": "MP3",
  avc2: "H.264 (AVC)", dvh1: "Dolby Vision (HEVC)", dvhe: "Dolby Vision (HEVC)", dav1: "Dolby Vision (AV1)", jpeg: "Motion JPEG", mjpa: "Motion JPEG", mjpb: "Motion JPEG",
  apch: "Apple ProRes 422 HQ", apcn: "Apple ProRes 422", apcs: "Apple ProRes 422 LT", apco: "Apple ProRes 422 Proxy", ap4h: "Apple ProRes 4444", ap4x: "Apple ProRes 4444 XQ",
  s263: "H.263", h263: "H.263", cvid: "Cinepak", "ac-4": "Dolby AC-4", samr: "AMR narrowband", sawb: "AMR wideband", ulaw: "PCM mu-law", alaw: "PCM A-law",
  in24: "PCM", in32: "PCM", fl32: "PCM float", fl64: "PCM float", lpcm: "PCM",
};
const AAC_PROFILES = { 1: "AAC Main", 2: "AAC-LC", 3: "AAC-SSR", 4: "AAC-LTP", 5: "HE-AAC", 29: "HE-AAC v2", 23: "AAC-LD", 39: "AAC-ELD" };
const AAC_CHANNELS = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 8 };

/** Child boxes of a payload range: [{type, start (payload), end}] */
export function boxes(b, start, end) {
  const out = [];
  let pos = start;
  while (pos + 8 <= end && out.length < 4096) {
    let size = u32(b, pos, false);
    let header = 8;
    if (size === 1) { size = u64(b, pos + 8, false); header = 16; }
    if (size === 0) size = end - pos;
    if (size < header) break;
    out.push({ type: asciiAt(b, pos + 4, 4), start: pos + header, end: Math.min(end, pos + size) });
    pos += size;
  }
  return out;
}

const find = (b, list, type) => list.find((x) => x.type === type);
const within = (b, box, type) => (box ? find(b, boxes(b, box.start, box.end), type) : undefined);

function mdhd(b, box) {
  const v1 = b[box.start] === 1;
  const timescale = u32(b, box.start + (v1 ? 20 : 12), false);
  const duration = v1 ? u64(b, box.start + 24, false) : u32(b, box.start + 16, false);
  return { timescale, duration, seconds: timescale ? duration / timescale : 0 };
}

function sttsFrames(b, box) {
  if (!box) return 0;
  const n = u32(b, box.start + 4, false);
  let frames = 0;
  for (let i = 0; i < n && box.start + 8 + i * 8 + 8 <= box.end; i += 1) frames += u32(b, box.start + 8 + i * 8, false);
  return frames;
}

function stszBytes(b, box) {
  if (!box) return 0;
  const fixed = u32(b, box.start + 4, false);
  const count = u32(b, box.start + 8, false);
  if (fixed) return fixed * count;
  let total = 0;
  for (let i = 0; i < count && box.start + 12 + i * 4 + 4 <= box.end; i += 1) total += u32(b, box.start + 12 + i * 4, false);
  return total;
}

/** MPEG-4 descriptor header: tag, payload start and end. Lengths use 1-4 bytes of 7 bits each. */
function descriptor(b, pos, end) {
  if (pos + 2 > end) return null;
  let len = 0;
  let at = pos + 1;
  for (let i = 0; i < 4 && at < end; i += 1) {
    len = (len << 7) | (b[at] & 0x7f);
    at += 1;
    if (!(b[at - 1] & 0x80)) break;
  }
  return { tag: b[pos], start: at, end: Math.min(end, at + len) };
}

function findDescriptor(b, from, end, tag) {
  let pos = from;
  while (pos < end) {
    const d = descriptor(b, pos, end);
    if (!d) return null;
    if (d.tag === tag) return d;
    pos = d.end;
  }
  return null;
}

function esDescriptorPayload(b, es) {
  const flags = b[es.start + 2];
  let at = es.start + 3;
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + b[at];
  if (flags & 0x20) at += 2;
  return at;
}

/** The AAC AudioSpecificConfig of an esds box: {profile, channels}. The channel count here is the truth; the sample entry often says 2. */
export function aacConfig(b, esds) {
  const es = findDescriptor(b, esds.start + 4, esds.end, 3);
  const dec = es && findDescriptor(b, esDescriptorPayload(b, es), es.end, 4);
  const spec = dec && findDescriptor(b, dec.start + 13, dec.end, 5);
  if (!spec || spec.end - spec.start < 2) return null;
  const asc = b.subarray(spec.start, spec.end);
  let at = 0;
  const read = (n) => {
    let v = 0;
    for (let i = 0; i < n; i += 1, at += 1) v = (v << 1) | ((asc[at >> 3] >> (7 - (at & 7))) & 1);
    return v;
  };
  let type = read(5);
  if (type === 31) type = 32 + read(6);
  if (read(4) === 15) read(24);
  const channelConfig = read(4);
  return { profile: AAC_PROFILES[type] || "AAC", channels: AAC_CHANNELS[channelConfig] || 0 };
}

function audioChildren(b, e, entryEnd) {
  const version = u16(b, e + 16, false);
  const base = e + 36 + (version === 1 ? 16 : version === 2 ? 36 : 0);
  return boxes(b, base, entryEnd);
}

function audioEntry(b, e, fourcc) {
  const entryEnd = Math.min(b.length, e + u32(b, e, false));
  const base = { channels: u16(b, e + 24, false), sampleRate: u32(b, e + 32, false) >>> 16, width: 0, height: 0 };
  const esds = fourcc === "mp4a" ? find(b, audioChildren(b, e, entryEnd), "esds") : null;
  const aac = esds ? aacConfig(b, esds) : null;
  return aac ? { ...base, channels: aac.channels || base.channels, profile: aac.profile } : base;
}

/** Sample entry facts. Offsets differ per handler: the same bytes are a width for video and a sample rate for audio. */
function sampleEntry(b, stsd, type) {
  const none = { fourcc: "", codec: "", width: 0, height: 0, channels: 0, sampleRate: 0 };
  if (!stsd) return none;
  const e = stsd.start + 8;
  const fourcc = asciiAt(b, e + 4, 4);
  const common = { fourcc, codec: CODECS[fourcc] || fourcc.trim() };
  if (type === "audio") {
    const a = audioEntry(b, e, fourcc);
    return { ...none, ...common, ...a, codec: a.profile || common.codec };
  }
  if (type === "video") return { ...none, ...common, width: u16(b, e + 32, false), height: u16(b, e + 34, false) };
  return { ...none, ...common };
}

function tkhdFacts(b, box) {
  if (!box) return { width: 0, height: 0, rotation: 0 };
  const v1 = b[box.start] === 1;
  const matrix = box.start + (v1 ? 52 : 40);
  const fixed = (o) => (u32(b, o, false) | 0) / 65536;
  const rotation = Math.round((Math.atan2(fixed(matrix + 4), fixed(matrix)) * 180) / Math.PI);
  const off = box.start + (v1 ? 88 : 76);
  return { width: u32(b, off, false) / 65536, height: u32(b, off + 4, false) / 65536, rotation: ((rotation % 360) + 360) % 360 };
}

const HANDLERS = { vide: "video", soun: "audio" };

function mediaOf(b, mdiaKids) {
  const header = find(b, mdiaKids, "mdhd");
  const hdlr = find(b, mdiaKids, "hdlr");
  return { handler: hdlr ? asciiAt(b, hdlr.start + 8, 4) : "", seconds: header ? mdhd(b, header).seconds : 0 };
}

function sampleTables(b, mdiaKids, type) {
  const stbl = within(b, find(b, mdiaKids, "minf"), "stbl");
  const kids = stbl ? boxes(b, stbl.start, stbl.end) : [];
  return { entry: sampleEntry(b, find(b, kids, "stsd"), type), frames: sttsFrames(b, find(b, kids, "stts")), bytes: stszBytes(b, find(b, kids, "stsz")) };
}

/** Coded size, turned upright when the track matrix rotates it by a quarter turn. */
function uprightSize(entry, size) {
  const w = entry.width || size.width;
  const h = entry.height || size.height;
  return size.rotation === 90 || size.rotation === 270 ? { width: h, height: w } : { width: w, height: h };
}

function parseTrack(b, trak) {
  const kids = boxes(b, trak.start, trak.end);
  const mdia = find(b, kids, "mdia");
  const mdiaKids = mdia ? boxes(b, mdia.start, mdia.end) : [];
  const { handler, seconds } = mediaOf(b, mdiaKids);
  const type = HANDLERS[handler] || handler;
  const { entry, frames, bytes } = sampleTables(b, mdiaKids, type);
  const size = tkhdFacts(b, find(b, kids, "tkhd"));
  return {
    type, codec: entry.codec, fourcc: entry.fourcc, seconds, frames,
    fps: type === "video" && seconds > 0 && frames > 1 ? frames / seconds : 0,
    bitrate: seconds > 0 && bytes ? (bytes * 8) / seconds : 0, rotation: type === "video" ? size.rotation : 0,
    ...uprightSize(entry, size), channels: entry.channels, sampleRate: entry.sampleRate,
  };
}

const TAG_NAMES = { "©nam": "Title", "©ART": "Artist", "©alb": "Album", "©day": "Year", "©gen": "Genre", "©too": "Encoder", "©cmt": "Comment", aART: "Album artist" };

function parseTags(b, moov) {
  const meta = within(b, within(b, moov, "udta"), "meta");
  if (!meta) return {};
  const ilst = find(b, boxes(b, meta.start + 4, meta.end), "ilst");
  const tags = {};
  for (const item of ilst ? boxes(b, ilst.start, ilst.end) : []) {
    const name = TAG_NAMES[item.type];
    const data = find(b, boxes(b, item.start, item.end), "data");
    if (name && data && data.end - data.start > 8) tags[name] = new TextDecoder().decode(b.subarray(data.start + 8, data.end)).trim();
  }
  return tags;
}

/** Parse the payload of a moov box. */
export function parseMoov(b, moov) {
  const kids = boxes(b, moov.start, moov.end);
  const mvhd = find(b, kids, "mvhd");
  const info = mvhd ? mdhd(b, mvhd) : { seconds: 0 };
  const tracks = kids.filter((k) => k.type === "trak").map((t) => parseTrack(b, t));
  return { durationSec: info.seconds, tracks, tags: parseTags(b, moov) };
}

/** Size and type of the box at `pos`: a size of 0 runs to the end of the file, 1 means a 64-bit size follows. */
async function boxHead(blob, pos) {
  const head = await readSlice(blob, pos, Math.min(blob.size, pos + 16));
  if (head.length < 8) return null;
  let size = u32(head, 0, false);
  if (size === 1) size = u64(head, 8, false);
  return { type: asciiAt(head, 4, 4), size: size === 0 ? blob.size - pos : size };
}

async function readMoov(blob, pos, size) {
  if (size >= 64 * 1024 * 1024 || pos + size > blob.size) return null;
  const buf = await readSlice(blob, pos, pos + size);
  return parseMoov(buf, { start: 8, end: buf.length });
}

/**
 * Walk the top-level boxes of a Blob (moov is often at the end of the file, or right after ftyp).
 * `truncated` is true when a box announces more bytes than the file holds, e.g. an mdat cut off by an interrupted download.
 */
export async function readMp4(blob) {
  let pos = 0;
  let brand = "";
  let parsed = null;
  let truncated = false;
  for (let guard = 0; pos < blob.size && guard < 64; guard += 1) {
    const box = await boxHead(blob, pos);
    if (!box || box.size < 8) break;
    if (box.type === "ftyp") brand = asciiAt(await readSlice(blob, pos + 8, pos + 12), 0, 4);
    if (box.type === "moov") parsed = (await readMoov(blob, pos, box.size)) || parsed;
    truncated = truncated || pos + box.size > blob.size;
    pos += box.size;
  }
  return parsed ? { ...parsed, brand, truncated } : null;
}
