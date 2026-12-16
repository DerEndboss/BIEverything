// Bar chart. Horizontal = HTML rows (fluid, direct labels at the bar tip); vertical = SVG columns.
// Supports single series, grouped and stacked. A long tail of a ranked (nominal, additive) chart is folded into
// a grey "Other" bar; ordered or non-additive charts (spectrum bands, byte ranges, averages) are never folded.
import { esc, toNum, fmtValue, fmtPct, clip } from "../format.js";
import { r1, extent, niceScale, linear } from "./scale.js";
import { locale, msg, tr } from "../../i18n/core.js";
import { isOtherName, labelColors, tipAttrs, svgOpen, barPath, yAxis, yMargin, legend, textWidth, plotSize, focusSpec, focusState, stateColor, fitLabel, accentText } from "./kit.js";

const H_CAP = 15;
const V_CAP = 48;
const NON_ADDITIVE = /%|×|\b(?:average|mean|median|avg|rates?|ratios?|pearson|db|per|scores?|index|percent)\b/i;
// The same judgement for translated reports: parsers that do not set `additive` word these titles and value labels with
// tr(), so they are recognised through tr() of the English wording. User-supplied column names still hit NON_ADDITIVE.
const NON_ADDITIVE_NAMES = [
  msg("Words per page"), msg("Words per section"), msg("Words per chapter"), msg("Words per slide"), msg("Pearson r"),
  msg("average"), msg("median"),
];

/** Matrix form: cats[], groups[] ('' = one unnamed series), vals[cat][group]. */
export function prepareBars(sec) {
  const items = (Array.isArray(sec.data) ? sec.data : [])
    .map((d) => ({ label: String((d && d.label) ?? ""), value: toNum(d && d.value), group: d && d.group != null && d.group !== "" ? String(d.group) : "" }))
    .filter((d) => d.value !== null);
  const cats = [...new Set(items.map((d) => d.label))];
  const groups = [...new Set(items.map((d) => d.group))];
  const vals = cats.map(() => groups.map(() => null));
  for (const d of items) {
    const r = cats.indexOf(d.label);
    const c = groups.indexOf(d.group);
    vals[r][c] = (vals[r][c] ?? 0) + d.value;
  }
  return { cats, groups, vals, hasGroups: groups.length > 1 || groups[0] !== "" };
}

function rowTotal(row) {
  return row.reduce((a, v) => a + (v ?? 0), 0);
}

/** A parser-supplied remainder bar ("Other (4)") is drawn in the neutral colour like a folded tail. */
function isOtherLabel(label, m, i) {
  return (m.hasOther && i === m.cats.length - 1) || isOtherName(label);
}

/** True when summing the bars (a share of total, an "Other" bucket) is meaningful: counts, totals, bytes. */
export function isAdditive(sec) {
  if (sec.additive === true) return true;
  if (sec.additive === false) return false;
  const text = `${sec.valueLabel || ""} ${sec.title || ""}`;
  if (NON_ADDITIVE.test(text)) return false;
  if (locale() === "en-US") return true;
  const lower = text.toLowerCase();
  return !NON_ADDITIVE_NAMES.some((name) => lower.includes(tr(name).toLowerCase()));
}

/** Keep the largest categories (in input order) and sum the remaining tail into "Other". */
export function foldTail(m, cap, additive = true) {
  if (!additive || m.cats.length <= cap) return { ...m, folded: 0, hasOther: false };
  const order = m.cats.map((_, i) => i).sort((a, b) => rowTotal(m.vals[b]) - rowTotal(m.vals[a]));
  const keep = new Set(order.slice(0, cap - 1));
  const cats = [];
  const vals = [];
  const other = m.groups.map(() => null);
  m.cats.forEach((c, i) => {
    if (keep.has(i)) {
      cats.push(c);
      vals.push(m.vals[i]);
    } else m.vals[i].forEach((v, g) => v !== null && (other[g] = (other[g] ?? 0) + v));
  });
  return { ...m, cats: [...cats, tr("Other ({n} more)", { n: m.cats.length - cap + 1 })], vals: [...vals, other], folded: m.cats.length - cap + 1, hasOther: true };
}

