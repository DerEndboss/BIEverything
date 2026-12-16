// Sections for a PDF that has text.

import { section } from "../../core/profile.js";
import { tr, trn, msg, num } from "../../i18n/core.js";
import { topWords } from "./words.js";
import { textSections, languageOf, readingMinutes } from "./textSections.js";
import { fmtInt, fmtBytes, fmtDuration, kpi, truncate, safeDiv } from "./util.js";
import { tableForProfile } from "./pdfTables.js";
import { metaPairs, outlineTree } from "./pdfMeta.js";
import { GRID } from "./pdfPages.js";
import { peakFocus } from "./signature.js";

const WPM = 230;

function groupPages(pages, maxRows = 60) {
  if (pages.length <= maxRows) return pages.map((p) => ({ label: tr("p{n}", { n: p.n }), bands: p.bands }));
  const size = Math.ceil(pages.length / maxRows);
  const out = [];
  for (let i = 0; i < pages.length; i += size) {
    const slice = pages.slice(i, i + size);
    const bands = slice[0].bands.map((_, b) => slice.reduce((a, p) => a + p.bands[b], 0));
    out.push({ label: tr("p{from}–{to}", { from: slice[0].n, to: slice[slice.length - 1].n }), bands });
  }
  return out;
}

export function densityHeatmaps(ex) {
  const out = [];
  const withText = ex.pages.filter((p) => p.chars > 0);
  if (withText.length === 0) return out;
  const bandLabels = Array.from({ length: GRID.bands }, (_, i) => `${i * 10}–${(i + 1) * 10}%`);
  if (ex.pages.length >= 3) {
    const g = groupPages(ex.pages);
    out.push(section("heatmap", "p-density-pages", tr("Where the text sits, page by page"), {
      span: 8, rows: g.map((r) => r.label), cols: bandLabels, values: g.map((r) => r.bands), scale: "sequential", valueLabel: tr("characters"),
      subtitle: ex.pages.length > 60 ? tr("Columns = vertical bands from page top to bottom; pages grouped") : tr("Columns = vertical bands from page top to bottom"),
    }));
  }
  const rows = Array.from({ length: GRID.rows }, (_, i) => `${Math.round((i / GRID.rows) * 100)}%`);
  const cols = Array.from({ length: GRID.cols }, (_, i) => `${Math.round((i / GRID.cols) * 100)}%`);
  out.push(section("heatmap", "p-density-grid", ex.pages.length > 1 ? tr("Text density on the page (all pages stacked)") : tr("Text density on the page"), {
    span: ex.pages.length >= 3 ? 4 : 6, rows, cols, values: ex.grid, scale: "sequential", valueLabel: tr("characters"),
    subtitle: tr("Rows top to bottom, columns left to right, in % of the page"),
  }));
  return out;
}

export function wordsPerPage(ex) {
  const pages = ex.pages;
  if (pages.length === 0) return null;
  if (pages.length < 3) {
    return section("bar", "p-wpp", tr("Words per page"), { span: 6, orientation: "v", data: pages.map((p) => ({ label: tr("Page {n}", { n: p.n }), value: p.words + p.cjk })), valueLabel: tr("words") });
  }
  const category = pages.length <= 40; // one tick per page instead of 1.5, 2.5, ...
  const points = pages.map((p) => ({ x: category ? String(p.n) : p.n, y: p.words + p.cjk }));
  return section("line", "p-wpp", tr("Words per page"), {
    span: 12, xType: category ? "category" : "linear", xLabel: tr("page"), yLabel: tr("words"), area: true,
    series: [{ name: tr("words"), points }], focus: peakFocus(points, tr("densest page")),
    subtitle: tr("Words (CJK characters count one each) on every page, in page order."),
  });
}

function tableTitle(best) {
  if (best.lastPage > best.page) return tr("Detected table (pages {from} to {to})", { from: best.page, to: best.lastPage });
  return tr("Detected table (page {n})", { n: best.page });
}

function tableNote(count) {
  if (count > 1) return tr("Found by column alignment of the text, not by PDF tags. A table that continues on the next page counts once. {n} likely tables in this file, the largest is shown.", { n: fmtInt(count) });
  return tr("Found by column alignment of the text, not by PDF tags. A table that continues on the next page counts once.");
}

export function tablesSection(ex) {
  if (ex.tables.length === 0) return [];
  const best = [...ex.tables].sort((a, b) => b.rows.length * b.cols - a.rows.length * a.cols)[0];
  const t = tableForProfile(best);
  return [section("table", "p-table", tableTitle(best), {
    span: 12, columns: t.columns, rows: t.rows, totalRows: t.totalRows, note: tableNote(ex.tables.length),
  })];
}

