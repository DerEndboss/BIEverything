// Text-like files: prose, source code, JSON, XML, HTML, Markdown, YAML, INI/TOML, logs.

import { section } from "../../core/profile.js";
import { tr, trn, msg, fixed } from "../../i18n/core.js";
import { createAccumulator } from "./textStats.js";
import { readIntoAccumulator, MAX_SCAN_BYTES } from "./textRead.js";
import { textSections, textNotes, readingMinutes, lengthRibbon } from "./textSections.js";
import { decideFormat, STRUCTURED_FORMATS, FORMAT_LABEL } from "./textFormat.js";
import { createCodeHook } from "./code.js";
import { createLogHook, logSections } from "./log.js";
import { analyzeJson, analyzeKeyFile, analyzeMarkdown, shownPath } from "./structure.js";
import { scanMarkup, xmlSections, htmlSections } from "./markup.js";
import { STOP_CODE, STOP_ALL, topWords } from "./words.js";
import { fmtInt, fmtDuration, fmtPct, readBytes, safeDiv, MB, progress } from "./util.js";

const COLLECT_MAX = 64 * MB;

/** One decimal for display: rounded like toFixed, written with the locale's decimal separator. */
const oneDecimal = (x) => fixed(Number(x.toFixed(1)), 1);

// Counted phrases that fill the placeholders of the sentences below.
const linesPhrase = (n) => trn(n, "{n} line", "{n} lines", { n: fmtInt(n) });
const wordsPhrase = (n) => trn(n, "{n} word", "{n} words", { n: fmtInt(n) });
const cjkPhrase = (n) => trn(n, "{n} CJK character", "{n} CJK characters", { n: fmtInt(n) });
const valuesPhrase = (n) => trn(n, "{n} value", "{n} values", { n: fmtInt(n) });
const levelsPhrase = (n) => trn(n, "{n} level", "{n} levels", { n: fmtInt(n) });
const keysPhrase = (n) => trn(n, "{n} key", "{n} keys", { n: fmtInt(n) });
const distinctKeysPhrase = (n) => trn(n, "{n} distinct key", "{n} distinct keys", { n: fmtInt(n) });
const headingsPhrase = (n) => trn(n, "{n} heading", "{n} headings", { n: fmtInt(n) });
const linksPhrase = (n) => trn(n, "{n} link", "{n} links", { n: fmtInt(n) });
const imagesPhrase = (n) => trn(n, "{n} image", "{n} images", { n: fmtInt(n) });
const codeBlocksPhrase = (n) => trn(n, "{n} code block", "{n} code blocks", { n: fmtInt(n) });
const elementsPhrase = (n) => trn(n, "{n} element", "{n} elements", { n: fmtInt(n) });
const errorsPhrase = (n) => trn(n, "{n} error", "{n} errors", { n: fmtInt(n) });
const warningsPhrase = (n) => trn(n, "{n} warning", "{n} warnings", { n: fmtInt(n) });

function newAccumulatorFor(format, lang, logHook) {
  const hooks = [];
  let codeHook = null;
  if (format === "code" && lang) { codeHook = createCodeHook(lang); hooks.push(codeHook); }
  if (logHook) hooks.push(logHook);
  const stop = format === "code" ? STOP_CODE : STOP_ALL;
  return { acc: createAccumulator({ hooks, stop }), codeHook };
}

function proseStats(text) {
  const acc = createAccumulator({ stop: STOP_ALL });
  acc.feed(text, text.length);
  return acc.finish();
}

function emptyTextCallout(stats) {
  return section("callout", "t-empty", tr("Whitespace only"), {
    span: 12, tone: "fun", headline: tr("{bytes} bytes and not a single word.", { bytes: fmtInt(stats.bytes) }),
    body: trn(stats.lines, "The file decodes as text, but it holds {n} line of nothing but whitespace: 0 words, 0 letters, 0 digits.", "The file decodes as text, but it holds {n} lines of nothing but whitespace: 0 words, 0 letters, 0 digits.", { n: fmtInt(stats.lines) }),
  });
}

function rawTextBlock(stats, format, code, read, prefix, machine = false, ribbon = false) {
  const { lang: guess, sections, hero } = textSections(stats, { isCode: format === "code", code, encoding: read.encoding, prefix, machine, ribbon, wordsBar: !machine });
  return { guess, sections, hero };
}