function groupNames(m, sec) {
  return m.hasGroups ? m.groups.map((g) => g || "—") : [String(sec.valueLabel || tr("Value"))];
}

function barTable(m, sec) {
  const head = [sec.labelHeader || tr("Category"), ...groupNames(m, sec)];
  return { head, rows: m.cats.map((c, i) => [c, ...m.vals[i].map((v) => fmtValue(v, sec.unit))]) };
}

function bounds(m, stacked) {
  const lo = [];
  const hi = [];
  for (const row of m.vals) {
    if (stacked) {
      lo.push(0);
      hi.push(rowTotal(row));
    } else {
      const [a, b] = extent(row) || [0, 0];
      lo.push(a);
      hi.push(b);
    }
  }
  return [Math.min(0, ...lo), Math.max(0, ...hi)];
}

/** Tooltip detail line. A share of total only for additive measures: it means nothing for averages or rates. */
function shareText(v, total, sec) {
  const parts = [];
  if (sec.valueLabel) parts.push(String(sec.valueLabel));
  if (isAdditive(sec) && total > 0 && v >= 0) parts.push(tr("{pct} of total", { pct: fmtPct(v / total, v / total < 0.1 ? 1 : 0) }));
  return parts.join(" · ");
}

// ---- focus ------------------------------------------------------------------------------------
/** Index of the category that carries the finding (matched by label, never by position after folding), or -1. */
export function barFocusIndex(sec, base, m) {
  const f = focusSpec(sec);
  if (!f) return -1;
  const name = f.index !== null && f.index < base.cats.length ? base.cats[f.index] : f.x !== null ? String(f.x) : f.label;
  const exact = m.cats.indexOf(name);
  return exact >= 0 ? exact : m.cats.findIndex((c) => c.toLowerCase() === String(name).toLowerCase());
}

/** Extra annotation: only a label that is not just the category name again. */
function focusNote(sec, cat) {
  const f = focusSpec(sec);
  return f && f.label && f.label.toLowerCase() !== String(cat).toLowerCase() ? f.label : "";
}

/** Focus state of category i (single-series charts only: a coloured group already carries meaning). */
function markState(fx, i) {
  return fx ? focusState(fx.i, i) : "";
}

/** Fill override for a single-series mark (null keeps the default series colour). */
function stateFill(state, other) {
  if (state === "focus") return stateColor(state);
  return other ? "var(--other)" : stateColor(state, null);
}

// ---- horizontal (HTML) -----------------------------------------------------------------------
// Geometry is CSS calc(): the track reserves room (--rl / --rr, in px) for the widest value label, so a label
// never leaves the card at any container width.
const HB_TRACK = "(100% - var(--rl) - var(--rr))";

function hbRound(n) {
  return Math.round(n * 1000) / 1000;
}

/** Position of fraction f along the track (plus an optional pixel offset) measured from the left edge. */
function hbAt(f, off = 0) {
  return `calc(var(--rl) + ${HB_TRACK} * ${hbRound(f)}${off ? ` + ${off}px` : ""})`;
}

function hbFromRight(f, off = 0) {
  return `calc(100% - var(--rl) - ${HB_TRACK} * ${hbRound(f)}${off ? ` + ${off}px` : ""})`;
}

function hbSpan(f) {
  return `calc(${HB_TRACK} * ${hbRound(Math.max(0, f))})`;
}

function hbFrac(lo, hi) {
  const range = hi - lo || 1;
  return (v) => (v - lo) / range;
}

