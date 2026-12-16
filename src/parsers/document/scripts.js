// Which writing systems a text uses, counted per character from Unicode script properties.

import { tr, msg } from "../../i18n/core.js";

const SCRIPTS = [
  [msg("Cyrillic"), /\p{Script=Cyrillic}/gu],
  [msg("Greek"), /\p{Script=Greek}/gu],
  [msg("Arabic"), /\p{Script=Arabic}/gu],
  [msg("Hebrew"), /\p{Script=Hebrew}/gu],
  [msg("Han (Chinese characters)"), /\p{Script=Han}/gu],
  [msg("Hiragana and Katakana"), /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  [msg("Hangul"), /\p{Script=Hangul}/gu],
  [msg("Devanagari"), /\p{Script=Devanagari}/gu],
  [msg("Thai"), /\p{Script=Thai}/gu],
];

/** Counts characters per non-Latin script for a chunk. Returns [[name, n], ...] with n > 0. */
export function scriptCounts(text) {
  const out = [];
  for (const [name, re] of SCRIPTS) {
    const m = text.match(re);
    if (m) out.push([name, m.length]);
  }
  return out;
}

const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
export function hasRtl(str) { return RTL.test(str); }

/**
 * Script mix from the per-script counts and the total letter count: [{label, value}] sorted by size,
 * or [] when no non-Latin script was seen. The remainder of the letters is reported as "Latin and others".
 */
export function scriptMix(scripts, letters) {
  const list = [...scripts.entries()].map(([label, value]) => ({ label: tr(label), value }));
  if (list.length === 0) return [];
  const rest = letters - list.reduce((a, x) => a + x.value, 0);
  if (rest > 0) list.push({ label: tr("Latin and others"), value: rest });
  return list.sort((a, b) => b.value - a.value);
}
