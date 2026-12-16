// Line / area chart: time, linear or category x axis, multi-series, direct end labels, hover data.
import { esc, isNum, toNum, fmtNum, fmtSig, fmtAxis, fmtTimeFull, clip } from "../format.js";
import { r1, clamp, extent, niceScale, linear, timeTicks, lttb } from "./scale.js";
import { tr } from "../../i18n/core.js";
import { labelColors, svgOpen, legend, yAxis, yMargin, textWidth, plotSize, attrs, focusSpec, fitLabel, accentText, FOCUS_FILL } from "./kit.js";

const MAX_SERIES = 8;

function cleanPoints(points, xType) {
  const out = [];
  const list = Array.isArray(points) ? points : [];
  for (const p of list) {
    if (!p) continue;
    const y = toNum(p.y);
    if (y === null) continue;
    if (xType === "category") out.push({ x: String(p.x ?? ""), y });
    else if (toNum(p.x) !== null) out.push({ x: toNum(p.x), y });
  }
  if (xType !== "category") out.sort((a, b) => a.x - b.x);
  return out;
}

/** Normalises the section: numeric x for every series (category -> index) plus label list. */
export function prepareLine(sec) {
  const xType = ["time", "linear", "category"].includes(sec.xType) ? sec.xType : "linear";
  const raw = (Array.isArray(sec.series) ? sec.series : []).map((s) => ({ name: String((s && s.name) ?? tr("Series")), points: cleanPoints(s && s.points, xType) }));
  const kept = raw.filter((s) => s.points.length > 0);
  const labels = [];
  if (xType === "category") {
    const index = new Map();
    for (const s of kept) for (const p of s.points) if (!index.has(p.x)) index.set(p.x, labels.push(p.x) - 1);
    for (const s of kept) s.points = s.points.map((p) => ({ x: index.get(p.x), y: p.y }));
  }
  return { xType, labels, series: kept.slice(0, MAX_SERIES), dropped: Math.max(0, kept.length - MAX_SERIES) };
}

function wantsZero(lo, hi, area) {
  return area || (lo >= 0 && lo <= 0.35 * hi) || hi <= 0;
}

function yDomain(series, area) {
  const ys = [];
  for (const s of series) for (const p of s.points) ys.push(p.y);
  const [lo, hi] = extent(ys);
  if (lo === 0 && hi === 0) return niceScale(0, 1, 5);
  const zero = wantsZero(lo, hi, area);
  const dom = niceScale(zero ? Math.min(0, lo) : lo, zero ? Math.max(0, hi) : hi, 5);
  // Non-negative data never gets a negative axis (a flat series pads both sides of its value otherwise).
  return lo >= 0 && dom.min < 0 ? niceScale(0, hi, 5) : dom;
}

function xDomain(series) {
  const xs = [];
  for (const s of series) xs.push(s.points[0].x, s.points[s.points.length - 1].x);
  return extent(xs);
}

function xAxisTicks(prep, x0, x1, plotW) {
  const slots = Math.max(2, Math.floor(plotW / 84));
  if (prep.xType === "time") {
    const t = timeTicks(x0, x1, slots);
    return t.ticks.map((v) => ({ v, text: t.label(v) }));
  }
  if (prep.xType === "category") {
    const maxW = Math.max(...prep.labels.map((l) => textWidth(clip(l, 12)))) + 12;
    const every = Math.max(1, Math.ceil(prep.labels.length / Math.max(1, Math.floor(plotW / maxW))));
    return prep.labels.map((l, i) => ({ v: i, text: clip(l, 12) })).filter((_, i) => i % every === 0);
  }
  const sc = niceScale(x0, x1, slots);
  return sc.ticks.filter((v) => v >= x0 - 1e-9 && v <= x1 + 1e-9).map((v) => ({ v, text: fmtAxis(v, sc.step) }));
}

