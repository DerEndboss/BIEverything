// Turns accumulated text statistics into report sections.

import { section } from "../../core/profile.js";
import { tr, trn, msg, fixed } from "../../i18n/core.js";
import { topWords, guessLanguage } from "./words.js";
import { fmtInt, fmtBytes, fmtDuration, fmtPct, safeDiv, binIntHistogram, kpi, keyvalue } from "./util.js";
import { LEN_CAP } from "./textStats.js";
import { scriptMix } from "./scripts.js";
import { lengthFocus, peakFocus, leadCentre, barFocus } from "./signature.js";

const WPM = 230;
const CJK_CPM = 400; // characters per minute for Chinese, Japanese and Korean text

/** One decimal for display: rounded like toFixed, written with the locale's decimal separator. */
const oneDecimal = (x) => fixed(Number(x.toFixed(1)), 1);

const SCRIPT_LABEL = {
  Cyrillic: msg("Cyrillic script"), Greek: msg("Greek script"), Arabic: msg("Arabic script"),
  Hebrew: msg("Hebrew script"), Devanagari: msg("Devanagari script"), Thai: msg("Thai script"),
};

/** Every label that names the unit of a "line": source files count lines, office documents count paragraphs. */
const LINE_TEXT = {
  line: {
    count: msg("Lines"), one: msg("Line"), length: msg("Line length"), along: msg("Line length along the file"),
    number: msg("line number"), per: msg("characters per line"), median: msg("Median line length"),
    longest: msg("Longest line"), longestMany: msg("Longest lines"),
    average: msg("Average characters per line in {slices} slices of {size} lines; blank lines count as 0."),
  },
  paragraph: {
    count: msg("Paragraphs"), one: msg("Paragraph"), length: msg("Paragraph length"), along: msg("Paragraph length along the document"),
    number: msg("paragraph number"), per: msg("characters per paragraph"), median: msg("Median paragraph length"),
    longest: msg("Longest paragraph"), longestMany: msg("Longest paragraphs"),
    average: msg("Average characters per paragraph in {slices} slices of {size} lines; blank lines count as 0."),
  },
};

function lineText(lineWord = "line") {
  return LINE_TEXT[lineWord] || LINE_TEXT.line;
}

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
    if (n("Hiragana and Katakana") > 0) return { code: "ja", label: tr("Japanese"), share: cjk / letters, script: true };
    if (n("Hangul") > cjk * 0.5) return { code: "ko", label: tr("Korean"), share: cjk / letters, script: true };
    return { code: "zh", label: tr("Chinese"), share: cjk / letters, script: true };
  }
  for (const name of ["Cyrillic", "Greek", "Arabic", "Hebrew", "Devanagari", "Thai"]) {
    if (n(name) / letters >= 0.5) return { code: name.toLowerCase(), label: tr(SCRIPT_LABEL[name]), share: n(name) / letters, script: true, unidentified: true };
  }
  return null;
}

export function languageOf(stats) {
  return scriptLanguage(stats) || guessLanguage(stats.stopFreq, stats.sampledWords, stats.umlauts);
}

function languageHint(lang) {
  if (!lang) return tr("heuristic: English and German only");
  const share = fmtPct(lang.share);
  if (!lang.script) return tr("guess from stop words ({share} of words)", { share });
  return lang.unidentified ? tr("from the writing system ({share} of letters); language not identified", { share }) : tr("from the writing system ({share} of letters)", { share });
}

function proseKpis(stats, lang) {
  const out = [kpi(tr("Words"), stats.words, { hint: stats.cjkChars ? tr("space-separated tokens; CJK counted separately") : undefined })];
  if (stats.cjkChars > 0) out.push(kpi(tr("CJK characters"), stats.cjkChars, { hint: tr("Han, kana and Hangul, counted per character") }));
  out.push(
    kpi(tr("Reading time"), fmtDuration(readingMinutes(stats)), { hint: stats.cjkChars ? tr("{wpm} words or {cpm} CJK characters per minute", { wpm: WPM, cpm: CJK_CPM }) : tr("at {wpm} words per minute", { wpm: WPM }) }),
    kpi(tr("Language"), lang ? lang.label : tr("Unclear"), { hint: languageHint(lang) }),
    kpi(tr("Sentences"), stats.sentences, { hint: stats.sampled ? tr("counted in the sampled part") : undefined }),
  );
  return out;
}

function machineKpis(stats) {
  return [kpi(tr("Tokens"), stats.words, { hint: tr("runs of letters and digits; not a prose word count") })];
}

function codeKpis(stats, code) {
  const c = code || { code: 0, comment: 0, blank: 0 };
  const logical = c.code + c.comment;
  return [
    kpi(tr("Code lines"), c.code),
    kpi(tr("Comment lines"), c.comment),
    kpi(tr("Comment ratio"), fmtPct(safeDiv(c.comment, logical), 1), { hint: tr("comment lines / non-blank lines") }),
    kpi(tr("Blank lines"), c.blank),
  ];
}

