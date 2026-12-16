// Page-by-page extraction with pdf.js: text, geometry, annotations, fonts, images.

import { tr } from "../../i18n/core.js";
import { createAccumulator } from "./textStats.js";
import { countTokens, STOP_ALL } from "./words.js";
import { hasRtl } from "./scripts.js";
import { throwIfAborted, progress, attemptAsync } from "./util.js";
import { describePageSize } from "./pdfRaw.js";
import { detectTables, mergeTableFragments } from "./pdfTables.js";

export const MAX_TEXT_PAGES = 1500;
export const MAX_OPLIST_PAGES = 30;
const BANDS = 10;
const GRID_R = 12;
const GRID_C = 8;

function newExtraction() {
  return {
    pages: [], words: 0, cjk: 0, chars: 0, acc: createAccumulator({ stop: STOP_ALL }),
    grid: Array.from({ length: GRID_R }, () => new Array(GRID_C).fill(0)),
    fonts: new Map(), annots: new Map(), links: 0, externalLinks: 0, images: 0, imagePages: 0, opPages: 0,
    tables: [], sizes: new Map(), rotated: 0, mailLinks: 0, scriptLinks: 0, totalPages: 0,
  };
}

function itemRecord(it, view) {
  const [x0, y0, x1, y1] = view;
  const m = it.transform;
  const w = Math.max(1, x1 - x0); const h = Math.max(1, y1 - y0);
  const clamp = (v) => Math.min(0.9999, Math.max(0, v));
  return {
    str: it.str, x: m[4], y: m[5], w: it.width || 0, h: Math.abs(it.height || m[3] || 0),
    u: clamp((m[4] - x0) / w), u1: clamp((m[4] + (it.width || 0) - x0) / w), v: clamp(1 - (m[5] - y0) / h),
  };
}

const NEUTRAL = /^[^\p{L}\p{N}]*$/u;

/** Marks items that belong to a right-to-left run: RTL text, plus spaces and punctuation next to it. */
function rtlMembers(items) {
  const rtl = items.map((it) => !NEUTRAL.test(it.str) && (it.dir === "rtl" || hasRtl(it.str)));
  const member = [...rtl];
  let seen = false; // an RTL item was the last item with letters
  items.forEach((it, i) => { if (NEUTRAL.test(it.str)) member[i] = seen; else seen = rtl[i]; });
  seen = false;
  for (let i = items.length - 1; i >= 0; i--) {
    if (NEUTRAL.test(items[i].str)) member[i] = member[i] || seen; else seen = rtl[i];
  }
  return member;
}

/** pdf.js lists right-to-left runs in visual order; each run is put back in reading order. */
export function logicalOrder(items) {
  const member = rtlMembers(items);
  const out = [];
  let run = [];
  let y = null;
  items.forEach((it, i) => {
    const itemY = it.transform ? it.transform[5] : 0;
    if (run.length > 0 && Math.abs(itemY - y) > 2) { out.push(...run.reverse()); run = []; } // a new line ends the run
    y = itemY;
    if (member[i]) { run.push(it); return; }
    out.push(...run.reverse(), it);
    run = [];
  });
  out.push(...run.reverse());
  return out;
}

function pageTextOf(items) {
  let t = "";
  for (const it of logicalOrder(items)) { t += it.str; t += it.hasEOL ? "\n" : it.str.endsWith(" ") ? "" : " "; }
  return t;
}

/** Adds an item's characters to the grid columns its horizontal extent covers, in proportion to the overlap. */
function spreadColumns(grid, row, r, n) {
  const span = Math.max(1e-6, r.u1 - r.u);
  const first = Math.min(GRID_C - 1, Math.floor(r.u * GRID_C));
  const last = Math.min(GRID_C - 1, Math.floor(Math.max(r.u, r.u1 - 1e-9) * GRID_C));
  for (let c = first; c <= last; c++) {
    const overlap = Math.min(r.u1, (c + 1) / GRID_C) - Math.max(r.u, c / GRID_C);
    grid[row][c] += last === first ? n : (n * Math.max(0, overlap)) / span;
  }
}

function plot(ex, page, recs) {
  for (const r of recs) {
    const n = r.str.replace(/\s/g, "").length;
    if (n === 0) continue;
    page.bands[Math.min(BANDS - 1, Math.floor(r.v * BANDS))] += n;
    spreadColumns(ex.grid, Math.min(GRID_R - 1, Math.floor(r.v * GRID_R)), r, n);
  }
}

function stripSubset(name) { return String(name || "").replace(/^[A-Z]{6}\+/, ""); }

