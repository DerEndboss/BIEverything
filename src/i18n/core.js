// Translation layer, React-free and safe in a Web Worker. The English text is the key: tr("Show all {n} findings", { n }).
// Dictionaries live in dict/<area>/<lang>.js and are loaded on demand, so English pays nothing for the other four.
// i18n.test.js scans the sources: every tr / trn / msg literal needs an entry in all four dictionaries.
export const LANGS = [
  { id: "en", label: "English" },
  { id: "de", label: "Deutsch" },
  { id: "es", label: "Español" },
  { id: "zh", label: "简体中文" },
  { id: "hi", label: "हिन्दी" },
];

const LOCALES = { en: "en-US", de: "de-DE", es: "es-ES", zh: "zh-CN", hi: "hi-IN" };
const loaders = import.meta.glob("./dict/*/*.js");
const cache = new Map();
let current = "en";
let dict = null;

export function isLang(id) {
  return Object.hasOwn(LOCALES, id);
}

export function getLang() {
  return current;
}

/** BCP 47 locale of the current language, for Intl and toLocaleString. */
export function locale() {
  return LOCALES[current];
}

async function loadDict(id) {
  if (id === "en") return null;
  if (!cache.has(id)) {
    const own = Object.entries(loaders).filter(([path]) => path.endsWith(`/${id}.js`));
    const mods = await Promise.all(own.map(([, load]) => load()));
    cache.set(id, Object.assign({}, ...mods.map((m) => m.default)));
  }
  return cache.get(id);
}

/** Loads and activates a language. Unknown ids and a dictionary that fails to load fall back to English. */
export async function loadLang(id) {
  let next = isLang(id) ? id : "en";
  let loaded = null;
  try {
    loaded = await loadDict(next);
  } catch {
    next = "en";
  }
  current = next;
  dict = loaded;
  return next;
}

function fill(text, vars) {
  return text.replace(/\{(\w+)\}/g, (hole, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : hole));
}

/** Translate an English template and fill its {placeholders}. */
export function tr(en, vars) {
  const text = (dict && Object.hasOwn(dict, en) && dict[en]) || en;
  return vars ? fill(text, vars) : text;
}

/** Plural-aware tr: picks the template by count. Pass the formatted count in vars. */
export function trn(n, one, other, vars) {
  return tr(n === 1 ? one : other, vars);
}

/** Marks a literal for translation where tr cannot run yet (module-level constants). Call tr(value) at use time. */
export function msg(en) {
  return en;
}

/** Locale-aware number for display. */
export function num(n, options) {
  return n.toLocaleString(locale(), options);
}

/** Locale-aware toFixed for display (decimal comma in German and Spanish), without grouping. */
export function fixed(n, decimals) {
  return n.toLocaleString(locale(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: false });
}
