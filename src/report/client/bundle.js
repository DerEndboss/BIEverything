// Builds the single inline <script> of every report: shared helpers + resizable charts + runtime.
import formatSrc from "../format.js?raw";
import scaleSrc from "../charts/scale.js?raw";
import kitSrc from "../charts/kit.js?raw";
import barSrc from "../charts/bar.js?raw";
import histSrc from "../charts/histogram.js?raw";
import lineSrc from "../charts/line.js?raw";
import scatterSrc from "../charts/scatter.js?raw";
import runtimeSrc from "./runtime.js?raw";
import { locale, tr } from "../../i18n/core.js";

const IMPORT_RE = /^import[\s\S]*?\sfrom\s+["'][^"']+["'];?[ \t]*$/gm;

/** Strip ES module syntax so the sources can be concatenated into one classic script. */
export function stripModule(src) {
  return src.replace(IMPORT_RE, "").replace(/^export\s+/gm, "");
}

export const CLIENT_SOURCES = [formatSrc, scaleSrc, kitSrc, barSrc, histSrc, lineSrc, scatterSrc, runtimeSrc];

/** Every tr / trn / msg key the inlined sources use. Only these entries of the dictionary travel with a report. */
function clientKeys() {
  const lit = String.raw`"((?:[^"\\\n]|\\.)*)"`;
  const single = new RegExp(String.raw`\b(?:tr|msg)\(\s*${lit}`, "g");
  const plural = new RegExp(String.raw`\btrn\(\s*[^,"]+,\s*${lit}\s*,\s*${lit}`, "g");
  const keys = new Set();
  const add = (raw) => keys.add(JSON.parse(`"${raw}"`));
  for (const src of CLIENT_SOURCES) {
    for (const m of src.matchAll(single)) add(m[1]);
    for (const m of src.matchAll(plural)) [m[1], m[2]].forEach(add);
  }
  return [...keys];
}

// The classic-script twin of the i18n/core.js helpers, over the inlined I18N object.
const HELPERS = `function locale(){return I18N.l}
function msg(k){return k}
function tr(k,v){const t=(Object.prototype.hasOwnProperty.call(I18N.d,k)&&I18N.d[k])||k;return v?t.replace(/\\{(\\w+)\\}/g,(h,x)=>Object.prototype.hasOwnProperty.call(v,x)?String(v[x]):h):t}
function trn(n,one,other,v){return tr(n===1?one:other,v)}
function num(n,o){return n.toLocaleString(I18N.l,o)}
function fixed(n,d){return n.toLocaleString(I18N.l,{minimumFractionDigits:d,maximumFractionDigits:d,useGrouping:false})}`;

/** Locale and the needed translations as a JS literal that cannot end the surrounding <script> element. */
function prelude() {
  const d = {};
  if (locale() !== "en-US") for (const key of clientKeys()) d[key] = tr(key);
  const data = JSON.stringify({ l: locale(), d }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `const I18N=${data};\n${HELPERS}`;
}

/** The inline script of one report, worded in the language that is active while the report is rendered. */
export function clientScript() {
  return `"use strict";\n(function(){\n${prelude()}\n${CLIENT_SOURCES.map(stripModule).join("\n")}\n})();`;
}
