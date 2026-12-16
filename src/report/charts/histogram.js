// Histogram: SVG columns over a numeric axis with optional named markers (mean, median, ...).
// Integer columns with unit-width bins are drawn as one bar per value, centred on its tick.
import { esc, toNum, fmtNum, fmtDec, stepDecimals, fmtAxis, fmtPct, clip } from "../format.js";
import { r1, extent, niceScale, linear } from "./scale.js";
import { tr } from "../../i18n/core.js";
import { svgOpen, barPath, tipAttrs, yAxis, yMargin, textWidth, plotSize, focusSpec, focusState, stateColor, fitLabel, accentText } from "./kit.js";

export function prepareBins(sec) {
  return (Array.isArray(sec.bins) ? sec.bins : [])
    .map((b) => ({ x0: toNum(b && b.x0), x1: toNum(b && b.x1), count: toNum(b && b.count) }))
    .filter((b) => b.x0 !== null && b.x1 !== null && b.count !== null && b.x1 >= b.x0 && b.count >= 0);
}

function medianWidth(bins) {
  const w = bins.map((b) => b.x1 - b.x0).filter((x) => x > 0).sort((a, b) => a - b);
  return w.length ? w[Math.floor(w.length / 2)] : 0;
}

/**
 * How the bins map to the axis. 'point' bins (one integer value per bar, or one constant value) are centred on
 * their tick; 'range' bins fill their [x0, x1) interval.
 */
export function binLayout(sec, bins) {
  const width = medianWidth(bins);
  const unitInts = sec.integer === true && width === 1 && bins.every((b) => Number.isInteger(b.x0) && b.x1 - b.x0 === 1);
  const constant = bins.length === 1 && bins[0].x1 === bins[0].x0;
  if (unitInts) return { mode: "point", shift: -0.5, edges: bins.map((b) => ({ ...b, x0: b.x0 - 0.5, x1: b.x1 - 0.5, value: b.x0 })), width: 1 };
  if (constant) return { mode: "point", shift: 0, edges: bins.map((b) => ({ ...b, x0: b.x0 - 0.5, x1: b.x0 + 0.5, value: b.x0 })), width: 1 };
  return { mode: "range", shift: 0, edges: bins.map((b) => ({ ...b })), width, integer: sec.integer === true };
}

function unitText(text, unit) {
  return unit ? `${text} ${unit}` : text;
}

function binLabel(b, lay, dec, unit) {
  if (lay.mode === "point") return unitText(fmtNum(b.value), unit);
  if (lay.integer && b.x1 - b.x0 >= 2 && Number.isInteger(b.x0)) return unitText(`${fmtNum(b.x0)} – ${fmtNum(b.x1 - 1)}`, unit);
  return `${unitText(fmtDec(b.x0, dec), unit)} – ${unitText(fmtDec(b.x1, dec), unit)}`;
}

/** Index (in input order) of the bin that carries the finding: by index, or the bin that contains x. -1 = no focus. */
export function histFocusIndex(sec, bins) {
  const f = focusSpec(sec);
  if (!f) return -1;
  if (f.index !== null) return f.index < bins.length ? f.index : -1;
  const x = toNum(f.x);
  if (x === null) return -1;
  const at = bins.findIndex((b, i) => (x >= b.x0 && x < b.x1) || (x === b.x1 && i === bins.length - 1) || (b.x0 === b.x1 && x === b.x0));
  return at;
}

/** Direct label of the focus bar: above the tallest bar it would otherwise run into, so a taller neighbour never hides it. */
function focusBarLabel(lay, b, geo, texts) {
  const x = geo.xOf((b.x0 + b.x1) / 2);
  const fit = fitLabel(texts, x, geo.left, geo.right);
  const [from, to] = fit.anchor === "middle" ? [x - fit.width / 2, x + fit.width / 2] : fit.anchor === "end" ? [x - fit.width, x] : [x, x + fit.width];
  const peak = lay.edges.filter((e) => geo.xOf(e.x1) >= from && geo.xOf(e.x0) <= to).reduce((hi, e) => Math.max(hi, e.count), b.count);
  return accentText(fit.text, x, geo.yOf(peak) - 7, fit.anchor);
}

