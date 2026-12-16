// Data-driven insights and the headline. Every sentence is computed from measured values, and every claim carries
// its evidence: a link needs a significance test, a peak needs to stand out from noise, a share is compared with
// the row share, an estimate says "about". Nothing is claimed that the numbers do not support.
import { tr, trn, msg } from "../../i18n/core.js";
import { fmt, fmtInt, fmtUnit, pct, dec, joinList, joinSentences, grainNoun, monthName, bucketLabel, spanText, monthsText, rowsText } from "./format.js";
import { aggregationFor } from "./charts.js";
import { fmtR } from "./relations.js";

const isNumeric = (c) => c.type === "integer" || c.type === "decimal";
const cand = (text, tone, score, short = null) => ({ text, tone, score, short });

function qualityInsight(a) {
  const { quality } = a;
  const complete = pct(1 - quality.missingCells / Math.max(1, quality.totalCells), 1);
  if (quality.counted === 0) {
    const text = quality.conflictCells > 0 ? tr("Clean table: {share} of cells are filled, no duplicate rows.", { share: complete }) : tr("Clean table: {share} of cells are filled, no duplicate rows, no mixed types.", { share: complete });
    return cand(text, "good", 5);
  }
  const first = quality.issues.find((i) => i.severity !== "info");
  const tone = quality.score < 0.6 ? "critical" : "warning";
  return cand(trn(quality.counted, "{n} data-quality issue: {text}", "{n} data-quality issues: {text}", { n: fmtInt(quality.counted), text: first.text }), tone, 8 + (1 - quality.score) * 4);
}

// ---------------- relationships ----------------

function relationWords(pair, driver, outcome) {
  const vars = { driver, outcome };
  return pair.rho > 0 ? tr("higher {driver} goes with higher {outcome}", vars) : tr("higher {driver} goes with lower {outcome}", vars);
}

function strengthText(pair) {
  const rho = fmtR(pair.rho);
  const r = fmtR(pair.r);
  if (Math.abs(pair.r - pair.rho) <= 0.25) return tr("r = {r}", { r });
  return Math.abs(pair.rho) > Math.abs(pair.r) ? tr("rank correlation {rho}; Pearson r is only {r} because extreme values distort it", { rho, r }) : tr("rank correlation {rho}; Pearson r = {r} leans on a few extreme values", { rho, r });
}

function oriented(a, pair) {
  const sc = a.corr.scatter;
  if (sc && pair === a.corr.best) return [sc.x, sc.y];
  return [pair.a.name, pair.b.name];
}

/** Two columns that both climb over time correlate through the clock alone: that is not evidence of a relationship. */
function sharesTrend(a, best) {
  const ch = a.series && a.series.change;
  const m = a.measure;
  return !!(ch && Math.abs(ch.r) >= 0.9 && m && (best.a === m || best.b === m));
}

const PLAN_WORDS = /\b(budget(?:ed)?|plan(?:ned)?|target|forecast|goal|quota|estimate[ds]?|expected|projected)\b/i;
const RESULT_WORDS = /\b(actuals?|real|realised|realized|result|achieved|outturn|spent|spend)\b/i;

/** Budget against actual, plan against result: the two are the same quantity by design, so their link is no discovery. */
function planVsActual(pair) {
  const [x, y] = [pair.a.name, pair.b.name];
  return (PLAN_WORDS.test(x) && RESULT_WORDS.test(y)) || (PLAN_WORDS.test(y) && RESULT_WORDS.test(x));
}

function strongLink(a, best, x, y) {
  const text = tr("Linked: {relation} ({evidence}, {n} rows).", { relation: relationWords(best, x, y), evidence: strengthText(best), n: fmtInt(best.n) });
  if (sharesTrend(a, best)) return cand(joinSentences([text, tr("Both move steadily over time, so this overlap alone says little about cause.")]), "info", 3);
  const near = Math.abs(best.rho) >= 0.98 ? [tr("The two are almost perfectly linked; one may be derived from the other.")] : [];
  const strong = Math.abs(best.rho) >= 0.5 && Math.abs(best.r - best.rho) <= 0.25 && !planVsActual(best);
  return cand(joinSentences([text, ...near]), "info", 4 + Math.abs(best.rho) * 4, strong ? tr("{relation} (r = {r})", { relation: relationWords(best, x, y), r: fmtR(best.r) }) : null);
}