function fontRows(ex, raw) {
  const rows = [...ex.fonts.entries()].sort((a, b) => b[1] - a[1]).map(([font, chars]) => ({ font, chars }));
  const seen = new Set(rows.map((r) => r.font));
  for (const [name, n] of raw.fonts) if (!seen.has(name)) rows.push({ font: name, chars: null, refs: n });
  return rows.slice(0, 30);
}

export function fontsSection(ex, raw) {
  const rows = fontRows(ex, raw);
  if (rows.length === 0) return null;
  const note = ex.opPages < ex.pages.length ? tr("Characters are counted on the first {n} pages; other names come from the file structure.", { n: ex.opPages }) : tr("Characters per font on all pages.");
  return section("table", "p-fonts", tr("Fonts"), {
    span: 6, columns: [{ key: "font", label: tr("Font"), type: "string" }, { key: "chars", label: tr("Characters"), type: "number", align: "right" }],
    rows: rows.map((r) => ({ font: r.font, chars: r.chars })), totalRows: rows.length, note,
  });
}

const ORIENTATION = { landscape: msg("landscape"), portrait: msg("portrait"), square: msg("square") };

function mm(value) {
  return num(value, { maximumFractionDigits: 1, useGrouping: false });
}

function sizeLabel(s) {
  const vars = { name: s.name, w: mm(s.w), h: mm(s.h), orientation: tr(ORIENTATION[s.orientation]) };
  return s.name === "Custom" ? tr("{w}×{h} mm {orientation}", vars) : tr("{name} {w}×{h} mm {orientation}", vars);
}

function geometrySection(ex) {
  const sizes = [...ex.sizes.values()].sort((a, b) => b.count - a.count);
  if (sizes.length === 0) return null;
  const data = sizes.slice(0, 8).map((s) => ({ label: sizeLabel(s), value: s.count }));
  return section("bar", "p-sizes", tr("Page sizes"), { span: 6, orientation: "h", data, valueLabel: tr("pages") });
}

function annotationsSection(ex) {
  if (ex.annots.size === 0) return null;
  const data = [...ex.annots.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label: label === "Other" ? tr("Other") : label, value }));
  return section("bar", "p-annots", tr("Annotations"), { span: 6, orientation: "h", data, valueLabel: tr("annotations") });
}

export function structureFacts(raw, info, ex, meta) {
  const pairs = [
    ...metaPairs(info, raw),
    { k: tr("Objects in file"), v: raw.scanned ? fmtInt(raw.objects) : tr("not scanned (file too large)") },
    { k: tr("Compressed streams"), v: raw.scanned ? tr("{flate} Flate of {streams} streams", { flate: fmtInt(raw.flate), streams: fmtInt(raw.streams) }) : "" },
    { k: tr("Image streams in file"), v: raw.scanned ? fmtInt(raw.images) : "" },
    { k: tr("Incremental updates"), v: raw.incremental > 0 ? fmtInt(raw.incremental) : "" },
    { k: tr("Attachments"), v: meta.attachments ? fmtInt(meta.attachments) : "" },
  ];
  return pairs.filter((p) => p.v !== "" && p.v !== undefined);
}

/** "2 to web addresses, 1 e-mail, 44 inside the document": only the kinds that exist. */
export function linkBreakdown(ex) {
  const inside = Math.max(0, ex.links - ex.externalLinks - ex.mailLinks - ex.scriptLinks);
  const parts = [];
  if (ex.externalLinks > 0) parts.push(tr("{n} to web addresses", { n: fmtInt(ex.externalLinks) }));
  if (ex.mailLinks > 0) parts.push(tr("{n} e-mail", { n: fmtInt(ex.mailLinks) }));
  if (ex.scriptLinks > 0) parts.push(tr("{n} script", { n: fmtInt(ex.scriptLinks) }));
  if (inside > 0) parts.push(tr("{n} inside the document", { n: fmtInt(inside) }));
  return parts.join(tr(", "));
}

function readingKpi(ex) {
  const hint = ex.cjk > 0 ? tr("{wpm} words or 400 CJK characters per minute", { wpm: WPM }) : tr("{wpm} words per minute", { wpm: WPM });
  return kpi(tr("Reading time"), fmtDuration(readingMinutes(ex.textStats)), { hint });
}

function languageKpi(lang) {
  return kpi(tr("Language"), lang ? tr(lang.label) : tr("Unclear"), { hint: lang && lang.script ? tr("from the writing system") : undefined });
}

