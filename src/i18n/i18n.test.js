// Every tr / trn / msg literal in the sources must exist in all four dictionaries, with the same placeholders.
import { describe, expect, it } from "vitest";

const sources = import.meta.glob(["../**/*.js", "../**/*.jsx", "!../**/*.test.*", "!../i18n/**", "!../test/**"], { query: "?raw", import: "default", eager: true });
const modules = import.meta.glob("./dict/*/*.js", { eager: true });
const LIT = String.raw`"((?:[^"\\\n]|\\.)*)"`;
const SINGLE = new RegExp(String.raw`\b(?:tr|msg)\(\s*${LIT}`, "g");
const PLURAL = new RegExp(String.raw`\btrn\(\s*[^,"]+,\s*${LIT}\s*,\s*${LIT}`, "g");
const unquote = (raw) => JSON.parse(`"${raw.replace(/\\'/g, "'")}"`);

function usedKeys() {
  const keys = new Map();
  for (const [path, text] of Object.entries(sources)) {
    for (const m of text.matchAll(SINGLE)) keys.set(unquote(m[1]), path);
    for (const m of text.matchAll(PLURAL)) {
      keys.set(unquote(m[1]), path);
      keys.set(unquote(m[2]), path);
    }
  }
  return keys;
}

function dictFor(lang) {
  const own = Object.entries(modules).filter(([path]) => path.endsWith(`/${lang}.js`));
  return Object.assign({}, ...own.map(([, m]) => m.default));
}

const holes = (s) => [...new Set(s.match(/\{\w+\}/g) || [])].sort();
const keys = usedKeys();

describe.each(["de", "es", "zh", "hi"])("dictionary %s", (lang) => {
  const dict = dictFor(lang);

  it("translates every key used in the sources", () => {
    const missing = [...keys].filter(([k]) => !Object.hasOwn(dict, k)).map(([k, path]) => `${path}: ${k}`);
    expect(missing).toEqual([]);
  });

  it("keeps the placeholders of every key", () => {
    // a singular form may drop or add {n} ("one row"), everything else must match
    const bad = Object.entries(dict)
      .filter(([k, v]) => holes(k).filter((h) => h !== "{n}").join() !== holes(v).filter((h) => h !== "{n}").join())
      .map(([k, v]) => `${k}  ->  ${v}`);
    expect(bad).toEqual([]);
  });

  it("has no empty translations", () => {
    expect(Object.entries(dict).filter(([, v]) => typeof v !== "string" || !v.trim())).toEqual([]);
  });
});
