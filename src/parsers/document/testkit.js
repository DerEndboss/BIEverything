// Test helpers: tiny fixtures built in code (no binaries in the repo) and profile checks.

import { zipSync, gzipSync, strToU8 } from "fflate";
import { validateProfile } from "../../core/profile.js";

globalThis.__DOC_STRICT__ = true;

export function file(content, name, lastModified = Date.UTC(2025, 5, 1)) {
  const data = typeof content === "string" ? strToU8(content) : content;
  return new File([data], name, { lastModified });
}

function walk(value, path, bad) {
  if (typeof value === "number" && !Number.isFinite(value)) bad.push(path);
  else if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}[${i}]`, bad));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`, bad);
}

/** Wraps a PartialProfile into a full profile, validates it against the contract, and hunts NaN/Infinity. */
export function contractProblems(partial, f) {
  const profile = { version: 1, file: { name: f.name, size: f.size, mime: "", ext: "" }, ...partial };
  const problems = validateProfile(profile);
  const bad = [];
  walk(partial, "profile", bad);
  const ids = [];
  for (const t of partial.tabs) {
    const seen = new Set();
    for (const s of t.sections) { if (seen.has(s.id)) ids.push(`${t.id}:${s.id}`); seen.add(s.id); }
  }
  const n = partial.insights.length;
  if (n < 3 || n > 8) problems.push(`insights must be 3-8, got ${n}`);
  return [...problems, ...bad.map((b) => `non-finite number at ${b}`), ...ids.map((i) => `duplicate section id ${i}`)];
}

export function sectionTypes(partial) {
  return partial.tabs.flatMap((t) => t.sections.map((s) => s.type));
}

export function findSection(partial, id) {
  for (const t of partial.tabs) for (const s of t.sections) if (s.id === id) return s;
  return null;
}

export function kpiValue(partial, label) {
  for (const t of partial.tabs) for (const s of t.sections) {
    if (s.type !== "kpis") continue;
    const item = s.items.find((i) => i.label === label);
    if (item) return item.value;
  }
  return undefined;
}

/** Builds a valid PDF (with a real xref table). pages: array of content-stream strings. */
export function makePdf(pages, { info = "", size = [595, 842], fontName = "Helvetica", extraObjects = [], xobjects = {} } = {}) {
  const objs = [];
  const n = pages.length;
  objs.push("<</Type/Catalog/Pages 2 0 R>>");
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push(`<</Type/Pages/Kids[${kids}]/Count ${n}>>`);
  objs.push(`<</Type/Font/Subtype/Type1/BaseFont/${fontName}>>`);
  // xobjects: { Im1: 0 } makes the page resources point at extraObjects[0], so a `/Im1 Do` really draws it
  const firstExtra = 4 + pages.length * 2;
  const xo = Object.entries(xobjects).map(([name, at]) => `/${name} ${firstExtra + at} 0 R`).join("");
  pages.forEach((content, i) => {
    objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${size[0]} ${size[1]}]/Contents ${5 + i * 2} 0 R/Resources<</Font<</F1 3 0 R>>${xo ? `/XObject<<${xo}>>` : ""}>>>>`);
    objs.push(`<</Length ${content.length}>>\nstream\n${content}\nendstream`);
  });
  objs.push(...extraObjects);
  const infoNum = objs.length + 1;
  if (info) objs.push(info);
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R${info ? `/Info ${infoNum} 0 R` : ""}>>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(out);
}

export function textLine(text, x, y, size = 12) {
  return `BT /F1 ${size} Tf ${x} ${y} Td (${text.replace(/[()\\]/g, "\\$&")}) Tj ET\n`;
}

export function paragraphPage(lines, top = 780) {
  return lines.map((l, i) => textLine(l, 72, top - i * 16)).join("");
}

export function tablePage(rows) {
  let out = "";
  rows.forEach((r, i) => r.forEach((cell, c) => { out += textLine(cell, 72 + c * 110, 700 - i * 16); }));
  return out;
}

export { zipSync, gzipSync, strToU8 };

/** Minimal tar writer (ustar). entries: [{name, data: string|Uint8Array}] */
export function makeTar(entries) {
  const blocks = [];
  for (const e of entries) {
    const data = typeof e.data === "string" ? strToU8(e.data) : e.data;
    const h = new Uint8Array(512);
    const put = (s, off) => h.set(strToU8(s), off);
    put(e.name, 0); put("0000644\0", 100); put("0000000\0", 108); put("0000000\0", 116);
    put(`${data.length.toString(8).padStart(11, "0")}\0`, 124); put("00000000000\0", 136);
    put("        ", 148); put("0", 156); put("ustar\0", 257); put("00", 263);
    let sum = 0; for (const b of h) sum += b;
    put(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(h);
    const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
    padded.set(data);
    blocks.push(padded);
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((a, b) => a + b.length, 0));
  let pos = 0;
  for (const b of blocks) { out.set(b, pos); pos += b.length; }
  return out;
}