function sizeOfText(stats) {
  if (stats.cjkChars === 0) return wordsPhrase(stats.words);
  if (stats.words === 0) return cjkPhrase(stats.cjkChars);
  return tr("{words} and {characters}", { words: wordsPhrase(stats.words), characters: cjkPhrase(stats.cjkChars) });
}

const TEXT_HEADLINE = {
  en: msg("An English text of {size}, about {time} of reading across {lines}."),
  de: msg("A German text of {size}, about {time} of reading across {lines}."),
  ja: msg("A Japanese text of {size}, about {time} of reading across {lines}."),
  ko: msg("A Korean text of {size}, about {time} of reading across {lines}."),
  zh: msg("A Chinese text of {size}, about {time} of reading across {lines}."),
};

function proseHeadline(stats, guess) {
  const time = fmtDuration(readingMinutes(stats));
  const lines = linesPhrase(stats.lines);
  if (stats.words === 1 && stats.cjkChars === 0) return tr("A one-word text, about {time} of reading, on {lines}.", { time, lines });
  const vars = { size: sizeOfText(stats), time, lines };
  const known = guess && !guess.unidentified ? TEXT_HEADLINE[guess.code] : null;
  return known ? tr(known, vars) : tr("A text of {size}, about {time} of reading across {lines}.", vars);
}

const LANGUAGE_INSIGHT = {
  ja: msg("Written in Japanese ({share} of the letters are Japanese script)."),
  ko: msg("Written in Korean ({share} of the letters are Korean script)."),
  zh: msg("Written in Chinese ({share} of the letters are Chinese script)."),
  en: msg("Reads like English ({share} of the words are English stop words)."),
  de: msg("Reads like German ({share} of the words are German stop words)."),
};

function languageInsight(guess) {
  const share = fmtPct(guess.share);
  if (guess.unidentified) return { text: tr("Written in {script} ({share} of the letters); the language itself is not identified.", { script: guess.label, share }), tone: "info" };
  return { text: tr(LANGUAGE_INSIGHT[guess.code], { share }), tone: "info" };
}

function distinctWordsText(stats) {
  const vars = { n: fmtInt(stats.freq.size) };
  return stats.sampled ? tr("{n} distinct content words in the sampled part.", vars) : tr("{n} distinct content words.", vars);
}

function proseInsights(stats, guess) {
  const out = [];
  if (guess) out.push(languageInsight(guess));
  if (stats.maxLen > 400 && stats.lines > 1) out.push({ text: tr("The longest line has {length} characters, {ratio}× the median line.", { length: fmtInt(stats.maxLen), ratio: fmtInt(Math.round(stats.maxLen / Math.max(1, stats.medianLen))) }), tone: "info" });
  if (stats.sentences > 0 && stats.sampledWords > 0) out.push({ text: tr("Average sentence: {words} words.", { words: oneDecimal(stats.sampledWords / stats.sentences) }), tone: "info" });
  if (stats.freq.size > 0) out.push({ text: distinctWordsText(stats), tone: "info" });
  const lead = topWords(stats.freq, 1)[0];
  if (lead && lead.count >= 3) out.push({ text: tr("Most used word: \"{word}\", {count} times.", { word: lead.word, count: fmtInt(lead.count) }), tone: "info" });
  return out;
}

function codeHeadline(stats, code, lang) {
  const total = code.code + code.comment;
  return tr("{language} source with {lines} lines of code and {share} comments.", { language: lang.name, lines: fmtInt(code.code), share: fmtPct(safeDiv(code.comment, total), 1) });
}

function longestLineInsight(stats) {
  const vars = { length: fmtInt(stats.maxLen) };
  if (stats.maxLen > 1000) return { text: tr("Longest line: {length} characters (minified or generated?).", vars), tone: "warning" };
  return { text: tr("Longest line: {length} characters.", vars), tone: "info" };
}

function codeInsights(stats, code, lang) {
  const out = [{ text: tr("{code} code, {comment} comment and {blank} blank lines in {language}.", { code: fmtInt(code.code), comment: fmtInt(code.comment), blank: fmtInt(code.blank), language: lang.name }), tone: "info" }];
  const total = code.code + code.comment;
  if (total > 20 && code.comment === 0) out.push({ text: tr("Not one comment line in this file."), tone: "fun" });
  else if (safeDiv(code.comment, total) > 0.4) out.push({ text: tr("Heavily documented: more than 40% of the lines are comments."), tone: "good" });
  if (stats.maxLen > 200) out.push(longestLineInsight(stats));
  return out;
}

