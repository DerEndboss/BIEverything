// renderReport(profile, { theme?, mode? }) -> ONE complete standalone HTML document string.
// Pure and deterministic: no clock, no randomness, no network, no DOM access. Safe in a Web Worker.
import { esc, toNum, clip } from "./format.js";
import { safeName } from "./names.js";
import { hero, insightStrip, topBar, headlineHtml, dedupeInsights } from "./hero.js";
import { tabsNav } from "./tabs.js";
import { renderSection } from "./sections.js";
import { arrangeTabs } from "./arrange.js";
import { emptyState } from "./charts/kit.js";
import { themeCss } from "./theme.js";
import { fontCss } from "./fonts.js";
import { clientScript } from "./client/bundle.js";
import css from "./report.css?raw";
import { getLang, tr } from "../i18n/core.js";

/** Value of <html lang>: the language the report is worded in. */
const htmlLang = () => (getLang() === "zh" ? "zh-CN" : getLang());

const MAX_EMBED_ROWS = 5000;

export { headlineHtml };

export function slug(s) {
  const t = String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return t || "x";
}

function uniqueIds() {
  const seen = new Map();
  return (base) => {
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };
}

function normalizeTabs(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((t) => t && typeof t === "object")
    .map((t, i) => ({
      id: String(t.id ?? `tab-${i + 1}`),
      title: safeName(t.title ?? tr("Tab {n}", { n: i + 1 })),
      group: t.group ? safeName(t.group) : "",
      sections: (Array.isArray(t.sections) ? t.sections : []).filter((s) => s && typeof s === "object"),
    }));
}

function normalizeFile(raw) {
  const f = raw && typeof raw === "object" ? raw : {};
  return { name: safeName(f.name ?? tr("untitled")), size: toNum(f.size), mime: String(f.mime ?? ""), ext: String(f.ext ?? ""), lastModified: toNum(f.lastModified) };
}

/** Defensive copy of the profile: every field the renderer reads has a safe default. */
export function normalizeProfile(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const file = normalizeFile(p.file);
  const list = (v) => (Array.isArray(v) ? v : []);
  const opt = (v) => (v ? String(v) : "");
  return {
    version: 1,
    file,
    kind: typeof p.kind === "string" ? p.kind : "binary",
    title: safeName(p.title ?? file.name ?? tr("Untitled")),
    subtitle: p.subtitle ? safeName(p.subtitle) : "",
    headline: safeName(p.headline ?? p.title ?? ""),
    highlight: opt(p.highlight),
    insights: dedupeInsights(list(p.insights).filter((i) => i && typeof i === "object" && i.text).map((i) => ({ ...i, text: safeName(i.text) })), p).slice(0, 8),
    heroSection: opt(p.heroSection),
    tabs: arrangeTabs(normalizeTabs(p.tabs), opt(p.heroSection)),
    notes: list(p.notes).map((n) => String(n)).filter(Boolean),
  };
}

/** Profile as embedded JSON: image data URLs live in the markup only (no doubling); table rows capped. */
function embeddable(p) {
  return {
    ...p,
    tabs: p.tabs.map((t) => ({
      ...t,
      sections: t.sections.map((s) => {
        if (s.type === "image") return { ...s, dataUrl: "#embedded" };
        if (s.type === "table" && Array.isArray(s.rows) && s.rows.length > MAX_EMBED_ROWS) return { ...s, rows: s.rows.slice(0, MAX_EMBED_ROWS) };
        return s;
      }),
    })),
  };
}

