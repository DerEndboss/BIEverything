// Scatter plot with optional trend line (+ r). Hover is a nearest-point layer driven by data-pts.
import { esc, toNum, fmtNum, fmtDec, stepDecimals, fmtAxis, clip } from "../format.js";
import { r1, clamp, extent, niceScale, linear, sampleEven } from "./scale.js";
import { fixed, locale, tr, trn } from "../../i18n/core.js";
import { svgOpen, attrs, yAxis, yMargin, legend, plotSize, seriesVar, textWidth } from "./kit.js";

const MAX_POINTS = 700;
const MAX_GROUPS = 3;
const TAIL_RATIO = 6;
const DISCRETE_MAX = 24;
const DENSE_MIN = 1200;
const DENSITY_CELL = 9;

export function preparePoints(sec) {
  return (Array.isArray(sec.points) ? sec.points : [])
    .map((p) => ({ x: toNum(p && p.x), y: toNum(p && p.y), label: p && p.label != null ? String(p.label) : "", group: p && p.group != null && p.group !== "" ? String(p.group) : "" }))
    .filter((p) => p.x !== null && p.y !== null);
}

/** Group name -> slot index (first three by size, rest share "Other"). */
export function groupSlots(points) {
  const counts = new Map();
  for (const p of points) counts.set(p.group, (counts.get(p.group) || 0) + 1);
  const named = [...counts.keys()].filter((g) => g !== "");
  const top = named.sort((a, b) => counts.get(b) - counts.get(a)).slice(0, MAX_GROUPS);
  const slot = new Map(top.map((g, i) => [g, i]));
  return { slot, hasOther: named.length > top.length, names: top };
}

function quantileOf(sorted, q) {
  const pos = (sorted.length - 1) * q;
  const i = Math.floor(pos);
  return sorted[i] + (sorted[Math.min(sorted.length - 1, i + 1)] - sorted[i]) * (pos - i);
}

/**
 * Axis window for one dimension. A few extreme values would squeeze everything else into a smudge, so when the
 * full range is far wider than the 1st-99th percentile band the axis follows that band (with generous padding, so only far-out values are cut).
 */
export function robustWindow(values) {
  const [lo, hi] = extent(values);
  const sorted = Float64Array.from(values).sort();
  const p1 = quantileOf(sorted, 0.01);
  const p99 = quantileOf(sorted, 0.99);
  if (!(p99 > p1) || hi - lo <= TAIL_RATIO * (p99 - p1)) return { lo, hi, clipped: false };
  const pad = (p99 - p1) * 0.4;
  return { lo: Math.max(lo, p1 - pad), hi: Math.min(hi, p99 + pad), clipped: true };
}