/** Significant but small: real in the data, yet it explains only a sliver of the variation. */
function weakLink(best, x, y) {
  const share = pct(best.r * best.r, 1);
  return cand(tr("Weak link: {relation} (r = {r}, {n} rows). The pattern is statistically detectable, but {x} explains only about {share} of the variation in {y}.", { relation: relationWords(best, x, y), r: fmtR(best.r), n: fmtInt(best.n), x, share, y }), "info", 2.8);
}

function linkInsight(a) {
  const best = a.corr && a.corr.best;
  if (!best) return null;
  const [x, y] = oriented(a, best);
  if (best.strength === "strong") return strongLink(a, best, x, y);
  if (best.strength === "weak") return weakLink(best, x, y);
  const vars = { tested: fmtInt(best.tested), a: best.a.name, b: best.b.name, r: fmtR(best.r), n: fmtInt(best.n) };
  if (!best.significant && Math.abs(best.rho) >= 0.3) {
    return cand(trn(best.tested, "No reliable relationship: the strongest of {tested} pair, {a} and {b} (r = {r}), cannot be told from chance with {n} rows.", "No reliable relationship: the strongest of {tested} pairs, {a} and {b} (r = {r}), cannot be told from chance with {n} rows.", vars), "info", 2.4);
  }
  return cand(trn(best.tested, "No strong link between numeric columns: the strongest of {tested} pair, {a} and {b}, has r = {r}.", "No strong link between numeric columns: the strongest of {tested} pairs, {a} and {b}, has r = {r}.", { tested: vars.tested, a: vars.a, b: vars.b, r: vars.r }), "info", 2);
}

function secondLinkInsight(a) {
  const p = a.corr && a.corr.second;
  if (!p || !p.significant || Math.abs(p.rho) < 0.5) return null;
  const [x, y] = p.a.name === a.measure?.name ? [p.b.name, p.a.name] : [p.a.name, p.b.name];
  return cand(tr("Also: {relation} ({evidence}).", { relation: relationWords(p, x, y), evidence: strengthText(p) }), "info", 3.6);
}

function derivedFormula(d) {
  const [f1, f2, f3] = d.factors;
  if (!f3) return `${f1} ${d.op} ${f2}`;
  const frac = d.scale === 100 ? `${f3} / 100` : f3;
  return d.op === "x" ? `${f1} x ${f2} x ${frac}` : `${f1} x ${f2} ${d.op} ${frac})`;
}

function derivedInsight(a) {
  const d = a.corr && a.corr.derived && a.corr.derived[0];
  if (!d) return null;
  const vars = { result: d.result, formula: derivedFormula(d), share: pct(d.share) };
  const text = d.share >= 0.995 ? tr("{result} is {formula} to within 1%: that link is arithmetic, not a finding.", { result: vars.result, formula: vars.formula }) : tr("{result} is {formula} to within 1% in {share} of rows: that link is arithmetic, not a finding.", vars);
  return cand(text, "info", 2.6);
}

// ---------------- groups ----------------

function noDifference(g) {
  return cand(tr("No meaningful difference: average {measure} is about the same in every {dimension} group ({dimension} explains {share} of the variation).", { measure: g.measure, dimension: g.dimension, share: pct(g.eta2, 1) }), "info", 2.4);
}

