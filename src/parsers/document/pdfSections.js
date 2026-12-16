// Sections for a PDF that has text.

import { section } from "../../core/profile.js";
import { topWords } from "./words.js";
import { textSections, languageOf, readingMinutes } from "./textSections.js";
import { fmtInt, fmtBytes, fmtDuration, kpi, truncate, plural, safeDiv } from "./util.js";
import { tableForProfile } from "./pdfTables.js";
import { metaPairs, outlineTree } from "./pdfMeta.js";
import { GRID } from "./pdfPages.js";
import { peakFocus } from "./signature.js";

const WPM = 230;

function groupPages(pages, maxRows = 60) {
  if (pages.length <= maxRows) return pages.map((p) => ({ label: `p${p.n}`, bands: p.bands }));
  const size = Math.ceil(pages.length / maxRows);
  const out = [];
  for (let i = 0; i < pages.length; i += size) {
    const slice = pages.slice(i, i + size);
    const bands = slice[0].bands.map((_, b) => slice.reduce((a, p) => a + p.bands[b], 0));
    out.push({ label: `p${slice[0].n}–${slice[slice.length - 1].n}`, bands });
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
    out.push(section("heatmap", "p-density-pages", "Where the text sits, page by page", {
      span: 8, rows: g.map((r) => r.label), cols: bandLabels, values: g.map((r) => r.bands), scale: "sequential", valueLabel: "characters",
      subtitle: `Columns = vertical bands from page top to bottom${ex.pages.length > 60 ? "; pages grouped" : ""}`,
    }));
  }
  const rows = Array.from({ length: GRID.rows }, (_, i) => `${Math.round((i / GRID.rows) * 100)}%`);
  const cols = Array.from({ length: GRID.cols }, (_, i) => `${Math.round((i / GRID.cols) * 100)}%`);
  out.push(section("heatmap", "p-density-grid", ex.pages.length > 1 ? "Text density on the page (all pages stacked)" : "Text density on the page", {
    span: ex.pages.length >= 3 ? 4 : 6, rows, cols, values: ex.grid, scale: "sequential", valueLabel: "characters",
    subtitle: "Rows top to bottom, columns left to right, in % of the page",
  }));
  return out;
}

export function wordsPerPage(ex) {
  const pages = ex.pages;
  if (pages.length === 0) return null;
  if (pages.length < 3) {
    return section("bar", "p-wpp", "Words per page", { span: 6, orientation: "v", data: pages.map((p) => ({ label: `Page ${p.n}`, value: p.words + p.cjk })), valueLabel: "words" });
  }
  const category = pages.length <= 40; // one tick per page instead of 1.5, 2.5, ...
  const points = pages.map((p) => ({ x: category ? String(p.n) : p.n, y: p.words + p.cjk }));
  return section("line", "p-wpp", "Words per page", {
    span: 12, xType: category ? "category" : "linear", xLabel: "page", yLabel: "words", area: true,
    series: [{ name: "words", points }], focus: peakFocus(points, "densest page"),
    subtitle: "Words (CJK characters count one each) on every page, in page order.",
  });
}

