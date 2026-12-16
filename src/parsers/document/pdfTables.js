// Heuristic table detection from positioned text: aligned columns, at least a few numeric cells.

import { tr } from "../../i18n/core.js";

const NUM = /^[(+-]?[$\u20ac£¥]?\s?\d[\d.,'’ ]*\s?[%$\u20ac£¥]?\)?$/;
const PLAIN_NUM = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const Y_TOL = 2.5;
const X_TOL = 7;
const MERGE_GAP = 0.3; // items closer than this many font heights belong to one cell (a space is about 0.25)

export function isNumericCell(s) { return NUM.test(s.trim()); }

/** Groups text items {str,x,y,w,h} of ONE page into lines of cells. */
export function rowsFromItems(items) {
  const usable = items.filter((i) => i.str.trim() !== "");
  usable.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of usable) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - it.y) <= Math.max(Y_TOL, it.h * 0.35)) last.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  }
  return lines.map((l) => ({ y: l.y, cells: cellsOf(l.items) }));
}

function cellsOf(items) {
  items.sort((a, b) => a.x - b.x);
  const cells = [];
  for (const it of items) {
    const prev = cells[cells.length - 1];
    const gap = prev ? it.x - prev.x1 : Infinity;
    if (prev && gap < Math.max(1.5, it.h * MERGE_GAP)) {
      prev.str += gap > it.h * 0.15 ? ` ${it.str.trim()}` : it.str.trim();
      prev.x1 = it.x + it.w;
    } else {
      cells.push({ str: it.str.trim(), x0: it.x, x1: it.x + it.w });
    }
  }
  return cells.filter((c) => c.str !== "");
}

function modeCount(rows) {
  const freq = new Map();
  for (const r of rows) freq.set(r.cells.length, (freq.get(r.cells.length) || 0) + 1);
  let best = 0; let bc = 0;
  for (const [n, c] of freq) if (c > bc || (c === bc && n > best)) { best = n; bc = c; }
  return best;
}

function rowAligned(row, ref) {
  if (row.cells.length !== ref.length) return false;
  return row.cells.every((c, i) => Math.abs(c.x0 - ref[i].x0) <= X_TOL || Math.abs(c.x1 - ref[i].x1) <= X_TOL);
}

function numericShare(rows) {
  let num = 0; let all = 0;
  for (const r of rows) for (const c of r.cells.slice(1)) { if (c.str === "") continue; all++; if (isNumericCell(c.str)) num++; }
  return all ? num / all : 0;
}

/** Column of the run's first row that `cell` lines up with (left or right edge), or -1. */
function columnOf(cell, ref) {
  return ref.findIndex((c) => Math.abs(cell.x0 - c.x0) <= X_TOL || Math.abs(cell.x1 - c.x1) <= X_TOL);
}

/**
 * A line with fewer than 3 cells inside a table: either a wrapped cell (one cell under a column after the first,
 * joined to the row above) or a sparse row such as a subtotal (cells that line up with columns of the table).
 * Returns false when the line does not belong to the table.
 */
function joinSparse(run, line) {
  const ref = run[0].cells;
  const cols = line.cells.map((c) => columnOf(c, ref));
  if (cols.includes(-1) || new Set(cols).size !== cols.length) return false;
  if (line.cells.length === 1) {
    if (cols[0] === 0) return false;
    const prev = run[run.length - 1].cells[cols[0]];
    prev.str = `${prev.str} ${line.cells[0].str}`.trim();
    prev.x1 = Math.max(prev.x1, line.cells[0].x1);
    return true;
  }
  const cells = ref.map((c) => ({ str: "", x0: c.x0, x1: c.x1 }));
  line.cells.forEach((c, i) => { cells[cols[i]] = c; });
  run.push({ y: line.y, cells, sparse: true });
  return true;
}

function evaluateRun(run) {
  const n = modeCount(run);
  if (n < 3) return null;
  const ref = run.find((r) => r.cells.length === n).cells;
  const aligned = run.filter((r) => rowAligned(r, ref));
  if (aligned.length < 3 || aligned.length / run.length < 0.7) return null;
  const share = numericShare(aligned);
  if (share < 0.3) return null;
  const header = aligned[0].cells.every((c) => !isNumericCell(c.str)) && numericShare(aligned.slice(1)) > 0.3;
  return { rows: aligned.map((r) => r.cells.map((c) => c.str)), cols: n, numericShare: share, header };
}

/** Finds likely tables on one page. Returns [{rows:string[][], cols, numericShare, header}]. */
export function detectTables(items) {
  const lines = rowsFromItems(items);
  const tables = [];
  let run = [];
  const flush = () => { const t = run.length >= 3 ? evaluateRun(run) : null; if (t) tables.push(t); run = []; };
  for (const l of lines) {
    if (l.cells.length >= 3) run.push(l);
    else if (!(run.length > 0 && joinSparse(run, l))) flush();
  }
  flush();
  return tables;
}

const sameHeader = (a, b) => a.header && b.header && a.cols === b.cols && a.rows[0].join("\u0001") === b.rows[0].join("\u0001");

/**
 * A table that runs over several pages shows up once per page. Consecutive tables with the same columns and the same
 * header row are one table: the repeated header is dropped and the pages are recorded in `pages`.
 */
export function mergeTableFragments(tables) {
  const out = [];
  for (const t of tables) {
    const prev = out[out.length - 1];
    if (prev && t.page === prev.lastPage + 1 && sameHeader(prev, t)) {
      prev.rows = [...prev.rows, ...t.rows.slice(1)];
      prev.lastPage = t.page;
    } else {
      out.push({ ...t, lastPage: t.page });
    }
  }
  return out;
}

/** Converts a detected table into profile table columns/rows. */
export function tableForProfile(t, maxRows = 60) {
  const body = t.header ? t.rows.slice(1) : t.rows;
  const headers = t.header ? t.rows[0] : Array.from({ length: t.cols }, (_, i) => tr("Column {n}", { n: i + 1 }));
  const numericCol = headers.map((_, c) => body.length > 0 && body.every((r) => (r[c] ?? "") === "" || PLAIN_NUM.test(r[c].replace(/\s/g, ""))));
  const columns = headers.map((h, i) => ({ key: `c${i}`, label: h || tr("Column {n}", { n: i + 1 }), type: numericCol[i] ? "number" : "string", align: numericCol[i] ? "right" : undefined }));
  const rows = body.slice(0, maxRows).map((r) => {
    const o = {};
    r.forEach((v, i) => { o[`c${i}`] = numericCol[i] ? (v === "" ? null : Number(v.replace(/[\s,]/g, ""))) : v; });
    return o;
  });
  return { columns, rows, totalRows: body.length };
}