function spreadText(vars, ratio, explains) {
  if (ratio && explains) return tr("Spread: {top} has the highest average {name} ({topValue}), {low} the lowest ({lowValue}), {ratio} higher; {dimension} explains {share} of the variation in {name}.", vars);
  if (ratio) return tr("Spread: {top} has the highest average {name} ({topValue}), {low} the lowest ({lowValue}), {ratio} higher.", vars);
  if (explains) return tr("Spread: {top} has the highest average {name} ({topValue}), {low} the lowest ({lowValue}); {dimension} explains {share} of the variation in {name}.", vars);
  return tr("Spread: {top} has the highest average {name} ({topValue}), {low} the lowest ({lowValue}).", vars);
}

function spreadShort(vars, ratio, explains) {
  return explains && ratio !== null ? tr("average {name} is {ratio} higher in {top} than in {low}", vars) : null;
}

function meanSpread(a, g) {
  if (g.eta2 !== null && g.eta2 < 0.02) return noDifference(g);
  const top = g.items[0];
  const low = g.items[g.items.length - 1];
  if (!(top.value - low.value > Math.abs(top.value) * 0.05)) return null;
  const ratio = low.value > 0 && top.value > 0 ? pct(top.value / low.value - 1) : null;
  const explains = g.eta2 !== null && g.eta2 >= 0.1;
  const vars = { top: top.label, name: g.measure, topValue: fmtUnit(top.value, g.unit), low: low.label, lowValue: fmtUnit(low.value, g.unit), ratio, dimension: g.dimension, share: explains ? pct(g.eta2) : null };
  const short = spreadShort(vars, ratio, explains);
  return cand(spreadText(vars, ratio, explains), "info", short !== null ? 5.2 : 4.5, short);
}

function shareText(g, top) {
  const share = top.value / g.totalValue;
  const rowShare = g.totalCount > 0 ? top.count / g.totalCount : null;
  const what = g.measure;
  if (rowShare === null || !g.measure) return { share, rowShare, what, skewed: true };
  return { share, rowShare, what, skewed: Math.abs(share / rowShare - 1) > 0.15 };
}

/** Group label of the row holding the maximum of the measure (needs every row in memory). */
function labelOfMax(a) {
  const m = a.measure;
  const idx = m.values.indexOf(m.stats.max);
  return idx >= 0 ? a.dimension.labels[idx] : null;
}

/** When one row carries a big part of the total, what would the group split look like without it? Needs every row in memory. */
function canSplitWithoutExtreme(a, g) {
  const m = a.measure;
  return !!(m && a.dimension && g.measure === m.name && g.agg === "sum" && a.collected.sampleExact);
}

function withoutExtremeRow(a, g) {
  if (!canSplitWithoutExtreme(a, g)) return null;
  const m = a.measure;
  const e = extremeRow(m, a.collected.accs[m.index]);
  const label = e && e.share >= 0.1 ? labelOfMax(a) : null;
  if (label === null || label === undefined) return null;
  const items = g.items.map((i) => ({ label: i.label, value: i.label === label ? i.value - m.stats.max : i.value }));
  const total = g.totalValue - m.stats.max;
  const top = items.reduce((b, i) => (i.value > b.value ? i : b), items[0]);
  return { label, value: m.stats.max, topLabel: top.label, topShare: total > 0 ? top.value / total : 0 };
}

function evenSpread(g, top, second) {
  const gap = 1 - second.value / top.value;
  const vars = { dimension: g.dimension, top: top.label, second: second.label };
  const below = gap > 0 && gap * 100 < 1;
  const text = below ? tr("Even spread: the two largest {dimension} groups, {top} and {second}, are within less than {gap} of each other.", { ...vars, gap: pct(0.01) }) : tr("Even spread: the two largest {dimension} groups, {top} and {second}, are within {gap} of each other.", { ...vars, gap: pct(gap) });
  return cand(text, "info", 2.5);
}