function isWhitespaceOnly(stats) {
  return stats.words === 0 && stats.cjkChars === 0 && stats.chars > 0 && stats.classes[2].value === stats.chars;
}

function proseTab(stats, ctxInfo) {
  const { format, lang, code, read, machine } = ctxInfo;
  const block = rawTextBlock(stats, format, code, read, "", machine, !machine);
  const isCode = format === "code" && lang;
  const blank = isWhitespaceOnly(stats);
  const headline = isCode ? codeHeadline(stats, code, lang) : blank ? tr("Whitespace only: {bytes} bytes and not a single word.", { bytes: fmtInt(stats.bytes) }) : proseHeadline(stats, block.guess);
  const insights = isCode ? codeInsights(stats, code, lang) : proseInsights(stats, block.guess);
  const sections = blank ? [emptyTextCallout(stats), ...block.sections] : block.sections;
  const measure = stats.cjkChars > 0 && stats.words === 0 ? cjkPhrase(stats.cjkChars) : wordsPhrase(stats.words);
  return { headline, insights, heroSection: block.hero || undefined, tabs: [{ id: "story", title: tr("Overview"), sections }], subtitle: isCode ? `${lang.name} · ${linesPhrase(stats.lines)}` : `${tr(FORMAT_LABEL[format])} · ${measure}` };
}

function sourceTab(stats, ctxInfo) {
  const block = rawTextBlock(stats, "prose", null, ctxInfo.read, "s-", true);
  const sections = block.sections.filter((s) => s.id !== "s-words");
  return { id: "source", title: tr("Source text"), sections };
}

const JSON_SINGLE = {
  string: msg("A JSON document that holds a single string."),
  number: msg("A JSON document that holds a single number."),
  boolean: msg("A JSON document that holds a single boolean."),
  null: msg("A JSON document that holds a single null."),
  object: msg("An empty JSON object."),
  array: msg("An empty JSON array."),
};

function jsonArrayHeadline(r, vars) {
  const st = r.st;
  const n = st.biggestArray.name === "root" ? st.biggestArray.len : r.rootLength || 0;
  const all = { ...vars, items: trn(n, "{n} item", "{n} items", { n: fmtInt(n) }) };
  return st.truncated ? tr("The first part of a JSON array of {items} with {values}, {keys} and {levels} of nesting.", all) : tr("A JSON array of {items} with {values}, {keys} and {levels} of nesting.", all);
}

function jsonHeadline(r) {
  const st = r.st;
  if (st.nodes === 1) return tr(JSON_SINGLE[r.top]);
  const vars = { values: valuesPhrase(st.nodes), keys: distinctKeysPhrase(st.keys.size), levels: levelsPhrase(st.maxDepth) };
  if (r.top === "array") return jsonArrayHeadline(r, vars);
  return st.truncated ? tr("The first part of a JSON object with {values}, {keys} and {levels} of nesting.", vars) : tr("A JSON object with {values}, {keys} and {levels} of nesting.", vars);
}

function jsonInsights(st) {
  const t = st.types;
  const insights = [
    { text: tr("{strings}, {numbers}, {booleans}, {nulls}.", { strings: trn(t.string, "{n} string", "{n} strings", { n: fmtInt(t.string) }), numbers: trn(t.number, "{n} number", "{n} numbers", { n: fmtInt(t.number) }), booleans: trn(t.boolean, "{n} boolean", "{n} booleans", { n: fmtInt(t.boolean) }), nulls: trn(t.null, "{n} null", "{n} nulls", { n: fmtInt(t.null) }) }), tone: "info" },
    { text: tr("Deepest nesting: {levels}.", { levels: levelsPhrase(st.maxDepth) }), tone: "info" },
  ];
  if (st.truncated) insights.unshift({ text: tr("Only the first {n} values were counted; the document is larger.", { n: fmtInt(st.nodes) }), tone: "warning" });
  if (st.biggestArray.len > 0) insights.push({ text: tr("Biggest array: {n} items at \"{name}\".", { n: fmtInt(st.biggestArray.len), name: shownPath(st.biggestArray.name) }), tone: "info" });
  if (t.null > st.nodes * 0.2) insights.push({ text: tr("{share} of all values are null.", { share: fmtPct(t.null / st.nodes) }), tone: "warning" });
  return insights;
}

