// Fixture builders for tests (generated in code, no binaries in the repo). Not imported by the app.
import { buildWav } from "./wav.js";
import { encodeRgbaPng, crc32 } from "./png.js";

export const enc = (s) => new TextEncoder().encode(s);

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

export const be32 = (n) => Uint8Array.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
export const be16 = (n) => Uint8Array.from([(n >> 8) & 255, n & 255]);
export const le16 = (n) => Uint8Array.from([n & 255, (n >> 8) & 255]);
export const le32 = (n) => Uint8Array.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);

export function sine(freq, seconds, sampleRate = 44100, amp = 0.5) {
  return Float32Array.from({ length: Math.round(seconds * sampleRate) }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / sampleRate));
}

export const wavFile = (channels, rate = 44100) => buildWav(channels, rate);

export function noise(n, seed = 1) {
  let x = seed >>> 0;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; out[i] = x & 0xff; }
  return out;
}

/** A PNG with a left half red, right half blue and a bright strip on top. */
export function twoColorPng(w = 64, h = 48) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 4;
      const strip = y < 6;
      rgba.set(strip ? [250, 250, 250, 255] : x < w / 2 ? [220, 30, 30, 255] : [30, 60, 200, 255], o);
    }
  }
  return encodeRgbaPng(w, h, rgba);
}

/** Animated GIF with n frames of 1x1 pixels and the given delay (centiseconds). */
export function gifFile(frames = 3, delayCs = 10) {
  const parts = [enc("GIF89a"), le16(1), le16(1), Uint8Array.from([0x80, 0, 0]), Uint8Array.from([255, 0, 0, 0, 0, 255])];
  parts.push(Uint8Array.from([0x21, 0xff, 0x0b, ...enc("NETSCAPE2.0"), 3, 1, 0, 0, 0]));
  for (let i = 0; i < frames; i += 1) {
    parts.push(Uint8Array.from([0x21, 0xf9, 4, 0, delayCs & 255, 0, 0, 0]));
    parts.push(Uint8Array.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0]));
  }
  parts.push(Uint8Array.from([0x3b]));
  return concat(...parts);
}

/** JPEG skeleton with an EXIF block (Make, Model) and a SOF0 header. Not decodable, but readable by header parsers and exifr. */
export function jpegWithExif({ width = 4000, height = 3000, make = "TestCam", model = "T-1000" } = {}) {
  const ascii = (s) => Uint8Array.from([...enc(s), 0]);
  const [makeB, modelB] = [ascii(make), ascii(model)];
  const dataStart = 8 + 2 + 2 * 12 + 4;
  const entry = (tag, bytes, offset) => concat(le16(tag), le16(2), le32(bytes.length), le32(offset));
  const ifd0 = concat(le16(2), entry(0x010f, makeB, dataStart), entry(0x0110, modelB, dataStart + makeB.length), le32(0));
  const tiff = concat(enc("II"), le16(42), le32(8), ifd0, makeB, modelB);
  const app1 = concat(enc("Exif\0\0"), tiff);
  const sof = concat(Uint8Array.from([8]), be16(height), be16(width), Uint8Array.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));
  return concat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1]), be16(app1.length + 2), app1, Uint8Array.from([0xff, 0xc0]), be16(sof.length + 2), sof, Uint8Array.from([0xff, 0xd9]));
}

export const box = (type, ...payload) => {
  const body = concat(...payload);
  return concat(be32(8 + body.length), enc(type), body);
};

/** AAC AudioSpecificConfig descriptors (ES, decoder config, decoder-specific info) for an esds box: AAC-LC, 44.1 kHz. */
export function esdsBox(channelConfig) {
  const asc = Uint8Array.from([0x12, (channelConfig & 15) << 3]); // 00010 0100 cccc 000
  const spec = concat(Uint8Array.from([0x05, asc.length]), asc);
  const dec = concat(Uint8Array.from([0x04, 13 + spec.length, 0x40, 0x15]), new Uint8Array(11), spec);
  const es = concat(Uint8Array.from([0x03, 3 + dec.length, 0, 1, 0]), dec);
  return box("esds", be32(0), es);
}

/**
 * A small but structurally valid MP4 with one video (30 fps, 90 frames) and one audio track.
 * Options: `fourcc` of the video sample entry, `channelConfig` (adds an esds box that overrides the sample entry's channel count),
 * `rotate` (0, 90, 180 or 270 degrees in the track matrix), `cutMdat` (the mdat announces more bytes than the file holds).
 */