function skewedConcentration(a, g, top, t) {
  const without = withoutExtremeRow(a, g);
  const vars = { label: top.label, share: pct(t.share), what: t.what, dimension: g.dimension, rowShare: pct(t.rowShare) };
  if (without) {
    return cand(tr("Concentration looks like {label} ({share} of {what} by {dimension}, {rowShare} of rows), but one single row of {value} sits in {where}; without it {topLabel} holds {topShare}.", { ...vars, value: fmt(without.value), where: without.label, topLabel: without.topLabel, topShare: pct(without.topShare) }), "info", 4, null);
  }
  const score = 4.5 + t.share * 3;
  if (g.estimated) return cand(tr("Concentration: {label} accounts for about {share} of {what} by {dimension} but only {rowShare} of rows.", vars), "info", score, tr("{label} drives about {share} of {what}", { label: top.label, share: vars.share, what: t.what }));
  return cand(tr("Concentration: {label} accounts for {share} of {what} by {dimension} but only {rowShare} of rows.", vars), "info", score, tr("{label} drives {share} of {what}", { label: top.label, share: vars.share, what: t.what }));
}

function noDominance(g, top, t) {
  const vars = { dimension: g.dimension, label: top.label, share: pct(t.share), what: t.what };
  if (!g.measure) return g.estimated ? tr("No {dimension} group dominates: the largest, {label}, holds only about {share} of rows.", vars) : tr("No {dimension} group dominates: the largest, {label}, holds only {share} of rows.", vars);
  return g.estimated ? tr("No {dimension} group dominates: the largest, {label}, holds only about {share} of {what}.", vars) : tr("No {dimension} group dominates: the largest, {label}, holds only {share} of {what}.", vars);
}

function proportional(g, top, t) {
  const vars = { label: top.label, share: pct(t.share), what: t.what, rowShare: pct(t.rowShare) };
  return g.estimated ? tr("{label} holds about {share} of {what} and {rowShare} of rows: {what} is spread in line with the number of rows.", vars) : tr("{label} holds {share} of {what} and {rowShare} of rows: {what} is spread in line with the number of rows.", vars);
}

function plainConcentration(g, top, t) {
  if (t.share < 0.2) return cand(noDominance(g, top, t), "info", 2.5);
  if (!g.measure) return cand(tr("Most common {dimension}: {label}, covering {share} of rows.", { dimension: g.dimension, label: top.label, share: pct(t.share) }), "info", 4 + t.share * 4, tr("{label} is the most common {dimension}", { label: top.label, dimension: g.dimension }));
  if (!t.skewed) return cand(proportional(g, top, t), "info", 2.8);
  return null;
}

function concentrationInsight(a) {
  const g = a.groups;
  if (!g || !(g.totalValue > 0) || g.items.length < 2) return null;
  if (g.agg === "mean") return meanSpread(a, g);
  const [top, second] = g.items;
  if (!(top.value > 0)) return null;
  if (top.value < second.value * 1.15) return evenSpread(g, top, second);
  const t = shareText(g, top);
  return plainConcentration(g, top, t) || skewedConcentration(a, g, top, t);
}

// ---------------- time ----------------

function nameOfSeries(t) {
  return t.measure || tr("row count");
}

function seasonSentence(s, vars) {
  if (s.every) return s.lift >= 1.15 ? tr("Seasonality: {name} peaks every {month} (all {years} full years), running about {lift}x an average month.", vars) : tr("Seasonality: {name} peaks every {month} (all {years} full years).", vars);
  return s.lift >= 1.15 ? tr("Seasonality: {name} usually peaks in {month} ({hits} of {years} full years), running about {lift}x an average month.", vars) : tr("Seasonality: {name} usually peaks in {month} ({hits} of {years} full years).", vars);
}

function seasonShort(t, vars) {
  if (t.season.lift < 1.3) return t.season.every ? tr("{name} peaks every {month}", vars) : tr("{name} usually peaks in {month}", vars);
  return t.measure ? tr("{month} {name} runs about {lift}x an average month", vars) : tr("{month} activity runs about {lift}x an average month", vars);
}

function seasonText(a) {
  const t = a.series;
  const s = t.season;
  const vars = { name: nameOfSeries(t), month: monthName(s.month), years: s.years, hits: s.hits, lift: dec(s.lift) };
  return cand(seasonSentence(s, vars), "fun", 8, seasonShort(t, vars));
}

