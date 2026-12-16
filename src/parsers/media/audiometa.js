// Audio container headers: MP3 (ID3, Xing), FLAC, Ogg Vorbis/Opus, M4A, WAV. Used for tags and as the no-decoder fallback.
import { u16, u32, u64, asciiAt, readSlice } from "./util.js";
import { tr } from "../../i18n/core.js";
import { mpegFrameLength } from "../../core/detect.js";
import { wavHeader } from "./wav.js";
import { readMp4 } from "./mp4.js";
import { parseEbml } from "./ebml.js";

const TEXT_ENCODINGS = ["windows-1252", "utf-16", "utf-16be", "utf-8"];
const ID3_NAMES = { TIT2: "Title", TPE1: "Artist", TALB: "Album", TYER: "Year", TDRC: "Year", TCON: "Genre", TRCK: "Track", TPE2: "Album artist", TCOM: "Composer" };

function decodeId3Text(b, start, end) {
  const enc = TEXT_ENCODINGS[b[start]] || "windows-1252";
  try { return new TextDecoder(enc).decode(b.subarray(start + 1, end)).replace(/\0+/g, " ").trim(); } catch { return ""; }
}

const syncsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

/** ID3v2 tag at the start of an MP3: {size, tags} (size = bytes the tag occupies). */
export function id3v2(b) {
  if (asciiAt(b, 0, 3) !== "ID3" || b.length < 10) return { size: 0, tags: {} };
  const major = b[3];
  const size = syncsafe(b, 6) + 10;
  const tags = {};
  let pos = 10;
  while (major >= 3 && pos + 10 < Math.min(size, b.length)) {
    const id = asciiAt(b, pos, 4);
    const len = major === 4 ? syncsafe(b, pos + 4) : u32(b, pos + 4, false);
    if (!/^[A-Z0-9]{4}$/.test(id) || len <= 0 || pos + 10 + len > b.length) break;
    if (ID3_NAMES[id]) tags[ID3_NAMES[id]] = decodeId3Text(b, pos + 10, pos + 10 + len);
    pos += 10 + len;
  }
  return { size, tags };
}

const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function firstFrame(b, from) {
  for (let i = from; i + 4 < Math.min(b.length, from + 65536); i += 1) {
    const len = mpegFrameLength(b, i);
    if (len > 0 && (i + len + 4 > b.length || mpegFrameLength(b, i + len) > 0)) return i;
  }
  return -1;
}

function xingFrames(b, at, version, mono) {
  const side = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const tag = asciiAt(b, at + 4 + side + ((b[at + 1] & 1) === 0 ? 2 : 0), 4);
  const base = at + 4 + side + ((b[at + 1] & 1) === 0 ? 2 : 0);
  if ((tag === "Xing" || tag === "Info") && (u32(b, base + 4, false) & 1)) return { frames: u32(b, base + 8, false), vbr: tag === "Xing" };
  if (asciiAt(b, at + 36, 4) === "VBRI") return { frames: u32(b, at + 14, false), vbr: true };
  return null;
}

function mpegName(version, layer) {
  return `MP3 (MPEG-${version === 3 ? "1" : version === 2 ? "2" : "2.5"} layer ${layer})`;
}

function samplesPerFrame(version, layer) {
  if (layer === 1) return 384;
  return layer === 2 || version === 3 ? 1152 : 576;
}

function mp3Timing(b, at, id3Size, fileSize) {
  const version = (b[at + 1] >> 3) & 3;
  const layer = 4 - ((b[at + 1] >> 1) & 3);
  const rate = MP3_RATES[version][(b[at + 2] >> 2) & 3];
  const mono = ((b[at + 3] >> 6) & 3) === 3;
  const spf = samplesPerFrame(version, layer);
  const nominal = (mpegFrameLength(b, at) * 8 * rate) / spf;
  const xing = layer === 3 ? xingFrames(b, at, version, mono) : null;
  const audioBytes = Math.max(0, fileSize - id3Size);
  const fromXing = xing ? (xing.frames * spf) / rate : 0;
  const durationSec = fromXing || (nominal ? (audioBytes * 8) / nominal : 0);
  return {
    sampleRate: rate, channels: mono ? 1 : 2, codec: mpegName(version, layer), vbr: Boolean(xing?.vbr), durationExact: Boolean(fromXing),
    bitrate: durationSec > 0 ? (audioBytes * 8) / durationSec : nominal, durationSec,
  };
}

export function mp3Header(b, fileSize) {
  const id3 = id3v2(b);
  const at = firstFrame(b, id3.size);
  if (at < 0) return { tags: id3.tags, codec: "MP3" };
  return { ...mp3Timing(b, at, id3.size, fileSize), tags: id3.tags };
}

const VORBIS_NAMES = { TITLE: "Title", ARTIST: "Artist", ALBUM: "Album", DATE: "Year", GENRE: "Genre", TRACKNUMBER: "Track", ALBUMARTIST: "Album artist", COMPOSER: "Composer" };

function vorbisComments(b, start) {
  const tags = {};
  const vendorLen = u32(b, start);
  let pos = start + 4 + vendorLen;
  const count = Math.min(u32(b, pos), 200);
  pos += 4;
  for (let i = 0; i < count && pos + 4 <= b.length; i += 1) {
    const len = u32(b, pos);
    const text = new TextDecoder().decode(b.subarray(pos + 4, pos + 4 + len));
    const eq = text.indexOf("=");
    const name = eq > 0 ? VORBIS_NAMES[text.slice(0, eq).toUpperCase()] : null;
    if (name) tags[name] = text.slice(eq + 1);
    pos += 4 + len;
  }
  return tags;
}