function jsonProfile(stats, ctxInfo) {
  const { text, read } = ctxInfo;
  const r = text ? analyzeJson(text) : { ok: false, error: tr("Too large to parse in the browser (over 64 MB).") };
  if (!r.ok && ctxInfo.tentative) return proseTab(stats, { ...ctxInfo, format: "prose" });
  if (!r.ok) {
    const callout = section("callout", "j-bad", tr("Not valid JSON"), {
      span: 12, tone: "warning", headline: tr("This looks like JSON but does not parse."),
      body: tr("{error} The text analysis below still works on the raw characters.", { error: r.error }),
    });
    const base = proseTab(stats, { ...ctxInfo, format: "prose" });
    base.tabs[0].sections.unshift(callout);
    return { ...base, headline: tr("Looks like JSON, but it is not valid JSON."), subtitle: tr("Invalid JSON · {lines}", { lines: linesPhrase(stats.lines) }), notes: [] };
  }
  return {
    headline: jsonHeadline(r), insights: jsonInsights(r.st), subtitle: tr("JSON · {n} values · depth {depth}", { n: fmtInt(r.st.nodes), depth: r.st.maxDepth }), notes: r.notes, heroSection: r.hero || undefined,
    tabs: [{ id: "story", title: tr("Structure"), sections: r.sections }, sourceTab(stats, { read })],
  };
}

function keyFileHeadline(format, r) {
  const vars = { format: FORMAT_LABEL[format], keys: keysPhrase(r.keys), levels: levelsPhrase(r.depth) };
  if (format === "ini") return r.depth > 1 ? tr("A Config file with {keys} nested {levels} deep.", vars) : tr("A Config file with {keys}.", vars);
  return r.depth > 1 ? tr("A {format} with {keys} nested {levels} deep.", vars) : tr("A {format} with {keys}.", vars);
}

function keyFileProfile(stats, ctxInfo, format) {
  const r = analyzeKeyFile(ctxInfo.text || "", format);
  return {
    headline: keyFileHeadline(format, r),
    insights: [{ text: tr("{keys} across {lines}.", { keys: keysPhrase(r.keys), lines: linesPhrase(stats.lines) }), tone: "info" }],
    subtitle: tr("{format} · {n} keys", { format: format.toUpperCase(), n: fmtInt(r.keys) }), notes: r.notes,
    tabs: [{ id: "story", title: tr("Structure"), sections: r.sections }, sourceTab(stats, ctxInfo)],
  };
}

function structureInsight(md) {
  const parts = [[md.headings, headingsPhrase], [md.links, linksPhrase], [md.images, imagesPhrase], [md.codeBlocks, codeBlocksPhrase]].filter(([n]) => n > 0).map(([n, phrase]) => phrase(n));
  return { text: parts.length ? tr("{list}.", { list: parts.join(tr(", ")) }) : tr("No headings, links or code blocks: plain running text."), tone: "info" };
}

function markdownInsights(md, prose, lang) {
  return [
    structureInsight(md),
    ...(md.frontMatter ? [{ text: tr("Starts with YAML front matter."), tone: "info" }] : []),
    ...(lang ? [{ text: tr("Prose reads as {language}.", { language: lang.label }), tone: "info" }] : []),
    ...proseInsights(prose, null),
  ];
}

function markdownProfile(stats, ctxInfo) {
  const md = analyzeMarkdown(ctxInfo.text || "");
  const prose = proseStats(md.prose);
  const block = textSections(prose, { isCode: false, code: null, encoding: ctxInfo.read.encoding, prefix: "p-", wordsBar: md.plain });
  const headline = tr("A Markdown document of {words}, {headings}, about {time} of reading.", { words: wordsPhrase(prose.words), headings: headingsPhrase(md.headings), time: fmtDuration(readingMinutes(prose)) });
  const insights = markdownInsights(md, prose, block.lang);
  const common = {
    headline, insights, subtitle: `Markdown · ${wordsPhrase(prose.words)}`,
    notes: [tr("Words, language and reading time exclude code blocks, inline code, link targets and front matter.")],
  };
  if (md.plain && block.hero) return { ...common, heroSection: block.hero, tabs: [{ id: "story", title: tr("Overview"), sections: plainMarkdownSections(block, md) }, sourceTab(stats, ctxInfo)] };
  const strip = md.hero ? null : lengthRibbon(stats, "m-");
  if (strip) md.sections.splice(1, 0, strip);
  return {
    ...common, heroSection: md.hero || (strip ? strip.id : undefined),
    tabs: [{ id: "story", title: tr("Structure"), sections: md.sections }, { id: "words", title: tr("Words"), sections: block.sections }, sourceTab(stats, ctxInfo)],
  };
}

