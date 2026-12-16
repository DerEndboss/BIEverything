// DOCX / PPTX / ODT / ODP / ODS / EPUB: pull the text out of the package, then analyse it like text.

import { unzipSync, strFromU8 } from "fflate";
import { section } from "../../core/profile.js";
import { createAccumulator } from "./textStats.js";
import { textSections } from "./textSections.js";
import { barFocus, peakFocus } from "./signature.js";
import { STOP_ALL, WORD_RE } from "./words.js";
import { docxParagraphs, headingLevel, pptxSlideText, odfParagraphs, xhtmlText, xmlTag, xmlAttr, countOf } from "./officeXml.js";
import { fmtInt, fmtBytes, fmtDuration, plural, withArticle, kpi, truncate, baseName } from "./util.js";

const WPM = 230;
const MAX_PART = 96 * 1024 * 1024;
const MIMES = {
  "application/vnd.oasis.opendocument.text": "odt", "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp", "application/epub+zip": "epub",
};
export const OFFICE_LABEL = { docx: "Word document", pptx: "PowerPoint presentation", xlsx: "Excel workbook", odt: "OpenDocument text", ods: "OpenDocument spreadsheet", odp: "OpenDocument presentation", epub: "EPUB e-book" };

/** Which office-like package is this? Looks at member names first, then the ODF/EPUB mimetype member. */
export function detectPackage(names, mimetype) {
  if (names.has("word/document.xml")) return "docx";
  if (names.has("ppt/presentation.xml")) return "pptx";
  if (names.has("xl/workbook.xml")) return "xlsx";
  const mt = (mimetype || "").trim();
  if (MIMES[mt]) return MIMES[mt];
  if (names.has("content.xml") && names.has("META-INF/manifest.xml")) return "odt";
  return null;
}

/** Reads the wanted parts; parts above `maxPart` bytes are not inflated but reported in `skipped`. */
function readParts(bytes, wanted, maxPart) {
  const skipped = [];
  const raw = unzipSync(bytes, {
    filter: (f) => {
      if (!wanted(f.name)) return false;
      if (f.originalSize > maxPart) { skipped.push({ name: f.name, size: f.originalSize }); return false; }
      return true;
    },
  });
  const out = new Map();
  for (const [k, v] of Object.entries(raw)) out.set(k, strFromU8(v));
  return { parts: out, skipped };
}

function countWords(text) {
  const m = text.match(WORD_RE);
  return m ? m.length : 0;
}

/** Splits paragraphs into chapters at headings: [{label, words}] */
function chaptersByHeading(paras) {
  const levels = paras.filter((p) => p.level > 0).map((p) => p.level);
  const top = levels.length ? Math.min(...levels) : 0;
  const count1 = levels.filter((l) => l === top).length;
  const splitAt = count1 >= 3 ? top : Math.min(top + 1, 3);
  const units = [];
  let cur = { label: "Before the first heading", words: 0 };
  for (const p of paras) {
    if (p.level > 0 && p.level <= splitAt) {
      if (cur.words > 0 || units.length > 0) units.push(cur);
      cur = { label: truncate(p.text, 44), words: 0 };
    }
    cur.words += countWords(p.text);
  }
  units.push(cur);
  return units.filter((u) => u.words > 0).slice(0, 40);
}

function coreProps(parts) {
  const core = parts.get("docProps/core.xml") || "";
  const app = parts.get("docProps/app.xml") || "";
  return {
    title: xmlTag(core, "dc:title"), author: xmlTag(core, "dc:creator"), lastBy: xmlTag(core, "cp:lastModifiedBy"),
    created: xmlTag(core, "dcterms:created"), modified: xmlTag(core, "dcterms:modified"), revision: xmlTag(core, "cp:revision"),
    application: xmlTag(app, "Application"), company: xmlTag(app, "Company"),
    declaredPages: Number(xmlTag(app, "Pages")) || 0, declaredWords: Number(xmlTag(app, "Words")) || 0, declaredSlides: Number(xmlTag(app, "Slides")) || 0,
  };
}

function propPairs(p) {
  return [
    { k: "Title", v: p.title }, { k: "Author", v: p.author }, { k: "Last modified by", v: p.lastBy },
    { k: "Created", v: p.created }, { k: "Modified", v: p.modified }, { k: "Revision", v: p.revision },
    { k: "Application", v: p.application }, { k: "Company", v: p.company },
  ].filter((x) => x.v);
}

