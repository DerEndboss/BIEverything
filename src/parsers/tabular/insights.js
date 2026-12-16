// Data-driven insights and the headline. Every sentence is computed from measured values, and every claim carries
// its evidence: a link needs a significance test, a peak needs to stand out from noise, a share is compared with
// the row share, an estimate says "about". Nothing is claimed that the numbers do not support.
import { fmt, fmtInt, fmtUnit, pct, plural, monthName, bucketLabel, spanText, monthsSpanned, rowNoun } from "./format.js";
import { aggregationFor } from "./charts.js";
import { fmtR } from "./relations.js";

const isNumeric = (c) => c.type === "integer" || c.type === "decimal";
const cand = (text, tone, score, short = null) => ({ text, tone, score, short });

function qualityInsight(a) {
  const { quality } = a;
  const complete = pct(1 - quality.missingCells / Math.max(1, quality.totalCells), 1);
  if (quality.counted === 0) {
    const mixed = quality.conflictCells > 0 ? "" : ", no mixed types";
    return cand(`Clean table: ${complete} of cells are filled, no duplicate rows${mixed}.`, "good", 5);
  }
  const first = quality.issues.find((i) => i.severity !== "info");
  const tone = quality.score < 0.6 ? "critical" : "warning";
  return cand(`${plural(quality.counted, "data-quality issue")}: ${first.text}`, tone, 8 + (1 - quality.score) * 4);
}

// ---------------- relationships ----------------

function relationWords(pair, driver, outcome) {
  const dir = pair.rho > 0 ? "higher" : "lower";
  return `higher ${driver} goes with ${dir} ${outcome}`;
}

function strengthText(pair) {
  const rho = fmtR(pair.rho);
  const r = fmtR(pair.r);
  if (Math.abs(pair.r - pair.rho) <= 0.25) return `r = ${r}`;
  return Math.abs(pair.rho) > Math.abs(pair.r) ? `rank correlation ${rho}; Pearson r is only ${r} because extreme values distort it` : `rank correlation ${rho}; Pearson r = ${r} leans on a few extreme values`;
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
  const text = `Linked: ${relationWords(best, x, y)} (${strengthText(best)}, ${fmtInt(best.n)} rows).`;
  if (sharesTrend(a, best)) return cand(`${text} Both move steadily over time, so this overlap alone says little about cause.`, "info", 3);
  const near = Math.abs(best.rho) >= 0.98 ? " The two are almost perfectly linked; one may be derived from the other." : "";
  const strong = Math.abs(best.rho) >= 0.5 && Math.abs(best.r - best.rho) <= 0.25 && !planVsActual(best);
  return cand(text + near, "info", 4 + Math.abs(best.rho) * 4, strong ? `${relationWords(best, x, y)} (r = ${fmtR(best.r)})` : null);
}

/** Significant but small: real in the data, yet it explains only a sliver of the variation. */
function weakLink(best, x, y) {
  const share = pct(best.r * best.r, 1);
  return cand(`Weak link: ${relationWords(best, x, y)} (r = ${fmtR(best.r)}, ${fmtInt(best.n)} rows). The pattern is statistically detectable, but ${x} explains only about ${share} of the variation in ${y}.`, "info", 2.8);
}

function linkInsight(a) {
  const best = a.corr && a.corr.best;
  if (!best) return null;
  const [x, y] = oriented(a, best);
  const tested = plural(best.tested, "pair");
  if (best.strength === "strong") return strongLink(a, best, x, y);
  if (best.strength === "weak") return weakLink(best, x, y);
  const r = fmtR(best.r);
  if (!best.significant && Math.abs(best.rho) >= 0.3) {
    return cand(`No reliable relationship: the strongest of ${tested}, ${best.a.name} and ${best.b.name} (r = ${r}), cannot be told from chance with ${fmtInt(best.n)} rows.`, "info", 2.4);
  }
  return cand(`No strong link between numeric columns: the strongest of ${tested}, ${best.a.name} and ${best.b.name}, has r = ${r}.`, "info", 2);
}

function secondLinkInsight(a) {
  const p = a.corr && a.corr.second;
  if (!p || !p.significant || Math.abs(p.rho) < 0.5) return null;
  const [x, y] = p.a.name === a.measure?.name ? [p.b.name, p.a.name] : [p.a.name, p.b.name];
  return cand(`Also: ${relationWords(p, x, y)} (${strengthText(p)}).`, "info", 3.6);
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
  const exact = d.share >= 0.995;
  const how = exact ? "to within 1%" : `to within 1% in ${pct(d.share)} of rows`;
  return cand(`${d.result} is ${derivedFormula(d)} ${how}: that link is arithmetic, not a finding.`, "info", 2.6);
}

