// Turns accumulated text statistics into report sections.

import { section } from "../../core/profile.js";
import { topWords, guessLanguage } from "./words.js";
import { fmtInt, fmtBytes, fmtDuration, fmtPct, plural, safeDiv, binIntHistogram, kpi, keyvalue } from "./util.js";
import { LEN_CAP } from "./textStats.js";
import { scriptMix } from "./scripts.js";
import { lengthFocus, peakFocus, leadCentre, barFocus } from "./signature.js";

const WPM = 230;
const CJK_CPM = 400; // characters per minute for Chinese, Japanese and Korean text

/** Reading time in minutes: words at 230/min plus CJK characters at 400/min. */
export function readingMinutes(stats) {
  return stats.words / WPM + (stats.cjkChars || 0) / CJK_CPM;
}

function scriptLanguage(stats) {
  const letters = stats.letters || 0;
  if (letters < 20 || !stats.scripts || stats.scripts.size === 0) return null;
  const n = (name) => stats.scripts.get(name) || 0;
  const cjk = n("Han (Chinese characters)") + n("Hiragana and Katakana") + n("Hangul");
  if (cjk / letters >= 0.3) {
    if (n("Hiragana and Katakana") > 0) return { code: "ja", label: "Japanese", share: cjk / letters, script: true };
    if (n("Hangul") > cjk * 0.5) return { code: "ko", label: "Korean", share: cjk / letters, script: true };
    return { code: "zh", label: "Chinese", share: cjk / letters, script: true };
  }
  for (const name of ["Cyrillic", "Greek", "Arabic", "Hebrew", "Devanagari", "Thai"]) {
    if (n(name) / letters >= 0.5) return { code: name.toLowerCase(), label: `${name} script`, share: n(name) / letters, script: true, unidentified: true };
  }
  return null;
}

export function languageOf(stats) {
  return scriptLanguage(stats) || guessLanguage(stats.stopFreq, stats.sampledWords, stats.umlauts);
}

function languageHint(lang) {
  if (!lang) return "heuristic: English and German only";
  if (lang.script) return `from the writing system (${fmtPct(lang.share)} of letters)${lang.unidentified ? "; language not identified" : ""}`;
  return `guess from stop words (${fmtPct(lang.share)} of words)`;
}

function proseKpis(stats, lang) {
  const out = [kpi("Words", stats.words, { hint: stats.cjkChars ? "space-separated tokens; CJK counted separately" : undefined })];
  if (stats.cjkChars > 0) out.push(kpi("CJK characters", stats.cjkChars, { hint: "Han, kana and Hangul, counted per character" }));
  out.push(
    kpi("Reading time", fmtDuration(readingMinutes(stats)), { hint: stats.cjkChars ? `${WPM} words or ${CJK_CPM} CJK characters per minute` : `at ${WPM} words per minute` }),
    kpi("Language", lang ? lang.label : "Unclear", { hint: languageHint(lang) }),
    kpi("Sentences", stats.sentences, { hint: stats.sampled ? "counted in the sampled part" : undefined }),
  );
  return out;
}

function machineKpis(stats) {
  return [kpi("Tokens", stats.words, { hint: "runs of letters and digits; not a prose word count" })];
}

function codeKpis(stats, code) {
  const c = code || { code: 0, comment: 0, blank: 0 };
  const logical = c.code + c.comment;
  return [
    kpi("Code lines", c.code),
    kpi("Comment lines", c.comment),
    kpi("Comment ratio", fmtPct(safeDiv(c.comment, logical), 1), { hint: "comment lines / non-blank lines" }),
    kpi("Blank lines", c.blank),
  ];
}

function cap(word) { return word.charAt(0).toUpperCase() + word.slice(1); }

function leadKpis(stats, { isCode, code, lang, machine }) {
  if (isCode) return codeKpis(stats, code);
  return machine ? machineKpis(stats) : proseKpis(stats, lang);
}

export function textKpis(stats, opts) {
  const { lineWord = "line" } = opts;
  return [
    kpi(`${cap(lineWord)}s`, stats.lines),
    ...leadKpis(stats, opts),
    kpi("Characters", stats.chars, { hint: "Unicode code points (UTF-16 pairs count once)" }),
    kpi("Size", fmtBytes(stats.bytes)),
  ];
}

export function wordsSection(stats, { isCode, prefix = "", title }) {
  const data = topWords(stats.freq, 36);
  if (data.length === 0) return null;
  const label = title || (isCode ? "Most used identifiers" : "Most used words");
  const note = stats.sampled ? `Counted in the first ${fmtBytes(stats.sampledBytes)}; stop words and numbers left out.` : "Stop words (English + German) and plain numbers left out.";
  return section("words", `${prefix}words`, label, { span: 6, subtitle: note, data });
}

