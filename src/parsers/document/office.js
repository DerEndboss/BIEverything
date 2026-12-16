// DOCX / PPTX / ODT / ODP / ODS / EPUB: pull the text out of the package, then analyse it like text.

import { unzipSync, strFromU8 } from "fflate";
import { section } from "../../core/profile.js";
import { tr, trn, msg } from "../../i18n/core.js";
import { createAccumulator } from "./textStats.js";
import { textSections } from "./textSections.js";
import { barFocus, peakFocus } from "./signature.js";
import { STOP_ALL, WORD_RE } from "./words.js";
import { docxParagraphs, headingLevel, pptxSlideText, odfParagraphs, xhtmlText, xmlTag, xmlAttr, countOf } from "./officeXml.js";
import { fmtInt, fmtBytes, fmtDuration, namedLabel, kpi, truncate, baseName } from "./util.js";

const WPM = 230;
const MAX_PART = 96 * 1024 * 1024;
const MIMES = {
  "application/vnd.oasis.opendocument.text": "odt", "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp", "application/epub+zip": "epub",
};
export const OFFICE_LABEL = { docx: msg("Word document"), pptx: msg("PowerPoint presentation"), xlsx: msg("Excel workbook"), odt: msg("OpenDocument text"), ods: msg("OpenDocument spreadsheet"), odp: msg("OpenDocument presentation"), epub: msg("EPUB e-book") };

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
  let cur = { label: tr("Before the first heading"), words: 0 };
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
    { k: tr("Title"), v: p.title }, { k: tr("Author"), v: p.author }, { k: tr("Last modified by"), v: p.lastBy },
    { k: tr("Created"), v: p.created }, { k: tr("Modified"), v: p.modified }, { k: tr("Revision"), v: p.revision },
    { k: tr("Application"), v: p.application }, { k: tr("Company"), v: p.company },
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
    kpi(tr("Words"), words), kpi(tr("Paragraphs"), paras.length), kpi(tr("Headings"), paras.filter((p) => p.level > 0).length),
    kpi(tr("Tables"), countOf(doc, /<w:tbl>/g)), kpi(tr("Images"), media), kpi(tr("Links"), countOf(doc, /<w:hyperlink\b/g)),
    kpi(tr("Comments"), comments), kpi(tr("Tracked changes"), countOf(doc, /<w:(?:ins|del)\s/g)),
  ];
  const insights = [];
  if (props.declaredWords) insights.push({ text: tr("Word's own counter says {declared} words; this analysis counted {words}.", { declared: fmtInt(props.declaredWords), words: fmtInt(words) }), tone: "info" });
  if (props.declaredPages) insights.push({ text: trn(props.declaredPages, "{n} page according to the document properties.", "{n} pages according to the document properties.", { n: fmtInt(props.declaredPages) }), tone: "info" });
  return { paras, units: chaptersByHeading(paras), unitLabel: tr("Words per chapter"), kpis, props, insights, outline: true, words };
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
    units.push({ label: tr("Slide {n}", { n: i + 1 }), words });
    titles.push({ slide: i + 1, title: truncate(ps[0] || tr("(no text)"), 80), words });
    for (const t of ps) paras.push({ text: t, level: 0 });
  });
  const notes = [...parts.keys()].filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));
  const notesWords = notes.reduce((a, n) => a + pptxSlideText(parts.get(n)).reduce((b, p) => b + countWords(p), 0), 0);
  const props = coreProps(parts);
  const words = units.reduce((a, u) => a + u.words, 0);
  const media = [...names].filter((n) => n.startsWith("ppt/media/")).length;
  const kpis = [
    kpi(tr("Slides"), slideNames.length), kpi(tr("Words"), words), kpi(tr("Words per slide"), slideNames.length ? Math.round(words / slideNames.length) : 0),
    kpi(tr("Speaker-note words"), notesWords), kpi(tr("Images & media"), media), kpi(tr("Charts"), [...names].filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n)).length),
  ];
  const empty = units.filter((u) => u.words === 0).length;
  const insights = [];
  if (empty > 0) insights.push({ text: trn(empty, "{n} slide without any text (images or blank).", "{n} slides without any text (images or blank).", { n: fmtInt(empty) }), tone: "info" });
  const densest = [...units].sort((a, b) => b.words - a.words)[0];
  if (densest && densest.words > 0) insights.push({ text: tr("Densest slide: {label} with {n} words.", { label: densest.label, n: fmtInt(densest.words) }), tone: "info" });
  return { paras, units, unitLabel: tr("Words per slide"), kpis, props, insights, slideTable: titles, words };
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
  const kpis = [kpi(tr("Words"), words), kpi(tr("Paragraphs"), paras.length), kpi(tr("Headings"), paras.filter((p) => p.level > 0).length), kpi(tr("Images"), [...names].filter((n) => n.startsWith("Pictures/")).length)];
  let units = chaptersByHeading(paras);
  let unitLabel = tr("Words per chapter");
  if (kind === "odp") { kpis.unshift(kpi(tr("Slides"), countOf(content, /<draw:page\s/g))); units = []; unitLabel = ""; }
  if (kind === "ods") { kpis.unshift(kpi(tr("Sheets"), countOf(content, /<table:table\s/g))); units = []; unitLabel = ""; }
  const insights = props.declaredWords ? [{ text: tr("The file's own statistic says {declared} words; this analysis counted {words}.", { declared: fmtInt(props.declaredWords), words: fmtInt(words) }), tone: "info" }] : [];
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
    const label = h ? truncate(xhtmlText(h[0]).replace(/\s+/g, " "), 44) : truncate(baseName(href), 30) || tr("Part {n}", { n: i + 1 });
    units.push({ label: label || tr("Part {n}", { n: i + 1 }), words: countWords(t) });
    for (const line of t.split("\n")) if (line.trim()) paras.push({ text: line.trim(), level: 0 });
  });
  const props = { title: xmlTag(opf, "dc:title"), author: xmlTag(opf, "dc:creator"), language: xmlTag(opf, "dc:language"), publisher: xmlTag(opf, "dc:publisher"), created: xmlTag(opf, "dc:date") };
  const words = units.reduce((a, u) => a + u.words, 0);
  const kpis = [kpi(tr("Words"), words), kpi(tr("Chapters / parts"), units.length), kpi(tr("Images"), [...names].filter((n) => /\.(png|jpe?g|gif|svg|webp)$/i.test(n)).length), kpi(tr("Reading time"), fmtDuration(words / WPM))];
  return { paras, units: units.slice(0, 40), unitLabel: tr("Words per chapter"), kpis, props, insights: [], words };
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
  const root = { name: tr("Document"), value: heads.length, children: [] };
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
  return section("table", "o-slides", tr("Slides"), {
    span: 12, columns: [{ key: "slide", label: tr("Slide"), type: "number", align: "right" }, { key: "title", label: tr("First text on the slide"), type: "string" }, { key: "words", label: tr("Words"), type: "number", align: "right" }],
    rows: rows.slice(0, 200), totalRows: rows.length, note: rows.length > 200 ? tr("First 200 slides shown.") : undefined,
  });
}