function drawBins(lay, geo, total, ctx) {
  const many = lay.edges.length <= 24;
  const { xOf, yOf, bottom } = geo;
  const note = ctx.focus && ctx.focus.label ? ` · ${ctx.focus.label}` : "";
  return lay.edges
    .map((b, i) => {
      const slot = xOf(b.x1) - xOf(b.x0);
      const w = lay.mode === "point" ? Math.min(40, slot * 0.7) : Math.max(1, slot - 2);
      const x = lay.mode === "point" ? xOf((b.x0 + b.x1) / 2) - w / 2 : xOf(b.x0) + 1;
      const state = focusState(ctx.fx, i);
      const fill = stateColor(state, "var(--s1)");
      const tip = tipAttrs(binLabel(b, lay, ctx.dec, ctx.unit), `${fmtNum(b.count)}`, state ? null : "s1", total ? tr("{pct} of values", { pct: fmtPct(b.count / total, 1) }) : undefined);
      const bar = `<path class="mk" d="${barPath(x, bottom, yOf(b.count), w, 4)}" style="fill:${fill}" ${tip}${many ? ' tabindex="0"' : ""}/>`;
      return state === "focus" ? bar + focusBarLabel(lay, b, geo, note ? [`${fmtNum(b.count)}${note}`, fmtNum(b.count)] : [fmtNum(b.count)]) : bar;
    })
    .join("");
}

/** Label anchor that keeps the text inside the plot and clear of the lines of markers further right. */
function markerAnchor(x, half, bounds) {
  if (x - half >= bounds.left && x + half <= bounds.right && x + half <= bounds.limit - 4) return "middle";
  return x - 2 * half >= bounds.left ? "end" : "start";
}

/** Markers whose printed value is identical share one label ("mean / median 3"); the lines keep their own position. */
function mergeMarkers(list, dec) {
  const out = [];
  for (const m of list) {
    const text = fmtDec(m.x, dec);
    const prev = out[out.length - 1];
    if (prev && prev.text === text) {
      prev.labels.push(clip(m.label, 18));
      prev.xs.push(m.x);
    } else out.push({ x: m.x, text, labels: [clip(m.label, 18)], xs: [m.x] });
  }
  return out;
}

/**
 * Median/mean style markers. The rightmost marker takes the top label row, each line starts just below its own
 * label, and a label never reaches over a line that runs through its row.
 */
function drawMarkers(markers, xOf, dom, geo) {
  const list = markers.filter((m) => m.x !== null && m.x >= dom.x0 && m.x <= dom.x1).sort((a, b) => a.x - b.x);
  const groups = mergeMarkers(list, geo.dec);
  return groups
    .map((g, k) => {
      const text = `${g.labels.join(" / ")} ${g.text}`;
      const nextX = k + 1 < groups.length ? xOf(groups[k + 1].x) : Infinity;
      const x = r1(xOf(g.x));
      const anchor = markerAnchor(x, textWidth(text) / 2, { left: geo.left, right: geo.right, limit: nextX });
      const y = 14 + (groups.length - 1 - k) * 14;
      const gap = anchor === "end" ? -4 : anchor === "start" ? 4 : 0;
      const lines = g.xs.map((v) => `<line class="rf" x1="${r1(xOf(v))}" x2="${r1(xOf(v))}" y1="${r1(y + 5)}" y2="${r1(geo.bottom)}"/>`).join("");
      return `${lines}<text class="tl" x="${r1(x + gap)}" y="${r1(y)}" text-anchor="${anchor}">${esc(text)}</text>`;
    })
    .join("");
}

function xTicks(ticks, sc, xOf, bottom) {
  return ticks
    .map((v) => `<line class="tmk" x1="${r1(xOf(v))}" x2="${r1(xOf(v))}" y1="${r1(bottom)}" y2="${r1(bottom + 4)}"/><text class="tk" x="${r1(xOf(v))}" y="${r1(bottom + 18)}" text-anchor="middle">${esc(fmtAxis(v, sc.step))}</text>`)
    .join("");
}