const TOP_WORDS = 12;

/**
 * Signature of prose that has no time series: the most used words as bars. The leading term carries the accent
 * when it clearly leads. Null when fewer than 3 distinct content words exist.
 */
export function topWordsBar(stats, prefix = "") {
  const data = topWords(stats.freq, TOP_WORDS).map((w) => ({ label: w.word, value: w.count }));
  if (data.length < 3) return null;
  const note = stats.sampled ? `Counted in the first ${fmtBytes(stats.sampledBytes)}; stop words and numbers left out.` : "Stop words (English + German) and plain numbers left out.";
  return section("bar", `${prefix}topwords`, "Top words", {
    span: 12, orientation: "h", data, valueLabel: "occurrences", ordered: true, focus: barFocus(data, "most used"), subtitle: note,
  });
}

export function classDonut(stats, prefix = "") {
  const data = stats.classes.filter((c) => c.value > 0);
  if (data.length === 0) return null;
  return section("donut", `${prefix}classes`, "Character classes", {
    span: 6, data, centerLabel: leadCentre(data, `${fmtInt(stats.classTotal)} chars`),
    subtitle: "Letters, digits, whitespace, punctuation, everything else",
  });
}

export function scriptsSection(stats, prefix = "") {
  const data = scriptMix(stats.scripts || new Map(), stats.letters || 0);
  if (data.length === 0) return null;
  return section("donut", `${prefix}scripts`, "Writing systems", {
    span: 6, data, centerLabel: leadCentre(data, `${data.length} scripts`),
    subtitle: "Letters by Unicode script; Latin letters are what remains after the others",
  });
}

export function lineLengthSection(stats, prefix = "", lineWord = "line") {
  if (stats.lines === 0) return null;
  const maxShown = Math.min(stats.maxLen, LEN_CAP);
  const bins = binIntHistogram(stats.lenHist, maxShown, 24);
  const markers = [{ x: Math.min(stats.medianLen, LEN_CAP), label: "median" }];
  if (stats.p90Len > stats.medianLen) markers.push({ x: Math.min(stats.p90Len, LEN_CAP), label: "p90" });
  const note = stats.longLines > 0 ? `${fmtInt(stats.longLines)} lines are longer than ${LEN_CAP} characters (last bin).` : undefined;
  return section("histogram", `${prefix}linelen`, `${cap(lineWord)} length`, {
    span: 8, bins, unit: "characters", markers, subtitle: note, focus: lengthFocus(bins, stats.longLines > 0),
  });
}

const MIN_RIBBON_LINES = 30;
const MIN_COMMENT_SHARE = 0.03;

function ribbonName(stats) {
  return `${fmtInt(stats.ribbon.length)} slices of ${fmtInt(stats.ribbon[0].n)} lines`;
}

/** Signature strip for prose and other text: the average line length along the file (blank lines count as 0). */
export function lengthRibbon(stats, prefix = "", lineWord = "line", whole = "file") {
  if (!stats.ribbon || stats.ribbon.length < 6 || stats.lines < MIN_RIBBON_LINES) return null;
  const points = stats.ribbon.map((b) => ({ x: b.start, y: Number((b.v[0] / b.n).toFixed(1)) }));
  if (points.every((p) => p.y === points[0].y)) return null;
  return section("line", `${prefix}ribbon`, `${cap(lineWord)} length along the ${whole}`, {
    span: 12, xType: "linear", xLabel: `${lineWord} number`, yLabel: `characters per ${lineWord}`, area: true,
    series: [{ name: "average length", points }], focus: peakFocus(points, "longest stretch"),
    subtitle: `Average characters per ${lineWord} in ${ribbonName(stats)}; blank lines count as 0.`,
  });
}

/** Source code: code, comment and blank lines in order along the file; only when comments make up a visible share. */
export function codeRibbon(code, prefix = "") {
  const bins = code && code.ribbon;
  if (!bins || bins.length < 6 || code.code + code.comment + code.blank < MIN_RIBBON_LINES) return null;
  if (code.comment < (code.code + code.comment) * MIN_COMMENT_SHARE) return null;
  const data = [];
  for (const b of bins) {
    const label = b.n > 1 ? `${fmtInt(b.start)}\u2013${fmtInt(b.start + b.n - 1)}` : fmtInt(b.start);
    ["Code", "Comment", "Blank"].forEach((group, k) => data.push({ label, value: b.v[k], group }));
  }
  return section("bar", `${prefix}shape`, "Shape of the file", {
    span: 12, orientation: "v", stacked: true, ordered: true, data, valueLabel: "lines",
    subtitle: `Code, comment and blank lines in ${fmtInt(bins.length)} slices of about ${fmtInt(bins[0].n)} lines, top of the file on the left.`,
  });
}

