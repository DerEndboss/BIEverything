// Tokenizing, stop words (English + German), language guess and word frequency.

import { tr } from "../../i18n/core.js";

const EN = `a about above after again against all also am an and any are as at be because been before being below between both but by
can cannot could did do does doing down during each few for from further had has have having he her here hers herself him himself his how
i if in into is it its itself just let me more most my myself no nor not now of off on once only or other our ours ourselves out over own
same she should so some such than that the their theirs them themselves then there these they this those through to too under until up
very was we were what when where which while who whom why will with would you your yours yourself yourselves s t don re ve ll d m
said say says get got one two like may might must shall us via per etc eg ie`;

const DE = `aber alle allem allen aller alles als also am an ander andere anderem anderen anderer anderes andern anders auch auf aus bei bin bis bist
da damit dann der den des dem die das dass daß derselbe derselben denselben desselben demselben dieselbe dieselben dasselbe dazu dein deine deinem
deinen deiner deines denn derer dessen dich dir du dies diese diesem diesen dieser dieses doch dort durch ein eine einem einen einer eines einig
einige einigem einigen einiger einiges einmal er es etwas euch euer eure eurem euren eurer eures für gegen gewesen hab habe haben hat hatte hatten
hier hin hinter ich mich mir ihm ihn ihnen ihr ihre ihrem ihren ihrer ihres im in indem ins ist jede jedem jeden jeder jedes jene jenem jenen jener
jenes jetzt kann kein keine keinem keinen keiner keines können könnte machen man manche manchem manchen mancher manches mein meine meinem meinen
meiner meines mit muss musste nach nicht nichts noch nun nur ob oder ohne sehr sein seine seinem seinen seiner seines selbst sich sie sind so solche
solchem solchen solcher solches soll sollte sondern sonst über um und uns unse unsem unsen unser unses unter viel vom von vor während war waren warst
was weg weil weiter welche welchem welchen welcher welches wenn werde werden wie wieder will wir wird wirst wo wollen wollte würde würden zu zum zur
zwar zwischen`;

const CODE_WORDS = `if else for while do switch case break continue return function const let var class new this import export from default
public private protected static void int long double float char bool boolean string true false null nil none undefined def elif try catch finally
throw throws async await yield lambda self end then fi done echo in is not and or as with pass del global package namespace using include struct enum
interface extends implements type fn pub mut impl use mod match loop where select insert update delete table`;

function toSet(str) { return new Set(str.split(/\s+/).filter(Boolean)); }

export const STOP_EN = toSet(EN);
export const STOP_DE = toSet(DE);
export const STOP_ALL = new Set([...STOP_EN, ...STOP_DE]);
export const STOP_CODE = new Set([...STOP_EN, ...toSet(CODE_WORDS)]);

// A token is a run of letters/digits ("it's" stays whole); numbers keep their separators: 70,239 and 3.14 are one token.
export const WORD_RE = /\p{N}+(?:[.,]\p{N}+)+|[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu;

// Scripts written without spaces between words: counted per character, never as words.
export const CJK_TEST = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
export const CJK_CHAR = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;

/** Tokens longer than this (base64 blobs, minified code) are counted as words but kept out of the frequency table. */
export const MAX_FREQ_WORD = 48;

export function isCountableWord(w, stop) {
  return w.length >= 2 && !stop.has(w) && !/^\p{N}[\p{N}.,]*$/u.test(w);
}

/** Top words of a frequency Map, stop words and numbers already removed when building. */
export function topWords(freq, n = 40) {
  const arr = [...freq.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return arr.slice(0, n).map(([word, count]) => ({ word, count }));
}

function stopShares(stopFreq) {
  let en = 0; let de = 0;
  for (const [w, c] of stopFreq) {
    if (STOP_EN.has(w) && !STOP_DE.has(w)) en += c;
    else if (STOP_DE.has(w) && !STOP_EN.has(w)) de += c;
  }
  return { en, de };
}

/**
 * Heuristic language guess from the share of English/German stop words among all tokens.
 * `stopFreq` counts stop-word tokens, `total` all tokens, `umlauts` tokens with a/o/u-umlaut or sharp s.
 * Returns {code,label,share} or null when the text is too short or neither language wins clearly.
 */
export function guessLanguage(stopFreq, total, umlauts = 0) {
  if (total < 25) return null;
  const { en, de } = stopShares(stopFreq);
  const enShare = en / total;
  const deShare = (de + umlauts * 0.5) / total;
  if (Math.max(enShare, deShare) < 0.06) return null;
  if (enShare >= deShare * 1.25) return { code: "en", label: tr("English"), share: enShare };
  if (deShare >= enShare * 1.25) return { code: "de", label: tr("German"), share: deShare };
  return null;
}

/** Words (CJK runs excluded) and CJK characters of a text, with the same tokenizer the text analysis uses. */
export function countTokens(text) {
  let words = 0; let cjk = 0;
  const hasCjk = CJK_TEST.test(text);
  const tokens = text.match(WORD_RE) || [];
  for (const t of tokens) {
    if (!hasCjk || !CJK_TEST.test(t)) { words++; continue; }
    const n = (t.match(CJK_CHAR) || []).length;
    cjk += n;
    if (n < t.length) words++;
  }
  return { words, cjk };
}
