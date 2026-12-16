// Report chrome above the tabs: shell bar (export only), hero (headline + file facts) and the insight strip.
import { esc, fmtBytes, fmtDate, clip } from "./format.js";
import { toneGlyph } from "./charts/kpis.js";
import { getLang, msg, tr } from "../i18n/core.js";

const KIND_LABEL = {
  tabular: msg("Tabular data"), pdf: msg("PDF document"), text: msg("Text"), image: msg("Image"), audio: msg("Audio"),
  video: msg("Video"), archive: msg("Archive"), binary: msg("Binary data"), empty: msg("Empty file"),
};
const TONES = ["info", "good", "warning", "critical", "fun"];
export const INSIGHTS_COLLAPSED = 4;

// ---- headline highlight ----------------------------------------------------------------------
// a number with its unit stays together ("64.0 KiB", "40%", "1.00M", "268.2x"); a bare dimension sign is not a unit
// never inside a word or file name (bomb2g.gz, report2024.csv, H.264, 3.csv) and never a date or clock time
// Grouping and decimal marks follow the language: 161,963.1 in English, 161.963,1 in German, 1,61,963.1 in Hindi.
const COMMA_DECIMAL = /\d+(?:\.\d{3})*(?:,\d+)?/.source;
const FIGURES = { de: COMMA_DECIMAL, es: COMMA_DECIMAL, hi: /\d+(?:,\d{2,3})*(?:\.\d+)?/.source };
const DOT_DECIMAL = /\d+(?:,\d{3})*(?:\.\d+)?/.source;
const numberRe = () => new RegExp(String.raw`(?<![\w.]|\d[-:/])${FIGURES[getLang()] || DOT_DECIMAL}(?:\s?(?:%|[KMGT]i?B\b|B\b)|[KMB]\b|x\b)?(?![\w]|\.[A-Za-z]|[-:/]\d)`, "g");

function findHighlight(text, wanted) {
  if (wanted && text.includes(wanted)) return { start: text.indexOf(wanted), text: wanted };
  const hits = [...text.matchAll(numberRe())];
  // "1 page" is rarely the finding: prefer the first figure that is not a lone 1
  const pick = hits.find((m) => m[0] !== "1") || hits[0];
  return pick ? { start: pick.index, text: pick[0] } : null;
}

export function headlineHtml(text, wanted) {
  const hit = findHighlight(text, wanted);
  if (!hit) return esc(text);
  return `${esc(text.slice(0, hit.start))}<span class="hl">${esc(hit.text)}</span>${esc(text.slice(hit.start + hit.text.length))}`;
}

function headlineClass(text) {
  if (text.length <= 44) return "xl";
  return text.length > 110 ? "m" : "";
}

// ---- insights --------------------------------------------------------------------------------
// Unicode classes: letters of every script count, and so do combining marks (Hindi vowel signs are marks).
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

function calloutTexts(raw) {
  const tabs = raw && Array.isArray(raw.tabs) ? raw.tabs : [];
  const secs = tabs.flatMap((t) => (t && Array.isArray(t.sections) ? t.sections : []));
  return secs.filter((s) => s && s.type === "callout").flatMap((s) => [s.headline, s.body]);
}