/** Pearson correlation of the given points; null when it is undefined (fewer than 3 points or no spread). */
export function pearsonOf(pts) {
  const n = pts.length;
  if (n < 3) return null;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n;
  const my = pts.reduce((a, p) => a + p.y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const p of pts) {
    sxy += (p.x - mx) * (p.y - my);
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/** Least-squares line through the points; null when x has no spread. */
export function olsOf(pts) {
  const n = pts.length;
  if (n < 3) return null;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n;
  const my = pts.reduce((a, p) => a + p.y, 0) / n;
  const sxx = pts.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  if (!(sxx > 0)) return null;
  const slope = pts.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0) / sxx;
  return { slope, intercept: my - slope * mx };
}

function trendLine(trend, dom, xOf, yOf, span) {
  const slope = toNum(trend && trend.slope);
  const icpt = toNum(trend && trend.intercept);
  if (slope === null || icpt === null) return "";
  let xa = Math.max(dom.x.min, span ? span[0] : -Infinity);
  let xb = Math.min(dom.x.max, span ? span[1] : Infinity);
  if (slope !== 0) {
    const xLo = (dom.y.min - icpt) / slope;
    const xHi = (dom.y.max - icpt) / slope;
    xa = Math.max(xa, Math.min(xLo, xHi));
    xb = Math.min(xb, Math.max(xLo, xHi));
  }
  if (xb <= xa) return "";
  return `<line class="rf trend" x1="${r1(xOf(xa))}" y1="${r1(yOf(slope * xa + icpt))}" x2="${r1(xOf(xb))}" y2="${r1(yOf(slope * xb + icpt))}"/>`;
}

function xAxisBlock(dom, xOf, bottom, left, right) {
  let out = `<line class="ax" x1="${r1(left)}" x2="${r1(right)}" y1="${r1(bottom)}" y2="${r1(bottom)}"/>`;
  for (const v of dom.x.ticks) {
    const x = r1(xOf(v));
    out += `<line class="tmk" x1="${x}" x2="${x}" y1="${r1(bottom)}" y2="${r1(bottom + 4)}"/>`;
    out += `<text class="tk" x="${x}" y="${r1(bottom + 18)}" text-anchor="middle">${esc(fmtAxis(v, dom.x.step))}</text>`;
  }
  return out;
}

function dots(shown, gs, xOf, yOf) {
  const rad = shown.length > 300 ? 3 : 4;
  const cells = [];
  const out = shown
    .map((p) => {
      const slot = gs.slot.has(p.group) ? gs.slot.get(p.group) : p.group === "" ? 0 : 8;
      cells.push([r1(xOf(p.x)), r1(yOf(p.y)), p.label || p.group || "", fmtNum(p.x), fmtNum(p.y), p.group === "" ? "" : p.group]);
      return `<circle class="sd" cx="${r1(xOf(p.x))}" cy="${r1(yOf(p.y))}" r="${rad}" style="fill:${seriesVar(slot)}"/>`;
    })
    .join("");
  return { svg: out, cells };
}

function coefText(r) {
  return locale() === "en-US" ? r.toFixed(2) : fixed(r, 2);
}

/** "r = 1.00" plus, when extreme points were left out of the view, what r is for the points that are drawn. */
function corrText(sec, cut) {
  const r = toNum(sec.trend && sec.trend.r);
  if (r === null) return "";
  const view = cut.outside ? pearsonOf(cut.inView) : null;
  if (view === null || Math.abs(view - r) < 0.005) return `r = ${coefText(r)}`;
  return tr("r = {r} · {view} in view", { r: coefText(r), view: coefText(view) });
}

/** The supplied trend, or - when extreme points are not drawn - the line through the points that are, so it fits the cloud. */
function viewTrend(trend, cut) {
  return (cut.outside && olsOf(cut.inView)) || trend;
}

function scatterLabels(sec, w, h, geo) {
  const r = corrText(sec, geo.cut);
  let out = r ? `<text class="tl" x="${r1(w - geo.right)}" y="${r1(geo.top - 6)}" text-anchor="end">${esc(r)}</text>` : "";
  if (sec.yLabel) out += `<text class="tl" x="${r1(geo.left - 8)}" y="10">${esc(clip(sec.yLabel, Math.floor((w - geo.left) / 6.5)))}</text>`;
  if (sec.xLabel) out += `<text class="tl mid" x="${r1((geo.left + w - geo.right) / 2)}" y="${r1(h - 6)}">${esc(sec.xLabel)}</text>`;
  return out;
}

function axisNames(sec) {
  return [sec.xLabel || "x", sec.yLabel || "y"];
}

function scatterGeo(sec, h, dom) {
  return { left: yMargin(dom.y.ticks, dom.y.step) + 8, right: 18, top: sec.yLabel ? 26 : 14, bottom: h - (sec.xLabel ? 44 : 28) };
}

/** Even sample that always keeps the points setting the axis extremes, so no axis is stretched by an undrawn dot. */
export function sampleKeepingExtremes(pts, max) {
  if (pts.length <= max) return pts;
  const keep = new Set();
  for (const key of ["x", "y"]) {
    let lo = pts[0];
    let hi = pts[0];
    for (const p of pts) {
      if (p[key] < lo[key]) lo = p;
      if (p[key] > hi[key]) hi = p;
    }
    keep.add(lo).add(hi);
  }
  const rest = pts.filter((p) => !keep.has(p));
  return [...sampleEven(rest, max - keep.size), ...keep];
}

/** Points inside the robust axis windows and how many were left out. */
function cutView(pts) {
  const wx = robustWindow(pts.map((p) => p.x));
  const wy = robustWindow(pts.map((p) => p.y));
  const inView = pts.filter((p) => p.x >= wx.lo && p.x <= wx.hi && p.y >= wy.lo && p.y <= wy.hi);
  return { wx, wy, inView, outside: pts.length - inView.length };
}

function outsideNote(outside, hasTrend) {
  const note = trn(outside, "{n} extreme point is outside the plotted range (the axes follow the 1st to 99th percentile) and not drawn.", "{n} extreme points are outside the plotted range (the axes follow the 1st to 99th percentile) and not drawn.", { n: fmtNum(outside) });
  return hasTrend ? `${note} ${tr("The dashed line is fitted to the points shown.")}` : note;
}

function scatterNote(cut, shown, hasTrend) {
  const out = [];
  if (cut.outside) out.push(outsideNote(cut.outside, hasTrend));
  if (cut.inView.length > shown) out.push(tr("Showing an even sample of {shown} of {total} points.", { shown: fmtNum(shown), total: fmtNum(cut.inView.length) }));
  return out.length ? out.join(" ") : undefined;
}

function scatterLegend(gs) {
  const items = gs.names.map((g, i) => ({ name: g, color: seriesVar(i) }));
  if (gs.hasOther) items.push({ name: tr("Other"), color: "var(--other)" });
  return items.length >= 2 ? legend(items, "dot") : "";
}

function scatterTable(pts, sec) {
  return { head: [...axisNames(sec), tr("Label"), tr("Group")], rows: pts.map((p) => [fmtNum(p.x), fmtNum(p.y), p.label || "\u2014", p.group || "\u2014"]) };
}

// ---- two discrete axes: a bubble grid of counts --------------------------------------------------
/**
 * 'bubble' when both axes take a handful of distinct values and most pairs repeat (a rating against a discount tier:
 * hundreds of rows would sit on a few dozen dots), 'density' for a large continuous cloud, otherwise 'dots'.
 */
export function scatterMode(pts, grouped) {
  if (grouped || pts.length < 20) return "dots";
  const xs = new Set();
  const ys = new Set();
  for (const p of pts) {
    xs.add(p.x);
    ys.add(p.y);
    if (xs.size > DISCRETE_MAX || ys.size > DISCRETE_MAX) return pts.length >= DENSE_MIN ? "density" : "dots";
  }
  const pairs = new Set(pts.map((p) => `${p.x}\u0000${p.y}`));
  return pairs.size * 2 <= pts.length ? "bubble" : pts.length >= DENSE_MIN ? "density" : "dots";
}

/** Row count per distinct (x, y) pair. */
export function pairCounts(pts) {
  const map = new Map();
  for (const p of pts) {
    const k = `${p.x}\u0000${p.y}`;
    const c = map.get(k);
    if (c) c.n += 1;
    else map.set(k, { x: p.x, y: p.y, n: 1 });
  }
  return [...map.values()].sort((a, b) => a.x - b.x || a.y - b.y);
}

/** Axis for a discrete variable: half a step of air on both sides, ticks on the real values (thinned to fit). */
export function discreteAxis(values, px, tickPx) {
  const vs = [...new Set(values)].sort((a, b) => a - b);
  let gap = Infinity;
  for (let i = 1; i < vs.length; i += 1) gap = Math.min(gap, vs[i] - vs[i - 1]);
  if (!Number.isFinite(gap) || gap <= 0) gap = 1;
  const every = Math.max(1, Math.ceil(vs.length / Math.max(1, Math.floor(px / tickPx))));
  return { min: vs[0] - gap * 0.65, max: vs[vs.length - 1] + gap * 0.65, ticks: vs.filter((_, i) => i % every === 0), step: gap, gap };
}

function bubbleMarks(cells, scales) {
  const { xOf, yOf, rmax } = scales;
  const top = Math.max(...cells.map((c) => c.n));
  const hover = [];
  let svg = "";
  for (const c of cells) {
    const r = Math.max(3, rmax * Math.sqrt(c.n / top));
    const [cx, cy] = [r1(xOf(c.x)), r1(yOf(c.y))];
    hover.push([cx, cy, trn(c.n, "{n} point", "{n} points", { n: fmtNum(c.n) }), fmtNum(c.x), fmtNum(c.y), ""]);
    svg += `<circle class="sd" cx="${cx}" cy="${cy}" r="${r1(r)}" style="fill:var(--s1)"/>`;
    if (r >= 11) svg += `<text class="vl" x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" style="pointer-events:none">${esc(fmtNum(c.n))}</text>`;
  }
  return { svg, hover };
}

function bubbleView(pts, sec, size) {
  const cells = pairCounts(pts);
  const left0 = 40;
  const ax = discreteAxis(pts.map((p) => p.x), size.w - left0 - 18, textWidth("0000") + 18);
  const ay = discreteAxis(pts.map((p) => p.y), size.h - 70, 22);
  const dom = { x: ax, y: ay };
  const geo = { ...scatterGeo(sec, size.h, dom), cut: { outside: 0, inView: pts } };
  const xOf = linear(ax.min, ax.max, geo.left, size.w - geo.right);
  const yOf = linear(ay.min, ay.max, geo.bottom, geo.top);
  const cellPx = Math.min(Math.abs(xOf(ax.min + ax.gap) - xOf(ax.min)), Math.abs(yOf(ay.min + ay.gap) - yOf(ay.min)));
  const marks = bubbleMarks(cells, { xOf, yOf, rmax: clamp(cellPx * 0.46, 7, 30) });
  const note = tr("Each bubble is one (x, y) pair and its area is the number of points that share it: {points} points in {pairs} pairs.", { points: fmtNum(pts.length), pairs: fmtNum(cells.length) });
  const rows = cells.map((c) => [fmtNum(c.x), fmtNum(c.y), fmtNum(c.n)]);
  return { dom, geo, xOf, yOf, svg: marks.svg, hover: marks.hover, note, legend: "", table: { head: [...axisNames(sec), tr("Points")], rows } };
}

// ---- large clouds: counts per cell, not an arbitrary sample --------------------------------------
function densityCells(pts, dom, xOf, yOf, size) {
  const [x0, x1, y0, y1] = [dom.x.min, dom.x.max, dom.y.min, dom.y.max];
  const nx = Math.max(8, Math.floor((xOf(x1) - xOf(x0)) / size));
  const ny = Math.max(6, Math.floor((yOf(y0) - yOf(y1)) / size));
  const grid = new Map();
  let inside = 0;
  for (const p of pts) {
    if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
    const ix = Math.min(nx - 1, Math.floor(((p.x - x0) / (x1 - x0)) * nx));
    const iy = Math.min(ny - 1, Math.floor(((p.y - y0) / (y1 - y0)) * ny));
    grid.set(iy * nx + ix, (grid.get(iy * nx + ix) || 0) + 1);
    inside += 1;
  }
  return { grid, nx, ny, inside, sx: (x1 - x0) / nx, sy: (y1 - y0) / ny };
}

function densityMarks(d, dom, xOf, yOf, size) {
  const top = Math.max(1, ...d.grid.values());
  const dec = [stepDecimals(d.sx), stepDecimals(d.sy)];
  const hover = [];
  let svg = "";
  for (const [k, n] of d.grid) {
    const [ix, iy] = [k % d.nx, Math.floor(k / d.nx)];
    const [a, b] = [dom.x.min + ix * d.sx, dom.y.min + iy * d.sy];
    const [px, py] = [xOf(a), yOf(b + d.sy)];
    const w = xOf(a + d.sx) - px;
    const h = yOf(b) - py;
    const op = (0.16 + 0.8 * Math.sqrt(n / top)).toFixed(2);
    svg += `<rect x="${r1(px + 0.5)}" y="${r1(py + 0.5)}" width="${r1(Math.max(1, w - 1))}" height="${r1(Math.max(1, h - 1))}" rx="2" style="fill:var(--s1);fill-opacity:${op}"/>`;
    hover.push([r1(px + w / 2), r1(py + h / 2), trn(n, "{n} point", "{n} points", { n: fmtNum(n) }), `${fmtDec(a, dec[0])} – ${fmtDec(a + d.sx, dec[0])}`, `${fmtDec(b, dec[1])} – ${fmtDec(b + d.sy, dec[1])}`, ""]);
  }
  return { svg, hover, top, size };
}

function densityKey(max) {
  return `<div class="hm-lg"><span>1</span><i class="hm-ramp" style="background:linear-gradient(90deg,color-mix(in oklab,var(--s1) 16%,transparent),var(--s1))"></i><span>${esc(fmtNum(max))}</span><em style="white-space:nowrap">${esc(tr("points per cell"))}</em></div>`;
}

function densityNote(inside, outside) {
  if (!outside) return tr("Density view: each cell counts the points inside it ({n} points drawn); denser cells are more opaque.", { n: fmtNum(inside) });
  return tr("Density view: each cell counts the points inside it ({n} points drawn, {outside} extreme points outside the plotted range are not drawn); denser cells are more opaque.", { n: fmtNum(inside), outside: fmtNum(outside) });
}

function densityView(pts, sec, size, cut) {
  const dom = { x: niceScale(cut.wx.lo, cut.wx.hi, Math.max(3, Math.floor(size.w / 100))), y: niceScale(cut.wy.lo, cut.wy.hi, 5) };
  const geo = { ...scatterGeo(sec, size.h, dom), cut };
  const xOf = linear(dom.x.min, dom.x.max, geo.left, size.w - geo.right);
  const yOf = linear(dom.y.min, dom.y.max, geo.bottom, geo.top);
  const d = densityCells(cut.inView, dom, xOf, yOf, DENSITY_CELL);
  const marks = densityMarks(d, dom, xOf, yOf, DENSITY_CELL);
  return { dom, geo, xOf, yOf, svg: marks.svg, hover: marks.hover, note: densityNote(d.inside, cut.outside), legend: densityKey(marks.top), table: scatterTable(pts, sec) };
}

function dotsView(pts, sec, size, cut) {
  const dom = { x: niceScale(cut.wx.lo, cut.wx.hi, Math.max(3, Math.floor(size.w / 100))), y: niceScale(cut.wy.lo, cut.wy.hi, 5) };
  const geo = { ...scatterGeo(sec, size.h, dom), cut };
  const xOf = linear(dom.x.min, dom.x.max, geo.left, size.w - geo.right);
  const yOf = linear(dom.y.min, dom.y.max, geo.bottom, geo.top);
  const gs = groupSlots(pts);
  const shown = sampleKeepingExtremes(cut.inView, MAX_POINTS);
  const d = dots(shown, gs, xOf, yOf);
  return { dom, geo, xOf, yOf, svg: d.svg, hover: d.cells, note: scatterNote(cut, shown.length, Boolean(sec.trend)), legend: scatterLegend(gs), table: scatterTable(pts, sec) };
}

function chooseView(pts, sec, size) {
  const grouped = groupSlots(pts).names.length > 0;
  const mode = scatterMode(pts, grouped);
  if (mode === "bubble") return bubbleView(pts, sec, size);
  const cut = cutView(pts);
  return mode === "density" || (!grouped && cut.inView.length >= DENSE_MIN) ? densityView(pts, sec, size, cut) : dotsView(pts, sec, size, cut);
}

/** @returns {{html:string, table:object, note?:string}|null} */
export function scatterChart(sec, ctx = {}) {
  const pts = preparePoints(sec);
  if (!pts.length) return null;
  const size = plotSize(ctx, 0.42, 250, 380);
  const { w, h } = size;
  const v = chooseView(pts, sec, size);
  const { dom, geo, xOf, yOf } = v;
  const body =
    yAxis(dom.y.ticks, dom.y.step, yOf, geo.left, w - geo.right) +
    xAxisBlock(dom, xOf, geo.bottom, geo.left, w - geo.right) +
    v.svg +
    (sec.trend ? trendLine(viewTrend(sec.trend, geo.cut), dom, xOf, yOf, extent(geo.cut.inView.map((p) => p.x))) : "") +
    scatterLabels(sec, w, h, geo) +
    `<circle class="xd" r="7"/><rect class="hit" x="${r1(geo.left)}" y="${r1(geo.top)}" width="${r1(w - geo.left - geo.right)}" height="${r1(geo.bottom - geo.top)}"/>`;
  const [xn, yn] = axisNames(sec);
  const data = JSON.stringify({ n: [xn, yn], p: v.hover });
  const open = svgOpen(w, h, tr("Scatter plot of {y} against {x}", { y: yn, x: xn }), "ch ch-sc").replace("<svg ", `<svg${attrs({ "data-pts": data })} `);
  return { html: `${open}${body}</svg>${v.legend}`, table: v.table, note: v.note };
}
