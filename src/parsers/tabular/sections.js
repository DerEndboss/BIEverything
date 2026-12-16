// Overview-tab sections: KPIs, quality gauge, time line, category bars, heatmap, scatter, per-column cards.
import { section } from "../../core/profile.js";
import { tr, trn, msg } from "../../i18n/core.js";
import { fmt, fmtInt, fmtUnit, pct, joinList, joinSentences, grainNoun, typeName, bucketLabel, spanText, periodLabel, measureLabel } from "./format.js";
import { sig } from "./stats.js";
import { aggregationFor } from "./charts.js";
import { readableSlope, fmtR } from "./relations.js";

const isNumeric = (c) => c.type === "integer" || c.type === "decimal";
// [label, count hint, donut centre, column type ids]
const TYPE_GROUPS = [
  [msg("Numeric"), msg("{n} numeric"), msg("{share} numeric"), ["integer", "decimal"]],
  [msg("Categorical"), msg("{n} categorical"), msg("{share} categorical"), ["categorical"]],
  [msg("Boolean"), msg("{n} boolean"), msg("{share} boolean"), ["boolean"]],
  [msg("Date"), msg("{n} date"), msg("{share} date"), ["date"]],
  [msg("Text"), msg("{n} text"), msg("{share} text"), ["text"]],
  [msg("Identifier"), msg("{n} identifier"), msg("{share} identifier"), ["id"]],
  [msg("Constant or empty"), msg("{n} constant or empty"), msg("{share} constant or empty"), ["constant", "empty"]],
];

function typeGroups(a) {
  return TYPE_GROUPS.map(([label, hint, centre, types]) => ({ label: tr(label), hint, centre, value: a.columns.filter((c) => types.includes(c.type)).length })).filter((g) => g.value > 0);
}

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
    hint: tr("median {median}, range {min} to {max}", { median: fmt(m.stats.median), min: fmt(m.stats.min), max: fmt(m.stats.max) }),
  };
  if (m.unit) item.unit = m.unit;
  if (a.series) item.spark = downsample(a.series.points.map((p) => p.y));
  return item;
}

function periodKpi(a) {
  const d = a.dateCol;
  if (!d || !d.dates) return null;
  return { label: tr("Period"), value: periodLabel(d.dates.min, d.dates.max), hint: spanText(d.dates.min, d.dates.max, { dateOnly: d.dates.dateOnly, monthly: d.dates.monthly }) };
}

function duplicateStatus(dupes, share) {
  if (dupes === 0) return "good";
  return share >= 0.05 ? "serious" : "warning";
}

export function kpiSection(a) {
  const hint = joinList(typeGroups(a).slice(0, 3).map((g) => tr(g.hint, { n: g.value })));
  const missingShare = a.quality.totalCells ? a.quality.missingCells / a.quality.totalCells : 0;
  const dupShare = a.rows ? a.collected.dupes / a.rows : 0;
  const items = [
    { label: tr("Rows"), value: a.rows, hint: a.collected.sampleExact ? undefined : tr("charts use a {n}-row sample", { n: fmtInt(a.collected.sample.length) }) },
    { label: tr("Columns"), value: a.cols, hint },
    { label: tr("Missing"), value: Math.round(missingShare * 1000) / 10, unit: "%", hint: tr("{missing} of {total} cells", { missing: fmtInt(a.quality.missingCells), total: fmtInt(a.quality.totalCells) }), status: missingStatus(missingShare) },
    { label: tr("Duplicate rows"), value: a.collected.dupes, hint: a.collected.dupes ? pct(dupShare, 1) : tr("none found"), status: duplicateStatus(a.collected.dupes, dupShare) },
  ];
  const extra = [measureKpi(a), periodKpi(a)].filter(Boolean);
  const clean = (i) => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined));
  return section("kpis", "kpis", tr("At a glance"), { span: 12, items: [...items, ...extra].map(clean) });
}