export function mp4File({ fourcc = "avc1", channelConfig = 0, rotate = 0, cutMdat = false } = {}) {
  const mvhd = box("mvhd", be32(0), be32(0), be32(0), be32(1000), be32(3000), new Uint8Array(80));
  const matrix = new Uint8Array(72);
  const dv = new DataView(matrix.buffer);
  const cos = Math.round(Math.cos((rotate * Math.PI) / 180));
  const sin = Math.round(Math.sin((rotate * Math.PI) / 180));
  dv.setInt32(36, cos * 65536); dv.setInt32(40, sin * 65536); dv.setInt32(48, -sin * 65536); dv.setInt32(52, cos * 65536);
  const track = (handler, entry, delta, count, size, width, height, tk = new Uint8Array(72)) => box("trak",
    box("tkhd", be32(0), tk, be32(width * 65536), be32(height * 65536)),
    box("mdia", box("mdhd", be32(0), be32(0), be32(0), be32(1000), be32(3000), be32(0)), box("hdlr", be32(0), be32(0), enc(handler), new Uint8Array(12)),
      box("minf", box("stbl", box("stsd", be32(0), be32(1), entry), box("stts", be32(0), be32(1), be32(count), be32(delta)), box("stsz", be32(0), be32(size), be32(count))))));
  const visual = box(fourcc, new Uint8Array(6), be16(1), new Uint8Array(16), be16(1280), be16(720), new Uint8Array(50));
  const audioHead = [new Uint8Array(6), be16(1), new Uint8Array(8), be16(2), be16(16), be16(0), be16(0), be32(44100 * 65536)];
  const audioEntry = box("mp4a", ...audioHead, ...(channelConfig ? [esdsBox(channelConfig)] : []));
  const moov = box("moov", mvhd, track("vide", visual, 33, 90, 5000, 1280, 720, matrix), track("soun", audioEntry, 1024, 130, 400, 0, 0));
  const mdat = cutMdat ? concat(be32(10000000), enc("mdat"), new Uint8Array(32)) : box("mdat", new Uint8Array(32));
  return concat(box("ftyp", enc("isom"), be32(512), enc("isomiso2")), moov, mdat);
}

/** WebM-ish EBML head: DocType, Info (duration 12.5 s) and one video track (VP9, 1920x1080, 25 fps). */
export function webmHead() {
  const el = (idBytes, payload) => concat(Uint8Array.from(idBytes), Uint8Array.from([0x80 | payload.length]), payload);
  const f64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return b; };
  const header = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], enc("webm")));
  const info = el([0x15, 0x49, 0xa9, 0x66], concat(el([0x2a, 0xd7, 0xb1], be32(1000000)), el([0x44, 0x89], f64(12500))));
  const video = el([0xe0], concat(el([0xb0], be16(1920)), el([0xba], be16(1080))));
  const entry = el([0xae], concat(el([0x83], Uint8Array.from([1])), el([0x86], enc("V_VP9")), el([0x23, 0xe3, 0x83], be32(40000000)), video));
  const tracks = el([0x16, 0x54, 0xae, 0x6b], entry);
  const segmentBody = concat(info, tracks);
  return concat(header, Uint8Array.from([0x18, 0x53, 0x80, 0x67, 0x01, 0, 0, 0, 0, 0, 0, segmentBody.length]), segmentBody);
}

/** ID3v2 tag + n silent 128 kbps 44.1 kHz stereo MPEG-1 layer 3 frames. */
export function mp3File(frames = 8) {
  const text = (id, value) => { const payload = concat(Uint8Array.from([0]), enc(value)); return concat(enc(id), be32(payload.length), Uint8Array.from([0, 0]), payload); };
  const body = concat(text("TIT2", "Silent Song"), text("TPE1", "The Nulls"));
  const sync = (n) => Uint8Array.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
  const tag = concat(enc("ID3"), Uint8Array.from([3, 0, 0]), sync(body.length), body);
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  return concat(tag, ...Array.from({ length: frames }, () => frame));
}

export function flacHead() {
  const info = new Uint8Array(34);
  const sr = 48000;
  info[10] = (sr >> 12) & 255; info[11] = (sr >> 4) & 255; info[12] = ((sr & 15) << 4) | (1 << 1) | 0; info[13] = (15 << 4) | 0;
  new DataView(info.buffer).setUint32(14, 48000 * 3);
  return concat(enc("fLaC"), Uint8Array.from([0x80, 0, 0, 34]), info);
}

