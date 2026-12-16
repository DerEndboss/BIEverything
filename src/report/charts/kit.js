// Shared building blocks for chart string functions. Pure (no DOM). This file is also inlined
// into the exported report's client script (imports/exports stripped) so charts can re-render
// at the exact container width: keep every top-level name unique across src/report/charts/*.js.
import { esc, isNum, fmtAxis } from "../format.js";
import { r1 } from "./scale.js";
import { msg, tr } from "../../i18n/core.js";

export const SLOT_COUNT = 8;

/** CSS colour reference for categorical slot i (0-based). Past the eighth slot: neutral "Other". */
export function seriesVar(i) {
  return i < SLOT_COUNT ? `var(--s${i + 1})` : "var(--other)";
}

// Names that carry a meaning keep ONE colour in every chart of a report (a log level is the same colour in the
// line chart and the donut; the Red channel is red). Everything else is assigned from the free categorical slots.
const SLOT_OF = { error: 8, fatal: 8, critical: 8, severe: 8, warn: 4, warning: 4, info: 1, debug: 7, trace: 3, success: 6 };
const CHANNEL_OF = { red: ["var(--s8)", "s8", 7], green: ["var(--s6)", "s6", 5], blue: ["var(--s1)", "s1", 0], luma: ["var(--ink2)", null, -1], luminance: ["var(--ink2)", null, -1], total: ["var(--ink2)", null, -1], "all events": ["var(--ink2)", null, -1], overall: ["var(--ink2)", null, -1] };

// Parsers hand over these names already translated, so they are recognised through tr() of the English name.
const CHANNEL_WORDS = [msg("Red"), msg("Green"), msg("Blue"), msg("Luma"), msg("Luminance"), msg("Total"), msg("All events"), msg("Overall")];

/** The English key of a meaningful series name in the current language, or the name itself, in lower case. */
function meaningKey(name) {
  const k = String(name ?? "").trim().toLowerCase();
  const hit = CHANNEL_WORDS.find((en) => tr(en).toLowerCase() === k);
  return hit ? hit.toLowerCase() : k;
}

/** True for the remainder bucket ("Other", "Other (4)") in English or in the current language. */
export function isOtherName(name) {
  const s = String(name ?? "");
  const bucket = tr("Other ({n})", { n: "\u0000" }).split("\u0000")[0];
  const word = tr("Other");
  return /^other\b/i.test(s) || s === word || [bucket, `${word} (`, `${word}\uff08`].some((open) => s.startsWith(open));
}

function fixedColor(name) {
  const k = meaningKey(name);
  if (SLOT_OF[k]) return { css: `var(--s${SLOT_OF[k]})`, key: `s${SLOT_OF[k]}`, slot: SLOT_OF[k] - 1 };
  const ch = CHANNEL_OF[k];
  return ch ? { css: ch[0], key: ch[1], slot: ch[2] } : null;
}

/** One {css, key} colour per name. Meaningful names are fixed, the rest fill the unused slots in order. */
export function labelColors(names) {
  const fixed = names.map(fixedColor);
  const taken = new Set(fixed.filter(Boolean).map((f) => f.slot));
  const free = [];
  for (let i = 0; i < SLOT_COUNT; i += 1) if (!taken.has(i)) free.push(i);
  let next = 0;
  return names.map((name, i) => {
    if (fixed[i]) return { css: fixed[i].css, key: fixed[i].key };
    const slot = isOtherName(name) ? undefined : free[next++];
    return slot === undefined ? { css: "var(--other)", key: null } : { css: `var(--s${slot + 1})`, key: `s${slot + 1}` };
  });
}

// ---- focus: ONE mark carries the finding ------------------------------------------------------
/** Accent for the focus mark. */
export const FOCUS_FILL = "var(--accent)";
/** Neutral grey-blue for every other mark of a chart that has a focus (bluer than the "Other" remainder grey). */
export const CTX_FILL = "color-mix(in oklab, var(--s1) 32%, var(--other))";
/** Halo that keeps a direct label legible over lines and bars. */
export const HALO = "paint-order:stroke;stroke:var(--surface);stroke-width:4px;stroke-linejoin:round";

const blank = (v) => v === undefined || v === null || v === "";

/** Normalised Section.focus ({index?, x?, label?}) or null when the section names no focus mark. */
export function focusSpec(sec) {
  const f = sec && sec.focus;
  if (!f || typeof f !== "object") return null;
  const index = Number.isInteger(f.index) && f.index >= 0 ? f.index : null;
  const x = blank(f.x) ? null : f.x;
  const label = typeof f.label === "string" ? f.label.trim() : "";
  return [index, x].every((v) => v === null) && !label ? null : { index, x, label };
}

/** 'focus' | 'ctx' | '' for mark i when mark `fi` carries the finding (fi < 0: the chart has no focus). */
export function focusState(fi, i) {
  if (!(fi >= 0)) return "";
  return fi === i ? "focus" : "ctx";
}

/** Fill for a mark in the given focus state; `base` is the colour of a chart without focus. */
export function stateColor(state, base) {
  if (state === "focus") return FOCUS_FILL;
  return state === "ctx" ? CTX_FILL : base;
}

/** Anchor that keeps a label of `width` px inside [left, right] around x, or "" when it fits nowhere. */
function anchorFor(x, width, left, right) {
  if (x - width / 2 >= left && x + width / 2 <= right) return "middle";
  if (x - width >= left) return "end";
  return x + width <= right ? "start" : "";
}

