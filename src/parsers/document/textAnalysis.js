// Text-like files: prose, source code, JSON, XML, HTML, Markdown, YAML, INI/TOML, logs.

import { section } from "../../core/profile.js";
import { createAccumulator } from "./textStats.js";
import { readIntoAccumulator, MAX_SCAN_BYTES } from "./textRead.js";
import { textSections, textNotes, readingMinutes, lengthRibbon } from "./textSections.js";
import { decideFormat, STRUCTURED_FORMATS, FORMAT_LABEL } from "./textFormat.js";
import { createCodeHook } from "./code.js";
import { createLogHook, logSections } from "./log.js";
import { analyzeJson, analyzeKeyFile, analyzeMarkdown } from "./structure.js";
import { scanMarkup, xmlSections, htmlSections } from "./markup.js";
import { STOP_CODE, STOP_ALL, topWords } from "./words.js";
import { fmtInt, fmtDuration, fmtPct, plural, withArticle, readBytes, safeDiv, MB, progress } from "./util.js";

const COLLECT_MAX = 64 * MB;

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
  return section("callout", "t-empty", "Whitespace only", {
    span: 12, tone: "fun", headline: `${fmtInt(stats.bytes)} bytes and not a single word.`,
    body: `The file decodes as text, but it holds ${plural(stats.lines, "line")} of nothing but whitespace: 0 words, 0 letters, 0 digits.`,
  });
}

function rawTextBlock(stats, format, code, read, prefix, machine = false, ribbon = false) {
  const { lang: guess, sections, hero } = textSections(stats, { isCode: format === "code", code, encoding: read.encoding, prefix, machine, ribbon, wordsBar: !machine });
  return { guess, sections, hero };
}

function sizeOfText(stats) {
  const parts = [];
  if (stats.words > 0 || stats.cjkChars === 0) parts.push(plural(stats.words, "word"));
  if (stats.cjkChars > 0) parts.push(plural(stats.cjkChars, "CJK character"));
  return parts.join(" and ");
}

function proseHeadline(stats, guess) {
  const time = fmtDuration(readingMinutes(stats));
  const lines = plural(stats.lines, "line");
  if (stats.words === 1 && stats.cjkChars === 0) return `A one-word text, about ${time} of reading, on ${lines}.`;
  const noun = guess && !guess.unidentified ? `${guess.label} text` : "text";
  return `${withArticle(noun)} of ${sizeOfText(stats)}, about ${time} of reading across ${lines}.`;
}

function languageInsight(guess) {
  if (guess.script) return { text: guess.unidentified ? `Written in ${guess.label} (${fmtPct(guess.share)} of the letters); the language itself is not identified.` : `Written in ${guess.label} (${fmtPct(guess.share)} of the letters are ${guess.label} script).`, tone: "info" };
  return { text: `Reads like ${guess.label} (${fmtPct(guess.share)} of the words are ${guess.label} stop words).`, tone: "info" };
}

function proseInsights(stats, guess) {
  const out = [];
  if (guess) out.push(languageInsight(guess));
  if (stats.maxLen > 400 && stats.lines > 1) out.push({ text: `The longest line has ${fmtInt(stats.maxLen)} characters, ${fmtInt(Math.round(stats.maxLen / Math.max(1, stats.medianLen)))}\u00d7 the median line.`, tone: "info" });
  if (stats.sentences > 0 && stats.sampledWords > 0) out.push({ text: `Average sentence: ${(stats.sampledWords / stats.sentences).toFixed(1)} words.`, tone: "info" });
  if (stats.freq.size > 0) out.push({ text: `${fmtInt(stats.freq.size)} distinct content words${stats.sampled ? " in the sampled part" : ""}.`, tone: "info" });
  const lead = topWords(stats.freq, 1)[0];
  if (lead && lead.count >= 3) out.push({ text: `Most used word: "${lead.word}", ${plural(lead.count, "time")}.`, tone: "info" });
  return out;
}

function codeHeadline(stats, code, lang) {
  const total = code.code + code.comment;
  return `${lang.name} source with ${fmtInt(code.code)} lines of code and ${fmtPct(safeDiv(code.comment, total), 1)} comments.`;
}