/** Pixels to keep free next to the track for the widest value label (mono 12.5 px) plus its 8 px gap. */
function hbLabelPx(texts) {
  return Math.ceil(Math.max(0, ...texts.map((t) => textWidth(t, 12.5)))) + 14;
}

/** Category name: wraps onto a second line instead of being cut with an ellipsis; the full text is also the tooltip. */
function hbLabel(label) {
  return `<span class="hb-l" title="${esc(label)}" style="white-space:normal;line-height:1.25;overflow-wrap:anywhere">${esc(label)}</span>`;
}

/** Row grid: the label column is as wide as the longest label needs (capped), so names are not cut when there is room. */
function rowGrid(lw) {
  return `grid-template-columns:minmax(70px,min(${lw}px,46%)) 1fr`;
}

function hbValueStyle(state, pos) {
  const ink = state === "focus" ? ";color:var(--accent);font-weight:700" : state === "ctx" ? ";color:var(--ink2)" : "";
  return `${pos}${ink}`;
}

function hSingleRow(label, v, f, sec, ctx) {
  const { total, other, state, lw, note } = ctx;
  const z = f(0);
  const p = f(v);
  const valText = fmtValue(v, sec.unit);
  const shown = note ? `${valText} · ${note}` : valText;
  const pos = v >= 0 ? `left:${hbAt(p, 8)}` : `right:${hbFromRight(p, 8)}`;
  const fill = stateFill(state, other);
  const tip = tipAttrs(label, valText, fill ? null : "s1", shareText(v, total, sec));
  const bg = fill ? `;background:${fill}` : "";
  return (
    `<div class="hb-r" style="${rowGrid(lw)}" ${tip} tabindex="0">${hbLabel(label)}` +
    `<span class="hb-tr"><i class="hb-b${v < 0 ? " neg" : ""}" style="left:${hbAt(Math.min(z, p))};width:${hbSpan(Math.abs(p - z))}${bg}"></i>` +
    `<span class="hb-v" style="${hbValueStyle(state, pos)}">${esc(shown)}</span></span></div>`
  );
}

function hStackRow(label, row, cols, fw, sec, lw) {
  const total = rowTotal(row);
  const segs = row
    .map((v, g) => (v ? `<i class="hb-s" style="flex:${r1(v)} 1 0;background:${cols[g].css}" ${tipAttrs(`${label} · ${cols[g].name}`, fmtValue(v, sec.unit), cols[g].key, shareText(v, total, sec))}></i>` : ""))
    .join("");
  const w = fw(total);
  return (
    `<div class="hb-r" style="${rowGrid(lw)}">${hbLabel(label)}<span class="hb-tr">` +
    `<span class="hb-st" style="width:${hbSpan(w)}">${segs}</span><span class="hb-v" style="left:${hbAt(w, 8)}">${esc(fmtValue(total, sec.unit))}</span></span></div>`
  );
}

function hGroupRow(label, row, cols, f, sec, lw) {
  const bars = row
    .map((v, g) => {
      if (v === null) return "";
      const tip = tipAttrs(`${label} · ${cols[g].name}`, fmtValue(v, sec.unit), cols[g].key, sec.valueLabel);
      return `<i class="hb-g" style="width:${hbSpan(f(v) - f(0))};background:${cols[g].css}" ${tip}></i>`;
    })
    .join("");
  return `<div class="hb-r hb-m" style="${rowGrid(lw)}">${hbLabel(label)}<span class="hb-tr hb-gs">${bars}</span></div>`;
}

function seriesColors(m, sec) {
  const names = groupNames(m, sec);
  const colors = labelColors(names);
  return names.map((name, i) => ({ name, ...colors[i] }));
}

/** Widest category label in px at the 0.9rem label size, with a little air; the CSS caps it at 46% of the row. */
function labelColumnPx(cats) {
  return Math.ceil(Math.max(0, ...cats.map((c) => textWidth(c, 14.4)))) + 6;
}