/** Running text leads with its words; the few structure tiles that are not zero follow the prose tiles. */
function plainMarkdownSections(block, md) {
  const out = [...block.sections];
  const tiles = md.sections.find((s) => s.id === "m-kpis");
  if (tiles) out.splice(1, 0, { ...tiles, title: tr("Markdown elements") });
  return out;
}

function markupHeadline(st, prose, html) {
  const elements = elementsPhrase(st.elements);
  if (!html) return tr("An XML document with {elements} across {tags}, {levels} deep.", { elements, tags: trn(st.tags.size, "{n} distinct tag", "{n} distinct tags", { n: fmtInt(st.tags.size) }), levels: levelsPhrase(st.maxDepth) });
  const vars = { elements, links: linksPhrase(st.linkTotal), words: trn(prose.words, "{n} visible word", "{n} visible words", { n: fmtInt(prose.words) }) };
  if (!st.title) return tr("An HTML page with {elements}, {links} and {words}.", vars);
  return tr("\"{title}\": An HTML page with {elements}, {links} and {words}.", { ...vars, title: st.title.slice(0, 80) });
}

function markupInsights(st, html) {
  const out = [{ text: tr("{elements}, {attributes}, depth {depth}.", { elements: elementsPhrase(st.elements), attributes: trn(st.attrs, "{n} attribute", "{n} attributes", { n: fmtInt(st.attrs) }), depth: st.maxDepth }), tone: "info" }];
  if (html && st.imagesNoAlt > 0) out.push({ text: trn(st.imagesNoAlt, "{n} image without alt text.", "{n} images without alt text.", { n: fmtInt(st.imagesNoAlt) }), tone: "warning" });
  if (html && st.scripts > 0) out.push({ text: trn(st.scripts, "{n} script tag on the page.", "{n} script tags on the page.", { n: fmtInt(st.scripts) }), tone: "info" });
  return out;
}

function markupNotes(st, html) {
  const notes = [];
  if (st.overflow) notes.push(tr("The element tree shows the first 3,000 distinct paths; element, tag and depth counts cover the whole document."));
  if (st.budgetHit) notes.push(tr("The tag reader gave up on unusually malformed markup; everything after that point was treated as plain text."));
  if (st.textLen >= 6 * MB) notes.push(tr("Word statistics use the first 6 MB of text content."));
  if (html) notes.push(tr("HTML is scanned with a tolerant tag reader, not a full browser parser; script and style bodies are skipped."));
  return notes;
}

function markupProfile(stats, ctxInfo, html) {
  const st = scanMarkup(ctxInfo.text || "", html);
  const prose = proseStats(st.text.join("\n"));
  const textBlock = textSections(prose, { isCode: false, code: null, encoding: ctxInfo.read.encoding, prefix: "p-" });
  const tabs = [{ id: "story", title: tr("Structure"), sections: html ? htmlSections(st) : xmlSections(st) }];
  if (prose.words > 0) tabs.push({ id: "words", title: html ? tr("Visible text") : tr("Text content"), sections: textBlock.sections });
  tabs.push(sourceTab(stats, ctxInfo));
  return {
    headline: markupHeadline(st, prose, html), insights: markupInsights(st, html), tabs, notes: markupNotes(st, html),
    subtitle: html ? tr("HTML page · {n} elements", { n: fmtInt(st.elements) }) : tr("XML document · {n} elements", { n: fmtInt(st.elements) }),
  };
}

function logInsights(r) {
  const insights = [{ text: tr("{share} of non-blank lines carry a timestamp.", { share: fmtPct(safeDiv(r.timed, r.lines)) }), tone: "info" }];
  const errors = r.levels.ERROR;
  if (errors > 0) insights.unshift({ text: trn(errors, "{n} error ({share} of events).", "{n} errors ({share} of events).", { n: fmtInt(errors), share: fmtPct(safeDiv(errors, r.timed), 1) }), tone: "critical" });
  if (r.statusLevelled > 0) insights.push({ text: trn(r.statusLevelled, "{n} request had no severity word, so the HTTP status decided: 5xx counts as an error, 4xx as a warning.", "{n} requests had no severity word, so the HTTP status decided: 5xx counts as an error, 4xx as a warning.", { n: fmtInt(r.statusLevelled) }), tone: "info" });
  return insights;
}