function drawXAxis(ticks, xOf, bottom, left, right) {
  let out = `<line class="ax" x1="${r1(left)}" x2="${r1(right)}" y1="${r1(bottom)}" y2="${r1(bottom)}"/>`;
  for (const t of ticks) {
    const x = r1(xOf(t.v));
    const half = textWidth(t.text) / 2;
    const anchor = x - half < left - 24 ? "start" : x + half > right + 40 ? "end" : "middle";
    out += `<line class="tmk" x1="${x}" x2="${x}" y1="${r1(bottom)}" y2="${r1(bottom + 4)}"/>`;
    out += `<text class="tk" x="${x}" y="${r1(bottom + 18)}" text-anchor="${anchor}">${esc(t.text)}</text>`;
  }
  return out;
}

function pathD(points, xOf, yOf) {
  return points.map((p, i) => `${i ? "L" : "M"}${r1(xOf(p.x))} ${r1(yOf(p.y))}`).join("");
}

function areaD(points, xOf, yOf, baseY) {
  const first = points[0];
  const last = points[points.length - 1];
  return `${pathD(points, xOf, yOf)}L${r1(xOf(last.x))} ${r1(baseY)}L${r1(xOf(first.x))} ${r1(baseY)}Z`;
}

function drawSeries(series, cols, xOf, yOf, baseY, area) {
  let out = "";
  series.forEach((s, i) => {
    const c = cols[i].css;
    const soft = series.length > 1 ? ";opacity:.06" : "";
    if (area && s.points.length > 1) out += `<path class="ar" d="${areaD(s.points, xOf, yOf, baseY)}" style="fill:${c}${soft}"/>`;
    if (s.points.length === 1) out += `<circle cx="${r1(xOf(s.points[0].x))}" cy="${r1(yOf(s.points[0].y))}" r="4" class="dt" style="fill:${c}"/>`;
    else out += `<path class="ln" pathLength="1" d="${pathD(s.points, xOf, yOf)}" style="stroke:${c}"/>`;
  });
  return out;
}

/** Direct labels at the series ends. Only when they are well apart; otherwise the legend carries identity. */
function endLabels(series, cols, xOf, yOf, valueFmt) {
  if (series.length > 4) return "";
  const ends = series.map((s, i) => ({ i, name: s.name, x: xOf(s.points[s.points.length - 1].x), y: yOf(s.points[s.points.length - 1].y), v: s.points[s.points.length - 1].y }));
  const ys = ends.map((e) => e.y).sort((a, b) => a - b);
  for (let k = 1; k < ys.length; k += 1) if (ys[k] - ys[k - 1] < 15) return "";
  return ends
    .map((e) => {
      const text = series.length === 1 ? valueFmt(e.v) : `${clip(e.name, 16)}  ${valueFmt(e.v)}`;
      return (
        `<circle class="dt" cx="${r1(e.x)}" cy="${r1(e.y)}" r="4.5" style="fill:${cols[e.i].css}"/>` +
        `<text class="el" x="${r1(e.x + 11)}" y="${r1(e.y)}" dominant-baseline="central">${esc(text)}</text>`
      );
    })
    .join("");
}

function endLabelWidth(series, valueFmt) {
  if (series.length > 4) return 0;
  let w = 0;
  for (const s of series) {
    const last = s.points[s.points.length - 1];
    const text = series.length === 1 ? valueFmt(last.y) : `${clip(s.name, 16)}  ${valueFmt(last.y)}`;
    w = Math.max(w, textWidth(text, 12));
  }
  return Math.ceil(w) + 18;
}

function xLabelOf(prep, x, span) {
  if (prep.xType === "time") return fmtTimeFull(x, span);
  if (prep.xType === "category") return prep.labels[x] ?? "";
  return fmtNum(x);
}

/** Union x grid + per-series values for the crosshair tooltip. */
function hoverData(prep, series, cols, xOf, yOf, valueFmt) {
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort((a, b) => a - b);
  const [x0, x1] = [xs[0], xs[xs.length - 1]];
  const maps = series.map((s) => new Map(s.points.map((p) => [p.x, p.y])));
  return {
    x: xs.map((x) => r1(xOf(x))),
    l: xs.map((x) => xLabelOf(prep, x, x1 - x0)),
    y: maps.map((m) => xs.map((x) => (m.has(x) ? r1(yOf(m.get(x))) : null))),
    s: series.map((s, i) => ({ n: s.name, c: cols[i].css, v: xs.map((x) => (maps[i].has(x) ? valueFmt(maps[i].get(x)) : null)) })),
  };
}