function leadKpis(stats, { isCode, code, lang, machine }) {
  if (isCode) return codeKpis(stats, code);
  return machine ? machineKpis(stats) : proseKpis(stats, lang);
}

export function textKpis(stats, opts) {
  return [
    kpi(tr(lineText(opts.lineWord).count), stats.lines),
    ...leadKpis(stats, opts),
    kpi(tr("Characters"), stats.chars, { hint: tr("Unicode code points (UTF-16 pairs count once)") }),
    kpi(tr("Size"), fmtBytes(stats.bytes)),
  ];
}

function wordsNote(stats) {
  return stats.sampled ? tr("Counted in the first {size}; stop words and numbers left out.", { size: fmtBytes(stats.sampledBytes) }) : tr("Stop words (English + German) and plain numbers left out.");
}

export function wordsSection(stats, { isCode, prefix = "", title }) {
  const data = topWords(stats.freq, 36);
  if (data.length === 0) return null;
  const label = title || (isCode ? tr("Most used identifiers") : tr("Most used words"));
  const note = wordsNote(stats);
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
  return section("bar", `${prefix}topwords`, tr("Top words"), {
    span: 12, orientation: "h", data, valueLabel: tr("occurrences"), ordered: true, focus: barFocus(data, tr("most used")), subtitle: wordsNote(stats),
  });
}

export function classDonut(stats, prefix = "") {
  const data = stats.classes.filter((c) => c.value > 0);
  if (data.length === 0) return null;
  return section("donut", `${prefix}classes`, tr("Character classes"), {
    span: 6, data, centerLabel: leadCentre(data, tr("{n} chars", { n: fmtInt(stats.classTotal) })),
    subtitle: tr("Letters, digits, whitespace, punctuation, everything else"),
  });
}

export function scriptsSection(stats, prefix = "") {
  const data = scriptMix(stats.scripts || new Map(), stats.letters || 0);
  if (data.length === 0) return null;
  return section("donut", `${prefix}scripts`, tr("Writing systems"), {
    span: 6, data, centerLabel: leadCentre(data, tr("{n} scripts", { n: data.length })),
    subtitle: tr("Letters by Unicode script; Latin letters are what remains after the others"),
  });
}

export function lineLengthSection(stats, prefix = "", lineWord = "line") {
  if (stats.lines === 0) return null;
  const maxShown = Math.min(stats.maxLen, LEN_CAP);
  const bins = binIntHistogram(stats.lenHist, maxShown, 24);
  const markers = [{ x: Math.min(stats.medianLen, LEN_CAP), label: tr("median") }];
  if (stats.p90Len > stats.medianLen) markers.push({ x: Math.min(stats.p90Len, LEN_CAP), label: tr("p90") });
  const note = stats.longLines > 0 ? tr("{n} lines are longer than {cap} characters (last bin).", { n: fmtInt(stats.longLines), cap: LEN_CAP }) : undefined;
  return section("histogram", `${prefix}linelen`, tr(lineText(lineWord).length), {
    span: 8, bins, unit: tr("characters"), markers, subtitle: note, focus: lengthFocus(bins, stats.longLines > 0),
  });
}

const MIN_RIBBON_LINES = 30;
const MIN_COMMENT_SHARE = 0.03;

/** Signature strip for prose and other text: the average line length along the file (blank lines count as 0). */
export function lengthRibbon(stats, prefix = "", lineWord = "line") {
  const words = lineText(lineWord);
  if (!stats.ribbon || stats.ribbon.length < 6 || stats.lines < MIN_RIBBON_LINES) return null;
  const points = stats.ribbon.map((b) => ({ x: b.start, y: Number((b.v[0] / b.n).toFixed(1)) }));
  if (points.every((p) => p.y === points[0].y)) return null;
  return section("line", `${prefix}ribbon`, tr(words.along), {
    span: 12, xType: "linear", xLabel: tr(words.number), yLabel: tr(words.per), area: true,
    series: [{ name: tr("average length"), points }], focus: peakFocus(points, tr("longest stretch")),
    subtitle: tr(words.average, { slices: fmtInt(stats.ribbon.length), size: fmtInt(stats.ribbon[0].n) }),
  });
}

