// Facts read straight from the PDF bytes (no pdf.js needed): header, objects, streams, filters, fonts.

import { MB } from "./util.js";

const SCAN_LIMIT = 96 * MB;

const PAPER = [
  ["A0", 841, 1189], ["A1", 594, 841], ["A2", 420, 594], ["A3", 297, 420], ["A4", 210, 297], ["A5", 148, 210], ["A6", 105, 148],
  ["US Letter", 215.9, 279.4], ["US Legal", 215.9, 355.6], ["Tabloid", 279.4, 431.8],
];

/** Page size in points -> {w,h (mm), name, a4, orientation}. `name` is "Custom" when no standard fits within 2 mm. */
export function describePageSize(widthPt, heightPt) {
  const w = (widthPt * 25.4) / 72;
  const h = (heightPt * 25.4) / 72;
  const [lo, hi] = w <= h ? [w, h] : [h, w];
  let name = "Custom";
  for (const [n, pw, ph] of PAPER) {
    if (Math.abs(lo - pw) <= 2 && Math.abs(hi - ph) <= 2) { name = n; break; }
  }
  return { w: Math.round(w * 10) / 10, h: Math.round(h * 10) / 10, name, a4: name === "A4", orientation: w > h ? "landscape" : w < h ? "portrait" : "square" };
}

function countMatches(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}

function streamStats(text) {
  let count = 0; let bytes = 0;
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (text.startsWith("end", m.index - 3)) continue; // "endstream\n"
    const start = m.index + m[0].length;
    const end = text.indexOf("endstream", start);
    if (end === -1) break;
    count++;
    bytes += end - start;
    re.lastIndex = end;
  }
  return { count, bytes };
}

function fontNames(text) {
  const set = new Map();
  const re = /\/BaseFont\s*\/([^\s/<>[\]()]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const name = m[1].replace(/^[A-Z]{6}\+/, "");
    set.set(name, (set.get(name) || 0) + 1);
  }
  return set;
}

/** Scans the bytes of a (possibly broken) PDF. Never throws. */
export function scanRaw(bytes) {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
  const hm = /%PDF-(\d\.\d)/.exec(head);
  const out = {
    size: bytes.length, hasHeader: !!hm, headerOffset: hm ? hm.index : -1, version: hm ? hm[1] : "",
    scanned: bytes.length <= SCAN_LIMIT, objects: 0, streams: 0, streamBytes: 0, flate: 0, jpeg: 0, otherFilters: 0,
    images: 0, objStreams: 0, fonts: new Map(), hasXref: false, hasEof: false, linearized: false, encrypted: false, pageObjects: 0, incremental: 0,
  };
  if (!out.scanned) return out;
  const text = new TextDecoder("latin1").decode(bytes);
  out.objects = countMatches(text, /\d+\s+\d+\s+obj\b/g);
  const s = streamStats(text);
  out.streams = s.count; out.streamBytes = s.bytes;
  out.flate = countMatches(text, /\/FlateDecode\b|\/Fl\b/g);
  out.jpeg = countMatches(text, /\/DCTDecode\b/g);
  out.otherFilters = countMatches(text, /\/(?:LZWDecode|CCITTFaxDecode|JBIG2Decode|JPXDecode|RunLengthDecode|ASCII85Decode|ASCIIHexDecode)\b/g);
  out.images = countMatches(text, /\/Subtype\s*\/Image\b/g);
  out.objStreams = countMatches(text, /\/Type\s*\/ObjStm\b/g);
  out.pageObjects = countMatches(text, /\/Type\s*\/Page\b(?!s)/g);
  out.fonts = fontNames(text);
  out.hasXref = /\bxref\b|\/Type\s*\/XRef\b/.test(text);
  out.hasEof = /%%EOF\s*$/.test(text.slice(-64));
  out.linearized = /\/Linearized\b/.test(text.slice(0, 2048));
  out.encrypted = /\/Encrypt\b/.test(text);
  out.incremental = Math.max(0, countMatches(text, /%%EOF/g) - 1);
  return out;
}
