// Builds the single inline <script> of every report: shared helpers + resizable charts + runtime.
import formatSrc from "../format.js?raw";
import scaleSrc from "../charts/scale.js?raw";
import kitSrc from "../charts/kit.js?raw";
import barSrc from "../charts/bar.js?raw";
import histSrc from "../charts/histogram.js?raw";
import lineSrc from "../charts/line.js?raw";
import scatterSrc from "../charts/scatter.js?raw";
import runtimeSrc from "./runtime.js?raw";

const IMPORT_RE = /^import[\s\S]*?\sfrom\s+["'][^"']+["'];?[ \t]*$/gm;

/** Strip ES module syntax so the sources can be concatenated into one classic script. */
export function stripModule(src) {
  return src.replace(IMPORT_RE, "").replace(/^export\s+/gm, "");
}

export const CLIENT_SOURCES = [formatSrc, scaleSrc, kitSrc, barSrc, histSrc, lineSrc, scatterSrc, runtimeSrc];

export function clientScript() {
  return `"use strict";\n(function(){\n${CLIENT_SOURCES.map(stripModule).join("\n")}\n})();`;
}