// ---------------- groups ----------------

function noDifference(g) {
  return cand(`No meaningful difference: average ${g.measure} is about the same in every ${g.dimension} group (${g.dimension} explains ${pct(g.eta2, 1)} of the variation).`, "info", 2.4);
}

function spreadParts(g, top, low) {
  const ratio = low.value > 0 && top.value > 0 ? pct(top.value / low.value - 1) : null;
  const explains = g.eta2 !== null && g.eta2 >= 0.1;
  return {
    rel: ratio ? `, ${ratio} higher` : "",
    why: explains ? `; ${g.dimension} explains ${pct(g.eta2)} of the variation in ${g.measure}` : "",
    short: explains && ratio !== null ? `average ${g.measure} is ${ratio} higher in ${top.label} than in ${low.label}` : null,
  };
}

function meanSpread(a, g) {
  if (g.eta2 !== null && g.eta2 < 0.02) return noDifference(g);
  const top = g.items[0];
  const low = g.items[g.items.length - 1];
  if (!(top.value - low.value > Math.abs(top.value) * 0.05)) return null;
  const name = g.measure;
  const { rel, why, short } = spreadParts(g, top, low);
  const strong = short !== null;
  return cand(`Spread: ${top.label} has the highest average ${name} (${fmtUnit(top.value, g.unit)}), ${low.label} the lowest (${fmtUnit(low.value, g.unit)})${rel}${why}.`, "info", strong ? 5.2 : 4.5, short);
}

function shareText(g, top) {
  const share = top.value / g.totalValue;
  const rowShare = g.totalCount > 0 ? top.count / g.totalCount : null;
  const what = g.measure || "rows";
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
  const gap = pct(1 - second.value / top.value);
  return cand(`Even spread: the two largest ${g.dimension} groups, ${top.label} and ${second.label}, are within ${gap.startsWith("<") ? `less than ${gap.slice(1)}` : gap} of each other.`, "info", 2.5);
}

function skewedConcentration(a, g, top, t) {
  const approx = g.estimated ? "about " : "";
  const without = withoutExtremeRow(a, g);
  if (without) {
    return cand(`Concentration looks like ${top.label} (${pct(t.share)} of ${t.what} by ${g.dimension}, ${pct(t.rowShare)} of rows), but one single row of ${fmt(without.value)} sits in ${without.label}; without it ${without.topLabel} holds ${pct(without.topShare)}.`, "info", 4, null);
  }
  return cand(`Concentration: ${top.label} accounts for ${approx}${pct(t.share)} of ${t.what} by ${g.dimension} but only ${pct(t.rowShare)} of rows.`, "info", 4.5 + t.share * 3, `${top.label} drives ${approx}${pct(t.share)} of ${t.what}`);
}

function plainConcentration(g, top, t) {
  const approx = g.estimated ? "about " : "";
  if (t.share < 0.2) return cand(`No ${g.dimension} group dominates: the largest, ${top.label}, holds only ${approx}${pct(t.share)} of ${t.what}.`, "info", 2.5);
  if (!g.measure) return cand(`Most common ${g.dimension}: ${top.label}, covering ${pct(t.share)} of rows.`, "info", 4 + t.share * 4, `${top.label} is the most common ${g.dimension}`);
  if (!t.skewed) return cand(`${top.label} holds ${approx}${pct(t.share)} of ${t.what} and ${pct(t.rowShare)} of rows: ${t.what} is spread in line with the number of rows.`, "info", 2.8);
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
  return t.measure || "row count";
}

function seasonText(a) {
  const t = a.series;
  const s = t.season;
  const m = monthName(s.month);
  const name = nameOfSeries(t);
  const how = s.every ? `peaks every ${m} (all ${s.years} full years)` : `usually peaks in ${m} (${s.hits} of ${s.years} full years)`;
  const lift = s.lift >= 1.15 ? `, running about ${s.lift}x an average month` : "";
  const short = s.lift >= 1.3 ? `${m} ${t.measure || "activity"} runs about ${s.lift}x an average month` : `${name} ${s.every ? "peaks every" : "usually peaks in"} ${m}`;
  return cand(`Seasonality: ${name} ${how}${lift}.`, "fun", 8, short);
}