function logProfile(stats, ctxInfo) {
  const r = ctxInfo.logHook.result();
  const logSec = logSections(r);
  if (logSec.length === 0) return proseTab(stats, { ...ctxInfo, format: "prose" });
  const base = proseTab(stats, { ...ctxInfo, format: "prose", machine: true });
  const span = r.last - r.first;
  const headline = tr("A log of {events} events over {span}, with {errors} and {warnings}.", { events: fmtInt(r.timed), span: fmtDurationMs(span), errors: errorsPhrase(r.levels.ERROR), warnings: warningsPhrase(r.levels.WARN) });
  const notes = [];
  if (r.capped) notes.push(tr("The time chart uses the first 2,000,000 timestamped events."));
  if (!ctxInfo.yearKnown) notes.push(tr("Syslog-style timestamps carry no year; they were skipped because the file has no modification date."));
  return {
    headline, insights: logInsights(r), subtitle: tr("Log · {n} events", { n: fmtInt(r.timed) }), notes, heroSection: "l-time",
    tabs: [{ id: "story", title: tr("Events"), sections: logSec }, { id: "text", title: tr("Text"), sections: base.tabs[0].sections }],
  };
}

function fmtDurationMs(ms) {
  const min = ms / 60000;
  if (min < 1) return tr("{n} seconds", { n: Math.max(1, Math.round(ms / 1000)) });
  if (min < 120) return tr("{n} minutes", { n: Math.round(min) });
  if (min < 2880) return tr("{n} hours", { n: oneDecimal(min / 60) });
  return tr("{n} days", { n: oneDecimal(min / 1440) });
}

function buildByFormat(stats, ctxInfo) {
  const { format } = ctxInfo;
  if (format === "json") return jsonProfile(stats, ctxInfo);
  if (format === "yaml" || format === "toml" || format === "ini") return keyFileProfile(stats, ctxInfo, format);
  if (format === "markdown") return markdownProfile(stats, ctxInfo);
  if (format === "html" || format === "xml") return markupProfile(stats, ctxInfo, format === "html");
  if (format === "log") return logProfile(stats, ctxInfo);
  return proseTab(stats, ctxInfo);
}

function yearOf(lastModified) {
  return lastModified ? new Date(lastModified).getUTCFullYear() : null;
}

async function sniffFormat(blob, meta, opts) {
  const headBytes = await readBytes(blob, 0, Math.min(blob.size ?? blob.length, 16384));
  const headText = new TextDecoder("utf-8", { fatal: false }).decode(headBytes);
  const d = decideFormat(meta.name, headText, meta.lastModified);
  return opts.forceFormat ? { format: opts.forceFormat, lang: null, tentative: false } : d;
}

function binaryNotes(read) {
  if (/^UTF-(16|32)/i.test(read.encoding || "")) return [];
  return read.nulShare > 0.01 ? [tr("The file contains NUL bytes; it is probably binary data rather than text.")] : [];
}

/**
 * Analyse any text-like Blob. `meta` = { name, lastModified }. Returns a PartialProfile without `kind`/`title`.
 */
export async function analyzeTextBlob(blob, ctx, meta, opts = {}) {
  const { format, lang, tentative } = await sniffFormat(blob, meta, opts);
  const year = yearOf(meta.lastModified);
  const logHook = format === "log" ? createLogHook(year) : null;
  const { acc, codeHook } = newAccumulatorFor(format, lang, logHook);
  const collectMax = STRUCTURED_FORMATS.has(format) ? COLLECT_MAX : 0;
  const read = await readIntoAccumulator(blob, acc, ctx, { collectMax, message: tr("Reading text"), ...opts });
  const stats = acc.finish();
  progress(ctx, 0.98, tr("Building charts"), { lines: stats.lines });
  const info = { format, lang, code: codeHook ? codeHook.result() : null, read, text: read.text, logHook, yearKnown: year !== null, tentative };
  const out = buildByFormat(stats, info);
  if (stats.secrets > 0) out.insights = [{ text: trn(stats.secrets, "{n} secret-looking value (tokens, passwords, keys, credentials in URLs) found and masked in every preview here.", "{n} secret-looking values (tokens, passwords, keys, credentials in URLs) found and masked in every preview here.", { n: fmtInt(stats.secrets) }), tone: "warning" }, ...out.insights];
  return { ...out, notes: [...textNotes(stats, read, MAX_SCAN_BYTES), ...binaryNotes(read), ...(out.notes || [])] };
}