function unitWords(kind) {
  if (kind === "pptx") return { axis: tr("slide"), densest: tr("densest slide") };
  return { axis: tr("chapter"), densest: tr("densest chapter") };
}

function unitsSection(ex, kind) {
  if (ex.units.length <= 1) return null;
  const word = unitWords(kind);
  if (ex.units.length > 24) {
    const points = ex.units.map((u, i) => ({ x: i + 1, y: u.words }));
    return section("line", "o-units", ex.unitLabel, {
      span: 12, xType: "linear", xLabel: word.axis, yLabel: tr("words"), area: true,
      series: [{ name: tr("words"), points }], focus: peakFocus(points, word.densest),
    });
  }
  const data = ex.units.map((u) => ({ label: u.label, value: u.words }));
  return section("bar", "o-units", ex.unitLabel, { span: 12, orientation: "v", valueLabel: tr("words"), data, focus: barFocus(data, word.densest, 1) });
}

/** Story-tab sections for an extracted office document. */
export function officeSections(ex, kind) {
  const text = ex.paras.map((p) => p.text).join("\n");
  const acc = createAccumulator({ stop: STOP_ALL });
  acc.feed(text, text.length);
  const stats = acc.finish();
  const { lang, sections: textBlock, hero: textHero } = textSections(stats, { isCode: false, code: null, encoding: tr("extracted text"), prefix: "t-", lineWord: "paragraph", ribbon: true, whole: "document" });
  const units = unitsSection(ex, kind);
  const pairs = propPairs(ex.props || {});
  const out = [section("kpis", "o-kpis", tr("{label} at a glance", { label: tr(OFFICE_LABEL[kind] || msg("Document")) }), { span: 12, items: ex.kpis }), units];
  if (pairs.length) out.push(section("keyvalue", "o-props", tr("Document properties"), { span: 12, pairs }));
  if (ex.outline && ex.paras.some((p) => p.level > 0)) out.push(section("tree", "o-outline", tr("Heading outline"), { span: 12, root: outlineTree(ex.paras) }));
  if (ex.slideTable && ex.slideTable.length) out.push(slideTable(ex.slideTable));
  out.push(...textBlock.filter((s) => s.id !== "t-kpis"));
  return { sections: out.filter(Boolean), stats, lang, hero: units ? "o-units" : textHero };
}

/** Insight and note for text parts that were too large to read; null when nothing was skipped. */
export function skippedPartsNotice(ex) {
  if (!ex.skipped || ex.skipped.length === 0) return null;
  const biggest = [...ex.skipped].sort((a, b) => b.size - a.size)[0];
  const count = ex.skipped.length;
  const text = trn(count, "{name} is {size} unpacked, over the {limit} read limit: that part was not read, so the word counts leave it out.", "{name} is {size} unpacked, over the {limit} read limit: {n} parts were not read, so the word counts leave them out.", { name: biggest.name, size: fmtBytes(biggest.size), limit: fmtBytes(ex.maxPart), n: fmtInt(count) });
  return { insight: { text, tone: "warning" }, note: text };
}

export function officeHeadline(ex, kind, stats) {
  const label = namedLabel(OFFICE_LABEL[kind] || msg("Document"));
  if (stats.words === 0) return noTextHeadline(ex, label);
  const vars = { label, words: trn(stats.words, "{n} word", "{n} words", { n: fmtInt(stats.words) }) };
  if (kind !== "pptx") return tr("{label} with {words}, {time} of reading.", { ...vars, time: fmtDuration(stats.words / WPM) });
  const slides = ex.kpis[0].value;
  return tr("{label} with {words}, {slides}.", { ...vars, slides: trn(slides, "{n} slide", "{n} slides", { n: fmtInt(slides) }) });
}

function noTextHeadline(ex, label) {
  if (ex.skipped && ex.skipped.length > 0) return tr("{label} whose text is too large to read here ({name}, {size} unpacked).", { label, name: ex.skipped[0].name, size: fmtBytes(ex.skipped[0].size) });
  return tr("{label} with no extractable text.", { label });
}