/** Drops insights that only repeat the headline or a callout verbatim (the same sentence twice reads as filler). */
export function dedupeInsights(insights, raw) {
  const seen = new Set([raw && (raw.headline ?? raw.title), ...calloutTexts(raw)].map(norm));
  seen.delete("");
  return insights.filter((i) => {
    const key = norm(i.text);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function insightStrip(p) {
  if (!p.insights.length) return "";
  const items = p.insights
    .map((i) => {
      const tone = TONES.includes(i.tone) ? i.tone : "info";
      return `<li class="in t-${tone}"><svg viewBox="0 0 12 12" aria-hidden="true">${toneGlyph(tone)}</svg><span${i.text.length > 70 ? ` title="${esc(clip(i.text, 320))}"` : ""}>${esc(clip(i.text, 320))}</span></li>`;
    })
    .join("");
  const more = p.insights.length > INSIGHTS_COLLAPSED ? `<button type="button" class="ins-more" hidden aria-expanded="false" aria-controls="bi-ins">${esc(tr("Show all {n} findings", { n: p.insights.length }))}</button>` : "";
  return `<div class="ins-w"><ul class="ins" id="bi-ins" aria-label="${esc(tr("Key findings"))}">${items}</ul>${more}</div>`;
}

// ---- hero: slim identity strip, then the one-line verdict ---------------------------------------
const MIME_LABEL = {
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": msg("Excel workbook"),
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": msg("Word document"),
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": msg("PowerPoint deck"),
  "application/vnd.ms-excel": msg("Excel workbook (legacy)"),
  "application/msword": msg("Word document (legacy)"),
  "application/vnd.ms-powerpoint": msg("PowerPoint deck (legacy)"),
  "application/vnd.oasis.opendocument.text": msg("OpenDocument text"),
  "application/vnd.oasis.opendocument.spreadsheet": msg("OpenDocument sheet"),
  "application/vnd.oasis.opendocument.presentation": msg("OpenDocument slides"),
};

/** [label, shown, full] rows; a long MIME type is shown as its friendly name, the full string stays in the tooltip. */
function metaRows(p) {
  const f = p.file;
  const rows = [[tr("File"), f.name, f.name]];
  if (p.title && p.title !== f.name) rows.push([tr("Title"), p.title, p.title]);
  if (f.size !== null) rows.push([tr("Size"), fmtBytes(f.size), fmtBytes(f.size)]);
  const ext = f.ext ? `.${f.ext.replace(/^\./, "")}` : "";
  const full = [ext, f.mime].filter(Boolean).join(" \u00b7 ");
  const shown = [ext, Object.hasOwn(MIME_LABEL, f.mime) ? tr(MIME_LABEL[f.mime]) : f.mime].filter(Boolean).join(" \u00b7 ");
  if (full) rows.push([tr("Type"), shown, full]);
  if (f.lastModified) {
    const d = `${fmtDate(f.lastModified)}${/:/.test(fmtDate(f.lastModified)) ? " UTC" : ""}`;
    rows.push([tr("Modified"), d, d]);
  }
  return rows;
}

function metaHtml(p) {
  const rows = metaRows(p)
    .map(([k, v, full]) => `<div class="mr"><dt>${esc(k)}</dt><dd title="${esc(full)}">${esc(clip(v, 140))}</dd></div>`)
    .join("");
  return `<dl class="meta" aria-label="${esc(tr("File facts"))}">${rows}</dl>`;
}

export function hero(p) {
  const head = p.headline || p.title;
  const kind = tr(Object.hasOwn(KIND_LABEL, p.kind) ? KIND_LABEL[p.kind] : msg("File"));
  return (
    `<section class="hero" aria-labelledby="bi-h1"><div class="idbar"><div class="eyebrow"><span class="dot"></span><span>${esc(kind)}</span></div>${metaHtml(p)}</div>` +
    `<div class="hero-main"><h1 id="bi-h1" class="${headlineClass(head)}">${headlineHtml(head, p.highlight)}</h1>` +
    `${p.subtitle ? `<p class="sub">${esc(p.subtitle)}</p>` : ""}</div></section>`
  );
}

// ---- shell bar (standalone export only; the app preview has its own) -------------------------
// The logo mark without its tile (same geometry as public/logo.svg); colours come from report.css
const BRAND = '<svg viewBox="8 7 48 48" aria-hidden="true"><path class="b1" d="M10 54V45a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3V54z"/><path class="b2" d="M26 54V37a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3V54z"/><path class="b3" d="M42 54V29a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3V54z"/><path class="tl" d="M13 33L30 23L39 28L51 13"/><circle cx="51" cy="13" r="5.4"/></svg>';
const SUN = '<svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/></svg>';
const PRINT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z"/></svg>';

export function topBar(p) {
  return (
    `<header class="top"><div class="brand">${BRAND}<span>BI Everything</span></div>` +
    `<div class="file"><span class="chip nm" title="${esc(p.file.name)}">${esc(p.file.name)}</span>` +
    `<button type="button" class="icon-btn" id="bi-print" aria-label="${esc(tr("Print or save as PDF"))}" title="${esc(tr("Print / save as PDF"))}">${PRINT}</button>` +
    `<button type="button" class="icon-btn" id="bi-theme" aria-label="${esc(tr("Switch theme"))}" title="${esc(tr("Switch theme"))}">${SUN}${MOON}</button></div></header>`
  );
}
