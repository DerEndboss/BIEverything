// Design tokens (validated palette) for both themes. Series slots follow the dataviz reference palette
// in fixed order; light and dark steps validated with validate_palette.js against the real card surfaces
// (#fffefb light, #121726 dark): lightness band, chroma floor, CVD + normal-vision separation pass; the light
// contrast WARN (orange, aqua, yellow, magenta < 3:1) is relieved by direct labels + the table view on every chart.

const SERIES_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
const SERIES_LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
// sequential blue ramp (palette.md steps); dark mode steps 600 -> 200 so the low end recedes toward the surface
const SEQ_LIGHT = ["#cce3fd", "#b6d5f8", "#9dc8f7", "#84b9f3", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
const SEQ_DARK = ["#1757ac", "#1b64be", "#2370cd", "#257de0", "#338ced", "#519ced", "#6aabf1", "#84b9f3", "#9dc8f7"];
const STATUS = { good: "#0aac23", warning: "#fbb315", serious: "#f18a59", critical: "#dc3c3d" };

function series(list) {
  return Object.fromEntries(list.map((c, i) => [`s${i + 1}`, c]));
}

function ramp(prefix, list) {
  return Object.fromEntries(list.map((c, i) => [`${prefix}${i}`, c]));
}

function divergingMix(neutral) {
  const t = {};
  for (let i = 0; i < 9; i += 1) {
    const arm = i < 4 ? "dblue" : "dred";
    const pct = Math.abs(i - 4) * 25;
    t[`d${i}`] = i === 4 ? "var(--dn)" : `color-mix(in oklab, var(--${arm}) ${pct}%, var(--dn))`;
  }
  return { ...t, dn: neutral };
}

export const DARK = {
  bg: "#0b0e17", bg2: "#0f1424", raised: "#121726", raised2: "#181f33", line: "#222a3d", line2: "#303b57",
  ink: "#eaedf6", ink2: "#a4aec6", ink3: "#7f8aa4", accent: "#db62be", "accent-ink": "#ffffff",
  grid: "#222a3d", axis: "#3b4662", other: "#5f6a88", track: "#1d2538", surface: "#121726",
  ...series(SERIES_DARK), ...STATUS, ...ramp("h", SEQ_DARK), ...divergingMix("#383838"),
  dblue: "#338ced", dred: "#eb6263", "hm-ink-lo": "#ffffff", "hm-ink-hi": "#0b0e17",
};

export const LIGHT = {
  bg: "#f6f4ef", bg2: "#efece4", raised: "#fffefb", raised2: "#ffffff", line: "#e4dfd2", line2: "#cfc9b8",
  ink: "#14161f", ink2: "#50566a", ink3: "#5a607a", accent: "#b8268f", "accent-ink": "#ffffff",
  grid: "#ebe7dc", axis: "#c9c3b3", other: "#a9aebb", track: "#ece8dc", surface: "#fffefb",
  ...series(SERIES_LIGHT), ...STATUS, ...ramp("h", SEQ_LIGHT), ...divergingMix("#efefef"),
  dblue: "#257de0", dred: "#ec4647", "hm-ink-lo": "#0b0b0b", "hm-ink-hi": "#ffffff",
};

function decl(tokens) {
  return Object.entries(tokens).map(([k, v]) => `--${k}:${v}`).join(";");
}

/** Theme blocks: dark default, explicit light, OS-driven auto, and light for print. */
export function themeCss() {
  return [
    `:root,:root[data-theme="dark"]{color-scheme:dark;${decl(DARK)}}`,
    `:root[data-theme="light"]{color-scheme:light;${decl(LIGHT)}}`,
    `@media (prefers-color-scheme:light){:root[data-theme="auto"]{color-scheme:light;${decl(LIGHT)}}}`,
    `@media print{:root,:root[data-theme]{color-scheme:light;${decl(LIGHT)}}}`,
  ].join("\n");
}