function codeInsights(stats, code, lang) {
  const out = [{ text: `${fmtInt(code.code)} code, ${fmtInt(code.comment)} comment and ${fmtInt(code.blank)} blank lines in ${lang.name}.`, tone: "info" }];
  const total = code.code + code.comment;
  if (total > 20 && code.comment === 0) out.push({ text: "Not one comment line in this file.", tone: "fun" });
  else if (safeDiv(code.comment, total) > 0.4) out.push({ text: "Heavily documented: more than 40% of the lines are comments.", tone: "good" });
  if (stats.maxLen > 200) out.push({ text: `Longest line: ${fmtInt(stats.maxLen)} characters${stats.maxLen > 1000 ? " (minified or generated?)" : ""}.`, tone: stats.maxLen > 1000 ? "warning" : "info" });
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
  const headline = isCode ? codeHeadline(stats, code, lang) : blank ? `Whitespace only: ${fmtInt(stats.bytes)} bytes and not a single word.` : proseHeadline(stats, block.guess);
  const insights = isCode ? codeInsights(stats, code, lang) : proseInsights(stats, block.guess);
  const sections = blank ? [emptyTextCallout(stats), ...block.sections] : block.sections;
  const measure = stats.cjkChars > 0 && stats.words === 0 ? plural(stats.cjkChars, "CJK character") : plural(stats.words, "word");
  return { headline, insights, heroSection: block.hero || undefined, tabs: [{ id: "story", title: "Overview", sections }], subtitle: isCode ? `${lang.name} · ${plural(stats.lines, "line")}` : `${FORMAT_LABEL[format]} · ${measure}` };
}

function sourceTab(stats, ctxInfo) {
  const block = rawTextBlock(stats, "prose", null, ctxInfo.read, "s-", true);
  const sections = block.sections.filter((s) => s.id !== "s-words");
  return { id: "source", title: "Source text", sections };
}

function jsonHeadline(r) {
  const st = r.st;
  const prefix = st.truncated ? "The first part of " : "";
  const lead = (text) => (st.truncated ? `${prefix}${text.charAt(0).toLowerCase()}${text.slice(1)}` : text);
  if (st.nodes === 1 && r.top !== "object" && r.top !== "array") return `A JSON document that holds a single ${r.top}.`;
  if (st.nodes === 1) return `An empty JSON ${r.top}.`;
  const topLabel = r.top === "array" ? `array of ${plural(st.biggestArray.name === "root" ? st.biggestArray.len : r.rootLength || 0, "item")}` : r.top;
  return lead(`A JSON ${topLabel} with ${plural(st.nodes, "value")}, ${plural(st.keys.size, "distinct key")} and ${plural(st.maxDepth, "level")} of nesting.`);
}

function jsonProfile(stats, ctxInfo) {
  const { text, read } = ctxInfo;
  const r = text ? analyzeJson(text) : { ok: false, error: "Too large to parse in the browser (over 64 MB)." };
  if (!r.ok && ctxInfo.tentative) return proseTab(stats, { ...ctxInfo, format: "prose" });
  if (!r.ok) {
    const callout = section("callout", "j-bad", "Not valid JSON", {
      span: 12, tone: "warning", headline: "This looks like JSON but does not parse.",
      body: `${r.error} The text analysis below still works on the raw characters.`,
    });
    const base = proseTab(stats, { ...ctxInfo, format: "prose" });
    base.tabs[0].sections.unshift(callout);
    return { ...base, headline: "Looks like JSON, but it is not valid JSON.", subtitle: `Invalid JSON · ${plural(stats.lines, "line")}`, notes: [] };
  }
  const headline = jsonHeadline(r);
  const t = r.st.types;
  const insights = [
    { text: `${plural(t.string, "string")}, ${plural(t.number, "number")}, ${plural(t.boolean, "boolean")}, ${plural(t.null, "null")}.`, tone: "info" },
    { text: `Deepest nesting: ${plural(r.st.maxDepth, "level")}.`, tone: "info" },
  ];
  if (r.st.truncated) insights.unshift({ text: `Only the first ${fmtInt(r.st.nodes)} values were counted; the document is larger.`, tone: "warning" });
  if (r.st.biggestArray.len > 0) insights.push({ text: `Biggest array: ${fmtInt(r.st.biggestArray.len)} items at "${r.st.biggestArray.name}".`, tone: "info" });
  if (r.st.types.null > r.st.nodes * 0.2) insights.push({ text: `${fmtPct(r.st.types.null / r.st.nodes)} of all values are null.`, tone: "warning" });
  return {
    headline, insights, subtitle: `JSON · ${fmtInt(r.st.nodes)} values · depth ${r.st.maxDepth}`, notes: r.notes, heroSection: r.hero || undefined,
    tabs: [{ id: "story", title: "Structure", sections: r.sections }, sourceTab(stats, { read })],
  };
}