/** A TIFF-structured EXIF block (little endian) with Make and DateTimeOriginal ("YYYY:MM:DD HH:MM:SS") in the Exif IFD. */
export function exifTiff({ make = "Sony", taken = "2024:07:14 10:30:00" } = {}) {
  const makeB = Uint8Array.from([...enc(make), 0]);
  const takenB = Uint8Array.from([...enc(taken), 0]);
  const ifd0 = 8;
  const makeAt = ifd0 + 2 + 2 * 12 + 4;
  const exifAt = makeAt + makeB.length + (makeB.length & 1);
  const takenAt = exifAt + 2 + 12 + 4;
  const entry = (tag, type, count, value) => concat(le16(tag), le16(type), le32(count), le32(value));
  return concat(
    enc("II"), le16(42), le32(ifd0),
    le16(2), entry(0x010f, 2, makeB.length, makeAt), entry(0x8769, 4, 1, exifAt), le32(0),
    makeB, new Uint8Array(makeB.length & 1),
    le16(1), entry(0x9003, 2, takenB.length, takenAt), le32(0), takenB,
  );
}

/** WebP (VP8X) with an EXIF chunk. */
export function webpWithExif(tiff) {
  const chunk = (id, payload) => concat(enc(id), le32(payload.length), payload, new Uint8Array(payload.length & 1));
  const vp8x = chunk("VP8X", concat(Uint8Array.from([0x08, 0, 0, 0]), Uint8Array.from([63, 0, 0]), Uint8Array.from([47, 0, 0])));
  const exif = tiff ? chunk("EXIF", tiff) : new Uint8Array(0);
  const body = concat(enc("WEBP"), vp8x, exif);
  return concat(enc("RIFF"), le32(body.length), body);
}

/** Inserts an eXIf chunk in front of the IEND chunk of a PNG. */
export function pngWithExif(png, tiff) {
  const type = enc("eXIf");
  const crcInput = concat(type, tiff);
  const chunk = concat(be32(tiff.length), type, tiff, be32(crc32(crcInput)));
  return concat(png.subarray(0, png.length - 12), chunk, png.subarray(png.length - 12));
}

/** A JPEG whose only APP1 segment carries the given EXIF block. */
export function jpegWithTiff(tiff, { width = 640, height = 480, complete = true } = {}) {
  const app1 = concat(enc("Exif\0\0"), tiff);
  const sof = concat(Uint8Array.from([8]), be16(height), be16(width), Uint8Array.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));
  const sos = Uint8Array.from([0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);
  return concat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1]), be16(app1.length + 2), app1, Uint8Array.from([0xff, 0xc0]), be16(sof.length + 2), sof, sos, noise(200, 3).map((v) => (v === 0xff ? 0 : v)), complete ? Uint8Array.from([0xff, 0xd9]) : new Uint8Array(0));
}

/** HEIC skeleton: ftyp, then meta > iprp > ipco with two ispe boxes (a 512x512 tile and the 1500x1000 picture) and an hvcC box. */
export function heicFile({ width = 1500, height = 1000, rotate = 0 } = {}) {
  const ispe = (w, h) => box("ispe", be32(0), be32(w), be32(h));
  const props = [ispe(512, 512), box("hvcC", new Uint8Array(8)), ispe(width, height), ...(rotate ? [box("irot", Uint8Array.from([(rotate / 90) & 3]))] : [])];
  const meta = box("meta", be32(0), box("iprp", box("ipco", ...props)));
  return concat(box("ftyp", enc("heic"), be32(0), enc("mif1heic")), meta, box("mdat", noise(400, 9)));
}

/** A one-strip little-endian TIFF with width, height, bits per sample, compression and photometric tags. */
export function tiffFile({ width = 300, height = 200, pages = 1 } = {}) {
  const entry = (tag, value) => concat(le16(tag), le16(3), le32(1), le16(value), le16(0));
  const ifdSize = 2 + 5 * 12 + 4;
  const ifd = (at, hasNext) => concat(le16(5), entry(256, width), entry(257, height), entry(258, 8), entry(259, 5), entry(262, 2), le32(hasNext ? at + ifdSize : 0));
  return concat(enc("II"), le16(42), le32(8), ...Array.from({ length: pages }, (_, i) => ifd(8 + i * ifdSize, i < pages - 1)));
}

/** A minimal OLE2 (compound file) shell with the given stream names spelled in UTF-16LE inside a directory sector. */
export function oleFile(...streams) {
  const out = new Uint8Array(2048);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  streams.forEach((name, i) => {
    for (let k = 0; k < name.length; k += 1) out[1024 + i * 128 + k * 2] = name.charCodeAt(k);
  });
  return out;
}

/**
 * A Blob-like file of any size whose bytes are produced on demand by `fill(start, end) -> Uint8Array`:
 * lets tests exercise files of hundreds of megabytes without holding them in memory.
 */
export function virtualFile(size, name, fill, type = "") {
  return {
    name, size, type, lastModified: 0,
    slice: (start = 0, end = size) => {
      const from = Math.max(0, Math.min(size, start));
      const to = Math.max(from, Math.min(size, end));
      return { size: to - from, arrayBuffer: async () => { const bytes = fill(from, to); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } };
    },
  };
}
