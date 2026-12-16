// Minimal PNG encoder/decoder in plain JS (fflate does the zlib part). No canvas needed, so it works in a Worker and in tests.
import { zlibSync, unzlibSync } from "fflate";
import { u32 } from "./util.js";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes, start = 0, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function assemble(chunks) {
  const total = SIGNATURE.length + chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  out.set(SIGNATURE);
  let pos = SIGNATURE.length;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

function ihdr(width, height, depth, colorType) {
  const d = new Uint8Array(13);
  const dv = new DataView(d.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  d[8] = depth;
  d[9] = colorType;
  return chunk("IHDR", d);
}

/**
 * Indexed PNG. `indices` is width*height palette indexes, `palette` is [[r,g,b],...].
 * Palette index 0 is transparent when `transparentZero` is set. `scale` repeats every pixel scale x scale times.
 */
export function encodeIndexedPng(width, height, indices, palette, { transparentZero = false, scale = 1 } = {}) {
  const w = width * scale;
  const h = height * scale;
  const raw = new Uint8Array((w + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const srcRow = Math.floor(y / scale) * width;
    const dst = y * (w + 1) + 1;
    for (let x = 0; x < w; x += 1) raw[dst + x] = indices[srcRow + Math.floor(x / scale)];
  }
  const plte = new Uint8Array(palette.length * 3);
  palette.forEach((c, i) => plte.set(c, i * 3));
  const chunks = [ihdr(w, h, 8, 3), chunk("PLTE", plte)];
  if (transparentZero) chunks.push(chunk("tRNS", Uint8Array.from([0])));
  chunks.push(chunk("IDAT", zlibSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0)));
  return assemble(chunks);
}

/** RGBA PNG (colour type 6, filter 0). */
export function encodeRgbaPng(width, height, rgba) {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  return assemble([ihdr(width, height, 8, 6), chunk("IDAT", zlibSync(raw, { level: 6 })), chunk("IEND", new Uint8Array(0))]);
}

// ---------------------------------------------------------------- decoder

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilterRow(type, row, prev, bpp) {
  for (let i = 0; i < row.length; i += 1) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const up = prev ? prev[i] : 0;
    const upLeft = prev && i >= bpp ? prev[i - bpp] : 0;
    let add = 0;
    if (type === 1) add = left;
    else if (type === 2) add = up;
    else if (type === 3) add = (left + up) >> 1;
    else if (type === 4) add = paeth(left, up, upLeft);
    row[i] = (row[i] + add) & 0xff;
  }
}

const CHUNK_HANDLERS = {
  IHDR: (out, d) => { out.header = { width: u32(d, 0, false), height: u32(d, 4, false), depth: d[8], colorType: d[9], interlace: d[12] }; },
  PLTE: (out, d) => { out.palette = d; },
  tRNS: (out, d) => { out.trns = d; },
  IDAT: (out, d) => { out.idat.push(d); },
  acTL: (out, d) => { out.frames = u32(d, 0, false); out.plays = u32(d, 4, false); },
};

/** Parse chunks. Returns {header, palette, trns, idat, frames, types, ended} (`ended`: the IEND chunk is there) or null when not a PNG. */
export function readPngChunks(bytes) {
  if (bytes.length < 33 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
  const out = { header: null, palette: null, trns: null, idat: [], frames: 0, plays: 0, types: [], ended: false };
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = u32(bytes, pos, false);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const handler = CHUNK_HANDLERS[type];
    if (handler) handler(out, bytes.subarray(pos + 8, pos + 8 + len));
    if (!out.types.includes(type)) out.types.push(type);
    if (type === "IEND") { out.ended = true; break; }
    pos += 12 + len;
  }
  return out.header ? out : null;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

function sampleAt(row, depth, index) {
  if (depth === 8) return row[index];
  if (depth === 16) return row[index * 2];
  const perByte = 8 / depth;
  const byte = row[Math.floor(index / perByte)];
  const shift = 8 - depth * ((index % perByte) + 1);
  return (byte >> shift) & ((1 << depth) - 1);
}

function writePalette(rgba, o, row, depth, x, pal, trns) {
  const idx = sampleAt(row, depth, x);
  rgba[o] = pal[idx * 3] || 0;
  rgba[o + 1] = pal[idx * 3 + 1] || 0;
  rgba[o + 2] = pal[idx * 3 + 2] || 0;
  rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
}

function writeGrey(rgba, o, row, depth, x, hasAlpha) {
  const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1;
  const g = Math.round(sampleAt(row, depth, x * (hasAlpha ? 2 : 1)) * scale);
  rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g;
  rgba[o + 3] = hasAlpha ? sampleAt(row, depth, x * 2 + 1) : 255;
}

function writeColour(rgba, o, row, depth, x, hasAlpha) {
  const px = hasAlpha ? 4 : 3;
  rgba[o] = sampleAt(row, depth, x * px);
  rgba[o + 1] = sampleAt(row, depth, x * px + 1);
  rgba[o + 2] = sampleAt(row, depth, x * px + 2);
  rgba[o + 3] = hasAlpha ? sampleAt(row, depth, x * 4 + 3) : 255;
}

function writeRow(rgba, y, width, row, header, parsed) {
  const { depth, colorType } = header;
  for (let x = 0; x < width; x += 1) {
    const o = (y * width + x) * 4;
    if (colorType === 3) writePalette(rgba, o, row, depth, x, parsed.palette || [], parsed.trns);
    else if (colorType === 0 || colorType === 4) writeGrey(rgba, o, row, depth, x, colorType === 4);
    else writeColour(rgba, o, row, depth, x, colorType === 6);
  }
}

function inflateIdat(parsed, expected) {
  try {
    const raw = unzlibSync(concat(parsed.idat));
    return raw.length >= expected ? raw : null;
  } catch {
    return null;
  }
}

/** Decode a non-interlaced PNG to RGBA. Returns null for unsupported variants (Adam7, corrupt data). */
export function decodePng(bytes) {
  const parsed = readPngChunks(bytes);
  if (!parsed || parsed.header.interlace !== 0) return null;
  const { width, height, depth, colorType } = parsed.header;
  const channels = CHANNELS[colorType];
  if (!channels || width * height > 120e6) return null;
  const rowBytes = Math.ceil((width * channels * depth) / 8);
  const raw = inflateIdat(parsed, (rowBytes + 1) * height);
  if (!raw) return null;
  const bpp = Math.max(1, (channels * depth) >> 3);
  const rgba = new Uint8Array(width * height * 4);
  let prev = null;
  for (let y = 0; y < height; y += 1) {
    const start = y * (rowBytes + 1);
    const row = raw.subarray(start + 1, start + 1 + rowBytes);
    unfilterRow(raw[start], row, prev, bpp);
    writeRow(rgba, y, width, row, parsed.header, parsed);
    prev = row;
  }
  const hasAlpha = colorType === 4 || colorType === 6 || (colorType === 3 && Boolean(parsed.trns));
  return { width, height, rgba, hasAlpha, frames: parsed.frames };
}