const INTERNAL_ID = /^g_d\d+_f\d+$/;

function realFontName(page, id) {
  try {
    if (!page.commonObjs.has(id)) return "";
    const f = page.commonObjs.get(id);
    for (const cand of [f.name, f.loadedName]) if (cand && !INTERNAL_ID.test(cand)) return stripSubset(cand);
  } catch { /* font not resolved */ }
  return "";
}

function noteFonts(ex, page, items) {
  for (const it of items) {
    if (!it.str.trim()) continue;
    const key = realFontName(page, it.fontName) || tr("embedded font (name unavailable)");
    ex.fonts.set(key, (ex.fonts.get(key) || 0) + it.str.replace(/\s/g, "").length);
  }
}

async function noteOperators(ex, lib, page) {
  const ops = await page.getOperatorList();
  const set = new Set([lib.OPS.paintImageXObject, lib.OPS.paintInlineImageXObject, lib.OPS.paintImageMaskXObject, lib.OPS.paintImageXObjectRepeat]);
  let n = 0;
  for (const fn of ops.fnArray) if (set.has(fn)) n++;
  ex.images += n;
  if (n > 0) ex.imagePages++;
  ex.opPages++;
}

/** Web links (http/https/ftp) are counted apart from e-mail links and script links. */
export function noteLink(ex, a) {
  ex.links++;
  const url = String(a.url || a.unsafeUrl || "");
  if (/^(?:https?|ftp):/i.test(url)) ex.externalLinks++;
  else if (/^mailto:/i.test(url)) ex.mailLinks++;
  else if (/^javascript:/i.test(url)) ex.scriptLinks++;
}

async function noteAnnotations(ex, page) {
  const annots = await attemptAsync(() => page.getAnnotations(), []);
  for (const a of annots) {
    const t = a.subtype || "Other";
    ex.annots.set(t, (ex.annots.get(t) || 0) + 1);
    if (t === "Link") noteLink(ex, a);
  }
}

async function readPage(ex, lib, doc, i) {
  const page = await doc.getPage(i);
  const view = page.view;
  const tc = await page.getTextContent();
  const recs = tc.items.filter((it) => typeof it.str === "string").map((it) => itemRecord(it, view));
  const text = pageTextOf(tc.items.filter((it) => typeof it.str === "string"));
  const rotated = page.rotate % 180 !== 0;
  const size = rotated ? describePageSize(view[3] - view[1], view[2] - view[0]) : describePageSize(view[2] - view[0], view[3] - view[1]);
  const tokens = countTokens(text);
  const rec = {
    n: i, words: tokens.words, cjk: tokens.cjk, chars: text.replace(/\s/g, "").length, bands: new Array(BANDS).fill(0), size,
  };
  plot(ex, rec, recs);
  ex.acc.feed(`${text}\n`, text.length + 1);
  ex.words += rec.words; ex.cjk += rec.cjk; ex.chars += rec.chars;
  if (rotated) ex.rotated++;
  const key = `${size.w}x${size.h}`;
  ex.sizes.set(key, { ...size, count: (ex.sizes.get(key)?.count || 0) + 1 });
  for (const t of detectTables(recs)) ex.tables.push({ ...t, page: i });
  await noteAnnotations(ex, page);
  if (i <= MAX_OPLIST_PAGES) { await noteOperators(ex, lib, page); noteFonts(ex, page, tc.items.filter((it) => typeof it.str === "string")); }
  ex.pages.push(rec);
  page.cleanup();
}

/** Reads text, geometry, annotations and (for the first pages) fonts and images. */
export async function extractPages(lib, doc, ctx) {
  const ex = newExtraction();
  const total = Math.min(doc.numPages, MAX_TEXT_PAGES);
  for (let i = 1; i <= total; i++) {
    throwIfAborted(ctx);
    try { await readPage(ex, lib, doc, i); } catch { ex.pages.push({ n: i, words: 0, cjk: 0, chars: 0, bands: new Array(BANDS).fill(0), size: null, failed: true }); }
    progress(ctx, 0.15 + 0.7 * (i / total), tr("Reading pages"), { pages: i, words: ex.words });
  }
  ex.truncated = doc.numPages > total;
  ex.totalPages = doc.numPages;
  ex.tables = mergeTableFragments(ex.tables);
  ex.grid = ex.grid.map((row) => row.map(Math.round));
  ex.textStats = ex.acc.finish();
  return ex;
}

export const GRID = { rows: GRID_R, cols: GRID_C, bands: BANDS };