const TREND_UP = {
  hour: msg("Trend: {name} runs up {change} from the first to the last hour (fitted trend, r = {r})."),
  day: msg("Trend: {name} runs up {change} from the first to the last day (fitted trend, r = {r})."),
  week: msg("Trend: {name} runs up {change} from the first to the last week (fitted trend, r = {r})."),
  month: msg("Trend: {name} runs up {change} from the first to the last month (fitted trend, r = {r})."),
  quarter: msg("Trend: {name} runs up {change} from the first to the last quarter (fitted trend, r = {r})."),
  year: msg("Trend: {name} runs up {change} from the first to the last year (fitted trend, r = {r})."),
};

const TREND_DOWN = {
  hour: msg("Trend: {name} runs down {change} from the first to the last hour (fitted trend, r = {r})."),
  day: msg("Trend: {name} runs down {change} from the first to the last day (fitted trend, r = {r})."),
  week: msg("Trend: {name} runs down {change} from the first to the last week (fitted trend, r = {r})."),
  month: msg("Trend: {name} runs down {change} from the first to the last month (fitted trend, r = {r})."),
  quarter: msg("Trend: {name} runs down {change} from the first to the last quarter (fitted trend, r = {r})."),
  year: msg("Trend: {name} runs down {change} from the first to the last year (fitted trend, r = {r})."),
};

function trendText(a) {
  const t = a.series;
  const ch = t.change;
  if (!ch || ch.pct === null || Math.abs(ch.r) < 0.5 || Math.abs(ch.pct) < 0.05) return null;
  const up = ch.pct > 0;
  const vars = { name: nameOfSeries(t), change: pct(Math.abs(ch.pct)), r: dec(ch.r.toFixed(2)) };
  const short = up ? tr("{name} is up {change} over the period", vars) : tr("{name} is down {change} over the period", vars);
  return cand(tr((up ? TREND_UP : TREND_DOWN)[t.grain], vars), up ? "good" : "warning", 5 + Math.abs(ch.r) * 2, short);
}

function peakInsight(t) {
  if (t.origin === "scaled") return null;
  const vars = { name: nameOfSeries(t), label: bucketLabel(t.peak.x, t.grain), value: fmtUnit(t.peak.y, t.unit) };
  if (t.peak.stands) return cand(tr("Peak: {name} is highest in {label} at {value}, far above the usual level.", vars), "info", 4, tr("{name} peaks in {label}", { name: vars.name, label: vars.label }));
  const u = t.peak.uneven;
  if (u) return cand(tr("High: {name} is highest in {label} ({value}), but that {grain} holds {rows} rows against a typical {typical}; per row it averages {perRow}, so the extra rows lift the sum more than a higher level does.", { ...vars, grain: grainNoun(t.grain), rows: u.rows, typical: dec(u.typical), perRow: fmtUnit(u.perRow, t.unit) }), "info", 2.5);
  if (!t.peak.oneRow) return null;
  return cand(tr("High: {name} is highest in {label} ({value}), but one single row makes up most of it.", vars), "info", 2.5);
}

// Only week and coarser grains can have holes (see findHoles in series.js).
const HOLES = {
  week: msg("Gap: no rows for {n} weeks (first {label}) inside the series; the line connects across them and totals skip them."),
  month: msg("Gap: no rows for {n} months (first {label}) inside the series; the line connects across them and totals skip them."),
  quarter: msg("Gap: no rows for {n} quarters (first {label}) inside the series; the line connects across them and totals skip them."),
  year: msg("Gap: no rows for {n} years (first {label}) inside the series; the line connects across them and totals skip them."),
};

function holeInsight(t) {
  const h = t.holes || [];
  if (h.length === 0) return null;
  const label = bucketLabel(h[0], t.grain);
  const text = h.length === 1 ? tr("Gap: no rows in {label} inside the series; the line connects across it and totals skip it.", { label }) : tr(HOLES[t.grain], { n: h.length, label });
  return cand(text, "warning", 5.5);
}