/** Row builder + value texts for the three layouts (single series, stacked, grouped). */
function hRows(m, sec, mode, ctx) {
  const { f, hi, total, cols, unit, lw, fx } = ctx;
  if (mode === "single") {
    const notes = m.cats.map((c, i) => (markState(fx, i) === "focus" ? focusNote(sec, c) : ""));
    const rows = m.cats.map((c, i) => hSingleRow(c, m.vals[i][0] ?? 0, f, sec, { total, lw, other: isOtherLabel(c, m, i), state: markState(fx, i), note: notes[i] }));
    return { rows, texts: m.vals.map((r, i) => `${fmtValue(r[0] ?? 0, unit)}${notes[i] ? ` · ${notes[i]}` : ""}`) };
  }
  if (mode === "stack") {
    return { rows: m.cats.map((c, i) => hStackRow(c, m.vals[i], cols, (v) => v / (hi || 1), sec, lw)), texts: m.vals.map((r) => fmtValue(rowTotal(r), unit)) };
  }
  return { rows: m.cats.map((c, i) => hGroupRow(c, m.vals[i], cols, f, sec, lw)), texts: [] };
}

function hbStyle(lo, hi, f, texts) {
  const room = texts.length ? hbLabelPx(texts) : 6;
  return `--rl:${lo < 0 ? room : 0}px;--rr:${hi > 0 || !texts.length ? room : 0}px;--zero:${hbAt(f(0))}`;
}

function horizontal(m, sec, stacked, hasNeg, fx) {
  const [lo, hi] = bounds(m, stacked);
  const f = hbFrac(lo, hi);
  const cols = seriesColors(m, sec);
  const mode = !m.hasGroups ? "single" : stacked && !hasNeg ? "stack" : "group";
  const total = m.vals.reduce((a, r) => a + rowTotal(r), 0);
  const { rows, texts } = hRows(m, sec, mode, { f, hi, total, cols, unit: sec.unit, lw: labelColumnPx(m.cats), fx: mode === "single" ? fx : null });
  const style = hbStyle(lo, hi, f, texts);
  const zero = lo < 0 ? `<i class="hb-z" style="left:${hbAt(f(0))}"></i>` : "";
  const items = m.hasGroups ? cols.map((c) => ({ name: c.name, color: c.css })) : [];
  return `<div class="hb${lo < 0 ? " has-neg" : ""}" role="img" aria-label="${esc(sec.title || tr("Bar chart"))}" style="${style}">${zero}${rows.join("")}</div>${legend(items)}`;
}

// ---- vertical (SVG) ---------------------------------------------------------------------------
/** Which x labels to draw: all of them clipped to the slot when that stays readable, otherwise every nth in full. */
function colLabelPlan(cats, slot) {
  const fit = Math.floor((slot - 4) / 6.4);
  if (fit >= 6) return { every: 1, max: fit };
  const max = 14;
  const wide = Math.max(...cats.map((c) => textWidth(clip(c, max))));
  return { every: Math.max(1, Math.ceil((wide + 10) / slot)), max };
}

function colLabels(m, xs, slot, bottom) {
  const plan = colLabelPlan(m.cats, slot);
  return m.cats
    .map((c, i) => (i % plan.every === 0 ? `<text class="tk" x="${r1(xs(i))}" y="${r1(bottom + 18)}" text-anchor="middle">${esc(clip(c, plan.max))}</text>` : ""))
    .join("");
}

function capLabel(text, x, y, slot) {
  return textWidth(text) + 4 <= slot ? `<text class="vl" x="${r1(x)}" y="${r1(y - 7)}" text-anchor="middle">${esc(text)}</text>` : "";
}

/** The direct label of the focus mark: kept inside the plot, allowed past its slot; the note is dropped when it does not fit. */
function focusLabel(texts, x, y, bounds) {
  const fit = fitLabel(texts, x, bounds.left, bounds.right);
  return accentText(fit.text, x, y - 7, fit.anchor);
}