/** Tick values that sit on the same x scale as the bars; one per integer (or every nth) for point bins. */
export function histTicks(lay, dom, plotW) {
  if (lay.mode === "point") return pointTicks(lay, plotW);
  const maxTicks = Math.max(3, Math.floor(plotW / 50));
  let pick = null;
  for (let count = 3; count <= 12; count += 1) {
    const sc = niceScale(dom.x0, dom.x1, count);
    const ticks = sc.ticks.filter((v) => v >= dom.x0 - 1e-9 && v <= dom.x1 + 1e-9);
    if (ticks.length <= maxTicks && (!pick || ticks.length >= pick.ticks.length)) pick = { sc, ticks };
    if (ticks.length > maxTicks) break;
  }
  if (pick) return pick;
  const sc = niceScale(dom.x0, dom.x1, 2);
  return { sc, ticks: sc.ticks.filter((v) => v >= dom.x0 - 1e-9 && v <= dom.x1 + 1e-9) };
}

function pointTicks(lay, plotW) {
  const vals = lay.edges.map((b) => b.value);
  const [lo, hi] = [Math.min(...vals), Math.max(...vals)];
  const room = Math.max(1, Math.floor(plotW / (textWidth(fmtNum(hi)) + textWidth(fmtNum(lo)) / 2 + 14)));
  const step = Math.max(1, Math.ceil((hi - lo + 1) / room));
  const ticks = [];
  for (let v = lo; v <= hi; v += step) ticks.push(v);
  return { sc: { step }, ticks };
}

function histTable(lay, sec, total, dec) {
  const label = lay.mode === "point" ? sec.unit || tr("Value") : sec.unit ? tr("Range ({unit})", { unit: sec.unit }) : tr("Range");
  const rows = lay.edges.map((b) => [binLabel(b, lay, dec, ""), fmtNum(b.count), total ? fmtPct(b.count / total, 1) : "—"]);
  return { head: [label, tr("Count"), tr("Share")], rows };
}

function histDomain(lay) {
  const [x0, x1] = extent(lay.edges.flatMap((b) => [b.x0, b.x1]));
  return { x0, x1: x1 === x0 ? x0 + 1 : x1 };
}

/** @returns {{html:string, table:object}|null} */
export function histogramChart(sec, ctx = {}) {
  const bins = prepareBins(sec);
  if (!bins.length) return null;
  const { w, h } = plotSize(ctx, 0.3, 210, 300);
  const lay = binLayout(sec, bins);
  const dom = histDomain(lay);
  const dec = stepDecimals(lay.width || (dom.x1 - dom.x0) / lay.edges.length);
  const yDom = niceScale(0, Math.max(1, ...bins.map((b) => b.count)), 4);
  const markers = (Array.isArray(sec.markers) ? sec.markers : []).map((m) => ({ x: toNum(m && m.x), label: String((m && m.label) ?? "") }));
  const left = yMargin(yDom.ticks, yDom.step) + 6;
  const right = w - 16;
  const top = markers.length ? 20 + 14 * Math.min(3, markers.length) : focusSpec(sec) ? 26 : 14;
  const bottom = h - (sec.unit ? 40 : 28);
  const xOf = linear(dom.x0, dom.x1, left, right);
  const yOf = linear(yDom.min, yDom.max, bottom, top);
  const total = bins.reduce((a, b) => a + b.count, 0);
  const tk = histTicks(lay, dom, right - left);
  const unit = sec.unit ? `<text class="tl mid" x="${r1((left + right) / 2)}" y="${r1(h - 6)}">${esc(sec.unit)}</text>` : "";
  const body =
    yAxis(yDom.ticks, yDom.step, yOf, left, right) +
    drawBins(lay, { xOf, yOf, bottom, left, right }, total, { dec, unit: sec.unit, fx: histFocusIndex(sec, bins), focus: focusSpec(sec) }) +
    `<line class="ax" x1="${r1(left)}" x2="${r1(right)}" y1="${r1(bottom)}" y2="${r1(bottom)}"/>` +
    xTicks(tk.ticks, tk.sc, xOf, bottom) +
    drawMarkers(markers, xOf, dom, { left, right, bottom, dec }) +
    unit;
  return { html: `${svgOpen(w, h, sec.title || tr("Histogram"))}${body}</svg>`, table: histTable(lay, sec, total, dec) };
}