/** JSON that is safe inside <script type="application/json">. */
export function safeJson(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

// ---- tabs + panels ---------------------------------------------------------------------------
function panelHtml(tab, ti, ids, active) {
  const tabSlug = ids.tabs[ti];
  const secs = tab.sections.length
    ? tab.sections.map((s, si) => renderSection(s, { sp: `${ti}.${si}`, anchor: ids.secs[ti][si] })).join("")
    : `<div class="sec sp-12">${emptyState(tr("Nothing here yet"), tr("This tab has no sections."))}</div>`;
  return `<div class="panel${active ? " on" : ""}" id="panel-${esc(tabSlug)}" role="tabpanel" aria-labelledby="tab-${esc(tabSlug)}" tabindex="-1"><h2 class="panel-h">${esc(tab.title)}</h2><div class="grid">${secs}</div></div>`;
}

function buildIds(p) {
  const uTab = uniqueIds();
  const tabs = p.tabs.map((t) => uTab(slug(t.id)));
  const uSec = uniqueIds();
  const secs = p.tabs.map((t, ti) => t.sections.map((s, si) => uSec(`s-${tabs[ti]}-${slug(s.id ?? s.title ?? si)}`)));
  return { tabs, secs };
}

function footer(p) {
  const notes = p.notes.length ? `<h2>${esc(tr("Notes"))}</h2><ul>${p.notes.map((n) => `<li>${esc(clip(n, 600))}</li>`).join("")}</ul>` : "";
  return `<footer class="foot"><div class="wrap">${notes}<p class="fm">${esc(tr("Generated locally in your browser. Nothing was uploaded."))}</p></div></footer>`;
}

// The report works fully offline and never talks to a network; the browser enforces that even if an escaping
// bug ever slips through: no connections, no forms, no base URL, only inline code and data: media.
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
// Inside the app preview (a sandboxed frame) the shell bar already carries brand, file name and theme: hide ours.
const FRAMED = 'try{if(window.top!==window)document.documentElement.dataset.framed="1"}catch(e){document.documentElement.dataset.framed="1"}';

function documentHtml(p, opts) {
  const ids = buildIds(p);
  const { nav, single } = tabsNav(p.tabs, ids.tabs);
  const panels = p.tabs.length ? p.tabs.map((t, i) => panelHtml(t, i, ids, i === 0)).join("") : `<div class="panel on"><div class="grid"><div class="sec sp-12">${emptyState(tr("Nothing to show"), tr("This report has no tabs."))}</div></div></div>`;
  const bar = opts.mode === "preview" ? "" : topBar(p);
  return (
    `<!doctype html>\n<html lang="${htmlLang()}" data-theme="${opts.theme}" data-mode="${opts.mode}"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><meta name="robots" content="noindex">` +
    `<meta name="generator" content="BI Everything"><link rel="icon" href="data:,"><title>${esc(tr("{title} \u2013 BI report", { title: clip(p.title, 120) }))}</title>` +
    `<script>${FRAMED}</script><style>${fontCss()}\n${themeCss()}\n${css}</style></head><body>` +
    `<div class="wrap">${bar}${hero(p)}${insightStrip(p)}</div>${nav}${single}` +
    `<main class="wrap" id="bi-main">${panels}</main>${footer(p)}` +
    `<script type="application/json" id="bi-data">${safeJson(embeddable(p))}</script><script>${clientScript()}</script></body></html>`
  );
}

function fallbackDocument(title) {
  return `<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head><body style="font:16px system-ui;margin:3rem"><h1>${esc(title)}</h1><p>${esc(tr("This report could not be rendered."))}</p></body></html>`;
}

/**
 * @param {import('../core/profile.js').Profile} profile
 * @param {{theme?: 'dark'|'light'|'auto', mode?: 'preview'|'export'}} [options]
 * @returns {string} complete standalone HTML document
 */
export function renderReport(profile, options = {}) {
  const opts = {
    theme: ["dark", "light", "auto"].includes(options && options.theme) ? options.theme : "dark",
    mode: options && options.mode === "preview" ? "preview" : "export",
  };
  try {
    return documentHtml(normalizeProfile(profile), opts);
  } catch {
    return fallbackDocument(profile && profile.title ? String(profile.title) : tr("Report"));
  }
}