/** Value label of a column: only the focus mark is labelled when the chart has a focus (selective, not on every bar). */
function colLabel(text, state, geo, i, y) {
  if (state === "focus") return focusLabel(Array.isArray(text) ? text : [text], geo.xs(i), y, geo.bounds);
  return state === "ctx" ? "" : capLabel(text, geo.xs(i), y, geo.slot);
}

function singleCols(m, sec, geo) {
  const { xs, yOf, bw, base, fx } = geo;
  const total = m.vals.reduce((a, r) => a + rowTotal(r), 0);
  const peak = m.vals.reduce((best, r, i) => ((r[0] ?? 0) > (m.vals[best][0] ?? 0) ? i : best), 0);
  const labelled = (i) => (fx && fx.i >= 0) || m.cats.length <= 8 || i === peak;
  return m.cats
    .map((c, i) => {
      const v = m.vals[i][0] ?? 0;
      const t = fmtValue(v, sec.unit);
      const state = markState(fx, i);
      const fill = stateFill(state, isOtherLabel(c, m, i)) || "var(--s1)";
      const d = barPath(xs(i) - bw / 2, base, yOf(v), bw, 4);
      const note = state === "focus" ? focusNote(sec, c) : "";
      const lab = labelled(i) ? colLabel(note ? [`${t} · ${note}`, t] : t, state, geo, i, v >= 0 ? yOf(v) : yOf(v) + 24) : "";
      const key = fill === "var(--s1)" ? "s1" : null;
      return `<path class="mk" d="${d}" style="fill:${fill}" ${tipAttrs(c, t, key, shareText(v, total, sec))}${m.cats.length <= 24 ? ' tabindex="0"' : ""}/>${lab}`;
    })
    .join("");
}

function groupedCols(m, sec, geo, cols) {
  const { xs, yOf, slot, base } = geo;
  const ng = m.groups.length;
  const gw = Math.min(24, (slot * 0.74) / ng - 2);
  return m.cats
    .map((c, i) =>
      m.vals[i]
        .map((v, g) => {
          if (v === null) return "";
          const x = xs(i) - (ng * (gw + 2) - 2) / 2 + g * (gw + 2);
          return `<path class="mk" d="${barPath(x, base, yOf(v), gw, 4)}" style="fill:${cols[g].css}" ${tipAttrs(`${c} · ${cols[g].name}`, fmtValue(v, sec.unit), cols[g].key, sec.valueLabel)}/>`;
        })
        .join(""),
    )
    .join("");
}

function stackedCols(m, sec, geo, cols) {
  const { xs, yOf, slot, bw } = geo;
  return m.cats
    .map((c, i) => {
      let acc = 0;
      let out = "";
      const last = m.vals[i].reduce((a, v, g) => (v ? g : a), -1);
      m.vals[i].forEach((v, g) => {
        if (!v) return;
        const y0 = yOf(acc);
        acc += v;
        const y1 = yOf(acc);
        const tip = tipAttrs(`${c} · ${cols[g].name}`, fmtValue(v, sec.unit), cols[g].key, sec.valueLabel);
        const x = xs(i) - bw / 2;
        out +=
          g === last
            ? `<path class="mk" d="${barPath(x, y0 - (g ? 1 : 0), y1, bw, 4)}" style="fill:${cols[g].css}" ${tip}/>`
            : `<rect class="mk" x="${r1(x)}" y="${r1(y1 + 1)}" width="${r1(bw)}" height="${r1(Math.max(0.5, y0 - y1 - (g ? 2 : 1)))}" style="fill:${cols[g].css}" ${tip}/>`;
      });
      return out + capLabel(fmtValue(acc, sec.unit), xs(i), yOf(acc), slot);
    })
    .join("");
}