function keyFileProfile(stats, ctxInfo, format) {
  const r = analyzeKeyFile(ctxInfo.text || "", format);
  const nesting = r.depth > 1 ? ` nested ${plural(r.depth, "level")} deep` : "";
  return {
    headline: `${withArticle(FORMAT_LABEL[format])} with ${plural(r.keys, "key")}${nesting}.`,
    insights: [{ text: `${plural(r.keys, "key")} across ${plural(stats.lines, "line")}.`, tone: "info" }],
    subtitle: `${format.toUpperCase()} · ${fmtInt(r.keys)} keys`, notes: r.notes,
    tabs: [{ id: "story", title: "Structure", sections: r.sections }, sourceTab(stats, ctxInfo)],
  };
}

function structureInsight(md) {
  const parts = [[md.headings, "heading"], [md.links, "link"], [md.images, "image"], [md.codeBlocks, "code block"]].filter(([n]) => n > 0).map(([n, w]) => plural(n, w));
  return { text: parts.length ? `${parts.join(", ")}.` : "No headings, links or code blocks: plain running text.", tone: "info" };
}

function markdownInsights(md, prose, lang) {
  return [
    structureInsight(md),
    ...(md.frontMatter ? [{ text: "Starts with YAML front matter.", tone: "info" }] : []),
    ...(lang ? [{ text: `Prose reads as ${lang.label}.`, tone: "info" }] : []),
    ...proseInsights(prose, null),
  ];
}

function markdownProfile(stats, ctxInfo) {
  const md = analyzeMarkdown(ctxInfo.text || "");
  const prose = proseStats(md.prose);
  const block = textSections(prose, { isCode: false, code: null, encoding: ctxInfo.read.encoding, prefix: "p-", wordsBar: md.plain });
  const headline = `A Markdown document of ${plural(prose.words, "word")}, ${plural(md.headings, "heading")}, about ${fmtDuration(readingMinutes(prose))} of reading.`;
  const insights = markdownInsights(md, prose, block.lang);
  const common = {
    headline, insights, subtitle: `Markdown · ${plural(prose.words, "word")}`,
    notes: ["Words, language and reading time exclude code blocks, inline code, link targets and front matter."],
  };
  if (md.plain && block.hero) return { ...common, heroSection: block.hero, tabs: [{ id: "story", title: "Overview", sections: plainMarkdownSections(block, md) }, sourceTab(stats, ctxInfo)] };
  const strip = md.hero ? null : lengthRibbon(stats, "m-");
  if (strip) md.sections.splice(1, 0, strip);
  return {
    ...common, heroSection: md.hero || (strip ? strip.id : undefined),
    tabs: [{ id: "story", title: "Structure", sections: md.sections }, { id: "words", title: "Words", sections: block.sections }, sourceTab(stats, ctxInfo)],
  };
}

/** Running text leads with its words; the few structure tiles that are not zero follow the prose tiles. */
function plainMarkdownSections(block, md) {
  const out = [...block.sections];
  const tiles = md.sections.find((s) => s.id === "m-kpis");
  if (tiles) out.splice(1, 0, { ...tiles, title: "Markdown elements" });
  return out;
}

function markupHeadline(st, prose, html) {
  if (!html) return `An XML document with ${plural(st.elements, "element")} across ${plural(st.tags.size, "distinct tag")}, ${plural(st.maxDepth, "level")} deep.`;
  const title = st.title ? `"${st.title.slice(0, 80)}": ` : "";
  return `${title}An HTML page with ${plural(st.elements, "element")}, ${plural(st.linkTotal, "link")} and ${plural(prose.words, "visible word")}.`;
}

function markupInsights(st, html) {
  const out = [{ text: `${plural(st.elements, "element")}, ${plural(st.attrs, "attribute")}, depth ${st.maxDepth}.`, tone: "info" }];
  if (html && st.imagesNoAlt > 0) out.push({ text: `${plural(st.imagesNoAlt, "image")} without alt text.`, tone: "warning" });
  if (html && st.scripts > 0) out.push({ text: `${plural(st.scripts, "script tag")} on the page.`, tone: "info" });
  return out;
}

