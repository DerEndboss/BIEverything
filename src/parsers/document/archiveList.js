// Listing of ZIP, TAR and GZIP containers without unpacking everything.

import { unzipSync, Gunzip } from "fflate";

export function isZip(b) { return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6); }
export function isGzip(b) { return b.length >= 3 && b[0] === 0x1f && b[1] === 0x8b && b[2] === 8; }

const ASCII = new TextDecoder("utf-8", { fatal: false });
function cstr(b, from, len) {
  let end = from;
  const max = Math.min(b.length, from + len);
  while (end < max && b[end] !== 0) end++;
  return ASCII.decode(b.subarray(from, end));
}

function octal(b, from, len) {
  if (b[from] & 0x80) { // base-256 encoding for huge sizes
    let v = 0;
    for (let i = 1; i < len; i++) v = v * 256 + b[from + i];
    return v;
  }
  const s = cstr(b, from, len).trim();
  return s === "" ? 0 : parseInt(s, 8) || 0;
}

function checksumOk(b, off) {
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : b[off + i];
  return sum === octal(b, off + 148, 8);
}

export function isTar(b) {
  if (b.length < 512) return false;
  if (cstr(b, 257, 5) === "ustar") return true;
  return b[0] !== 0 && checksumOk(b, 0) && /^[0-7\s\0]*$/.test(cstr(b, 124, 12));
}

function paxPath(data) {
  const text = ASCII.decode(data);
  const out = {};
  for (const m of text.matchAll(/\d+ ([^=]+)=([^\n]*)\n/g)) out[m[1]] = m[2];
  return out;
}

function blockIsZero(b, off) {
  for (let i = 0; i < 512; i++) if (b[off + i] !== 0) return false;
  return true;
}

function readHeader(b, off) {
  const prefix = cstr(b, off + 257, 5) === "ustar" ? cstr(b, off + 345, 155) : "";
  const base = cstr(b, off, 100);
  return {
    size: octal(b, off + 124, 12), type: String.fromCharCode(b[off + 156] || 48),
    name: prefix ? `${prefix}/${base}` : base, mtime: octal(b, off + 136, 12) * 1000,
  };
}

/** Normalises an archive path: forward slashes, no leading "./" or "/". */
export function cleanPath(name) {
  return String(name).replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
}

function makeEntry(h, longName, pax) {
  const name = cleanPath((pax && pax.path) || longName || h.name);
  const dir = h.type === "5" || name.endsWith("/");
  let size = h.size;
  if (dir) size = 0;
  else if (pax && pax.size) size = Number(pax.size);
  return { name, size, csize: null, dir, mtime: h.mtime, type: h.type };
}

// links, devices and GNU long-link records are not files
const NOT_FILES = new Set(["1", "2", "3", "4", "6", "K"]);

/** Handles one real header block; returns the offset of the next one. */
function takeTarEntry(b, off, st) {
  const h = readHeader(b, off);
  const start = off + 512;
  const readable = Math.max(0, Math.min(h.size, b.length - start));
  if (readable < h.size) st.truncated = true;
  if (h.type === "L") st.longName = cstr(b, start, readable);
  else if (h.type === "x") st.pax = paxPath(b.subarray(start, start + readable));
  else if (NOT_FILES.has(h.type)) { st.links++; st.longName = null; st.pax = null; }
  else if (h.type !== "g") {
    const e = makeEntry(h, st.longName, st.pax);
    if (!e.dir && readable < h.size) { e.declared = e.size; e.size = readable; e.partial = true; }
    st.entries.push(e);
    st.longName = null; st.pax = null;
  }
  return start + Math.ceil(h.size / 512) * 512;
}

/** Lists a TAR archive. Entries: {name,size,csize:null,dir,mtime,type}. `truncated` when data ends mid-entry. */
export function listTar(b, maxEntries = 200000) {
  const st = { entries: [], longName: null, pax: null, truncated: false, links: 0 };
  let off = 0; let zero = 0;
  while (off + 512 <= b.length && st.entries.length < maxEntries) {
    if (blockIsZero(b, off)) { off += 512; if (++zero >= 2) break; continue; }
    zero = 0;
    if (!checksumOk(b, off)) break;
    off = takeTarEntry(b, off, st);
  }
  return { entries: st.entries, truncated: st.truncated || off > b.length, links: st.links };
}

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function findEocd(b) {
  const stop = Math.max(0, b.length - 65557);
  for (let i = b.length - 22; i >= stop; i--) if (u32(b, i) === 0x06054b50) return i;
  return -1;
}