/** Axis title for vertical bars: the unit or value label, so a y axis never floats without meaning. */
function yTitle(sec) {
  return String(sec.yLabel || sec.valueLabel || (sec.unit && sec.unit !== "bytes" ? sec.unit : "") || "");
}

function vertical(m, sec, stacked, ctx, fx) {
  const { w, h } = plotSize(ctx);
  const [lo, hi] = bounds(m, stacked);
  const dom = niceScale(lo, hi, h < 260 ? 4 : 5);
  const left = yMargin(dom.ticks, dom.step) + 6;
  const right = 12;
  const title = yTitle(sec);
  const top = title ? 30 : 22;
  const bottom = h - 30;
  const slot = (w - left - right) / m.cats.length;
  const xs = (i) => left + slot * (i + 0.5);
  const yOf = linear(dom.min, dom.max, bottom, top);
  const geo = { xs, yOf, slot, fx: stacked || m.hasGroups ? null : fx, bounds: { left, right: w - right }, bw: Math.max(1.5, Math.min(24, slot * 0.62)), base: yOf(Math.max(dom.min, Math.min(0, dom.max))) };
  const cols = seriesColors(m, sec);
  const marks = !m.hasGroups ? singleCols(m, sec, geo) : stacked ? stackedCols(m, sec, geo, cols) : groupedCols(m, sec, geo, cols);
  const head = title ? `<text class="tl" x="${r1(left - 8)}" y="10">${esc(clip(title, Math.max(8, Math.floor((w - left) / 6.4))))}</text>` : "";
  const svg =
    svgOpen(w, h, sec.title || tr("Column chart")) +
    yAxis(dom.ticks, dom.step, yOf, left, w - right) +
    `<line class="ax" x1="${r1(left)}" x2="${r1(w - right)}" y1="${r1(geo.base)}" y2="${r1(geo.base)}"/>` +
    marks +
    colLabels(m, xs, slot, bottom) +
    head +
    "</svg>";
  const items = m.hasGroups ? cols.map((c) => ({ name: c.name, color: c.css })) : [];
  return svg + legend(items);
}

const isSingle = (base) => base.cats.length === 1 && !base.hasGroups;

/** One category is not a comparison: the number is the chart. */
function statTile(base, sec) {
  const v = base.vals[0].reduce((a, x) => a + (x ?? 0), 0);
  return (
    `<div role="img" aria-label="${esc(`${base.cats[0]}: ${fmtValue(v, sec.unit)}`)}" style="display:grid;gap:6px;padding:6px 0">` +
    `<b style="font:700 2.4rem/1.05 'Bricolage Grotesque',sans-serif;color:var(--ink)">${esc(fmtValue(v, sec.unit))}</b>` +
    `<span style="color:var(--ink2);font-size:.92rem">${esc(base.cats[0])}${sec.valueLabel ? ` \u00b7 ${esc(sec.valueLabel)}` : ""}</span></div>`
  );
}

/** @returns {{html:string, table:object, note?:string}|null} */
export function barChart(sec, ctx = {}) {
  const base = prepareBars(sec);
  if (!base.cats.length) return null;
  if (isSingle(base)) return { html: statTile(base, sec), table: barTable(base, sec) };
  const vert = sec.orientation === "v";
  const foldable = isAdditive(sec) && sec.ordered !== true;
  const m = foldTail(base, vert ? V_CAP : H_CAP, foldable);
  const hasNeg = m.vals.some((r) => r.some((v) => v !== null && v < 0));
  const stacked = Boolean(sec.stacked) && m.hasGroups && !hasNeg;
  const fx = { i: barFocusIndex(sec, base, m) };
  const html = vert ? vertical(m, sec, stacked, ctx, fx) : horizontal(m, sec, stacked, hasNeg, fx);
  const note = m.folded ? tr("The {n} smallest categories are combined into one grey \"Other\" bar; the table view lists every category.", { n: m.folded }) : undefined;
  return { html, table: barTable(base, sec), note };
}