// Completeness always comes first, so only its label is capitalised.
const PART_NAMES = [
  ["completeness", msg("Completeness {share}")], ["uniqueness", msg("uniqueness {share}")], ["consistency", msg("consistency {share}")],
  ["outliers", msg("outlier score {share}")], ["structure", msg("structure {share}")],
];

/** The caption names every part of the score that is below 100%, so a 98.9 gauge never sits under "100%, 100%, 100%". */
function gaugeCaption(parts) {
  const named = PART_NAMES.filter(([k]) => k === "completeness" || k === "uniqueness" || k === "consistency" || parts[k] < 0.9995);
  const list = joinList(named.map(([k, label]) => tr(label, { share: pct(parts[k], 1) })));
  return tr("{list}.", { list });
}

export function gaugeSection(a) {
  const q = a.quality;
  return section("gauge", "quality-gauge", tr("Data quality"), {
    span: 4,
    priority: "low",
    value: Math.round(q.score * 1000) / 1000,
    label: tr("Data quality"),
    bands: [{ to: 0.5, status: "critical" }, { to: 0.7, status: "serious" }, { to: 0.85, status: "warning" }, { to: 1, status: "good" }],
    insight: gaugeCaption(q.parts),
  });
}

function edgeNote(t) {
  const sides = t.droppedEdges.map((d) => d.side);
  if (sides.length === 0) return null;
  const grain = grainNoun(t.grain);
  if (sides.length === 2) return tr("partial first and last {grain} left out", { grain });
  return sides[0] === "first" ? tr("partial first {grain} left out", { grain }) : tr("partial last {grain} left out", { grain });
}

function holeNote(t) {
  const n = (t.holes || []).length;
  return n ? trn(n, "{n} empty {grain} in between", "{n} empty {grain}s in between", { n, grain: grainNoun(t.grain) }) : null;
}

const POINTS_WITH_DATA = {
  hour: [msg("{n} hour with data"), msg("{n} hours with data")],
  day: [msg("{n} day with data"), msg("{n} days with data")],
  week: [msg("{n} week with data"), msg("{n} weeks with data")],
  month: [msg("{n} month with data"), msg("{n} months with data")],
  quarter: [msg("{n} quarter with data"), msg("{n} quarters with data")],
  year: [msg("{n} year with data"), msg("{n} years with data")],
};

function timeSubtitle(a, t) {
  const n = t.points.length;
  const parts = [
    tr("by {column}", { column: a.dateCol.name }),
    tr(POINTS_WITH_DATA[t.grain][n === 1 ? 0 : 1], { n: fmtInt(n) }),
    t.estimated ? tr("scaled up from a sample (estimate)") : null,
    edgeNote(t),
    holeNote(t),
  ];
  return joinList(parts.filter(Boolean));
}

/** The one mark that carries the finding: the peak, when it stands out from the usual level (or when a single row makes it). */
function peakFocus(t) {
  if (t.origin === "scaled" || !(t.peak.stands || t.peak.oneRow)) return null;
  const one = t.peak.oneRow && !t.peak.stands;
  return { x: t.peak.x, label: one ? tr("one row, {label}", { label: bucketLabel(t.peak.x, t.grain) }) : tr("peak") };
}

function timeClaims(t) {
  if (t.origin === "scaled") return tr("Estimated from a random sample of the rows.");
  return tr("High: {high} ({highValue}). Low: {low} ({lowValue}).", { high: bucketLabel(t.peak.x, t.grain), highValue: fmtUnit(t.peak.y, t.unit), low: bucketLabel(t.low.x, t.grain), lowValue: fmtUnit(t.low.y, t.unit) });
}