// ---------- extractors: each returns {paras:[{text,level}], units, unitLabel, kpis, props, insights, kind} ----------

function extractDocx(parts, names) {
  const doc = parts.get("word/document.xml") || "";
  const raw = docxParagraphs(doc);
  const paras = raw.map((p) => ({ text: p.text, level: headingLevel(p.style) }));
  const props = coreProps(parts);
  const media = [...names].filter((n) => n.startsWith("word/media/")).length;
  const comments = countOf(parts.get("word/comments.xml") || "", /<w:comment\s/g);
  const words = paras.reduce((a, p) => a + countWords(p.text), 0);
  const kpis = [
    kpi("Words", words), kpi("Paragraphs", paras.length), kpi("Headings", paras.filter((p) => p.level > 0).length),
    kpi("Tables", countOf(doc, /<w:tbl>/g)), kpi("Images", media), kpi("Links", countOf(doc, /<w:hyperlink\b/g)),
    kpi("Comments", comments), kpi("Tracked changes", countOf(doc, /<w:(?:ins|del)\s/g)),
  ];
  const insights = [];
  if (props.declaredWords) insights.push({ text: `Word's own counter says ${fmtInt(props.declaredWords)} words; this analysis counted ${fmtInt(words)}.`, tone: "info" });
  if (props.declaredPages) insights.push({ text: `${plural(props.declaredPages, "page")} according to the document properties.`, tone: "info" });
  return { paras, units: chaptersByHeading(paras), unitLabel: "Words per chapter", kpis, props, insights, outline: true, words };
}

function slideNumber(name) { return Number(/(\d+)\.xml$/.exec(name)[1]); }

function extractPptx(parts, names) {
  const slideNames = [...parts.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => slideNumber(a) - slideNumber(b));
  const paras = [];
  const units = [];
  const titles = [];
  slideNames.forEach((n, i) => {
    const ps = pptxSlideText(parts.get(n));
    const words = ps.reduce((a, p) => a + countWords(p), 0);
    units.push({ label: `Slide ${i + 1}`, words });
    titles.push({ slide: i + 1, title: truncate(ps[0] || "(no text)", 80), words });
    for (const t of ps) paras.push({ text: t, level: 0 });
  });
  const notes = [...parts.keys()].filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));
  const notesWords = notes.reduce((a, n) => a + pptxSlideText(parts.get(n)).reduce((b, p) => b + countWords(p), 0), 0);
  const props = coreProps(parts);
  const words = units.reduce((a, u) => a + u.words, 0);
  const media = [...names].filter((n) => n.startsWith("ppt/media/")).length;
  const kpis = [
    kpi("Slides", slideNames.length), kpi("Words", words), kpi("Words per slide", slideNames.length ? Math.round(words / slideNames.length) : 0),
    kpi("Speaker-note words", notesWords), kpi("Images & media", media), kpi("Charts", [...names].filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n)).length),
  ];
  const empty = units.filter((u) => u.words === 0).length;
  const insights = [];
  if (empty > 0) insights.push({ text: `${plural(empty, "slide")} without any text (images or blank).`, tone: "info" });
  const densest = [...units].sort((a, b) => b.words - a.words)[0];
  if (densest && densest.words > 0) insights.push({ text: `Densest slide: ${densest.label} with ${fmtInt(densest.words)} words.`, tone: "info" });
  return { paras, units, unitLabel: "Words per slide", kpis, props, insights, slideTable: titles, words };
}

function odfProps(parts) {
  const meta = parts.get("meta.xml") || "";
  return {
    title: xmlTag(meta, "dc:title"), author: xmlTag(meta, "meta:initial-creator") || xmlTag(meta, "dc:creator"),
    created: xmlTag(meta, "meta:creation-date"), modified: xmlTag(meta, "dc:date"), application: xmlTag(meta, "meta:generator"),
    declaredPages: Number(xmlAttr(meta, "meta:document-statistic", "meta:page-count")) || 0,
    declaredWords: Number(xmlAttr(meta, "meta:document-statistic", "meta:word-count")) || 0,
  };
}