/** Source code: code, comment and blank lines in order along the file; only when comments make up a visible share. */
export function codeRibbon(code, prefix = "") {
  const bins = code && code.ribbon;
  if (!bins || bins.length < 6 || code.code + code.comment + code.blank < MIN_RIBBON_LINES) return null;
  if (code.comment < (code.code + code.comment) * MIN_COMMENT_SHARE) return null;
  const data = [];
  const groups = [tr("Code"), tr("Comment"), tr("Blank")];
  for (const b of bins) {
    const label = b.n > 1 ? `${fmtInt(b.start)}\u2013${fmtInt(b.start + b.n - 1)}` : fmtInt(b.start);
    groups.forEach((group, k) => data.push({ label, value: b.v[k], group }));
  }
  return section("bar", `${prefix}shape`, tr("Shape of the file"), {
    span: 12, orientation: "v", stacked: true, ordered: true, data, valueLabel: tr("lines"),
    subtitle: tr("Code, comment and blank lines in {slices} slices of about {size} lines, top of the file on the left.", { slices: fmtInt(bins.length), size: fmtInt(bins[0].n) }),
  });
}

function proseFacts(stats, lang) {
  const pairs = [{ k: tr("Average word length"), v: tr("{n} characters", { n: oneDecimal(stats.avgWordLength) }) }];
  if (stats.sentences > 0) pairs.push({ k: tr("Words per sentence"), v: oneDecimal(stats.sampledWords / stats.sentences) });
  if (stats.freq.size > 0) pairs.push({ k: tr("Distinct words"), v: stats.sampled ? tr("{n} (in sample)", { n: fmtInt(stats.freq.size) }) : fmtInt(stats.freq.size) });
  if (lang) pairs.push({ k: tr("Language"), v: lang.label });
  return pairs;
}

export function textFacts(stats, opts) {
  const { isCode, lang, encoding, prefix = "" } = opts;
  const words = lineText(opts.lineWord);
  const chars = (n) => tr("{n} chars", { n: fmtInt(n) });
  const pairs = [
    { k: tr("Encoding"), v: encoding && tr(encoding) },
    { k: tr(words.median), v: chars(stats.medianLen) },
    { k: tr("90th percentile"), v: chars(stats.p90Len) },
    { k: tr(words.longest), v: chars(stats.maxLen) },
    { k: tr("Blank lines"), v: `${fmtInt(stats.blankLines)} (${fmtPct(safeDiv(stats.blankLines, stats.lines))})` },
  ];
  if (!isCode && !opts.machine && stats.words > 0) pairs.push(...proseFacts(stats, lang));
  return section("keyvalue", `${prefix}facts`, tr("Text facts"), { span: 4, pairs: keyvalue(pairs) });
}

export function longestLinesTable(stats, prefix = "", lineWord = "line") {
  if (stats.longest.length === 0) return null;
  const words = lineText(lineWord);
  return section("table", `${prefix}longest`, tr(words.longestMany), {
    span: 12,
    columns: [
      { key: "line", label: tr(words.one), type: "number", align: "right" },
      { key: "length", label: tr("Characters"), type: "number", align: "right" },
      { key: "preview", label: tr("Starts with"), type: "string" },
    ],
    rows: stats.longest.map((l) => ({ line: l.lineNo, length: l.length, preview: l.preview })),
    totalRows: stats.longest.length,
    note: tr("Top 5 by length; previews are cut at 140 characters."),
  });
}

/** The signature candidates of a text: line-length ribbon, code shape, or (for short prose without a ribbon) the top words. */
function signatureParts(stats, opts) {
  const prefix = opts.prefix || "";
  const ribbon = opts.ribbon ? lengthRibbon(stats, prefix, opts.lineWord) : null;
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
    section("kpis", `${opts.prefix || ""}kpis`, tr("At a glance"), { span: 12, items: textKpis(stats, { ...opts, lang }) }),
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
  if (read.truncated) notes.push(tr("File is larger than {limit}: statistics cover the first {scanned} only.", { limit: fmtBytes(limit), scanned: fmtBytes(read.scanned) }));
  if (stats.sampled) notes.push(tr("Line, word and character counts are exact for the scanned part; word frequency, sentences and language come from the first {size}.", { size: fmtBytes(stats.sampledBytes) }));
  if (stats.freqCapped) notes.push(tr("Word frequency stopped growing after 200,000 distinct words."));
  if (read.replacement > 0.02) notes.push(tr("About {share} of the start is not valid {encoding}; this file may not be text.", { share: fmtPct(read.replacement), encoding: tr(read.encoding) }));
  if (/^Windows-1252/.test(read.encoding)) notes.push(tr("The bytes are not valid UTF-8, so they were read as Windows-1252 (the usual legacy encoding). If accented letters look wrong, the file may use another single-byte encoding."));
  if (stats.secrets > 0) notes.push(trn(stats.secrets, "{n} value that looks like credentials (tokens, passwords, keys) was masked in every preview of this report.", "{n} values that look like credentials (tokens, passwords, keys) were masked in every preview of this report.", { n: fmtInt(stats.secrets) }));
  return notes;
}