/** Table twin built from the ORIGINAL (not downsampled) points. */
function lineTable(prep, sec) {
  const all = new Map();
  const names = [];
  (Array.isArray(sec.series) ? sec.series : []).slice(0, MAX_SERIES).forEach((s) => {
    const pts = cleanPoints(s && s.points, prep.xType);
    if (!pts.length) return;
    names.push(String((s && s.name) ?? tr("Series")));
    const col = names.length - 1;
    for (const p of pts) {
      if (!all.has(p.x)) all.set(p.x, []);
      all.get(p.x)[col] = p.y;
    }
  });
  const keys = [...all.keys()];
  if (prep.xType !== "category") keys.sort((a, b) => a - b);
  const span = prep.xType === "category" ? 0 : keys[keys.length - 1] - keys[0];
  const rows = keys.map((k) => [prep.xType === "category" ? k : xLabelOf(prep, k, span), ...names.map((_, i) => (isNum(all.get(k)[i]) ? fmtNum(all.get(k)[i]) : "—"))]);
  return { head: [sec.xLabel || "x", ...names], rows };
}

/** x of a focus request as a number on the chart's x axis: a category label or position, a timestamp or an ISO date. */
function focusX(prep, x) {
  if (prep.xType === "category") {
    const at = prep.labels.indexOf(String(x));
    return at >= 0 ? at : toNum(x);
  }
  const n = toNum(x);
  if (n !== null || typeof x !== "string") return n;
  const t = Date.parse(x);
  return Number.isFinite(t) ? t : null;
}

/** The ONE point that carries the finding (single-series charts), taken from the full data, not the plotted sample. */
export function lineFocusPoint(sec, prep) {
  const f = focusSpec(sec);
  if (!f || prep.series.length !== 1) return null;
  const pts = prep.series[0].points;
  if (f.index !== null) return pts[f.index] || null;
  const x = f.x === null ? null : focusX(prep, f.x);
  if (x === null) return null;
  return pts.reduce((best, p) => (Math.abs(p.x - x) < Math.abs(best.x - x) ? p : best), pts[0]);
}

/** Side the label of a point near the top edge goes to: the one with more room, shortest text only when neither fits. */
function sideLabel(texts, x, bounds) {
  const gap = 12;
  const room = { end: x - gap - bounds.left, start: bounds.right - (x + gap) };
  const side = room.start >= room.end ? "start" : "end";
  const text = texts.find((t) => textWidth(t, 12) <= room[side]) ?? texts[texts.length - 1];
  return { text, anchor: side, x: side === "start" ? x + gap : x - gap };
}

/** Accent dot, a faint drop line to the baseline and a direct label (value, position on x, the parser's words). */
function drawFocus(pt, f, geo) {
  const { prep, xOf, yOf, valueFmt, span, bounds, baseY } = geo;
  const x = xOf(pt.x);
  const y = yOf(pt.y);
  // A label that already names its period ("one row, Jul 2025") does not get the axis date on top.
  const when = /\b\d{4}\b/.test(f.label || "") ? null : xLabelOf(prep, pt.x, span);
  const full = [f.label, when, valueFmt(pt.y)].filter(Boolean);
  const texts = [full.join(" · "), [f.label, valueFmt(pt.y)].filter(Boolean).join(" · "), valueFmt(pt.y)];
  // Above the point when there is room; otherwise beside it, away from the drop line that runs down from the point.
  const above = y - 18 >= bounds.top;
  const fit = above ? { ...fitLabel(texts, x, bounds.left, bounds.right), x } : sideLabel(texts, x, bounds);
  const label = accentText(fit.text, fit.x, above ? y - 12 : y + 4, fit.anchor);
  return (
    `<line x1="${r1(x)}" x2="${r1(x)}" y1="${r1(y)}" y2="${r1(baseY)}" style="stroke:var(--accent);stroke-width:1;opacity:.4"/>` +
    `<circle class="dt" cx="${r1(x)}" cy="${r1(y)}" r="6" style="fill:${FOCUS_FILL}"/>` +
    label
  );
}