const GAPS = {
  hour: msg("Gap: no rows for {n} hours between {from} and {to}; the trend and totals skip that stretch."),
  day: msg("Gap: no rows for {n} days between {from} and {to}; the trend and totals skip that stretch."),
  week: msg("Gap: no rows for {n} weeks between {from} and {to}; the trend and totals skip that stretch."),
  month: msg("Gap: no rows for {n} months between {from} and {to}; the trend and totals skip that stretch."),
  quarter: msg("Gap: no rows for {n} quarters between {from} and {to}; the trend and totals skip that stretch."),
  year: msg("Gap: no rows for {n} years between {from} and {to}; the trend and totals skip that stretch."),
};

function gapInsight(t) {
  const g = t.gaps && t.gaps[0];
  if (!g) return holeInsight(t);
  return cand(tr(GAPS[t.grain], { n: g.missing, from: bucketLabel(g.from, t.grain), to: bucketLabel(g.to, t.grain) }), "warning", 6.2);
}

function unevenText(u, grain) {
  const shown = u.items.slice(0, 3).map((i) => bucketLabel(i.x, grain));
  const vars = { list: joinList(shown), more: u.items.length - shown.length, grain: grainNoun(grain), typical: dec(u.typical) };
  if (u.items.length === 1) return tr("Uneven rows: {list} holds more rows than a typical {grain} ({typical}), so that high sum comes from the extra rows, not from a higher level.", vars);
  if (vars.more > 0) return tr("Uneven rows: {list} and {more} more hold more rows than a typical {grain} ({typical}), so those high sums come from the extra rows, not from a higher level.", vars);
  return tr("Uneven rows: {list} hold more rows than a typical {grain} ({typical}), so those high sums come from the extra rows, not from a higher level.", vars);
}

/** The other buckets that caught extra rows (a 30-day cadence doubles a month every year or so): same caveat as the peak. */
function unevenInsight(t) {
  const u = t.unevenOthers;
  if (!u || t.origin === "scaled") return null;
  return cand(unevenText(u, t.grain), "info", 2.4);
}

function timeInsights(a) {
  const t = a.series;
  if (!t) return [];
  const out = [t.season ? seasonText(a) : peakInsight(t), trendText(a), gapInsight(t), unevenInsight(t)];
  return out.filter(Boolean);
}

function coverageInsight(a) {
  const d = a.dateCol;
  if (!d || !d.dates) return null;
  const dt = d.dates;
  if (dt.monthly) {
    return cand(tr("Coverage: {name} spans {span}, from {from} to {to}.", { name: d.name, span: monthsText(dt.min, dt.max), from: bucketLabel(dt.min, "month"), to: bucketLabel(dt.max, "month") }), "info", 3);
  }
  const fmtDay = (ms) => (dt.dateOnly ? bucketLabel(ms, "day") : new Date(ms).toISOString().slice(0, dt.max - dt.min < 172800000 ? 16 : 10).replace("T", " "));
  return cand(tr("Coverage: {name} spans {span}, from {from} to {to}.", { name: d.name, span: spanText(dt.min, dt.max, { dateOnly: dt.dateOnly }), from: fmtDay(dt.min), to: fmtDay(dt.max) }), "info", 3);
}

// ---------------- distributions ----------------

function maxBy(list, score) {
  let best = null;
  let bestScore = -Infinity;
  for (const item of list) {
    const sc = score(item);
    if (sc > bestScore) {
      best = item;
      bestScore = sc;
    }
  }
  return best;
}

const withStats = (a) => a.columns.filter((c) => isNumeric(c) && c.stats);
const outShare = (c) => c.stats.outliers.share;