function proseFacts(stats, lang) {
  const pairs = [{ k: "Average word length", v: `${stats.avgWordLength.toFixed(1)} characters` }];
  if (stats.sentences > 0) pairs.push({ k: "Words per sentence", v: (stats.sampledWords / stats.sentences).toFixed(1) });
  if (stats.freq.size > 0) pairs.push({ k: "Distinct words", v: `${fmtInt(stats.freq.size)}${stats.sampled ? " (in sample)" : ""}` });
  if (lang) pairs.push({ k: "Language", v: lang.label });
  return pairs;
}

export function textFacts(stats, opts) {
  const { isCode, lang, encoding, prefix = "" } = opts;
  const pairs = [
    { k: "Encoding", v: encoding },
    { k: `Median ${opts.lineWord || "line"} length`, v: `${fmtInt(stats.medianLen)} chars` },
    { k: "90th percentile", v: `${fmtInt(stats.p90Len)} chars` },
    { k: `Longest ${opts.lineWord || "line"}`, v: `${fmtInt(stats.maxLen)} chars` },
    { k: "Blank lines", v: `${fmtInt(stats.blankLines)} (${fmtPct(safeDiv(stats.blankLines, stats.lines))})` },
  ];
  if (!isCode && !opts.machine && stats.words > 0) pairs.push(...proseFacts(stats, lang));
  return section("keyvalue", `${prefix}facts`, "Text facts", { span: 4, pairs: keyvalue(pairs) });
}

export function longestLinesTable(stats, prefix = "", lineWord = "line") {
  if (stats.longest.length === 0) return null;
  return section("table", `${prefix}longest`, `Longest ${lineWord}s`, {
    span: 12,
    columns: [
      { key: "line", label: cap(lineWord), type: "number", align: "right" },
      { key: "length", label: "Characters", type: "number", align: "right" },
      { key: "preview", label: "Starts with", type: "string" },
    ],
    rows: stats.longest.map((l) => ({ line: l.lineNo, length: l.length, preview: l.preview })),
    totalRows: stats.longest.length,
    note: "Top 5 by length; previews are cut at 140 characters.",
  });
}

/** The signature candidates of a text: line-length ribbon, code shape, or (for short prose without a ribbon) the top words. */
function signatureParts(stats, opts) {
  const prefix = opts.prefix || "";
  const ribbon = opts.ribbon ? lengthRibbon(stats, prefix, opts.lineWord, opts.whole) : null;
  const shape = opts.ribbon && opts.isCode ? codeRibbon(opts.code, prefix) : null;
  const plain = !opts.isCode && !opts.machine;
  const top = opts.wordsBar && plain && !ribbon ? topWordsBar(stats, prefix) : null;
  return { ribbon, shape, top };
}

/** The standard prose/code section group; callers put structure-specific sections in front. */
export function textSections(stats, opts) {
  const lang = opts.isCode || opts.machine ? null : languageOf(stats);
  const { ribbon, shape, top } = signatureParts(stats, opts);
  const list = [
    section("kpis", `${opts.prefix || ""}kpis`, "At a glance", { span: 12, items: textKpis(stats, { ...opts, lang }) }),
    ribbon,
    top,
    shape,
    wordsSection(stats, opts),
    classDonut(stats, opts.prefix),
    scriptsSection(stats, opts.prefix),
    lineLengthSection(stats, opts.prefix, opts.lineWord),
    textFacts(stats, { ...opts, lang }),
    longestLinesTable(stats, opts.prefix, opts.lineWord),
  ];
  const lead = ribbon || top;
  return { lang, sections: list.filter(Boolean), hero: lead ? lead.id : "" };
}

export function textNotes(stats, read, limit) {
  const notes = [];
  if (read.truncated) notes.push(`File is larger than ${fmtBytes(limit)}: statistics cover the first ${fmtBytes(read.scanned)} only.`);
  if (stats.sampled) notes.push(`Line, word and character counts are exact for the scanned part; word frequency, sentences and language come from the first ${fmtBytes(stats.sampledBytes)}.`);
  if (stats.freqCapped) notes.push("Word frequency stopped growing after 200,000 distinct words.");
  if (read.replacement > 0.02) notes.push(`About ${fmtPct(read.replacement)} of the start is not valid ${read.encoding}; this file may not be text.`);
  if (/^Windows-1252/.test(read.encoding)) notes.push("The bytes are not valid UTF-8, so they were read as Windows-1252 (the usual legacy encoding). If accented letters look wrong, the file may use another single-byte encoding.");
  if (stats.secrets > 0) notes.push(`${plural(stats.secrets, "value")} that ${stats.secrets === 1 ? "looks" : "look"} like credentials (tokens, passwords, keys) ${stats.secrets === 1 ? "was" : "were"} masked in every preview of this report.`);
  return notes;
}

