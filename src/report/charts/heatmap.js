// Heatmap as a CSS grid of cells (fluid, labelled). Sequential or diverging (blue-grey-red).
import { esc, toNum, fmtNum, clip } from "../format.js";
import { extent } from "./scale.js";
import { tipAttrs } from "./kit.js";
import { fixed, getLang, tr } from "../../i18n/core.js";

const MAX_DIM = 60;

export function prepareHeatmap(sec) {
  const rows = (Array.isArray(sec.rows) ? sec.rows : []).slice(0, MAX_DIM).map((r) => String(r ?? ""));
  const cols = (Array.isArray(sec.cols) ? sec.cols : []).slice(0, MAX_DIM).map((c) => String(c ?? ""));
  const src = Array.isArray(sec.values) ? sec.values : [];
  const values = rows.map((_, r) => cols.map((_c, c) => toNum(Array.isArray(src[r]) ? src[r][c] : null)));
  const cut = (Array.isArray(sec.rows) ? sec.rows.length : 0) > MAX_DIM || (Array.isArray(sec.cols) ? sec.cols.length : 0) > MAX_DIM;
  return { rows, cols, values, cut };
}

const SAME = 1e-6;

/**
 * A correlation-like matrix: square, the same names on both axes, v[i][j] = v[j][i], and one constant value on the
 * diagonal (a variable against itself). Only the lower triangle then carries information.
 */
export function isMirrored(m) {
  const n = m.rows.length;
  if (n < 2 || n !== m.cols.length || m.rows.some((r, i) => r !== m.cols[i])) return false;
  const v = m.values;
  const diagonal = v.map((row, i) => row[i]);
  if (diagonal.some((d) => d === null || Math.abs(d - diagonal[0]) > SAME)) return false;
  return v.every((row, i) => row.slice(0, i).every((a, j) => samePair(a, v[j][i])));
}

function samePair(a, b) {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= SAME * Math.max(1, Math.abs(a));
}

/** Values that carry a finding: everything, or the strict lower triangle of a mirrored matrix. */
function informative(m, mirror) {
  if (!mirror) return m.values.flat();
  return m.values.flatMap((row, r) => row.slice(0, r));
}

/** Diverging scales of coefficients stay pinned to -1..1: a weak correlation must look weak, not full red. */
function colourDomain(vals, div) {
  const ext = extent(vals);
  if (ext && div && ext[0] >= -1 - SAME && ext[1] <= 1 + SAME) return [-1, 1];
  return ext;
}

function bucket(v, lo, hi, diverging) {
  if (diverging) {
    const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
    return `d${Math.max(0, Math.min(8, Math.round(((v / m + 1) / 2) * 8)))}`;
  }
  const t = hi === lo ? 0.5 : (v - lo) / (hi - lo);
  return `h${Math.max(0, Math.min(8, Math.floor(t * 8.999)))}`;
}

/** Coefficients (a diverging scale pinned to -1..1) always show two decimals: 1.00, 0.50, -0.23. */
function cellText(v, coef) {
  const t = Math.round(v * 100) / 100;
  if (!coef) return fmtNum(t);
  const c = t === 0 ? 0 : t;
  return getLang() === "en" ? c.toFixed(2) : fixed(c, 2);
}

function isCoefficient(geo) {
  return geo.div && geo.lo === -1 && geo.hi === 1;
}

/** Column headers run vertically unless there are few short ones, so a name is never cut mid-glyph by its cell. */
function headerPlan(cols) {
  const longest = Math.max(0, ...cols.map((c) => c.length));
  const vertical = cols.length > 6 || longest > 7;
  const chars = Math.min(18, longest);
  return { vertical, chars: vertical ? chars : 10, height: vertical ? Math.max(48, Math.ceil(chars * 6.6) + 18) : 28 };
}

function headerRow(m, lab) {
  const cells = m.cols.map((c) => `<span class="hm-ch${lab.vertical ? " vt" : ""}" title="${esc(c)}">${esc(clip(c, lab.chars))}</span>`).join("");
  return `<span class="hm-k"></span>${cells}`;
}

/** Diagonal: a quiet grey cell. Mirrored half: an empty placeholder that keeps the grid. Neither answers hover. */
function blankCell(c, r) {
  if (c === r) return '<i class="hm-c" style="background:var(--track);pointer-events:none" aria-hidden="true"></i>';
  return '<i class="hm-c" style="visibility:hidden;pointer-events:none" aria-hidden="true"></i>';
}

function dataRow(m, r, geo, valueLabel) {
  const cells = m.values[r]
    .map((v, c) => {
      if (geo.mirror && c >= r) return blankCell(c, r);
      if (v === null) return `<i class="hm-c hn" ${tipAttrs(`${m.rows[r]} · ${m.cols[c]}`, tr("no value"), null)}></i>`;
      const cls = bucket(v, geo.lo, geo.hi, geo.div);
      const text = geo.labelled ? cellText(v, isCoefficient(geo)) : "";
      return `<i class="hm-c ${cls}" ${tipAttrs(`${m.rows[r]} · ${m.cols[c]}`, fmtNum(v), null, valueLabel)}>${text}</i>`;
    })
    .join("");
  return `<span class="hm-rh" title="${esc(m.rows[r])}">${esc(clip(m.rows[r], 16))}</span>${cells}`;
}

function heatLegend(sec, ext, div) {
  const mag = Math.max(Math.abs(ext[0]), Math.abs(ext[1]));
  const low = div ? fmtNum(-mag) : fmtNum(ext[0]);
  const high = div ? fmtNum(mag) : fmtNum(ext[1]);
  const label = sec.valueLabel ? `<em style="white-space:nowrap">${esc(sec.valueLabel)}</em>` : "";
  return `<div class="hm-lg"><span>${esc(low)}</span><i class="hm-ramp ${div ? "div" : "seq"}"></i><span>${esc(high)}</span>${label}</div>`;
}

function heatNote(m, mirror) {
  const parts = [];
  if (mirror) parts.push(tr("The diagonal (each variable against itself) and the mirrored upper half are left blank; colour marks only the links between different variables. The table view lists the full matrix."));
  if (m.cut) parts.push(tr("Only the first {cap} rows and columns are shown.", { cap: MAX_DIM }));
  return parts.length ? parts.join(" ") : undefined;
}

/** @returns {{html:string, table:object, note?:string}|null} */
export function heatmapChart(sec) {
  const m = prepareHeatmap(sec);
  if (!m.rows.length || !m.cols.length) return null;
  const mirror = isMirrored(m);
  const div = sec.scale === "diverging";
  const ext = colourDomain(informative(m, mirror), div);
  if (!ext) return null;
  const geo = { lo: ext[0], hi: ext[1], div, mirror, labelled: m.cols.length <= 10 && m.rows.length <= 16 };
  const lab = headerPlan(m.cols);
  const grid = [headerRow(m, lab), ...m.rows.map((_, r) => dataRow(m, r, geo, sec.valueLabel))].join("");
  const style = `--n:${m.cols.length};--hh:${lab.height}px`;
  return {
    html: `<div class="hm-w"><div class="hm" style="${style}" role="img" aria-label="${esc(sec.title || tr("Heatmap"))}">${grid}</div></div>${heatLegend(sec, ext, div)}`,
    table: { head: ["", ...m.cols], rows: m.rows.map((r, i) => [r, ...m.values[i].map((v) => (v === null ? "\u2014" : fmtNum(v)))]) },
    note: heatNote(m, mirror),
  };
}