function flacStreamInfo(b, d) {
  const sampleRate = (b[d + 10] << 12) | (b[d + 11] << 4) | (b[d + 12] >> 4);
  const total = (b[d + 13] & 15) * 4294967296 + u32(b, d + 14, false);
  return {
    sampleRate, channels: ((b[d + 12] >> 1) & 7) + 1, bitDepth: (((b[d + 12] & 1) << 4) | (b[d + 13] >> 4)) + 1,
    durationSec: sampleRate && total ? total / sampleRate : 0, durationExact: Boolean(sampleRate && total),
  };
}

export function flacHeader(b, fileSize) {
  if (asciiAt(b, 0, 4) !== "fLaC") return null;
  const out = { codec: "FLAC", tags: {} };
  let pos = 4;
  while (pos + 4 <= b.length) {
    const type = b[pos] & 0x7f;
    const len = (b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3];
    const d = pos + 4;
    if (type === 0 && d + 18 <= b.length) Object.assign(out, flacStreamInfo(b, d));
    if (type === 4 && d + len <= b.length) out.tags = vorbisComments(b, d);
    if (b[pos] & 0x80) break;
    pos = d + len;
  }
  out.bitrate = out.durationSec ? (fileSize * 8) / out.durationSec : 0;
  return out;
}

function indexOfAscii(b, text, from = 0) {
  outer: for (let i = from; i + text.length <= b.length; i += 1) {
    for (let k = 0; k < text.length; k += 1) if (b[i + k] !== text.charCodeAt(k)) continue outer;
    return i;
  }
  return -1;
}

function lastGranule(tail) {
  for (let i = tail.length - 27; i >= 0; i -= 1) {
    if (tail[i] === 0x4f && asciiAt(tail, i, 4) === "OggS") return u64(tail, i + 6, true);
  }
  return 0;
}

function opusFacts(b, at, granule) {
  const tags = indexOfAscii(b, "OpusTags", at);
  return {
    codec: "Opus", channels: b[at + 9], sampleRate: 48000,
    durationSec: granule > 0 ? Math.max(0, granule - u16(b, at + 10)) / 48000 : 0, tags: tags >= 0 ? vorbisComments(b, tags + 8) : {},
  };
}

function vorbisFacts(b, at, granule) {
  const tags = indexOfAscii(b, "\x03vorbis", at);
  const sampleRate = u32(b, at + 12);
  return {
    codec: "Vorbis", channels: b[at + 11], sampleRate,
    durationSec: granule > 0 && sampleRate ? granule / sampleRate : 0, tags: tags >= 0 ? vorbisComments(b, tags + 7) : {},
  };
}

export function oggHeader(b, tail, fileSize) {
  const vorbis = indexOfAscii(b, "\x01vorbis");
  const opus = indexOfAscii(b, "OpusHead");
  if (vorbis < 0 && opus < 0) return null;
  const granule = tail ? lastGranule(tail) : 0;
  const out = opus >= 0 ? opusFacts(b, opus, granule) : vorbisFacts(b, vorbis, granule);
  return { ...out, bitrate: out.durationSec ? (fileSize * 8) / out.durationSec : 0 };
}

async function m4aHeader(file) {
  const mp4 = await readMp4(file);
  if (!mp4) return null;
  const a = mp4.tracks.find((t) => t.type === "audio");
  return { codec: a ? a.codec || "AAC" : tr("unknown"), sampleRate: a ? a.sampleRate : 0, channels: a ? a.channels : 0, bitrate: a ? a.bitrate : 0, durationSec: mp4.durationSec, durationExact: !mp4.truncated, tags: mp4.tags };
}

function ebmlAudioFacts(bytes) {
  const e = parseEbml(bytes);
  const a = e && e.tracks.find((t) => t.type === "audio");
  if (!a) return null;
  return { codec: a.codec, sampleRate: a.sampleRate, channels: a.channels, bitDepth: a.bitDepth, durationSec: e.durationSec, bitrate: 0, tags: e.title ? { Title: e.title } : {} };
}

function wavFacts(bytes, fileSize) {
  const h = wavHeader(bytes, fileSize);
  if (!h) return null;
  return {
    codec: h.codec, sampleRate: h.sampleRate, channels: h.channels, bitDepth: h.bitsPerSample, bitrate: h.sampleRate * h.channels * h.bitsPerSample,
    durationSec: h.durationSec, declaredDurationSec: h.declaredDurationSec, durationExact: h.declaredDurationSec > 0, tags: h.tags, format: h.format,
  };
}

const HEADER_READERS = {
  wav: async (file, bytes) => wavFacts(bytes, file.size),
  mp3: async (file, bytes) => mp3Header(bytes, file.size),
  flac: async (file, bytes) => flacHeader(bytes, file.size),
  ogg: async (file, bytes) => oggHeader(bytes, await readSlice(file, Math.max(0, file.size - 65536), file.size), file.size),
  m4a: (file) => m4aHeader(file),
  mp4: (file) => m4aHeader(file),
  mov: (file) => m4aHeader(file),
  webm: async (file, bytes) => ebmlAudioFacts(bytes),
  mkv: async (file, bytes) => ebmlAudioFacts(bytes),
};

/** Container header facts for an audio file: {codec, sampleRate, channels, bitrate, durationSec, tags, ...} or null. */
export async function audioHeader(file, bytes, family) {
  const read = HEADER_READERS[family];
  if (!read) return null;
  try { return await read(file, bytes); } catch { return null; } // header facts are best effort
}
