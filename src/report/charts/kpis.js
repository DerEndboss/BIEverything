// KPI tiles with sparkline and status pill (server-side only).
import { esc, isNum, toNum, fmtKpi, fmtNum } from "../format.js";
import { r1, extent } from "./scale.js";
import { msg, tr } from "../../i18n/core.js";

const STATUS = {
  good: { label: msg("Good"), glyph: '<circle cx="6" cy="6" r="5"/><path d="M3.4 6.2l1.8 1.8 3.4-3.6"/>' },
  warning: { label: msg("Warning"), glyph: '<path d="M6 1.2l5 9H1z"/><path d="M6 4.6v2.6M6 8.6v.1"/>' },
  serious: { label: msg("Serious"), glyph: '<path d="M6 .8l5.2 5.2L6 11.2.8 6z"/><path d="M6 3.6v3M6 8v.1"/>' },
  critical: { label: msg("Critical"), glyph: '<path d="M3.8.8h4.4l3 3v4.4l-3 3H3.8l-3-3V3.8z"/><path d="M4.2 4.2l3.6 3.6M7.8 4.2L4.2 7.8"/>' },
};

const TONE_GLYPH = {
  info: '<circle cx="6" cy="6" r="5"/><path d="M6 5.4v3M6 3.5v.1"/>',
  fun: '<path d="M6 .8l1.3 3.7 3.7 1.5-3.7 1.5L6 11.2 4.7 7.5 1 6l3.7-1.5z"/>',
};

/** Small glyph (12x12 viewBox contents) for an insight tone. */
export function toneGlyph(tone) {
  return TONE_GLYPH[tone] || (STATUS[tone] || STATUS.good).glyph;
}

/** Status pill: icon + label, never colour alone. */
export function statusPill(status, text) {
  const s = STATUS[status];
  if (!s) return "";
  return `<span class="pill st-${status}"><svg viewBox="0 0 12 12" aria-hidden="true">${s.glyph}</svg>${esc(text || tr(s.label))}</span>`;
}

/** Figures print large, short texts smaller, and long texts (a period, a name) smaller still so they break into even lines. */
function sizeClass(text) {
  if (text.length > 16) return " kv-s kv-l";
  return text.length > 11 ? " kv-s" : "";
}

export function sparkline(values) {
  const v = (Array.isArray(values) ? values : []).map(toNum).filter((n) => n !== null);
  if (v.length < 2) return "";
  const [lo, hi] = extent(v);
  const span = hi - lo || 1;
  const pts = v.map((n, i) => [r1((i / (v.length - 1)) * 100), r1(28 - ((n - lo) / span) * 24 - (hi === lo ? 10 : 0))]);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0]} ${p[1]}`).join("");
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  return (
    `<span class="spk"><svg viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true"><path class="sp-a" d="${d}"/>` +
    `<path class="sp-b" d="M${prev[0]} ${prev[1]}L${last[0]} ${last[1]}"/></svg>` +
    `<i class="sp-d" style="left:${last[0]}%;top:${r1((last[1] / 32) * 100)}%"></i></span>`
  );
}

function countAttrs(n) {
  if (n === null || Math.abs(n) >= 1e6) return "";
  const dec = Number.isInteger(n) ? 0 : Math.min(3, (String(n).split(".")[1] || "").length);
  return ` data-count="${n}" data-dec="${dec}"`;
}

function valueHtml(item) {
  const n = isNum(item.value) ? item.value : null;
  const text = n !== null ? fmtKpi(n) : String(item.value ?? "\u2014");
  const full = n !== null ? ` title="${esc(fmtNum(n))}"` : "";
  const unit = item.unit ? `<small class="ku">${esc(item.unit)}</small>` : "";
  return `<b class="kv${sizeClass(text)}"${countAttrs(n)}${full}>${esc(text)}</b>${unit}`;
}

function tile(item) {
  const it = item && typeof item === "object" ? item : { label: String(item ?? ""), value: "—" };
  return (
    `<div class="kt"><span class="kl">${esc(it.label ?? "")}</span><div class="kvw">${valueHtml(it)}</div>` +
    `${it.hint ? `<span class="kh">${esc(it.hint)}</span>` : ""}${sparkline(it.spark)}${statusPill(it.status)}</div>`
  );
}

/** @returns {{html:string}|null} */
export function kpisChart(sec) {
  const items = Array.isArray(sec.items) ? sec.items.filter((i) => i !== null && i !== undefined) : [];
  if (!items.length) return null;
  return { html: `<div class="kg">${items.map(tile).join("")}</div>`, table: null };
}