export function tablesSection(ex) {
  if (ex.tables.length === 0) return [];
  const best = [...ex.tables].sort((a, b) => b.rows.length * b.cols - a.rows.length * a.cols)[0];
  const t = tableForProfile(best);
  const where = best.lastPage > best.page ? `pages ${best.page} to ${best.lastPage}` : `page ${best.page}`;
  const more = ex.tables.length > 1 ? ` ${plural(ex.tables.length, "likely table")} in this file, the largest is shown.` : "";
  return [section("table", "p-table", `Detected table (${where})`, {
    span: 12, columns: t.columns, rows: t.rows, totalRows: t.totalRows,
    note: `Found by column alignment of the text, not by PDF tags. A table that continues on the next page counts once.${more}`,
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
  const note = ex.opPages < ex.pages.length ? `Characters are counted on the first ${ex.opPages} pages; other names come from the file structure.` : "Characters per font on all pages.";
  return section("table", "p-fonts", "Fonts", {
    span: 6, columns: [{ key: "font", label: "Font", type: "string" }, { key: "chars", label: "Characters", type: "number", align: "right" }],
    rows: rows.map((r) => ({ font: r.font, chars: r.chars })), totalRows: rows.length, note,
  });
}

function geometrySection(ex) {
  const sizes = [...ex.sizes.values()].sort((a, b) => b.count - a.count);
  if (sizes.length === 0) return null;
  const data = sizes.slice(0, 8).map((s) => ({ label: `${s.name === "Custom" ? "" : `${s.name} `}${s.w}×${s.h} mm ${s.orientation}`, value: s.count }));
  return section("bar", "p-sizes", "Page sizes", { span: 6, orientation: "h", data, valueLabel: "pages" });
}

function annotationsSection(ex) {
  if (ex.annots.size === 0) return null;
  const data = [...ex.annots.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  return section("bar", "p-annots", "Annotations", { span: 6, orientation: "h", data, valueLabel: "annotations" });
}

export function structureFacts(raw, info, ex, meta) {
  const pairs = [
    ...metaPairs(info, raw),
    { k: "Objects in file", v: raw.scanned ? fmtInt(raw.objects) : "not scanned (file too large)" },
    { k: "Compressed streams", v: raw.scanned ? `${fmtInt(raw.flate)} Flate of ${fmtInt(raw.streams)} streams` : "" },
    { k: "Image streams in file", v: raw.scanned ? fmtInt(raw.images) : "" },
    { k: "Incremental updates", v: raw.incremental > 0 ? fmtInt(raw.incremental) : "" },
    { k: "Attachments", v: meta.attachments ? fmtInt(meta.attachments) : "" },
  ];
  return pairs.filter((p) => p.v !== "" && p.v !== undefined);
}

/** "2 to web addresses, 1 e-mail, 44 inside the document": only the kinds that exist. */
export function linkBreakdown(ex) {
  const inside = Math.max(0, ex.links - ex.externalLinks - ex.mailLinks - ex.scriptLinks);
  const parts = [];
  if (ex.externalLinks > 0) parts.push(`${fmtInt(ex.externalLinks)} to web addresses`);
  if (ex.mailLinks > 0) parts.push(`${fmtInt(ex.mailLinks)} e-mail`);
  if (ex.scriptLinks > 0) parts.push(`${fmtInt(ex.scriptLinks)} script`);
  if (inside > 0) parts.push(`${fmtInt(inside)} inside the document`);
  return parts.join(", ");
}

function countKpis(ex, lang) {
  const read = ex.pages.length;
  return [
    kpi("Pages", ex.totalPages || read, { hint: ex.truncated ? `${fmtInt(read)} read` : undefined }),
    kpi("Words", ex.words, { hint: ex.truncated ? `first ${fmtInt(read)} pages` : undefined }),
    ...(ex.cjk > 0 ? [kpi("CJK characters", ex.cjk, { hint: "counted per character" })] : []),
    kpi("Characters", ex.chars, { hint: "without whitespace" }),
    kpi("Reading time", fmtDuration(readingMinutes(ex.textStats)), { hint: ex.cjk > 0 ? `${WPM} words or 400 CJK characters per minute` : `${WPM} words per minute` }),
    kpi("Language", lang ? lang.label : "Unclear", { hint: lang && lang.script ? "from the writing system" : undefined }),
  ];
}

export function mainKpis(ex, raw, lang, tablesCount) {
  const s = ex.textStats;
  const read = ex.pages.length;
  const partial = ex.opPages < read;
  return [
    ...countKpis(ex, lang),
    kpi("Likely tables", tablesCount),
    kpi("Images", partial ? `${fmtInt(ex.images)}+` : fmtInt(ex.images), { hint: partial ? `first ${ex.opPages} pages` : undefined }),
    kpi("Links", ex.links, { hint: linkBreakdown(ex) || undefined }),
    kpi("Words per page", Math.round(safeDiv(ex.words + ex.cjk, read))),
    ...(s.sentences ? [kpi("Sentences", s.sentences)] : []),
  ];
}

/** The signature chart of the overview: words per page for a real document, the page's own text map for a one- or two-pager. */
export function overviewHero(ex) {
  if (ex.pages.length >= 3) return "p-wpp";
  return ex.pages.some((p) => p.chars > 0) ? "p-density-grid" : "";
}

export function overviewSections(ex, raw, lang) {
  const tables = tablesSection(ex);
  const out = [section("kpis", "p-kpis", "Document at a glance", { span: 12, items: mainKpis(ex, raw, lang, ex.tables.length) })];
  const wpp = wordsPerPage(ex);
  if (wpp) out.push(wpp);
  const maps = densityHeatmaps(ex);
  const pages = maps.find((m) => m.id === "p-density-pages");
  const grid = maps.find((m) => m.id === "p-density-grid");
  const words = topWords(ex.textStats.freq, 36);
  const wordsSec = words.length ? section("words", "p-words", "Most used words", { span: pages ? 12 : 6, data: words, subtitle: "Stop words (English + German) and numbers left out." }) : null;
  if (pages) out.push(pages);
  if (grid) out.push(grid);
  if (wordsSec) out.push(wordsSec);
  out.push(...tables);
  return out;
}

export function structureSections(ex, raw, info, meta) {
  const out = [];
  const facts = structureFacts(raw, info, ex, meta);
  out.push(section("keyvalue", "p-meta", "Metadata and structure", { span: 6, pairs: facts }));
  const fonts = fontsSection(ex, raw);
  if (fonts) out.push(fonts);
  const geo = geometrySection(ex);
  if (geo) out.push(geo);
  const an = annotationsSection(ex);
  if (an) out.push(an);
  if (meta.outline && meta.outline.length) {
    const root = outlineTree(meta.outline);
    const cut = root.total > root.shown ? ` The first ${fmtInt(root.shown)} of ${fmtInt(root.total)} are listed.` : "";
    out.push(section("tree", "p-outline", "Bookmarks (outline)", { span: 12, root: { name: root.name, value: root.value, children: root.children }, subtitle: `${plural(root.total, "bookmark")} in the document outline.${cut}` }));
  }
  return out;
}

export function textTabSections(ex) {
  const { sections } = textSections(ex.textStats, { isCode: false, code: null, encoding: "extracted from the PDF text layer", prefix: "px-" });
  const lang = languageOf(ex.textStats);
  return { lang, sections: sections.filter((s) => s.id !== "px-kpis" && s.id !== "px-words") };
}

export function fmtPaper(size) { return size ? `${size.name === "Custom" ? "Custom" : size.name} (${size.w}×${size.h} mm, ${size.orientation})` : "unknown"; }
export { fmtBytes, truncate };
