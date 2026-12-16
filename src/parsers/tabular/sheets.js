// Spreadsheet-specific clean-up before rows reach the collector: merged cells, times of day, percent formats,
// total and footnote rows. Everything it changes or drops is reported, never silent.
import { tr, trn } from "../../i18n/core.js";
import { fmtInt } from "./format.js";

export const TOTAL_LABEL = /^(grand\s+)?(total|totals|sum|subtotal|gesamt|gesamtsumme|summe|insgesamt|totaal|total general)\b/i;
const FOOTNOTE_START = /^([*\u2020\u2021\u00b9\u00b2\u00b3([]|(note|notes|source|sources|quelle|anmerkung|hinweis|fussnote)\b)/i;
const TIME_BASE = Date.UTC(1899, 11, 31);
const FIRST_REAL_DATE = Date.UTC(1900, 2, 1);

const isDate = (v) => Object.prototype.toString.call(v) === "[object Date]";
const blank = (v) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/** Fill the empty cells of vertically merged ranges with the value of the range's top-left cell. Returns how many ranges were filled. */
export function fillMerged(rows, merges) {
  let filled = 0;
  for (const m of merges || []) {
    if (m.r2 <= m.r1 || !rows[m.r1] || blank(rows[m.r1][m.c1])) continue;
    const value = rows[m.r1][m.c1];
    for (let r = m.r1 + 1; r <= m.r2 && r < rows.length; r++) {
      for (let c = m.c1; c <= m.c2; c++) if (blank(rows[r][c])) rows[r][c] = value;
    }
    filled++;
  }
  return filled;
}

function clockText(ms) {
  const total = Math.max(0, Math.round((ms - TIME_BASE) / 1000));
  const h = Math.floor(total / 3600);
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return `${h}:${mm}:${ss}`;
}

/** Excel stores a time of day or a duration as a fraction of a day; read as a date it lands in 1899/1900. Show it as h:mm:ss. */
export function fixClockCells(rows) {
  let fixed = 0;
  for (const row of rows) {
    for (let c = 0; c < row.length; c++) {
      const v = row[c];
      if (isDate(v) && v.getTime() < FIRST_REAL_DATE) {
        row[c] = clockText(v.getTime());
        fixed++;
      }
    }
  }
  return fixed;
}

/** Columns formatted as percent hold fractions (0.25); show the percent (25) so the unit is honest. */
export function scalePercent(rows, cols) {
  for (const row of rows) {
    for (const c of cols) if (typeof row[c] === "number" && Number.isFinite(row[c])) row[c] = Number((row[c] * 100).toPrecision(12));
  }
}

function filled(row) {
  return row.filter((v) => !blank(v));
}

function columnSums(rows, from, to, width) {
  const sums = new Array(width).fill(0);
  for (let i = from; i < to; i++) for (let c = 0; c < width; c++) if (typeof rows[i][c] === "number") sums[c] += rows[i][c];
  return sums;
}

function isSumRow(rows, at, bodyStart, width) {
  const cells = rows[at];
  const nums = cells.map((v, c) => [v, c]).filter(([v]) => typeof v === "number");
  if (nums.length < 2) return false;
  const sums = columnSums(rows, bodyStart, at, width);
  const hits = nums.filter(([v, c]) => Math.abs(v - sums[c]) <= 1e-6 * Math.max(1, Math.abs(v))).length;
  return hits >= 2 && hits >= nums.length * 0.5;
}

function isTotalRow(rows, at, bodyStart, width) {
  const first = filled(rows[at])[0];
  const labelled = typeof first === "string" && TOTAL_LABEL.test(first.trim()) && rows[at].some((v) => typeof v === "number");
  return labelled || isSumRow(rows, at, bodyStart, width);
}

function isFootnote(row, width) {
  const cells = filled(row);
  if (cells.length !== 1 || typeof cells[0] !== "string" || width < 3) return false;
  const t = cells[0].trim();
  return FOOTNOTE_START.test(t) || (t.length >= 25 && t.includes(" "));
}

/**
 * Drop total rows and footnotes at the bottom of a table: they are summaries of the rows above, and counting them
 * as data doubles every total. Returns the end index (exclusive) of the real data and what was removed.
 */
export function trimTrailing(rows, bodyStart, width) {
  let end = rows.length;
  const removed = { totals: 0, footnotes: 0 };
  while (end > bodyStart) {
    const row = rows[end - 1];
    if (filled(row).length === 0) end--;
    else if (isFootnote(row, width)) {
      removed.footnotes++;
      end--;
    } else if (end - 1 > bodyStart && isTotalRow(rows, end - 1, bodyStart, width)) {
      removed.totals++;
      end--;
    } else break;
  }
  return { end, removed };
}

// ---------------- findings ----------------

const COLUMN_LETTERS = (i) => {
  let n = i + 1;
  let s = "";
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

const columnName = (names, col) => names[col] || tr("column {letter}", { letter: COLUMN_LETTERS(col) });

function errorText(name, count, codes) {
  const vars = { name, n: fmtInt(count), codes };
  if (codes) return trn(count, "{name} holds {n} Excel error cell ({codes}); they are counted as missing.", "{name} holds {n} Excel error cells ({codes}); they are counted as missing.", vars);
  return trn(count, "{name} holds {n} Excel error cell; they are counted as missing.", "{name} holds {n} Excel error cells; they are counted as missing.", vars);
}

function errorFindings(extra, names) {
  const out = [];
  for (const [col, count] of extra.errors.byCol) {
    const codes = [...extra.errors.codes.keys()].slice(0, 3).join(", ");
    out.push({ severity: "warning", column: names[col] || null, text: errorText(columnName(names, col), count, codes) });
  }
  return out;
}

function uncachedFindings(extra, names) {
  const out = [];
  for (const [col, count] of extra.uncached.byCol) {
    const vars = { name: columnName(names, col), n: fmtInt(count) };
    out.push({ severity: "warning", column: names[col] || null, text: trn(count, "{name} has {n} formula without a stored result (the workbook was written by a tool that never calculated it), so those cells read as empty.", "{name} has {n} formulas without a stored result (the workbook was written by a tool that never calculated it), so those cells read as empty.", vars) });
  }
  return out;
}

function prepFindings(prep) {
  const out = [];
  const add = (text) => out.push({ severity: "info", column: null, text });
  const { totals, footnotes } = prep.removed;
  if (prep.mergedFilled) add(trn(prep.mergedFilled, "{n} merged cell range had values only in the top-left cell; they were repeated down the range.", "{n} merged cell ranges had values only in the top-left cell; they were repeated down the range.", { n: fmtInt(prep.mergedFilled) }));
  if (totals) add(trn(totals, "{n} total row at the bottom was left out so totals are not counted twice.", "{n} total rows at the bottom were left out so totals are not counted twice.", { n: fmtInt(totals) }));
  if (footnotes) add(trn(footnotes, "{n} footnote row below the table was left out.", "{n} footnote rows below the table were left out.", { n: fmtInt(footnotes) }));
  if (prep.clockCells) add(trn(prep.clockCells, "{n} time-of-day or duration cell is shown as h:mm:ss and analysed as seconds, not as a date.", "{n} time-of-day or duration cells are shown as h:mm:ss and analysed as seconds, not as a date.", { n: fmtInt(prep.clockCells) }));
  return out;
}

/** Quality findings only a sheet can explain: error cells, uncalculated formulas, merged cells that were filled, dropped summary rows. */
export function sheetFindings(extra, names, prep) {
  const out = extra ? [...errorFindings(extra, names), ...uncachedFindings(extra, names)] : [];
  return [...out, ...prepFindings(prep)];
}
