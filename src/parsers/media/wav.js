// Pure-JS WAV reader: PCM 8/16/24/32-bit and IEEE float 32/64, mono to many channels. Also builds WAV files (tests, samples).
import { u16, u32, asciiAt } from "./util.js";

/** RIFF chunk map: [{id, start, size}] where start is the payload offset. */
export function riffChunks(b, from = 12) {
  const out = [];
  let pos = from;
  while (pos + 8 <= b.length) {
    const size = u32(b, pos + 4);
    out.push({ id: asciiAt(b, pos, 4), start: pos + 8, size });
    pos += 8 + size + (size & 1);
  }
  return out;
}

function listInfo(b, chunk) {
  const tags = {};
  const names = { INAM: "Title", IART: "Artist", IPRD: "Album", ICRD: "Date", IGNR: "Genre", ICMT: "Comment", ISFT: "Software", ICOP: "Copyright" };
  let pos = chunk.start + 4;
  const end = Math.min(b.length, chunk.start + chunk.size);
  while (pos + 8 <= end) {
    const id = asciiAt(b, pos, 4);
    const size = u32(b, pos + 4);
    if (names[id]) tags[names[id]] = asciiAt(b, pos + 8, size).replace(/\0+$/, "").trim();
    pos += 8 + size + (size & 1);
  }
  return tags;
}

/** Where the samples are. `total` is the size of the whole file, which may be larger than the bytes in `b` (a head slice). */
function dataExtent(b, data, total) {
  if (!data) return { start: 0, size: 0, present: 0, declared: 0 };
  const available = Math.max(0, total - data.start);
  const unknown = data.size === 0xffffffff || data.size === 0;
  const declared = unknown ? available : data.size;
  return { start: data.start, size: Math.min(declared, available), present: Math.min(declared, Math.max(0, b.length - data.start)), declared: unknown ? 0 : declared };
}

function codecName(format, bits) {
  if (format === 1) return `PCM ${bits}-bit`;
  return format === 3 ? `IEEE float ${bits}-bit` : `format 0x${format.toString(16)}`;
}

function wavFormat(b, fmt) {
  const tag = u16(b, fmt.start);
  return tag === 0xfffe && fmt.size >= 26 ? u16(b, fmt.start + 24) : tag;
}

/** Frame counts and durations of a data chunk: what is in the file, what is in memory and what the header declares. */
function frameFacts(data, frameBytes, sampleRate) {
  const frames = (bytes) => (frameBytes ? Math.floor(bytes / frameBytes) : 0);
  const seconds = (bytes) => (frameBytes && sampleRate ? bytes / frameBytes / sampleRate : 0);
  return { frames: frames(data.size), presentFrames: frames(data.present), durationSec: seconds(data.size), declaredDurationSec: seconds(data.declared) };
}

/**
 * Header facts without decoding any samples. `fileSize` is the size of the whole file when `b` is only its beginning:
 * the duration then comes from the data chunk size, never from the length of the slice.
 */
export function wavHeader(b, fileSize = b.length) {
  if (b.length < 44 || asciiAt(b, 0, 4) !== "RIFF" || asciiAt(b, 8, 4) !== "WAVE") return null;
  const chunks = riffChunks(b);
  const fmt = chunks.find((c) => c.id === "fmt ");
  if (!fmt) return null;
  const channels = u16(b, fmt.start + 2);
  const format = wavFormat(b, fmt);
  const sampleRate = u32(b, fmt.start + 4);
  const bits = u16(b, fmt.start + 14);
  const data = dataExtent(b, chunks.find((c) => c.id === "data"), Math.max(fileSize, b.length));
  const list = chunks.find((c) => c.id === "LIST" && asciiAt(b, c.start, 4) === "INFO");
  return {
    format, channels, sampleRate, bitsPerSample: bits, dataStart: data.start, dataSize: data.size, ...frameFacts(data, channels * (bits / 8), sampleRate),
    tags: list ? listInfo(b, list) : {}, codec: codecName(format, bits),
  };
}

const READERS = {
  "1:8": (v) => (o) => (v.getUint8(o) - 128) / 128,
  "1:16": (v) => (o) => v.getInt16(o, true) / 32768,
  "1:24": (v) => (o) => (((v.getUint8(o + 2) << 24) | (v.getUint8(o + 1) << 16) | (v.getUint8(o) << 8)) >> 8) / 8388608,
  "1:32": (v) => (o) => v.getInt32(o, true) / 2147483648,
  "3:32": (v) => (o) => v.getFloat32(o, true),
  "3:64": (v) => (o) => v.getFloat64(o, true),
};

function sampleReader(format, bits, view) {
  const make = READERS[`${format}:${bits}`];
  return make ? make(view) : null;
}

/**
 * Decode `count` frames starting at byte `base` of `b` into per-channel Float32Arrays.
 * Returns null for compressed or unsupported sample formats.
 */
export function decodeFrames(b, h, base, count) {
  const read = sampleReader(h.format, h.bitsPerSample, new DataView(b.buffer, b.byteOffset, b.byteLength));
  if (!read) return null;
  const step = h.bitsPerSample / 8;
  const channels = Array.from({ length: h.channels }, () => new Float32Array(count));
  for (let i = 0; i < count; i += 1) {
    const at = base + i * step * h.channels;
    for (let c = 0; c < h.channels; c += 1) channels[c][i] = read(at + c * step);
  }
  return channels;
}

/** Decode a PCM or float WAV to per-channel Float32Array. Returns null for compressed/unsupported WAVs. */
export function parseWav(b) {
  const h = wavHeader(b);
  if (!h || !h.channels || !h.presentFrames || !h.sampleRate) return null;
  const channels = decodeFrames(b, h, h.dataStart, h.presentFrames);
  return channels ? { channels, sampleRate: h.sampleRate, header: h } : null;
}

/** Build a 16-bit PCM WAV file from per-channel float arrays (used by tests and sample generators). */
export function buildWav(channels, sampleRate) {
  const n = channels[0].length;
  const ch = channels.length;
  const out = new Uint8Array(44 + n * ch * 2);
  const dv = new DataView(out.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i += 1) out[o + i] = s.charCodeAt(i); };
  tag(0, "RIFF"); dv.setUint32(4, 36 + n * ch * 2, true); tag(8, "WAVE"); tag(12, "fmt ");
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * ch * 2, true); dv.setUint16(32, ch * 2, true); dv.setUint16(34, 16, true); tag(36, "data"); dv.setUint32(40, n * ch * 2, true);
  for (let i = 0; i < n; i += 1) {
    for (let c = 0; c < ch; c += 1) dv.setInt16(44 + (i * ch + c) * 2, Math.max(-32768, Math.min(32767, Math.round(channels[c][i] * 32767))), true);
  }
  return out;
}
