// Latin-subset woff2 fonts, inlined as base64 data URLs by Vite's ?inline. No network, no external URLs.
import bricolage from "@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2?inline";
import hanken from "@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2?inline";
import mono from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?inline";

const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";

function face(family, url, weights) {
  return `@font-face{font-family:"${family}";font-style:normal;font-display:swap;font-weight:${weights};src:url(${url}) format("woff2");unicode-range:${LATIN}}`;
}

/** @font-face rules for the three report families. */
export function fontCss() {
  return [face("Bricolage Grotesque", bricolage, "200 800"), face("Hanken Grotesk", hanken, "100 900"), face("JetBrains Mono", mono, "100 800")].join("\n");
}