function markupNotes(st, html) {
  const notes = [];
  if (st.overflow) notes.push("The element tree shows the first 3,000 distinct paths; element, tag and depth counts cover the whole document.");
  if (st.budgetHit) notes.push("The tag reader gave up on unusually malformed markup; everything after that point was treated as plain text.");
  if (st.textLen >= 6 * MB) notes.push("Word statistics use the first 6 MB of text content.");
  if (html) notes.push("HTML is scanned with a tolerant tag reader, not a full browser parser; script and style bodies are skipped.");
  return notes;
}

function markupProfile(stats, ctxInfo, html) {
  const st = scanMarkup(ctxInfo.text || "", html);
  const prose = proseStats(st.text.join("\n"));
  const textBlock = textSections(prose, { isCode: false, code: null, encoding: ctxInfo.read.encoding, prefix: "p-" });
  const tabs = [{ id: "story", title: "Structure", sections: html ? htmlSections(st) : xmlSections(st) }];
  if (prose.words > 0) tabs.push({ id: "words", title: html ? "Visible text" : "Text content", sections: textBlock.sections });
  tabs.push(sourceTab(stats, ctxInfo));
  return {
    headline: markupHeadline(st, prose, html), insights: markupInsights(st, html), tabs, notes: markupNotes(st, html),
    subtitle: `${html ? "HTML page" : "XML document"} \u00b7 ${fmtInt(st.elements)} elements`,
  };
}

function logProfile(stats, ctxInfo) {
  const r = ctxInfo.logHook.result();
  const logSec = logSections(r);
  if (logSec.length === 0) return proseTab(stats, { ...ctxInfo, format: "prose" });
  const base = proseTab(stats, { ...ctxInfo, format: "prose", machine: true });
  const span = r.last - r.first;
  const headline = `A log of ${fmtInt(r.timed)} events over ${fmtDurationMs(span)}, with ${plural(r.levels.ERROR, "error")} and ${plural(r.levels.WARN, "warning")}.`;
  const insights = [{ text: `${fmtPct(safeDiv(r.timed, r.lines))} of non-blank lines carry a timestamp.`, tone: "info" }];
  if (r.levels.ERROR > 0) insights.unshift({ text: `${plural(r.levels.ERROR, "error")} (${fmtPct(safeDiv(r.levels.ERROR, r.timed), 1)} of events).`, tone: "critical" });
  if (r.statusLevelled > 0) insights.push({ text: `${plural(r.statusLevelled, "request")} had no severity word, so the HTTP status decided: 5xx counts as an error, 4xx as a warning.`, tone: "info" });
  const notes = [];
  if (r.capped) notes.push("The time chart uses the first 2,000,000 timestamped events.");
  if (!ctxInfo.yearKnown) notes.push("Syslog-style timestamps carry no year; they were skipped because the file has no modification date.");
  return {
    headline, insights, subtitle: `Log · ${fmtInt(r.timed)} events`, notes, heroSection: "l-time",
    tabs: [{ id: "story", title: "Events", sections: logSec }, { id: "text", title: "Text", sections: base.tabs[0].sections }],
  };
}

function fmtDurationMs(ms) {
  const min = ms / 60000;
  if (min < 1) return `${Math.max(1, Math.round(ms / 1000))} seconds`;
  if (min < 120) return `${Math.round(min)} minutes`;
  if (min < 2880) return `${(min / 60).toFixed(1)} hours`;
  return `${(min / 1440).toFixed(1)} days`;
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
  return read.nulShare > 0.01 ? ["The file contains NUL bytes; it is probably binary data rather than text."] : [];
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
  const read = await readIntoAccumulator(blob, acc, ctx, { collectMax, message: "Reading text", ...opts });
  const stats = acc.finish();
  progress(ctx, 0.98, "Building charts", { lines: stats.lines });
  const info = { format, lang, code: codeHook ? codeHook.result() : null, read, text: read.text, logHook, yearKnown: year !== null, tentative };
  const out = buildByFormat(stats, info);
  if (stats.secrets > 0) out.insights = [{ text: `${plural(stats.secrets, "secret-looking value")} (tokens, passwords, keys, credentials in URLs) found and masked in every preview here.`, tone: "warning" }, ...out.insights];
  return { ...out, notes: [...textNotes(stats, read, MAX_SCAN_BYTES), ...binaryNotes(read), ...(out.notes || [])] };
}
