// Minimal Matroska/WebM reader: duration, tracks, codecs, resolution, frame rate. Info and Tracks sit at the start of the file.
import { asciiAt } from "./util.js";

const ID = {
  EBML: 0x1a45dfa3, DOCTYPE: 0x4282, SEGMENT: 0x18538067, INFO: 0x1549a966, TRACKS: 0x1654ae6b, CLUSTER: 0x1f43b675, TRACK_ENTRY: 0xae,
  TIMECODE_SCALE: 0x2ad7b1, DURATION: 0x4489, TITLE: 0x7ba9, MUXING_APP: 0x4d80, WRITING_APP: 0x5741,
  TRACK_TYPE: 0x83, CODEC_ID: 0x86, DEFAULT_DURATION: 0x23e383, VIDEO: 0xe0, AUDIO: 0xe1, PIXEL_W: 0xb0, PIXEL_H: 0xba,
  SAMPLE_RATE: 0xb5, CHANNELS: 0x9f, BIT_DEPTH: 0x6264, LANGUAGE: 0x22b59c, TRACK_NAME: 0x536e,
};
const CODEC_NAMES = {
  V_VP8: "VP8", V_VP9: "VP9", V_AV1: "AV1", "V_MPEG4/ISO/AVC": "H.264 (AVC)", "V_MPEGH/ISO/HEVC": "H.265 (HEVC)", V_THEORA: "Theora", "V_MPEG4/ISO/SP": "MPEG-4 Visual", "V_MPEG4/ISO/ASP": "MPEG-4 Visual",
  A_OPUS: "Opus", A_VORBIS: "Vorbis", A_AAC: "AAC", A_FLAC: "FLAC", A_AC3: "Dolby Digital (AC-3)", A_EAC3: "Dolby Digital Plus", A_MPEG: "MP3", "A_MPEG/L3": "MP3", A_DTS: "DTS",
};
const MASTERS = new Set([ID.SEGMENT, ID.INFO, ID.TRACKS, ID.TRACK_ENTRY, ID.VIDEO, ID.AUDIO, ID.EBML]);

function vintLength(first) {
  for (let len = 1; len <= 8; len += 1) if (first & (0x100 >> len)) return len;
  return 0;
}

function readId(b, pos) {
  const len = vintLength(b[pos]);
  if (!len || len > 4 || pos + len > b.length) return null;
  let id = 0;
  for (let i = 0; i < len; i += 1) id = id * 256 + b[pos + i];
  return { id, len };
}

function readSize(b, pos) {
  const len = vintLength(b[pos]);
  if (!len || pos + len > b.length) return null;
  let size = b[pos] & (0xff >> len);
  let allOnes = size === 0xff >> len;
  for (let i = 1; i < len; i += 1) { size = size * 256 + b[pos + i]; allOnes = allOnes && b[pos + i] === 0xff; }
  return { size: allOnes ? -1 : size, len };
}

const readUint = (b, s, e) => { let v = 0; for (let i = s; i < e; i += 1) v = v * 256 + b[i]; return v; };
const readFloat = (b, s, e) => { const dv = new DataView(b.buffer, b.byteOffset + s, e - s); return e - s === 4 ? dv.getFloat32(0) : e - s === 8 ? dv.getFloat64(0) : 0; };
const readStr = (b, s, e) => asciiAt(b, s, e - s).replace(/\0+$/, "");

const TRACK_FIELDS = {
  [ID.TRACK_TYPE]: (t, v) => { t.type = v === 1 ? "video" : v === 2 ? "audio" : v === 17 ? "subtitle" : `type ${v}`; },
  [ID.DEFAULT_DURATION]: (t, v) => { t.fps = v > 0 ? 1e9 / v : 0; },
  [ID.PIXEL_W]: (t, v) => { t.width = v; },
  [ID.PIXEL_H]: (t, v) => { t.height = v; },
  [ID.CHANNELS]: (t, v) => { t.channels = v; },
  [ID.BIT_DEPTH]: (t, v) => { t.bitDepth = v; },
};

const INFO_FIELDS = {
  [ID.DOCTYPE]: (st, b, s, e) => { st.docType = readStr(b, s, e); },
  [ID.TIMECODE_SCALE]: (st, b, s, e) => { st.timecodeScale = readUint(b, s, e); },
  [ID.DURATION]: (st, b, s, e) => { st.duration = readFloat(b, s, e); },
  [ID.TITLE]: (st, b, s, e) => { st.title = readStr(b, s, e); },
  [ID.MUXING_APP]: (st, b, s, e) => { st.muxingApp = readStr(b, s, e); },
  [ID.WRITING_APP]: (st, b, s, e) => { st.writingApp = readStr(b, s, e); },
};

const TRACK_STRINGS = {
  [ID.CODEC_ID]: (t, b, s, e) => { t.codec = readStr(b, s, e); },
  [ID.SAMPLE_RATE]: (t, b, s, e) => { t.sampleRate = Math.round(readFloat(b, s, e)); },
  [ID.LANGUAGE]: (t, b, s, e) => { t.language = readStr(b, s, e); },
};

function leaf(b, id, s, e, st) {
  if (INFO_FIELDS[id]) INFO_FIELDS[id](st, b, s, e);
  else if (st.track && TRACK_STRINGS[id]) TRACK_STRINGS[id](st.track, b, s, e);
  else if (st.track && TRACK_FIELDS[id]) TRACK_FIELDS[id](st.track, readUint(b, s, e));
}

function walk(b, start, end, st, depth = 0) {
  let pos = start;
  while (pos + 2 <= end && depth < 8) {
    const idr = readId(b, pos);
    if (!idr) break;
    const sz = readSize(b, pos + idr.len);
    if (!sz) break;
    const dataStart = pos + idr.len + sz.len;
    const dataEnd = sz.size < 0 ? end : Math.min(end, dataStart + sz.size);
    if (idr.id === ID.CLUSTER) break;
    if (MASTERS.has(idr.id)) {
      if (idr.id === ID.TRACK_ENTRY) { st.track = { type: "", codec: "", width: 0, height: 0, fps: 0, sampleRate: 0, channels: 0 }; st.tracks.push(st.track); }
      walk(b, dataStart, dataEnd, st, depth + 1);
    } else leaf(b, idr.id, dataStart, dataEnd, st);
    pos = dataEnd;
  }
}

/** Parse the head of a Matroska/WebM file. Returns null when it is not EBML. */
export function parseEbml(b) {
  if (b.length < 12 || readId(b, 0)?.id !== ID.EBML) return null;
  const st = { tracks: [], track: null, timecodeScale: 1000000, duration: 0 };
  walk(b, 0, b.length, st);
  return {
    docType: st.docType || "matroska", title: st.title || "", muxingApp: st.muxingApp || "", writingApp: st.writingApp || "",
    durationSec: st.duration > 0 ? (st.duration * st.timecodeScale) / 1e9 : 0,
    tracks: st.tracks.map((t) => ({ ...t, codecId: t.codec, codec: CODEC_NAMES[t.codec] || t.codec })),
  };
}