function outlierText(c, ratio) {
  const o = c.stats.outliers;
  const vars = { name: c.name, share: pct(o.share, 1), n: fmtInt(o.count), ratio: ratio ? fmt(ratio) : null };
  if (o.approx) return ratio ? tr("Outliers: {name} has about {share} of values outside 1.5 x IQR; the largest is {ratio}x the median.", vars) : tr("Outliers: {name} has about {share} of values outside 1.5 x IQR.", vars);
  if (ratio) return trn(o.count, "Outliers: {name} has {n} outlier ({share}) outside 1.5 x IQR; the largest is {ratio}x the median.", "Outliers: {name} has {n} outliers ({share}) outside 1.5 x IQR; the largest is {ratio}x the median.", vars);
  return trn(o.count, "Outliers: {name} has {n} outlier ({share}) outside 1.5 x IQR.", "Outliers: {name} has {n} outliers ({share}) outside 1.5 x IQR.", vars);
}

function outlierInsight(a) {
  const c = maxBy(withStats(a), outShare);
  if (!c || outShare(c) < 0.01) return null;
  const s = c.stats;
  const ratio = s.median ? s.max / s.median : null;
  const tail = ratio && ratio > 3 && s.outliers.high > 0 ? ratio : null;
  return cand(outlierText(c, tail), "warning", 3.5 + outShare(c) * 5);
}

function farFromMiddle(s, nonNull) {
  const ratio = s.median > 0 ? s.max / s.median : 0;
  const reach = s.iqr > 0 ? (s.max - s.median) / s.iqr : 0;
  return ratio >= 20 && reach >= 20 && nonNull >= 50 && s.outliers.share < 0.02;
}

/** One row that carries a large part of a total, or is far beyond the middle: it bends means, totals and correlations. */
function extremeRow(c, acc) {
  const s = c.stats;
  const share = acc && acc.sum > 0 ? s.max / acc.sum : 0;
  const additive = aggregationFor(c) === "sum";
  const dominates = additive && share >= 0.05 && c.nonNull >= 50;
  return dominates || farFromMiddle(s, c.nonNull) ? { share, ratio: s.median > 0 ? s.max / s.median : 0, additive } : null;
}

function extremeInsight(a) {
  const found = withStats(a).map((c) => ({ c, e: extremeRow(c, a.collected.accs[c.index]) })).filter((x) => x.e);
  if (found.length === 0) return null;
  const { c, e } = maxBy(found, (x) => x.e.share + x.e.ratio / 1e6);
  const vars = { name: c.name, max: fmtUnit(c.stats.max, c.unit), ratio: fmt(e.ratio), share: pct(e.share) };
  const text = e.additive && e.share >= 0.05 ? tr("Extreme value: the largest {name} ({max}) is {ratio}x the median and {share} of the total; one row can bend totals, averages and correlations.", vars) : tr("Extreme value: the largest {name} ({max}) is {ratio}x the median; one row can bend totals, averages and correlations.", vars);
  const big = e.additive && e.share >= 0.2;
  return cand(text, "warning", big ? 8.6 : 7.5, big ? tr("one row is {share} of total {name}", vars) : null);
}

function skewInsight(a) {
  const c = maxBy(withStats(a).filter((x) => x.stats.count >= 30 && x.stats.skew !== null && !extremeRow(x, a.collected.accs[x.index])), (x) => Math.abs(x.stats.skew));
  if (!c || Math.abs(c.stats.skew) < 1.5) return null;
  const vars = { name: c.name, mean: fmt(c.stats.mean), median: fmt(c.stats.median) };
  return cand(c.stats.skew > 0 ? tr("Skew: {name} is strongly right-skewed: mean {mean} vs median {median}.", vars) : tr("Skew: {name} is strongly left-skewed: mean {mean} vs median {median}.", vars), "info", 3);
}

function missingInsight(a) {
  const worst = [...a.columns].filter((c) => c.type !== "empty").sort((x, y) => y.missingShare - x.missingShare)[0];
  const first = a.quality.issues.find((i) => i.severity !== "info");
  if (!worst || worst.missingShare < 0.02 || (first && first.column === worst.name)) return null;
  return cand(tr("Gaps: {name} is the emptiest column, {share} of its values are missing.", { name: worst.name, share: pct(worst.missingShare) }), "warning", 4);
}

