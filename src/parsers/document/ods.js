// OpenDocument spreadsheets (.ods): read the cells of content.xml, hand the busiest sheet to the table parser.

import { strFromU8 } from "fflate";
import { section } from "../../core/profile.js";
import { inflateEntry } from "./archiveList.js";
import { odfParagraphs } from "./officeXml.js";
import { decodeEntities } from "./markup.js";
import { fmtInt, plural, attempt, progress, MB } from "./util.js";

const MAX_CONTENT = 96 * MB;
const MAX_ROWS = 500000;
const MAX_COLS = 2000;
const CELL_RE = /<table:(?:covered-)?table-cell\b([^>]{0,4000}?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g;

function attr(src, name) {
  const m = new RegExp(`${name}="([^"]*)"`).exec(src);
  return m ? decodeEntities(m[1]) : null;
}

function cellValue(attrs, inner) {
  const type = attr(attrs, "office:value-type");
  if (!type) return "";
  const direct = { float: "office:value", percentage: "office:value", currency: "office:value", date: "office:date-value", time: "office:time-value", boolean: "office:boolean-value" }[type];
  const v = direct ? attr(attrs, direct) : attr(attrs, "office:string-value");
  if (v !== null && v !== "") return v;
  return inner ? odfParagraphs(inner).map((p) => p.text).join(" ") : "";
}

/** Cells of one row chunk, with repeated columns expanded (trailing empties are dropped). */
function rowCells(chunk) {
  const out = [];
  CELL_RE.lastIndex = 0;
  let m;
  while ((m = CELL_RE.exec(chunk)) !== null) {
    const value = cellValue(m[1], m[2]);
    const rep = Number(attr(m[1], "table:number-columns-repeated")) || 1;
    const n = value === "" ? 0 : Math.min(rep, 1000);
    if (value === "") { out.push(...new Array(Math.min(rep, 50)).fill("")); continue; }
    for (let i = 0; i < n && out.length < MAX_COLS; i++) out.push(value);
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

/** Cells of one row chunk (it ends with the row's closing tag) and how often the row repeats. */
function parseRow(chunk) {
  const start = chunk.lastIndexOf("<table:table-row");
  const cells = rowCells(start >= 0 ? chunk.slice(start) : chunk);
  const head = start >= 0 ? chunk.slice(start, chunk.indexOf(">", start) + 1) : "";
  const rep = cells.length === 0 ? 1 : Math.min(Number(attr(head, "table:number-rows-repeated")) || 1, 10000);
  return { cells, rep };
}

function rowsOfSheet(xml) {
  const rows = [];
  const chunks = xml.split("</table:table-row>");
  chunks.pop(); // text after the last row end
  for (const chunk of chunks) {
    if (rows.length >= MAX_ROWS) break;
    const { cells, rep } = parseRow(chunk);
    for (let i = 0; i < rep && rows.length < MAX_ROWS; i++) rows.push(cells);
  }
  while (rows.length > 0 && rows[rows.length - 1].length === 0) rows.pop();
  return rows;
}

/** [{name, xml}] for each <table:table> of content.xml. */
function sheetsOf(content) {
  const out = [];
  let pos = content.indexOf("<table:table ");
  while (pos !== -1) {
    const end = content.indexOf("</table:table>", pos);
    if (end === -1) break;
    const head = content.slice(pos, content.indexOf(">", pos) + 1);
    out.push({ name: attr(head, "table:name") || `Sheet ${out.length + 1}`, xml: content.slice(pos, end) });
    pos = content.indexOf("<table:table ", end);
  }
  return out;
}

function csvField(v) {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(rows) {
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return rows.map((r) => Array.from({ length: width }, (_, i) => csvField(r[i] ?? "")).join(",")).join("\n");
}

function cellCount(rows) {
  return rows.reduce((a, r) => a + r.filter((c) => c !== "").length, 0);
}

function notReadable(file, why, sheetCount = 0) {
  return {
    kind: "archive", title: file.name, subtitle: "OpenDocument spreadsheet · no cell data",
    headline: `This OpenDocument spreadsheet holds no readable cell data (${why}).`,
    insights: [
      { text: `${plural(sheetCount, "sheet")} found, with 0 cells that hold a value.`, tone: "info" },
      { text: "Only cell values are read; an empty grid of formatted cells has nothing to chart.", tone: "info" },
      { text: "Nothing was invented: the numbers above are what content.xml holds.", tone: "info" },
    ],
    tabs: [{ id: "story", title: "Overview", sections: [section("callout", "ods-empty", "No cell data", { span: 12, tone: "empty", headline: "No cells to chart.", body: `The file is a valid package, but ${why}.` })] }],
    notes: ["Only the cell values stored in content.xml are read; formulas appear as their last calculated result."],
  };
}

function adapt(partial, file, main, sheets, rows) {
  const others = sheets.length - 1;
  const skip = `; the other ${plural(others, "sheet")} (${sheets.filter((s) => s !== main).slice(0, 6).map((s) => s.name).join(", ")}) ${others === 1 ? "was" : "were"} not`;
  const notes = [`Sheet "${main.name}" was analysed${others > 0 ? skip : ""}.`,
    "Cell values come from content.xml; formulas appear as their last calculated result. Dates and numbers keep their stored form.", ...(partial.notes || [])];
  if (rows.length >= MAX_ROWS) notes.push(`Only the first ${fmtInt(MAX_ROWS)} rows were read.`);
  const subtitle = String(partial.subtitle || "").replace(/^CSV\b/i, "OpenDocument spreadsheet");
  return { ...partial, title: file.name, subtitle, notes };
}

/** Reads an ODS package and routes its busiest sheet through the table analyser. */
export async function analyzeSpreadsheetPackage(file, bytes, entries, ctx, fallback) {
  const entry = entries.find((e) => e.name === "content.xml");
  if (!entry || entry.size > MAX_CONTENT) {
    const p = fallback();
    p.notes = [...(p.notes || []), "The sheet data (content.xml) is missing or over the 96 MB read limit, so no cells were read."];
    return p;
  }
  progress(ctx, 0.3, "Reading spreadsheet cells", {});
  const content = attempt(() => strFromU8(inflateEntry(bytes, "content.xml") || new Uint8Array()), "");
  const sheets = sheetsOf(content).map((s) => ({ ...s, rows: rowsOfSheet(s.xml) }));
  if (sheets.length === 0) return notReadable(file, "no sheet was found", 0);
  const main = sheets.reduce((best, s) => (cellCount(s.rows) > cellCount(best.rows) ? s : best), sheets[0]);
  if (cellCount(main.rows) === 0) return notReadable(file, `${plural(sheets.length, "sheet")} found, all empty`, sheets.length);
  const { analyzeTabular } = await import("../tabular.js");
  const base = file.name.replace(/\.[^.]+$/, "") || "sheet";
  const csv = new File([toCsv(main.rows)], `${base}.csv`, { lastModified: file.lastModified });
  const partial = await analyzeTabular(csv, ctx, { kind: "tabular", ext: "csv", family: "csv", mime: "text/csv", label: "CSV" });
  return adapt(partial, file, main, sheets, main.rows);
}
