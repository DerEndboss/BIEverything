// Streaming text accumulator: exact line/char/word counts over the whole input,
// word frequency and sentence stats over a bounded sample.

import { tr, msg } from "../../i18n/core.js";
import { WORD_RE, STOP_ALL, isCountableWord, CJK_TEST, CJK_CHAR, MAX_FREQ_WORD } from "./words.js";
import { MB, histPercentile } from "./util.js";
import { redactSecrets, mayHaveSecrets } from "./redact.js";
import { scriptCounts } from "./scripts.js";
import { createRibbon } from "./ribbon.js";

export const LEN_CAP = 1000; // line lengths above this share the last histogram slot
const FREQ_KEYS_CAP = 200000;
const LONG_LEN_KEEP = 200000; // exact lengths of lines above LEN_CAP, so percentiles beyond the histogram stay exact
const GIANT_LINE = 2 * MB; // a line this long is counted in pieces
const GIANT_TOKEN_MAX = 32 * MB; // a single token longer than this is cut anyway
const PREVIEW = 140;
const CLASS_NAMES = [msg("Letters"), msg("Digits"), msg("Whitespace"), msg("Punctuation"), msg("Symbols & other")];
const [LETTER, DIGIT, SPACE, PUNCT, OTHER] = [0, 1, 2, 3, 4];

const ASCII_CLASS = (() => {
  const t = new Uint8Array(128).fill(OTHER);
  for (let c = 48; c <= 57; c++) t[c] = DIGIT;
  for (let c = 65; c <= 90; c++) t[c] = LETTER;
  for (let c = 97; c <= 122; c++) t[c] = LETTER;
  for (const c of [9, 10, 11, 12, 13, 32]) t[c] = SPACE;
  for (const ch of "!\"#%&'()*,-./:;?@[\\]_{}") t[ch.charCodeAt(0)] = PUNCT;
  return t;
})();

const UNICODE_CACHE = new Map();
function classOfCode(c) {
  if (c < 128) return ASCII_CLASS[c];
  let v = UNICODE_CACHE.get(c);
  if (v === undefined) {
    const ch = String.fromCharCode(c);
    if (/\p{L}/u.test(ch)) v = LETTER;
    else if (/\p{N}/u.test(ch)) v = DIGIT;
    else if (/\s/u.test(ch)) v = SPACE;
    else if (/\p{P}/u.test(ch)) v = PUNCT;
    else v = OTHER;
    if (UNICODE_CACHE.size < 5000) UNICODE_CACHE.set(c, v);
  }
  return v;
}

const SENTENCE_END = /[.!?](?=\s|$)|[\u3002\uff01\uff1f]/g;
function countSentences(text) {
  const m = text.match(SENTENCE_END);
  return m ? m.length : 0;
}

const NON_LATIN = /[\u0250-\u1fff\u2070-\uffff]/;

// ASCII characters at which a token cannot continue: whitespace and punctuation, except the . , ' inside numbers and words.
const BOUNDARY = (() => {
  const t = new Uint8Array(128);
  t.fill(1);
  for (const ch of "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_.,'") t[ch.charCodeAt(0)] = 0;
  return t;
})();

function lastBoundary(text) {
  const stop = Math.max(0, text.length - 65536);
  for (let i = text.length - 1; i > stop; i--) {
    const c = text.charCodeAt(i);
    if (c < 128 && BOUNDARY[c]) return i;
  }
  return -1;
}

function previewOf(line) {
  const shown = line.length > PREVIEW ? `${line.slice(0, PREVIEW - 1)}\u2026` : line;
  return redactSecrets(shown).text;
}

function countClasses(text, classes) {
  for (let i = 0; i < text.length; i++) classes[classOfCode(text.charCodeAt(i))]++;
}

function countSurrogates(text) {
  const m = text.match(/[\uD800-\uDBFF]/g);
  return m ? m.length : 0;
}

/**
 * @param {{sampleBytes?:number, stop?:Set<string>, hooks?:Array<{line:(l:string,n:number)=>void}>}} opts
 */