function dosDate(date, time) {
  const y = 1980 + (date >> 9); const mo = (date >> 5) & 15; const d = date & 31;
  if (mo < 1 || mo > 12 || d < 1) return null;
  return Date.UTC(y, mo - 1, d, (time >> 11) & 31, (time >> 5) & 63, (time & 31) * 2);
}

/** Flags and dates from the ZIP central directory, in directory order. Returns [] when it cannot be walked. */
export function zipCentral(b) {
  const eocd = findEocd(b);
  if (eocd < 0) return [];
  let pos = u32(b, eocd + 16);
  const total = u16(b, eocd + 10);
  const out = [];
  for (let i = 0; i < total && pos + 46 <= b.length && u32(b, pos) === 0x02014b50; i++) {
    const flags = u16(b, pos + 8);
    const method = u16(b, pos + 10);
    out.push({ encrypted: (flags & 1) === 1 || method === 99, aes: method === 99, mtime: dosDate(u16(b, pos + 14), u16(b, pos + 12)) });
    pos += 46 + u16(b, pos + 28) + u16(b, pos + 30) + u16(b, pos + 32);
  }
  return out;
}

/** Lists a ZIP via its central directory; nothing is inflated. Entries also carry `encrypted` and `mtime`. */
export function listZip(b) {
  const entries = [];
  unzipSync(b, {
    filter: (f) => {
      const name = cleanPath(f.name);
      entries.push({ name, rawName: f.name, size: f.originalSize, csize: f.size, dir: name.endsWith("/"), method: f.compression });
      return false;
    },
  });
  const central = zipCentral(b);
  if (central.length === entries.length) entries.forEach((e, i) => { e.encrypted = central[i].encrypted; e.aes = central[i].aes; e.mtime = central[i].mtime; });
  return entries;
}

/** Inflates one member. `entry` is a listZip entry (or a raw member name). */
export function inflateEntry(b, entry) {
  const name = typeof entry === "string" ? entry : entry.rawName || entry.name;
  const out = unzipSync(b, { filter: (f) => f.name === name });
  return out[name] || null;
}

/** Reads the fixed gzip header and the ISIZE trailer. */
export function gzipInfo(b) {
  const flags = b[3];
  let pos = 10;
  if (flags & 4) pos += 2 + (b[pos] | (b[pos + 1] << 8));
  const name = flags & 8 ? cstr(b, pos, 512) : "";
  const mtime = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
  const n = b.length;
  const isize = n >= 4 ? (b[n - 4] | (b[n - 3] << 8) | (b[n - 2] << 16) | (b[n - 1] << 24)) >>> 0 : 0;
  return { name, mtime: mtime ? mtime * 1000 : null, isize, os: b[9] };
}

/**
 * Inflates at most `cap` bytes of a gzip stream. A stream that breaks half way (a cut-off download) still returns
 * what was inflated before the break, with `broken: true`.
 */
export function gunzipCapped(b, cap) {
  const chunks = [];
  let total = 0;
  const gz = new Gunzip((chunk) => { if (total < cap) { chunks.push(chunk); total += chunk.length; } });
  const step = 256 * 1024;
  let truncated = false;
  let broken = false;
  try {
    for (let i = 0; i < b.length; i += step) {
      const last = i + step >= b.length;
      gz.push(b.subarray(i, i + step), last);
      if (total >= cap && !last) { truncated = true; break; }
    }
  } catch (err) {
    if (total === 0) throw err;
    broken = true;
  }
  const out = new Uint8Array(Math.min(total, cap));
  let pos = 0;
  for (const c of chunks) { const take = Math.min(c.length, out.length - pos); out.set(c.subarray(0, take), pos); pos += take; if (pos >= out.length) break; }
  return { data: out, truncated: truncated || total > cap, broken };
}