/** First candidate text (longest first) that fits inside [left, right] with an anchor; the shortest one when none does. */
export function fitLabel(texts, x, left, right, size = 12) {
  for (const text of texts) {
    const width = textWidth(text, size);
    const anchor = anchorFor(x, width, left, right);
    if (anchor) return { text, anchor, width };
  }
  const text = texts[texts.length - 1];
  return { text, anchor: x > (left + right) / 2 ? "end" : "start", width: textWidth(text, size) };
}

/** The direct label of a focus mark: accent, bold, with a halo so it stays legible over lines and bars. */
export function accentText(text, x, y, anchor) {
  return `<text class="vl" x="${r1(x)}" y="${r1(y)}" text-anchor="${anchor}" style="fill:var(--accent);font-weight:700;${HALO}">${esc(text)}</text>`;
}

/** Serialise an attribute object. null/undefined/false are skipped, true becomes a bare attribute. */
export function attrs(o) {
  let out = "";
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined || v === false) continue;
    out += v === true ? ` ${k}` : ` ${k}="${esc(v)}"`;
  }
  return out;
}

/** Tooltip payload attributes for a mark: title, value, series colour key, extra line. */
export function tipAttrs(t, v, key, extra) {
  return attrs({ "data-t": t, "data-v": v, "data-k": key, "data-x": extra });
}

/** Rough text width in px for the report fonts (used to budget margins and labels). CJK glyphs are a full em wide. */
export function textWidth(s, size = 11) {
  const t = String(s ?? "");
  const wide = (t.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60]/g) || []).length;
  return (t.length + wide * 0.72) * size * 0.58;
}

export function svgOpen(w, h, label, cls = "ch") {
  return `<svg class="${cls}" viewBox="0 0 ${r1(w)} ${r1(h)}" role="img" aria-label="${esc(label)}" focusable="false">`;
}

/** Path for a bar anchored at `base` with its rounded data-end at `tip` (vertical bars). */
export function barPath(x, base, tip, w, radius) {
  const up = tip <= base;
  const h = Math.abs(base - tip);
  const r = Math.min(radius, w / 2, h);
  if (h < 0.5) return `M${r1(x)} ${r1(base)}h${r1(w)}z`;
  const s = up ? 1 : -1;
  return (
    `M${r1(x)} ${r1(base)}V${r1(tip + s * r)}q0 ${-s * r} ${r1(r)} ${-s * r}` +
    `h${r1(w - 2 * r)}q${r1(r)} 0 ${r1(r)} ${r1(s * r)}V${r1(base)}z`
  );
}

/** Horizontal gridlines + y tick labels for a linear scale. */
export function yAxis(ticks, step, yOf, left, right, fmt = (t) => fmtAxis(t, step)) {
  let out = "";
  for (const t of ticks) {
    const y = r1(yOf(t));
    out += `<line class="gr" x1="${r1(left)}" x2="${r1(right)}" y1="${y}" y2="${y}"/>`;
    out += `<text class="tk" x="${r1(left - 8)}" y="${y}" text-anchor="end" dominant-baseline="central">${esc(fmt(t))}</text>`;
  }
  return out;
}

/** Left margin needed for y tick labels. */
export function yMargin(ticks, step, extra = 14) {
  let m = 0;
  for (const t of ticks) m = Math.max(m, textWidth(fmtAxis(t, step)));
  return Math.ceil(m) + extra;
}

/** Legend row for two or more series: line/rect key + name (text in the ink token, never the series colour). */
export function legend(items, shape = "rect") {
  if (!Array.isArray(items) || items.length < 2) return "";
  const li = items
    .map((it) => `<li><i class="key ${shape}" style="--c:${esc(it.color)}"></i>${esc(it.name)}</li>`)
    .join("");
  return `<ul class="lg">${li}</ul>`;
}

/** Designed empty state for sections without drawable data. */
export function emptyState(message, detail) {
  const d = detail ? `<span class="es-d">${esc(detail)}</span>` : "";
  return (
    `<div class="es"><svg class="es-i" viewBox="0 0 64 24" aria-hidden="true"><path d="M2 12h14l4-7 6 14 5-10 4 3h27"/></svg>` +
    `<span class="es-m">${esc(message)}</span>${d}</div>`
  );
}

/** Accessible table twin for any chart: { head:string[], rows:string[][], note? }. */
export function tableView(tv, cap = 500) {
  if (!tv || !Array.isArray(tv.head) || !Array.isArray(tv.rows)) return "";
  const rows = tv.rows.slice(0, cap);
  const th = tv.head.map((h) => `<th scope="col">${esc(h)}</th>`).join("");
  const body = rows
    .map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join("")}</tr>`)
    .join("");
  const more = tv.rows.length > cap ? `<p class="tv-n">${esc(tr("Showing the first {cap} of {n} rows.", { cap, n: tv.rows.length }))}</p>` : "";
  const note = tv.note ? `<p class="tv-n">${esc(tv.note)}</p>` : "";
  return `<div class="tw"><table class="tv-t"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>${more}${note}`;
}

/** Fixed canvas size for a responsive SVG chart given the container width. */
export function plotSize(ctx, ratio = 0.34, minH = 220, maxH = 340) {
  const w = Math.max(240, Math.round(isNum(ctx && ctx.w) ? ctx.w : 560));
  const h = w < 480 ? 250 : Math.round(Math.min(maxH, Math.max(minH, w * ratio)));
  return { w, h, narrow: w < 480 };
}
