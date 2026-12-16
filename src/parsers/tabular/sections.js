// Overview-tab sections: KPIs, quality gauge, time line, category bars, heatmap, scatter, per-column cards.
import { section } from "../../core/profile.js";
import { fmt, fmtInt, fmtUnit, pct, plural, bucketLabel, spanText, periodLabel, measureLabel } from "./format.js";
import { sig } from "./stats.js";
import { aggregationFor } from "./charts.js";
import { readableSlope, fmtR } from "./relations.js";

const isNumeric = (c) => c.type === "integer" || c.type === "decimal";
const TYPE_GROUPS = [
  ["Numeric", ["integer", "decimal"]], ["Categorical", ["categorical"]], ["Boolean", ["boolean"]], ["Date", ["date"]],
  ["Text", ["text"]], ["Identifier", ["id"]], ["Constant or empty", ["constant", "empty"]],
];

function missingStatus(share) {
  if (share < 0.01) return "good";
  if (share < 0.05) return "warning";
  return share < 0.2 ? "serious" : "critical";
}

function downsample(values, max = 48) {
  if (values.length <= max) return values;
  const step = values.length / max;
  return Array.from({ length: max }, (_, i) => values[Math.floor(i * step)]);
}

/** Same precision as the hint next to it: whole numbers from 1,000, four significant digits below. */
function kpiNumber(x) {
  return Math.abs(x) >= 1000 ? Math.round(x) : sig(x, 4);
}

function measureKpi(a) {
  const m = a.measure;
  if (!m || !m.stats) return null;
  const acc = a.collected.accs[m.index];
  const agg = aggregationFor(m);
  const sum = agg === "sum";
  const item = {
    label: measureLabel(agg, m.name),
    value: sum ? sig(acc.sum, 10) : kpiNumber(m.stats.mean),
    hint: `median ${fmt(m.stats.median)}, range ${fmt(m.stats.min)} to ${fmt(m.stats.max)}`,
  };
  if (m.unit) item.unit = m.unit;
  if (a.series) item.spark = downsample(a.series.points.map((p) => p.y));
  return item;
}

function periodKpi(a) {
  const d = a.dateCol;
  if (!d || !d.dates) return null;
  return { label: "Period", value: periodLabel(d.dates.min, d.dates.max), hint: spanText(d.dates.min, d.dates.max, { dateOnly: d.dates.dateOnly, monthly: d.dates.monthly }) };
}

export function kpiSection(a) {
  const typeCounts = TYPE_GROUPS.map(([label, types]) => [label, a.columns.filter((c) => types.includes(c.type)).length]).filter(([, n]) => n > 0);
  const missingShare = a.quality.totalCells ? a.quality.missingCells / a.quality.totalCells : 0;
  const dupShare = a.rows ? a.collected.dupes / a.rows : 0;
  const items = [
    { label: "Rows", value: a.rows, hint: a.collected.sampleExact ? undefined : `charts use a ${fmtInt(a.collected.sample.length)}-row sample` },
    { label: "Columns", value: a.cols, hint: typeCounts.slice(0, 3).map(([l, n]) => `${n} ${l.toLowerCase()}`).join(", ") },
    { label: "Missing", value: Math.round(missingShare * 1000) / 10, unit: "%", hint: `${fmtInt(a.quality.missingCells)} of ${fmtInt(a.quality.totalCells)} cells`, status: missingStatus(missingShare) },
    { label: "Duplicate rows", value: a.collected.dupes, hint: a.collected.dupes ? pct(dupShare, 1) : "none found", status: a.collected.dupes === 0 ? "good" : dupShare >= 0.05 ? "serious" : "warning" },
  ];
  const extra = [measureKpi(a), periodKpi(a)].filter(Boolean);
  const clean = (i) => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined));
  return section("kpis", "kpis", "At a glance", { span: 12, items: [...items, ...extra].map(clean) });
}

const PART_NAMES = [["completeness", "completeness"], ["uniqueness", "uniqueness"], ["consistency", "consistency"], ["outliers", "outlier score"], ["structure", "structure"]];

