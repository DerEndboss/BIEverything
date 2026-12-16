// Decides which kind of text a file is (prose, code, JSON, XML, HTML, Markdown, YAML, INI/TOML, log).

import { msg } from "../../i18n/core.js";
import { detectCodeLanguage, sniffCodeLanguage } from "./code.js";
import { looksLikeLog } from "./log.js";
import { extOf } from "./util.js";

const EXT_FORMAT = {
  json: "json", geojson: "json", webmanifest: "json", jsonc: "json", json5: "json", ipynb: "json", map: "json",
  md: "markdown", markdown: "markdown", mdx: "markdown", mdown: "markdown",
  html: "html", htm: "html", xhtml: "html",
  xml: "xml", svg: "xml", rss: "xml", atom: "xml", xsd: "xml", xsl: "xml", xslt: "xml", plist: "xml", kml: "xml",
  gpx: "xml", csproj: "xml", resx: "xml", xaml: "xml", tmx: "xml", opf: "xml", ncx: "xml", sitemap: "xml",
  yaml: "yaml", yml: "yaml",
  toml: "toml",
  ini: "ini", cfg: "ini", conf: "ini", properties: "ini", env: "ini", editorconfig: "ini", gitconfig: "ini", desktop: "ini",
  log: "log", out: "log",
  txt: "prose", text: "prose", rst: "prose", adoc: "prose", asciidoc: "prose", nfo: "prose", srt: "prose", vtt: "prose", rtf: "prose",
};

function sniffMarkup(head) {
  const t = head.trimStart().slice(0, 400).toLowerCase();
  if (t.startsWith("<?xml")) return "xml";
  if (t.startsWith("<!doctype html") || t.startsWith("<html")) return "html";
  return null;
}

/**
 * @returns {{format:string, lang:object|null}} format is one of
 * prose|code|json|markdown|html|xml|yaml|toml|ini|log
 */
export function decideFormat(name, head, lastModified) {
  const byExt = EXT_FORMAT[extOf(name)];
  if (byExt && byExt !== "prose") return { format: byExt, lang: null };
  const lang = detectCodeLanguage(name, head.split("\n", 1)[0] || "") || sniffCodeLanguage(head);
  if (lang) return { format: "code", lang };
  if (byExt) return { format: byExt, lang: null };
  return sniffContent(head, lastModified);
}

/** No usable extension: look at the content itself. */
function sniffContent(head, lastModified) {
  const markup = sniffMarkup(head);
  if (markup) return { format: markup, lang: null };
  const trimmed = head.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return { format: "json", lang: null, tentative: true };
  const year = lastModified ? new Date(lastModified).getUTCFullYear() : null;
  if (looksLikeLog(head.split(/\r?\n/), year)) return { format: "log", lang: null };
  return { format: "prose", lang: null };
}

export const STRUCTURED_FORMATS = new Set(["json", "markdown", "html", "xml", "yaml", "toml", "ini"]);
export const FORMAT_LABEL = {
  prose: msg("Plain text"), code: msg("Source code"), json: "JSON", markdown: "Markdown", html: "HTML", xml: "XML",
  yaml: "YAML", toml: "TOML", ini: msg("Config file"), log: msg("Log file"),
};