function trendText(a) {
  const t = a.series;
  const ch = t.change;
  if (!ch || ch.pct === null || Math.abs(ch.r) < 0.5 || Math.abs(ch.pct) < 0.05) return null;
  const dir = ch.pct > 0 ? "up" : "down";
  const name = nameOfSeries(t);
  return cand(`Trend: ${name} runs ${dir} ${pct(Math.abs(ch.pct))} from the first to the last ${t.grain} (fitted trend, r = ${ch.r.toFixed(2)}).`, ch.pct > 0 ? "good" : "warning", 5 + Math.abs(ch.r) * 2, `${name} is ${dir} ${pct(Math.abs(ch.pct))} over the period`);
}

function peakInsight(t) {
  if (t.origin === "scaled") return null;
  const label = bucketLabel(t.peak.x, t.grain);
  const name = nameOfSeries(t);
  const value = fmtUnit(t.peak.y, t.unit);
  if (t.peak.stands) return cand(`Peak: ${name} is highest in ${label} at ${value}, far above the usual level.`, "info", 4, `${name} peaks in ${label}`);
  const u = t.peak.uneven;
  if (u) return cand(`High: ${name} is highest in ${label} (${value}), but that ${t.grain} holds ${u.rows} rows against a typical ${u.typical}; per row it averages ${fmtUnit(u.perRow, t.unit)}, so the extra rows lift the sum more than a higher level does.`, "info", 2.5);
  if (!t.peak.oneRow) return null;
  return cand(`High: ${name} is highest in ${label} (${value}), but one single row makes up most of it.`, "info", 2.5);
}

function holeInsight(t) {
  const h = t.holes || [];
  if (h.length === 0) return null;
  const unit = h.length === 1 ? t.grain : `${t.grain}s`;
  const which = h.length === 1 ? `in ${bucketLabel(h[0], t.grain)}` : `for ${h.length} ${unit} (first ${bucketLabel(h[0], t.grain)})`;
  return cand(`Gap: no rows ${which} inside the series; the line connects across ${h.length === 1 ? "it" : "them"} and totals skip ${h.length === 1 ? "it" : "them"}.`, "warning", 5.5);
}

function gapInsight(t) {
  const g = t.gaps && t.gaps[0];
  if (!g) return holeInsight(t);
  const unit = t.grain === "day" ? "days" : `${t.grain}s`;
  return cand(`Gap: no rows for ${g.missing} ${unit} between ${bucketLabel(g.from, t.grain)} and ${bucketLabel(g.to, t.grain)}; the trend and totals skip that stretch.`, "warning", 6.2);
}

/** The other buckets that caught extra rows (a 30-day cadence doubles a month every year or so): same caveat as the peak. */
function unevenInsight(t) {
  const u = t.unevenOthers;
  if (!u || t.origin === "scaled") return null;
  const shown = u.items.slice(0, 3).map((i) => bucketLabel(i.x, t.grain));
  const more = u.items.length > shown.length ? ` and ${u.items.length - shown.length} more` : "";
  const verb = u.items.length === 1 ? "holds" : "hold";
  const many = u.items.length === 1 ? "that" : "those";
  return cand(`Uneven rows: ${shown.join(", ")}${more} ${verb} more rows than a typical ${t.grain} (${u.typical}), so ${many} high ${u.items.length === 1 ? "sum comes" : "sums come"} from the extra rows, not from a higher level.`, "info", 2.4);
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
    const months = monthsSpanned(dt.min, dt.max);
    const years = months >= 24 && months % 12 === 0 ? `${months / 12} years (${months} months)` : plural(months, "month");
    return cand(`Coverage: ${d.name} spans ${years}, from ${bucketLabel(dt.min, "month")} to ${bucketLabel(dt.max, "month")}.`, "info", 3);
  }
  const fmtDay = (ms) => (dt.dateOnly ? bucketLabel(ms, "day") : new Date(ms).toISOString().slice(0, dt.max - dt.min < 172800000 ? 16 : 10).replace("T", " "));
  return cand(`Coverage: ${d.name} spans ${spanText(dt.min, dt.max, { dateOnly: dt.dateOnly })}, from ${fmtDay(dt.min)} to ${fmtDay(dt.max)}.`, "info", 3);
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