/** The caption names every part of the score that is below 100%, so a 98.9 gauge never sits under "100%, 100%, 100%". */
function gaugeCaption(parts) {
  const named = PART_NAMES.filter(([k]) => k === "completeness" || k === "uniqueness" || k === "consistency" || parts[k] < 0.9995);
  const text = named.map(([k, label]) => `${label} ${pct(parts[k], 1)}`).join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export function gaugeSection(a) {
  const q = a.quality;
  return section("gauge", "quality-gauge", "Data quality", {
    span: 4,
    priority: "low",
    value: Math.round(q.score * 1000) / 1000,
    label: "Data quality",
    bands: [{ to: 0.5, status: "critical" }, { to: 0.7, status: "serious" }, { to: 0.85, status: "warning" }, { to: 1, status: "good" }],
    insight: gaugeCaption(q.parts),
  });
}

function edgeNote(t) {
  const sides = t.droppedEdges.map((d) => d.side);
  if (sides.length === 0) return "";
  const which = sides.length === 2 ? "first and last" : sides[0];
  return `, partial ${which} ${t.grain} left out`;
}

function holeNote(t) {
  const n = (t.holes || []).length;
  return n ? `, ${n} empty ${t.grain}${n === 1 ? "" : "s"} in between` : "";
}

/** The one mark that carries the finding: the peak, when it stands out from the usual level (or when a single row makes it). */
function peakFocus(t) {
  if (t.origin === "scaled" || !(t.peak.stands || t.peak.oneRow)) return null;
  const one = t.peak.oneRow && !t.peak.stands;
  return { x: t.peak.x, label: one ? `one row, ${bucketLabel(t.peak.x, t.grain)}` : "peak" };
}

export function timeSection(a) {
  const t = a.series;
  if (!t) return null;
  const name = measureLabel(t.agg, t.measure || "Rows");
  const claims = t.origin === "scaled" ? "" : `High: ${bucketLabel(t.peak.x, t.grain)} (${fmtUnit(t.peak.y, t.unit)}). Low: ${bucketLabel(t.low.x, t.grain)} (${fmtUnit(t.low.y, t.unit)}).`;
  return section("line", "time-series", `${name} per ${t.grain}`, {
    span: 8,
    ...(peakFocus(t) ? { focus: peakFocus(t) } : {}),
    subtitle: `by ${a.dateCol.name}, ${plural(t.points.length, t.grain)} with data${t.estimated ? ", scaled up from a sample (estimate)" : ""}${edgeNote(t)}${holeNote(t)}`,
    insight: claims || "Estimated from a random sample of the rows.",
    series: [{ name, points: t.points }],
    xType: "time",
    xLabel: a.dateCol.name,
    yLabel: name,
    area: true,
  });
}

/** Rows per time bucket split by a level/status column: the error rate over time of a log. */
export function eventsSection(a) {
  const e = a.events;
  if (!e) return null;
  return section("line", "events-by-class", `Rows per ${e.grain} by ${e.dimension}`, {
    span: 8,
    subtitle: `${e.series.length} most frequent ${e.dimension} values${e.estimated ? ", scaled up from a sample (estimate)" : ""}`,
    insight: `${e.series.map((s) => s.name).join(", ")}.`,
    series: e.series,
    xType: "time",
    xLabel: a.dateCol.name,
    yLabel: "Rows",
  });
}

/** The first bar is the finding only when it clearly leads the second one. */
function leadFocus(items) {
  if (items.length < 2) return null;
  const [top, second] = items;
  const value = (i) => (i.value !== undefined ? i.value : i.count);
  return value(top) > 0 && value(top) >= value(second) * 1.15 ? { index: 0, label: String(top.label) } : null;
}

export function groupsSection(a) {
  const g = a.groups;
  if (!g) return null;
  const word = measureLabel(g.agg, g.measure || "Rows");
  const data = g.items.map((i) => ({ label: String(i.label), value: i.value }));
  if (g.other) data.push({ label: `Other (${g.other.distinct})`, value: g.other.value });
  const top = g.items[0];
  const share = g.totalValue && g.agg !== "mean" ? ` ${top.label} holds ${pct(top.value / g.totalValue)}.` : "";
  const lead = leadFocus(g.items);
  return section("bar", "groups", `${word} by ${g.dimension}`, {
    span: 4,
    ...(lead ? { focus: lead } : {}),
    subtitle: `${plural(g.groups, "group")}${g.estimated ? ", scaled up from a sample (estimate)" : ""}`,
    insight: `Largest: ${top.label} (${fmtUnit(top.value, g.unit)}).${share}`,
    orientation: "h",
    data,
    valueLabel: word,
  });
}

function pairText(p) {
  const rank = Math.abs(p.r - p.rho) > 0.25 ? `, rank correlation ${fmtR(p.rho)}` : "";
  return `${p.a.name} and ${p.b.name} (r = ${fmtR(p.r)}${rank})`;
}

export function heatmapSection(a) {
  const c = a.corr;
  if (!c) return null;
  const total = c.numeric;
  const best = c.best;
  return section("heatmap", "correlation", "Correlation matrix", {
    span: 6,
    subtitle: `Pearson r across ${c.used} numeric columns${total > c.used ? ` (the ${c.used} most informative of ${total})` : ""}`,
    insight: best ? `Strongest of ${plural(best.tested, "pair")} tested${total > c.used ? " across all numeric columns" : ""}: ${pairText(best)}.` : "Not enough overlapping values to correlate any pair.",
    rows: c.matrix.names,
    cols: c.matrix.names,
    values: c.matrix.values,
    scale: "diverging",
    valueLabel: "Pearson r",
  });
}

function slopeText(sc, best) {
  const t = sc.trend;
  const r = `r = ${fmtR(t ? t.r : sc.r)}`;
  if (!t || !best || !best.strong) return r;
  const step = readableSlope(t.slope, sc.xSpread);
  if (!step) return r;
  const sign = step.change >= 0 ? "+" : "";
  return `${r}: each extra ${fmt(step.step)} in ${sc.x} goes with about ${sign}${fmt(step.change)} in ${sc.y}`;
}

const STRENGTH_NOTE = { chance: " (not distinguishable from chance)", weak: " (a weak link)", negligible: " (a negligible link)" };

function gridSection(sc, best) {
  const g = sc.grid;
  return section("heatmap", "scatter", `${sc.y} vs ${sc.x}`, {
    span: 6,
    subtitle: `rows per combination, ${fmtInt(g.total)} paired rows`,
    insight: `${slopeText(sc, best)}${STRENGTH_NOTE[best.strength] || ""}.`,
    rows: g.ys.map((v) => fmt(v)),
    cols: g.xs.map((v) => fmt(v)),
    values: g.counts.map((row) => row.map((n) => (n > 0 ? n : null))),
    scale: "sequential",
    valueLabel: "Rows",
  });
}

function plainScatter(sc, best) {
  return section("scatter", "scatter", `${sc.y} vs ${sc.x}`, {
    span: 6,
    subtitle: `${fmtInt(sc.total)} paired rows${sc.total > sc.points.length ? `, ${fmtInt(sc.points.length)} plotted` : ""}`,
    insight: `${slopeText(sc, best)}${STRENGTH_NOTE[best.strength] || ""}.`,
    points: sc.points,
    xLabel: sc.x,
    yLabel: sc.y,
    ...(sc.trend ? { trend: sc.trend } : {}),
  });
}

/**
 * The strongest pair as a picture. A strong link between two discrete columns becomes a count grid (a scatter would be
 * a pile of identical dots); a pair with no link to show (chance, negligible, or discrete and weak) gets no chart at all.
 */
export function scatterSection(a) {
  const sc = a.corr && a.corr.scatter;
  const best = a.corr && a.corr.best;
  if (!sc || !best || sc.points.length < 3) return null;
  if (sc.grid) return best.strong ? gridSection(sc, best) : null;
  return best.strength === "strong" || best.strength === "weak" ? plainScatter(sc, best) : null;
}

/** Centre of the donut: the leading column type as a share, e.g. "58% numeric". */
function leadingType(data, total) {
  const lead = data.reduce((best, d) => (d.value > best.value ? d : best), data[0]);
  return `${pct(lead.value / total)} ${lead.label.toLowerCase()}`;
}

export function typeDonut(a) {
  const data = TYPE_GROUPS.map(([label, types]) => ({ label, value: a.columns.filter((c) => types.includes(c.type)).length })).filter((d) => d.value > 0);
  if (data.length === 0) return null;
  return section("donut", "column-types", "Column types", { span: 4, subtitle: `what the parser recognised, ${plural(a.cols, "column")}`, data, centerLabel: leadingType(data, a.cols) });
}

export function missingBars(a, { id = "missing-bars", span = 8 } = {}) {
  const gaps = a.columns.filter((c) => c.missing > 0 && c.type !== "empty").sort((x, y) => y.missingShare - x.missingShare).slice(0, 12);
  if (gaps.length === 0) return null;
  return section("bar", id, "Where values are missing", {
    span,
    subtitle: `${gaps.length === 12 ? "12 emptiest columns" : "columns with gaps"}, % of rows`,
    ...(gaps[0].missingShare >= 0.05 ? { focus: { index: 0, label: gaps[0].name } } : {}),
    orientation: "h",
    data: gaps.map((c) => ({ label: c.name, value: Math.round(c.missingShare * 1000) / 10 })),
    valueLabel: "% of rows empty",
  });
}

// ---- per-column cards ----

function numericScore(c) {
  const outs = c.stats.outliers.share;
  return 1.5 + Math.min(1, Math.abs(c.stats.skew || 0) / 3) + Math.min(1, outs * 10) - c.missingShare;
}

function cardScore(c) {
  if (c.nonNull < 2) return 0;
  if (isNumeric(c) && c.stats && c.stats.min !== c.stats.max) return numericScore(c);
  const cat = (c.type === "categorical" || c.type === "boolean") && c.top && c.top.items.length >= 2;
  return cat ? 1.2 + (c.top.items[0].share > 0.5 ? 0.4 : 0) - c.missingShare : 0;
}

/** The tallest bin, when it clearly towers over an even spread: that is where the values pile up. */
function modalFocus(bins) {
  if (bins.length < 4) return null;
  const total = bins.reduce((sum, b) => sum + b.count, 0);
  let top = 0;
  bins.forEach((b, i) => {
    if (b.count > bins[top].count) top = i;
  });
  return total > 0 && bins[top].count >= (total / bins.length) * 1.8 ? { index: top } : null;
}

function numericCard(c, span) {
  const s = c.stats;
  const h = c.hist;
  const lo = h.bins[0].x0;
  const hi = h.bins[h.bins.length - 1].x1;
  const inside = (x) => x !== null && x >= lo && x <= hi;
  const markers = [["median", s.median], ["mean", s.mean]].filter(([, x]) => inside(x)).map(([label, x]) => ({ x: sig(x, 6), label }));
  const o = s.outliers;
  const outliers = o.count ? `${o.approx ? `About ${pct(o.share, 1)} of values` : plural(o.count, "outlier")} beyond 1.5 x IQR. ` : "";
  const clipped = h.window ? `Shown from the 1st to the 99th percentile (${fmtInt(h.window.below + h.window.above)} values outside). ` : "";
  const focus = modalFocus(h.bins);
  return section("histogram", `col-${c.index}`, c.name, {
    span,
    ...(focus ? { focus } : {}),
    subtitle: `${c.discrete ? `${c.type}, ${c.distinct} distinct` : c.type}${c.missing ? `, ${pct(c.missingShare)} missing` : ""}`,
    insight: `Median ${fmt(s.median)}, middle half ${fmt(s.q1)} to ${fmt(s.q3)}. ${outliers}${clipped}`.trim(),
    bins: h.bins,
    ...(c.type === "integer" ? { integer: true } : {}),
    binWidth: h.binWidth,
    markers,
  });
}

function categoryCard(c, span) {
  const t = c.top;
  const data = t.items.slice(0, 8).map((i) => ({ label: i.label, value: i.count }));
  const hidden = t.distinct - data.length;
  if (hidden > 0) data.push({ label: `Other (${hidden})`, value: t.total - data.reduce((s, d) => s + d.value, 0) });
  const lead = t.items[0];
  const common = { span, subtitle: `${c.type}, ${c.distinctCapped ? "about " : ""}${fmtInt(c.distinct)} distinct${c.missing ? `, ${pct(c.missingShare)} missing` : ""}`, insight: `${lead.label} leads with ${pct(lead.share)} of filled rows.` };
  if (c.type === "boolean") return section("donut", `col-${c.index}`, c.name, { ...common, data: t.items.map((i) => ({ label: i.label, value: i.count })), centerLabel: `${pct(lead.share)} ${lead.label}` });
  const second = t.items[1];
  const clear = lead.share >= 0.25 && (!second || lead.count >= second.count * 1.3);
  return section("bar", `col-${c.index}`, c.name, { ...common, ...(clear ? { focus: { index: 0, label: String(lead.label) } } : {}), orientation: "h", data, valueLabel: "rows" });
}

function dateCard(a, span) {
  const s = a.countSeries;
  if (!s) return null;
  return section("line", `col-${a.dateCol.index}`, a.dateCol.name, {
    span,
    subtitle: `rows per ${s.grain}`,
    insight: `${fmtInt(a.dateCol.nonNull)} dated rows from ${bucketLabel(a.dateCol.dates.min, "day")} to ${bucketLabel(a.dateCol.dates.max, "day")}.`,
    series: [{ name: "Rows", points: s.points }],
    xType: "time",
    xLabel: a.dateCol.name,
    yLabel: "Rows",
    area: true,
  });
}

/** The cards with the score that ranked them (higher = more worth reading), best first. */
export function scoredColumnCards(a, { max = 12, span = 4 } = {}) {
  const ranked = a.columns.map((c) => ({ c, score: cardScore(c) })).filter((x) => x.score > 0).sort((x, y) => y.score - x.score).slice(0, max);
  const cards = ranked.map(({ c, score }) => ({ section: isNumeric(c) ? numericCard(c, span) : categoryCard(c, span), score }));
  const date = dateCard(a, span);
  return date && cards.length < max ? [{ section: date, score: 1 }, ...cards] : cards;
}

export function columnCards(a, opts) {
  return scoredColumnCards(a, opts).map((x) => x.section);
}