function extractOdf(parts, names, kind) {
  const content = parts.get("content.xml") || "";
  const paras = odfParagraphs(content).map((p) => ({ text: p.text, level: p.level }));
  const props = odfProps(parts);
  const words = paras.reduce((a, p) => a + countWords(p.text), 0);
  const kpis = [kpi("Words", words), kpi("Paragraphs", paras.length), kpi("Headings", paras.filter((p) => p.level > 0).length), kpi("Images", [...names].filter((n) => n.startsWith("Pictures/")).length)];
  let units = chaptersByHeading(paras);
  let unitLabel = "Words per chapter";
  if (kind === "odp") { kpis.unshift(kpi("Slides", countOf(content, /<draw:page\s/g))); units = []; unitLabel = ""; }
  if (kind === "ods") { kpis.unshift(kpi("Sheets", countOf(content, /<table:table\s/g))); units = []; unitLabel = ""; }
  const insights = props.declaredWords ? [{ text: `The file's own statistic says ${fmtInt(props.declaredWords)} words; this analysis counted ${fmtInt(words)}.`, tone: "info" }] : [];
  return { paras, units, unitLabel, kpis, props, insights, outline: kind === "odt", words };
}

function opfPath(parts) {
  const c = parts.get("META-INF/container.xml") || "";
  return xmlAttr(c, "rootfile", "full-path");
}

function extractEpub(parts, names) {
  const opfName = opfPath(parts);
  const opf = parts.get(opfName) || "";
  const dir = opfName.includes("/") ? opfName.slice(0, opfName.lastIndexOf("/") + 1) : "";
  const manifest = new Map();
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = /\bid="([^"]*)"/.exec(m[0]); const href = /\bhref="([^"]*)"/.exec(m[0]);
    if (id && href) manifest.set(id[1], dir + decodeURIComponent(href[1]));
  }
  const spine = [...opf.matchAll(/<itemref\b[^>]*\bidref="([^"]*)"/g)].map((m) => manifest.get(m[1])).filter(Boolean);
  const paras = [];
  const units = [];
  spine.forEach((href, i) => {
    const text = parts.get(href);
    if (text === undefined) return;
    const t = xhtmlText(text);
    const h = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(text);
    const label = h ? truncate(xhtmlText(h[0]).replace(/\s+/g, " "), 44) : truncate(baseName(href), 30) || `Part ${i + 1}`;
    units.push({ label: label || `Part ${i + 1}`, words: countWords(t) });
    for (const line of t.split("\n")) if (line.trim()) paras.push({ text: line.trim(), level: 0 });
  });
  const props = { title: xmlTag(opf, "dc:title"), author: xmlTag(opf, "dc:creator"), language: xmlTag(opf, "dc:language"), publisher: xmlTag(opf, "dc:publisher"), created: xmlTag(opf, "dc:date") };
  const words = units.reduce((a, u) => a + u.words, 0);
  const kpis = [kpi("Words", words), kpi("Chapters / parts", units.length), kpi("Images", [...names].filter((n) => /\.(png|jpe?g|gif|svg|webp)$/i.test(n)).length), kpi("Reading time", fmtDuration(words / WPM))];
  return { paras, units: units.slice(0, 40), unitLabel: "Words per chapter", kpis, props, insights: [], words };
}

function wantedParts(kind) {
  if (kind === "docx") return (n) => /^(word\/(document|comments)\.xml|docProps\/(core|app)\.xml)$/.test(n);
  if (kind === "pptx") return (n) => /^(ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml|docProps\/(core|app)\.xml)$/.test(n);
  if (kind === "epub") return (n) => /\.(xhtml|html|htm|opf|xml)$/i.test(n) && !/\/(nav|toc)\.xhtml$/i.test(n);
  return (n) => n === "content.xml" || n === "meta.xml";
}

export function extractOffice(bytes, names, kind, opts = {}) {
  const { parts, skipped } = readParts(bytes, wantedParts(kind), opts.maxPart ?? MAX_PART);
  const ex = kind === "docx" ? extractDocx(parts, names) : kind === "pptx" ? extractPptx(parts, names) : kind === "epub" ? extractEpub(parts, names) : extractOdf(parts, names, kind);
  return { ...ex, skipped, maxPart: opts.maxPart ?? MAX_PART };
}

