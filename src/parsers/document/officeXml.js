// Plain-text extraction from OOXML / ODF / EPUB parts using regex walkers (no DOMParser).

import { decodeEntities } from "./markup.js";

const W_TEXT = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g;
const A_TEXT = /<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>|<a:br\s*\/>/g;
const ODF_TEXT = /<text:s(?:\s+text:c="(\d+)")?\s*\/>|<text:tab\s*\/>|<text:line-break\s*\/>|<[^>]+>|([^<]+)/g;

function joinRuns(xml, re) {
  re.lastIndex = 0;
  let out = "";
  let m;
  while ((m = re.exec(xml)) !== null) {
    if (m[1] !== undefined) out += decodeEntities(m[1]);
    else out += m[0].startsWith("<w:tab") ? "\t" : "\n";
  }
  return out;
}

/** Non-empty paragraphs of word/document.xml as {text, style}. */
export function docxParagraphs(xml) {
  const out = [];
  for (const part of xml.split("</w:p>")) {
    const text = joinRuns(part, W_TEXT).replace(/[\r\n]+/g, " ").trim();
    if (text === "") continue;
    const style = /<w:pStyle w:val="([^"]+)"/.exec(part);
    out.push({ text, style: style ? style[1] : "" });
  }
  return out;
}

const HEADING = /^(?:heading|berschrift|\u00fcberschrift|titel|title)\s*(\d?)/i;
/** Heading level (1-9) from a Word style id, 0 for body text. Works for English and German style ids. */
export function headingLevel(style) {
  const m = HEADING.exec(style || "");
  if (!m) return 0;
  return m[1] ? Number(m[1]) : 1;
}

export function pptxSlideText(xml) {
  const paras = [];
  for (const part of xml.split("</a:p>")) {
    const t = joinRuns(part, A_TEXT).replace(/\s+/g, " ").trim();
    if (t) paras.push(t);
  }
  return paras;
}

function odfInline(inner) {
  let text = "";
  ODF_TEXT.lastIndex = 0;
  let t;
  while ((t = ODF_TEXT.exec(inner)) !== null) {
    if (t[2] !== undefined) text += decodeEntities(t[2]);
    else if (t[0].startsWith("<text:s")) text += " ".repeat(Math.min(50, Number(t[1] || 1)));
    else if (t[0].startsWith("<text:tab")) text += "\t";
    else if (t[0].startsWith("<text:line-break")) text += " ";
  }
  return text.replace(/\s+/g, " ").trim();
}

export function odfParagraphs(xml) {
  const out = [];
  const re = /<text:(p|h)(?:\s[^>]*)?>([\s\S]*?)<\/text:\1>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const level = m[1] === "h" ? Number((/text:outline-level="(\d+)"/.exec(m[0]) || [0, 1])[1]) : 0;
    const text = odfInline(m[2]);
    if (text) out.push({ text, level });
  }
  return out;
}

/** Visible text of an XHTML chapter (EPUB). */
export function xhtmlText(xml) {
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(xml);
  const src = (body ? body[1] : xml).replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ");
  return decodeEntities(src.replace(/<\/(p|div|h[1-6]|li|br|tr)>/gi, "\n").replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

export function xmlTag(xml, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decodeEntities(m[1].trim()) : "";
}

export function xmlAttr(xml, tag, attr) {
  const m = new RegExp(`<${tag}\\b[^>]*\\s${attr}="([^"]*)"`).exec(xml);
  return m ? decodeEntities(m[1]) : "";
}

export function countOf(xml, re) {
  const m = xml.match(re);
  return m ? m.length : 0;
}