export function createAccumulator(opts = {}) {
  const sampleBytes = opts.sampleBytes ?? 8 * MB;
  const stop = opts.stop ?? STOP_ALL;
  const hooks = opts.hooks ?? [];
  const s = {
    bytes: 0, chars: 0, lines: 0, blankLines: 0, words: 0, wordChars: 0,
    sampledBytes: 0, sampledWords: 0, sentences: 0, umlauts: 0, longLines: 0,
    classes: [0, 0, 0, 0, 0], lenHist: new Uint32Array(LEN_CAP + 1), maxLen: 0,
    freq: new Map(), stopFreq: new Map(), longest: [], freqCapped: false, outOfSample: false,
    cjkChars: 0, scripts: new Map(), secrets: 0, longLens: [], longLensCapped: false, ribbon: createRibbon(1, 48),
  };
  let carry = "";
  let openLen = 0; // length of an unfinished line that was force-flushed
  let openHead = ""; // the first characters of that line, for its preview
  let inSampleNow = true;
  let carryBytes = 0; // source bytes behind `carry`, while it is part of a giant line

  function noteLine(line, extra) {
    const len = line.length + extra;
    s.lines++;
    if (line.trim() === "" && extra === 0) s.blankLines++;
    s.lenHist[Math.min(len, LEN_CAP)]++;
    s.ribbon.add([len]);
    if (len > s.maxLen) s.maxLen = len;
    if (len >= LEN_CAP) noteLongLine(len);
    noteLongest(len, extra > 0 ? openHead : line);
    if (inSampleNow && line.length <= 4000 && mayHaveSecrets(line)) s.secrets += redactSecrets(line).count;
    for (const h of hooks) h.line(line, s.lines);
  }

  function noteLongLine(len) {
    if (len > LEN_CAP) s.longLines++;
    if (s.longLens.length < LONG_LEN_KEEP) s.longLens.push(len);
    else s.longLensCapped = true;
  }

  function noteLongest(len, line) {
    const arr = s.longest;
    if (arr.length >= 5 && len <= arr[arr.length - 1].length) return;
    arr.push({ lineNo: s.lines, length: len, preview: previewOf(line || openHead) });
    arr.sort((a, b) => b.length - a.length);
    if (arr.length > 5) arr.pop();
  }

  function countWords(text, inSample) {
    const cjk = CJK_TEST.test(text);
    if (text.length > 0 && NON_LATIN.test(text)) noteScripts(text);
    WORD_RE.lastIndex = 0;
    let m;
    while ((m = WORD_RE.exec(text)) !== null) {
      if (cjk && CJK_TEST.test(m[0])) { if (noteCjkToken(m[0])) continue; }
      s.words++;
      s.wordChars += m[0].length;
      if (inSample) addSampleWord(m[0]);
    }
  }

  /** CJK runs are counted per character, never as words. Returns true when the token held nothing else. */
  function noteCjkToken(tok) {
    const n = (tok.match(CJK_CHAR) || []).length;
    s.cjkChars += n;
    return n === tok.length;
  }

  function noteScripts(text) {
    for (const [name, n] of scriptCounts(text)) s.scripts.set(name, (s.scripts.get(name) || 0) + n);
  }

  function addSampleWord(raw) {
    s.sampledWords++;
    if (raw.length > MAX_FREQ_WORD) return; // one huge token (base64, minified blob) is not a word
    const w = raw.toLowerCase();
    if (/[äöüß]/.test(w)) s.umlauts++;
    if (stop.has(w)) { s.stopFreq.set(w, (s.stopFreq.get(w) || 0) + 1); return; }
    if (!isCountableWord(w, stop)) return;
    if (s.freq.size >= FREQ_KEYS_CAP && !s.freq.has(w)) { s.freqCapped = true; return; }
    s.freq.set(w, (s.freq.get(w) || 0) + 1);
  }

  function processComplete(text, byteLen) {
    const inSample = s.sampledBytes < sampleBytes;
    inSampleNow = inSample;
    if (!inSample) s.outOfSample = true;
    if (inSample) {
      s.sampledBytes += byteLen;
      s.sentences += countSentences(text);
    }
    s.chars += text.length - countSurrogates(text);
    countClasses(text, s.classes);
    countWords(text, inSample);
    const lines = text.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    for (let i = 0; i < lines.length; i++) {
      let l = lines[i];
      if (l.endsWith("\r")) l = l.slice(0, -1);
      noteLine(l, i === 0 ? openLen : 0);
      if (i === 0) { openLen = 0; openHead = ""; }
    }
  }

  /**
   * Text without a newline. Short pieces wait in `carry`; a giant line (minified JSON, one-line dumps) is counted in
   * pieces that end on whitespace, so no word is ever cut in two. One token longer than GIANT_TOKEN_MAX is cut anyway.
   */
  function feedGiant(text, byteLen) {
    carryBytes += byteLen;
    if (text.length < GIANT_LINE) { carry = text; return; }
    const ws = lastBoundary(text);
    if (ws <= 0 && text.length < GIANT_TOKEN_MAX) { carry = text; return; }
    const end = ws > 0 ? ws + 1 : text.length;
    carry = text.slice(end);
    const piece = text.slice(0, end);
    const pieceBytes = Math.round(carryBytes * (piece.length / text.length));
    carryBytes -= pieceBytes;
    if (openLen === 0) openHead = piece.slice(0, PREVIEW);
    inSampleNow = s.sampledBytes < sampleBytes;
    if (!inSampleNow) s.outOfSample = true;
    s.chars += piece.length - countSurrogates(piece);
    countClasses(piece, s.classes);
    countWords(piece, inSampleNow);
    s.sampledBytes += pieceBytes;
    openLen += piece.length;
  }

  return {
    /** Feed a decoded string; `byteLen` is the number of source bytes it came from. */
    feed(str, byteLen = str.length) {
      s.bytes += byteLen;
      const text = carry + str;
      const cut = text.lastIndexOf("\n");
      if (cut === -1) { feedGiant(text, byteLen); return; }
      carry = text.slice(cut + 1);
      carryBytes = 0;
      processComplete(text.slice(0, cut + 1), byteLen);
    },
    /** Flush the unfinished last line and return plain stats. */
    finish() {
      if (carry === "" && openLen > 0) {
        noteLine("", openLen); // the file ends inside a giant line without a final newline
        openLen = 0; openHead = "";
      } else if (carry !== "") {
        processComplete(carry, carryBytes);
        carry = "";
      }
      return finalize(s);
    },
  };
}