function repeatText(id, dup) {
  const vars = { name: id.name, n: fmtInt(id.repeats), share: pct(id.uniqueShare, 1) };
  if (id.repeats === dup) return trn(id.repeats, "{name} looks like an identifier but {n} value repeats (the {n} exact duplicate row); it is {share} distinct, not a clean row key.", "{name} looks like an identifier but {n} values repeat (the {n} exact duplicate rows); it is {share} distinct, not a clean row key.", vars);
  return trn(id.repeats, "{name} looks like an identifier but {n} value repeats; it is {share} distinct, not a clean row key.", "{name} looks like an identifier but {n} values repeat; it is {share} distinct, not a clean row key.", vars);
}

function keyInsight(a) {
  const id = a.columns.find((c) => c.type === "id" && c.nonNull > 1);
  if (!id) return null;
  if (id.distinctCapped) {
    return cand(tr("Key column: {name} has about {share} distinct values (an estimate for {n} rows), so it looks like a row key rather than something to chart.", { name: id.name, share: pct(id.uniqueShare), n: fmtInt(id.nonNull) }), "info", 2.2);
  }
  if (id.repeats === 0) return cand(tr("Key column: every {name} value is distinct, so it works as a row key rather than something to chart.", { name: id.name }), "info", 2.2);
  return cand(repeatText(id, a.collected.dupes), "warning", 5.5);
}

function smallInsight(a) {
  return a.rows > 0 && a.rows < 30 ? cand(trn(a.rows, "Only {n} row: statistics here are indicative, not conclusive.", "Only {n} rows: statistics here are indicative, not conclusive.", { n: fmtInt(a.rows) }), "warning", 7) : null;
}

function wideInsight(a) {
  return a.cols > 60 ? cand(tr("Wide table with {n} columns: charts focus on the most informative ones, every column is in the Columns tab.", { n: fmtInt(a.cols) }), "info", 3) : null;
}

const MIX_PARTS = [
  [["integer", "decimal"], msg("{n} numeric")],
  [["categorical", "boolean"], msg("{n} categorical")],
  [["date"], msg("{n} date")],
  [["text", "id"], msg("{n} text or id")],
  [["constant", "empty"], msg("{n} constant or empty")],
];

function mixInsight(a) {
  const count = (t) => a.columns.filter((c) => t.includes(c.type)).length;
  const parts = MIX_PARTS.map(([types, label]) => [count(types), label]).filter(([n]) => n > 0).map(([n, label]) => tr(label, { n }));
  return cand(trn(a.cols, "{n} column: {list}.", "{n} columns: {list}.", { n: fmtInt(a.cols), list: joinList(parts) || tr("nothing recognisable") }), "info", 1);
}

export function buildInsights(a) {
  const all = [
    qualityInsight(a), linkInsight(a), secondLinkInsight(a), derivedInsight(a), concentrationInsight(a), ...timeInsights(a), coverageInsight(a),
    extremeInsight(a), outlierInsight(a), skewInsight(a), missingInsight(a), keyInsight(a), smallInsight(a), wideInsight(a), mixInsight(a),
  ].filter(Boolean);
  all.sort((x, y) => y.score - x.score);
  const insights = all.slice(0, 8).map((c) => ({ text: c.text, tone: c.tone }));
  const short = all.find((c) => c.short);
  return { insights, short: short ? short.short : null };
}

export function buildHeadline(a, short) {
  if (a.rows === 0) return a.cols > 0 ? trn(a.cols, "{n} column of headers and not a single data row.", "{n} columns of headers and not a single data row.", { n: fmtInt(a.cols) }) : tr("This file holds no table data at all.");
  const issues = a.quality.counted === 0 ? tr("no data-quality issues") : trn(a.quality.counted, "{n} data-quality issue", "{n} data-quality issues", { n: fmtInt(a.quality.counted) });
  const rows = rowsText(a.fileName, a.rows);
  return short ? tr("{rows}, {issues}, {finding}.", { rows, issues, finding: short }) : tr("{rows}, {issues}.", { rows, issues });
}