function outlineTree(paras) {
  const heads = paras.filter((p) => p.level > 0).slice(0, 300);
  const root = { name: "Document", value: heads.length, children: [] };
  const stack = [{ level: 0, node: root }];
  for (const h of heads) {
    while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
    const node = { name: truncate(h.text, 70), value: 1 };
    (stack[stack.length - 1].node.children ||= []).push(node);
    stack.push({ level: h.level, node });
  }
  return root;
}

function slideTable(rows) {
  return section("table", "o-slides", "Slides", {
    span: 12, columns: [{ key: "slide", label: "Slide", type: "number", align: "right" }, { key: "title", label: "First text on the slide", type: "string" }, { key: "words", label: "Words", type: "number", align: "right" }],
    rows: rows.slice(0, 200), totalRows: rows.length, note: rows.length > 200 ? "First 200 slides shown." : undefined,
  });
}

function unitsSection(ex, kind) {
  if (ex.units.length <= 1) return null;
  const word = kind === "pptx" ? "slide" : "chapter";
  if (ex.units.length > 24) {
    const points = ex.units.map((u, i) => ({ x: i + 1, y: u.words }));
    return section("line", "o-units", ex.unitLabel, {
      span: 12, xType: "linear", xLabel: word, yLabel: "words", area: true,
      series: [{ name: "words", points }], focus: peakFocus(points, `densest ${word}`),
    });
  }
  const data = ex.units.map((u) => ({ label: u.label, value: u.words }));
  return section("bar", "o-units", ex.unitLabel, { span: 12, orientation: "v", valueLabel: "words", data, focus: barFocus(data, `densest ${word}`, 1) });
}

/** Story-tab sections for an extracted office document. */
export function officeSections(ex, kind) {
  const text = ex.paras.map((p) => p.text).join("\n");
  const acc = createAccumulator({ stop: STOP_ALL });
  acc.feed(text, text.length);
  const stats = acc.finish();
  const { lang, sections: textBlock, hero: textHero } = textSections(stats, { isCode: false, code: null, encoding: "extracted text", prefix: "t-", lineWord: "paragraph", ribbon: true, whole: "document" });
  const units = unitsSection(ex, kind);
  const pairs = propPairs(ex.props || {});
  const out = [section("kpis", "o-kpis", `${OFFICE_LABEL[kind] || "Document"} at a glance`, { span: 12, items: ex.kpis }), units];
  if (pairs.length) out.push(section("keyvalue", "o-props", "Document properties", { span: 12, pairs }));
  if (ex.outline && ex.paras.some((p) => p.level > 0)) out.push(section("tree", "o-outline", "Heading outline", { span: 12, root: outlineTree(ex.paras) }));
  if (ex.slideTable && ex.slideTable.length) out.push(slideTable(ex.slideTable));
  out.push(...textBlock.filter((s) => s.id !== "t-kpis"));
  return { sections: out.filter(Boolean), stats, lang, hero: units ? "o-units" : textHero };
}

/** Insight and note for text parts that were too large to read; null when nothing was skipped. */
export function skippedPartsNotice(ex) {
  if (!ex.skipped || ex.skipped.length === 0) return null;
  const biggest = [...ex.skipped].sort((a, b) => b.size - a.size)[0];
  const text = `${biggest.name} is ${fmtBytes(biggest.size)} unpacked, over the ${fmtBytes(ex.maxPart)} read limit: ${ex.skipped.length === 1 ? "that part was" : `${plural(ex.skipped.length, "part")} were`} not read, so the word counts leave ${ex.skipped.length === 1 ? "it" : "them"} out.`;
  return { insight: { text, tone: "warning" }, note: text };
}

export function officeHeadline(ex, kind, stats) {
  const label = OFFICE_LABEL[kind] || "Document";
  if (ex.skipped && ex.skipped.length > 0 && stats.words === 0) return `${withArticle(label)} whose text is too large to read here (${ex.skipped[0].name}, ${fmtBytes(ex.skipped[0].size)} unpacked).`;
  if (stats.words === 0) return `${withArticle(label)} with no extractable text.`;
  const unit = kind === "pptx" ? plural(ex.kpis[0].value, "slide") : `${fmtDuration(stats.words / WPM)} of reading`;
  return `${withArticle(label)} with ${plural(stats.words, "word")}, ${unit}.`;
}