function focusMarkFor(sec, prep, geo) {
  const pt = lineFocusPoint(sec, prep);
  return pt ? drawFocus(pt, focusSpec(sec), geo) : "";
}

function legendItems(series, cols) {
  return series.map((s, i) => ({ name: s.name, color: cols[i].css }));
}

function labelText(text, x, y, cls) {
  return text ? `<text class="${cls}" x="${r1(x)}" y="${r1(y)}">${esc(text)}</text>` : "";
}

function decimate(prep, plotW) {
  const cap = clamp(Math.floor(plotW / 2.2), 60, 420);
  let cut = 0;
  const series = prep.series.map((s) => {
    const points = lttb(s.points, cap);
    cut += s.points.length - points.length;
    return { ...s, points };
  });
  return { series, cut };
}

/** @returns {{html:string, table:object, note?:string}|null} */
export function lineChart(sec, ctx = {}) {
  const prep = prepareLine(sec);
  if (!prep.series.length) return null;
  const { w, h, narrow } = plotSize(ctx);
  const valueFmt = fmtSig;
  const area = Boolean(sec.area);
  const dom = yDomain(prep.series, area);
  const left = yMargin(dom.ticks, dom.step) + 8;
  const right = narrow ? 18 : Math.max(18, endLabelWidth(prep.series, valueFmt));
  const top = sec.yLabel ? 24 : 12;
  const bottom = h - (sec.xLabel ? 44 : 28);
  const cols = labelColors(prep.series.map((s) => s.name));
  const dec = decimate(prep, w - left - right);
  const [x0, x1] = xDomain(dec.series);
  const xOf = linear(x0, x1, left, w - right);
  const yOf = linear(dom.min, dom.max, bottom, top);
  const ticks = xAxisTicks(prep, x0, x1, w - left - right);
  const focusMark = focusMarkFor(sec, prep, { prep, xOf, yOf, valueFmt, span: x1 - x0, baseY: bottom, bounds: { left, right: w - right, top } });
  const hov = hoverData(prep, dec.series, cols, xOf, yOf, valueFmt);
  const body =
    yAxis(dom.ticks, dom.step, yOf, left, w - right) +
    drawXAxis(ticks, xOf, bottom, left, w - right) +
    drawSeries(dec.series, cols, xOf, yOf, yOf(Math.max(dom.min, Math.min(0, dom.max))), area) +
    focusMark +
    (narrow ? "" : endLabels(dec.series, cols, xOf, yOf, valueFmt)) +
    labelText(sec.yLabel, left - 8, 10, "tl") +
    labelText(sec.xLabel, (left + w - right) / 2, h - 6, "tl mid") +
    `<line class="xh" x1="0" x2="0" y1="${r1(top)}" y2="${r1(bottom)}"/>` +
    dec.series.map((_, i) => `<circle class="xd" r="4.5" style="fill:${cols[i].css}"/>`).join("") +
    `<rect class="hit" x="${r1(left)}" y="${r1(top)}" width="${r1(w - left - right)}" height="${r1(bottom - top)}"/>`;
  const names = prep.series.map((s) => s.name).join(", ");
  const label = area ? tr("Area chart, {names}", { names }) : tr("Line chart, {names}", { names });
  const svg = svgOpen(w, h, label, "ch ch-line").replace("<svg ", `<svg${attrs({ "data-line": JSON.stringify(hov) })} `) + body + "</svg>";
  const note = dec.cut > 0 ? tr("Plot downsampled to real, shape-preserving points; the table view lists every point.") : prep.dropped ? tr("{n} more series not drawn.", { n: prep.dropped }) : undefined;
  return { html: svg + legend(legendItems(prep.series, cols), "line"), table: lineTable(prep, sec), note };
}