/** Exact percentile of line lengths: the histogram below LEN_CAP, the kept long lengths above it. */
function lengthPercentile(s, p) {
  const v = histPercentile(s.lenHist, s.lines, p);
  if (v < LEN_CAP || s.longLensCapped || s.longLens.length === 0) return v;
  const below = s.lines - s.longLens.length;
  const target = Math.max(0, Math.ceil(s.lines * p) - below - 1);
  const sorted = [...s.longLens].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, target)];
}

function finalize(s) {
  const nonBlank = s.lines - s.blankLines;
  const totalChars = s.classes.reduce((a, b) => a + b, 0);
  return {
    bytes: s.bytes, chars: s.chars, lines: s.lines, blankLines: s.blankLines, nonBlankLines: nonBlank,
    words: s.words, avgWordLength: s.words ? s.wordChars / s.words : 0,
    sampledBytes: s.sampledBytes, sampledWords: s.sampledWords, sentences: s.sentences,
    sampled: s.outOfSample,
    freq: s.freq, stopFreq: s.stopFreq, umlauts: s.umlauts, freqCapped: s.freqCapped,
    classes: CLASS_NAMES.map((label, i) => ({ label: tr(label), value: s.classes[i] })),
    classTotal: totalChars,
    lenHist: s.lenHist, maxLen: s.maxLen, longLines: s.longLines, longest: s.longest,
    medianLen: lengthPercentile(s, 0.5),
    p90Len: lengthPercentile(s, 0.9),
    cjkChars: s.cjkChars, scripts: s.scripts, secrets: s.secrets, letters: s.classes[LETTER],
    avgLen: s.lines ? s.chars / s.lines : 0, ribbon: s.ribbon.result(),
  };
}