export function timeSection(a) {
  const t = a.series;
  if (!t) return null;
  const name = measureLabel(t.agg, t.measure);
  return section("line", "time-series", tr("{name} per {grain}", { name, grain: grainNoun(t.grain) }), {
    span: 8,
    ...(peakFocus(t) ? { focus: peakFocus(t) } : {}),
    subtitle: timeSubtitle(a, t),
    insight: timeClaims(t),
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
  const frequent = tr("{n} most frequent {dimension} values", { n: e.series.length, dimension: e.dimension });
  return section("line", "events-by-class", tr("Rows per {grain} by {dimension}", { grain: grainNoun(e.grain), dimension: e.dimension }), {
    span: 8,
    subtitle: e.estimated ? joinList([frequent, tr("scaled up from a sample (estimate)")]) : frequent,
    insight: tr("{list}.", { list: joinList(e.series.map((s) => s.name)) }),
    series: e.series,
    xType: "time",
    xLabel: a.dateCol.name,
    yLabel: tr("Rows"),
  });
}

/** The first bar is the finding only when it clearly leads the second one. */
function leadFocus(items) {
  if (items.length < 2) return null;
  const [top, second] = items;
  const value = (i) => (i.value !== undefined ? i.value : i.count);
  return value(top) > 0 && value(top) >= value(second) * 1.15 ? { index: 0, label: String(top.label) } : null;
}

function groupsInsight(g) {
  const top = g.items[0];
  const vars = { label: top.label, value: fmtUnit(top.value, g.unit) };
  if (g.totalValue && g.agg !== "mean") return tr("Largest: {label} ({value}). {label} holds {share}.", { ...vars, share: pct(top.value / g.totalValue) });
  return tr("Largest: {label} ({value}).", vars);
}

export function groupsSection(a) {
  const g = a.groups;
  if (!g) return null;
  const word = measureLabel(g.agg, g.measure);
  const data = g.items.map((i) => ({ label: String(i.label), value: i.value }));
  if (g.other) data.push({ label: tr("Other ({n})", { n: g.other.distinct }), value: g.other.value });
  const lead = leadFocus(g.items);
  const scope = trn(g.groups, "{n} group", "{n} groups", { n: fmtInt(g.groups) });
  return section("bar", "groups", tr("{measure} by {dimension}", { measure: word, dimension: g.dimension }), {
    span: 4,
    ...(lead ? { focus: lead } : {}),
    subtitle: g.estimated ? joinList([scope, tr("scaled up from a sample (estimate)")]) : scope,
    insight: groupsInsight(g),
    orientation: "h",
    ...(g.agg === "mean" ? { additive: false } : {}),
    data,
    valueLabel: word,
  });
}

function pairText(p) {
  const vars = { a: p.a.name, b: p.b.name, r: fmtR(p.r), rho: fmtR(p.rho) };
  return Math.abs(p.r - p.rho) > 0.25 ? tr("{a} and {b} (r = {r}, rank correlation {rho})", vars) : tr("{a} and {b} (r = {r})", vars);
}

function heatmapInsight(c) {
  const best = c.best;
  if (!best) return tr("Not enough overlapping values to correlate any pair.");
  const vars = { n: fmtInt(best.tested), pair: pairText(best) };
  if (c.numeric > c.used) return trn(best.tested, "Strongest of {n} pair tested across all numeric columns: {pair}.", "Strongest of {n} pairs tested across all numeric columns: {pair}.", vars);
  return trn(best.tested, "Strongest of {n} pair tested: {pair}.", "Strongest of {n} pairs tested: {pair}.", vars);
}

export function heatmapSection(a) {
  const c = a.corr;
  if (!c) return null;
  const vars = { used: c.used, total: c.numeric };
  return section("heatmap", "correlation", tr("Correlation matrix"), {
    span: 6,
    subtitle: c.numeric > c.used ? tr("Pearson r across {used} numeric columns (the {used} most informative of {total})", vars) : tr("Pearson r across {used} numeric columns", vars),
    insight: heatmapInsight(c),
    rows: c.matrix.names,
    cols: c.matrix.names,
    values: c.matrix.values,
    scale: "diverging",
    valueLabel: tr("Pearson r"),
  });
}

function slopeText(sc, best) {
  const t = sc.trend;
  const r = tr("r = {r}", { r: fmtR(t ? t.r : sc.r) });
  if (!t || !best || !best.strong) return r;
  const step = readableSlope(t.slope, sc.xSpread);
  if (!step) return r;
  const sign = step.change >= 0 ? "+" : "";
  return tr("{r}: each extra {step} in {x} goes with about {change} in {y}", { r, step: fmt(step.step), x: sc.x, change: `${sign}${fmt(step.change)}`, y: sc.y });
}

const STRENGTH_NOTE = { chance: msg("{text} (not distinguishable from chance)."), weak: msg("{text} (a weak link)."), negligible: msg("{text} (a negligible link).") };

function scatterInsight(sc, best) {
  const text = slopeText(sc, best);
  const note = STRENGTH_NOTE[best.strength];
  return note ? tr(note, { text }) : tr("{text}.", { text });
}

function gridSection(sc, best) {
  const g = sc.grid;
  return section("heatmap", "scatter", tr("{y} vs {x}", { y: sc.y, x: sc.x }), {
    span: 6,
    subtitle: tr("rows per combination, {n} paired rows", { n: fmtInt(g.total) }),
    insight: scatterInsight(sc, best),
    rows: g.ys.map((v) => fmt(v)),
    cols: g.xs.map((v) => fmt(v)),
    values: g.counts.map((row) => row.map((n) => (n > 0 ? n : null))),
    scale: "sequential",
    valueLabel: tr("Rows"),
  });
}

function plainScatter(sc, best) {
  const vars = { n: fmtInt(sc.total), plotted: fmtInt(sc.points.length) };
  return section("scatter", "scatter", tr("{y} vs {x}", { y: sc.y, x: sc.x }), {
    span: 6,
    subtitle: sc.total > sc.points.length ? tr("{n} paired rows, {plotted} plotted", vars) : tr("{n} paired rows", vars),
    insight: scatterInsight(sc, best),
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
function leadingType(groups, total) {
  const lead = groups.reduce((best, g) => (g.value > best.value ? g : best), groups[0]);
  return tr(lead.centre, { share: pct(lead.value / total) });
}

export function typeDonut(a) {
  const groups = typeGroups(a);
  if (groups.length === 0) return null;
  const data = groups.map(({ label, value }) => ({ label, value }));
  return section("donut", "column-types", tr("Column types"), { span: 4, subtitle: trn(a.cols, "what the parser recognised, {n} column", "what the parser recognised, {n} columns", { n: fmtInt(a.cols) }), data, centerLabel: leadingType(groups, a.cols) });
}

export function missingBars(a, { id = "missing-bars", span = 8 } = {}) {
  const gaps = a.columns.filter((c) => c.missing > 0 && c.type !== "empty").sort((x, y) => y.missingShare - x.missingShare).slice(0, 12);
  if (gaps.length === 0) return null;
  return section("bar", id, tr("Where values are missing"), {
    span,
    subtitle: gaps.length === 12 ? tr("12 emptiest columns, % of rows") : tr("columns with gaps, % of rows"),
    ...(gaps[0].missingShare >= 0.05 ? { focus: { index: 0, label: gaps[0].name } } : {}),
    orientation: "h",
    data: gaps.map((c) => ({ label: c.name, value: Math.round(c.missingShare * 1000) / 10 })),
    valueLabel: tr("% of rows empty"),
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

function numericSubtitle(c) {
  const vars = { type: typeName(c.type), n: c.distinct, share: pct(c.missingShare) };
  if (c.discrete) return c.missing ? tr("{type}, {n} distinct, {share} missing", vars) : tr("{type}, {n} distinct", vars);
  return c.missing ? tr("{type}, {share} missing", vars) : vars.type;
}

function outlierSentence(o) {
  if (o.approx) return tr("About {share} of values beyond 1.5 x IQR.", { share: pct(o.share, 1) });
  return trn(o.count, "{n} outlier beyond 1.5 x IQR.", "{n} outliers beyond 1.5 x IQR.", { n: fmtInt(o.count) });
}

function numericInsight(c) {
  const s = c.stats;
  const h = c.hist;
  const parts = [tr("Median {median}, middle half {q1} to {q3}.", { median: fmt(s.median), q1: fmt(s.q1), q3: fmt(s.q3) })];
  if (s.outliers.count) parts.push(outlierSentence(s.outliers));
  if (h.window) parts.push(tr("Shown from the 1st to the 99th percentile ({n} values outside).", { n: fmtInt(h.window.below + h.window.above) }));
  return joinSentences(parts);
}

function numericCard(c, span) {
  const s = c.stats;
  const h = c.hist;
  const lo = h.bins[0].x0;
  const hi = h.bins[h.bins.length - 1].x1;
  const inside = (x) => x !== null && x >= lo && x <= hi;
  const markers = [[tr("median"), s.median], [tr("mean"), s.mean]].filter(([, x]) => inside(x)).map(([label, x]) => ({ x: sig(x, 6), label }));
  const focus = modalFocus(h.bins);
  return section("histogram", `col-${c.index}`, c.name, {
    span,
    ...(focus ? { focus } : {}),
    subtitle: numericSubtitle(c),
    insight: numericInsight(c),
    bins: h.bins,
    ...(c.type === "integer" ? { integer: true } : {}),
    binWidth: h.binWidth,
    markers,
  });
}

function categorySubtitle(c) {
  const vars = { type: typeName(c.type), n: fmtInt(c.distinct), share: pct(c.missingShare) };
  if (c.distinctCapped) return c.missing ? tr("{type}, about {n} distinct, {share} missing", vars) : tr("{type}, about {n} distinct", vars);
  return c.missing ? tr("{type}, {n} distinct, {share} missing", vars) : tr("{type}, {n} distinct", vars);
}

function categoryCard(c, span) {
  const t = c.top;
  const data = t.items.slice(0, 8).map((i) => ({ label: i.label, value: i.count }));
  const hidden = t.distinct - data.length;
  if (hidden > 0) data.push({ label: tr("Other ({n})", { n: hidden }), value: t.total - data.reduce((s, d) => s + d.value, 0) });
  const lead = t.items[0];
  const common = { span, subtitle: categorySubtitle(c), insight: tr("{label} leads with {share} of filled rows.", { label: lead.label, share: pct(lead.share) }) };
  if (c.type === "boolean") return section("donut", `col-${c.index}`, c.name, { ...common, data: t.items.map((i) => ({ label: i.label, value: i.count })), centerLabel: `${pct(lead.share)} ${lead.label}` });
  const second = t.items[1];
  const clear = lead.share >= 0.25 && (!second || lead.count >= second.count * 1.3);
  return section("bar", `col-${c.index}`, c.name, { ...common, ...(clear ? { focus: { index: 0, label: String(lead.label) } } : {}), orientation: "h", data, valueLabel: tr("rows") });
}

function dateCard(a, span) {
  const s = a.countSeries;
  if (!s) return null;
  return section("line", `col-${a.dateCol.index}`, a.dateCol.name, {
    span,
    subtitle: tr("rows per {grain}", { grain: grainNoun(s.grain) }),
    insight: tr("{n} dated rows from {from} to {to}.", { n: fmtInt(a.dateCol.nonNull), from: bucketLabel(a.dateCol.dates.min, "day"), to: bucketLabel(a.dateCol.dates.max, "day") }),
    series: [{ name: tr("Rows"), points: s.points }],
    xType: "time",
    xLabel: a.dateCol.name,
    yLabel: tr("Rows"),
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