function countKpis(ex, lang) {
  const read = ex.pages.length;
  const vars = { n: fmtInt(read) };
  return [
    kpi(tr("Pages"), ex.totalPages || read, { hint: ex.truncated ? tr("{n} read", vars) : undefined }),
    kpi(tr("Words"), ex.words, { hint: ex.truncated ? tr("first {n} pages", vars) : undefined }),
    ...(ex.cjk > 0 ? [kpi(tr("CJK characters"), ex.cjk, { hint: tr("counted per character") })] : []),
    kpi(tr("Characters"), ex.chars, { hint: tr("without whitespace") }),
    readingKpi(ex),
    languageKpi(lang),
  ];
}

export function mainKpis(ex, raw, lang, tablesCount) {
  const s = ex.textStats;
  const read = ex.pages.length;
  const partial = ex.opPages < read;
  return [
    ...countKpis(ex, lang),
    kpi(tr("Likely tables"), tablesCount),
    kpi(tr("Images"), partial ? `${fmtInt(ex.images)}+` : fmtInt(ex.images), { hint: partial ? tr("first {n} pages", { n: ex.opPages }) : undefined }),
    kpi(tr("Links"), ex.links, { hint: linkBreakdown(ex) || undefined }),
    kpi(tr("Words per page"), Math.round(safeDiv(ex.words + ex.cjk, read))),
    ...(s.sentences ? [kpi(tr("Sentences"), s.sentences)] : []),
  ];
}

/** The signature chart of the overview: words per page for a real document, the page's own text map for a one- or two-pager. */
export function overviewHero(ex) {
  if (ex.pages.length >= 3) return "p-wpp";
  return ex.pages.some((p) => p.chars > 0) ? "p-density-grid" : "";
}

export function overviewSections(ex, raw, lang) {
  const tables = tablesSection(ex);
  const out = [section("kpis", "p-kpis", tr("Document at a glance"), { span: 12, items: mainKpis(ex, raw, lang, ex.tables.length) })];
  const wpp = wordsPerPage(ex);
  if (wpp) out.push(wpp);
  const maps = densityHeatmaps(ex);
  const pages = maps.find((m) => m.id === "p-density-pages");
  const grid = maps.find((m) => m.id === "p-density-grid");
  const words = topWords(ex.textStats.freq, 36);
  const wordsSec = words.length ? section("words", "p-words", tr("Most used words"), { span: pages ? 12 : 6, data: words, subtitle: tr("Stop words (English + German) and numbers left out.") }) : null;
  if (pages) out.push(pages);
  if (grid) out.push(grid);
  if (wordsSec) out.push(wordsSec);
  out.push(...tables);
  return out;
}

export function structureSections(ex, raw, info, meta) {
  const out = [];
  const facts = structureFacts(raw, info, ex, meta);
  out.push(section("keyvalue", "p-meta", tr("Metadata and structure"), { span: 6, pairs: facts }));
  const fonts = fontsSection(ex, raw);
  if (fonts) out.push(fonts);
  const geo = geometrySection(ex);
  if (geo) out.push(geo);
  const an = annotationsSection(ex);
  if (an) out.push(an);
  if (meta.outline && meta.outline.length) {
    const root = outlineTree(meta.outline);
    out.push(section("tree", "p-outline", tr("Bookmarks (outline)"), { span: 12, root: { name: root.name, value: root.value, children: root.children }, subtitle: outlineSubtitle(root) }));
  }
  return out;
}

function outlineSubtitle(root) {
  const vars = { n: fmtInt(root.total), shown: fmtInt(root.shown) };
  if (root.total > root.shown) return tr("{n} bookmarks in the document outline. The first {shown} of {n} are listed.", vars);
  return trn(root.total, "{n} bookmark in the document outline.", "{n} bookmarks in the document outline.", vars);
}

export function textTabSections(ex) {
  const { sections } = textSections(ex.textStats, { isCode: false, code: null, encoding: tr("extracted from the PDF text layer"), prefix: "px-" });
  const lang = languageOf(ex.textStats);
  return { lang, sections: sections.filter((s) => s.id !== "px-kpis" && s.id !== "px-words") };
}

export function fmtPaper(size) {
  if (!size) return tr("unknown");
  const name = size.name === "Custom" ? tr("Custom") : size.name;
  return tr("{name} ({w}×{h} mm, {orientation})", { name, w: mm(size.w), h: mm(size.h), orientation: tr(ORIENTATION[size.orientation]) });
}
export { fmtBytes, truncate };