function outlierInsight(a) {
  const c = maxBy(withStats(a), outShare);
  if (!c || outShare(c) < 0.01) return null;
  const s = c.stats;
  const o = s.outliers;
  const ratio = s.median ? s.max / s.median : null;
  const tail = ratio && ratio > 3 && o.high > 0 ? `; the largest is ${fmt(ratio)}x the median` : "";
  const amount = o.approx ? `about ${pct(o.share, 1)} of values` : `${plural(o.count, "outlier")} (${pct(o.share, 1)})`;
  return cand(`Outliers: ${c.name} has ${amount} outside 1.5 x IQR${tail}.`, "warning", 3.5 + outShare(c) * 5);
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
  const s = c.stats;
  const part = e.additive && e.share >= 0.05 ? ` and ${pct(e.share)} of the total` : "";
  const text = `Extreme value: the largest ${c.name} (${fmtUnit(s.max, c.unit)}) is ${fmt(e.ratio)}x the median${part}; one row can bend totals, averages and correlations.`;
  const big = e.additive && e.share >= 0.2;
  return cand(text, "warning", big ? 8.6 : 7.5, big ? `one row is ${pct(e.share)} of total ${c.name}` : null);
}

function skewInsight(a) {
  const c = maxBy(withStats(a).filter((x) => x.stats.count >= 30 && x.stats.skew !== null && !extremeRow(x, a.collected.accs[x.index])), (x) => Math.abs(x.stats.skew));
  if (!c || Math.abs(c.stats.skew) < 1.5) return null;
  return cand(`Skew: ${c.name} is strongly ${c.stats.skew > 0 ? "right" : "left"}-skewed: mean ${fmt(c.stats.mean)} vs median ${fmt(c.stats.median)}.`, "info", 3);
}

function missingInsight(a) {
  const worst = [...a.columns].filter((c) => c.type !== "empty").sort((x, y) => y.missingShare - x.missingShare)[0];
  const first = a.quality.issues.find((i) => i.severity !== "info");
  if (!worst || worst.missingShare < 0.02 || (first && first.column === worst.name)) return null;
  return cand(`Gaps: ${worst.name} is the emptiest column, ${pct(worst.missingShare)} of its values are missing.`, "warning", 4);
}

function keyInsight(a) {
  const id = a.columns.find((c) => c.type === "id" && c.nonNull > 1);
  if (!id) return null;
  const n = fmtInt(id.nonNull);
  if (id.distinctCapped) {
    return cand(`Key column: ${id.name} has about ${pct(id.uniqueShare)} distinct values (an estimate for ${n} rows), so it looks like a row key rather than something to chart.`, "info", 2.2);
  }
  if (id.repeats === 0) return cand(`Key column: every ${id.name} value is distinct, so it works as a row key rather than something to chart.`, "info", 2.2);
  const dup = a.collected.dupes;
  const link = id.repeats === dup ? ` (the ${plural(dup, "exact duplicate row")})` : "";
  return cand(`${id.name} looks like an identifier but ${plural(id.repeats, "value")} repeat${id.repeats === 1 ? "s" : ""}${link}; it is ${pct(id.uniqueShare, 1)} distinct, not a clean row key.`, "warning", 5.5);
}

function smallInsight(a) {
  return a.rows > 0 && a.rows < 30 ? cand(`Only ${plural(a.rows, "row")}: statistics here are indicative, not conclusive.`, "warning", 7) : null;
}

function wideInsight(a) {
  return a.cols > 60 ? cand(`Wide table with ${fmtInt(a.cols)} columns: charts focus on the most informative ones, every column is in the Columns tab.`, "info", 3) : null;
}

function mixInsight(a) {
  const count = (t) => a.columns.filter((c) => t.includes(c.type)).length;
  const parts = [
    [count(["integer", "decimal"]), "numeric"],
    [count(["categorical", "boolean"]), "categorical"],
    [count(["date"]), "date"],
    [count(["text", "id"]), "text or id"],
    [count(["constant", "empty"]), "constant or empty"],
  ].filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
  return cand(`${plural(a.cols, "column")}: ${parts.join(", ") || "nothing recognisable"}.`, "info", 1);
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
  const noun = rowNoun(a.fileName);
  if (a.rows === 0) return a.cols > 0 ? `${plural(a.cols, "column")} of headers and not a single data row.` : "This file holds no table data at all.";
  const issue = a.quality.counted === 0 ? "no data-quality issues" : plural(a.quality.counted, "data-quality issue");
  const label = a.rows === 1 ? noun.replace(/s$/, "") : noun;
  const parts = [`${fmtInt(a.rows)} ${label}`, issue];
  if (short) parts.push(short);
  return `${parts.join(", ")}.`;
}
