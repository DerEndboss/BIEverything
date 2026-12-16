// analyzeTabular(file, ctx, info) -> PartialProfile for CSV/TSV/semicolon CSV, XLSX, JSON arrays and NDJSON.
// Import-safe in a Web Worker and on the main thread (no top-level DOM access).
import { analyzeCollected } from "./tabular/analysis.js";
import { readCsv, readNdjson, readJson, readWorkbook, collectSheet, AbortError } from "./tabular/readers.js";
import { buildTabs, workbookTab, failureProfile, messageProfile, headerOnlyProfile, formatLabel } from "./tabular/report.js";
import { tr } from "../i18n/core.js";
import { fmtInt } from "./tabular/format.js";

const CSV_EXT = new Set(["csv", "tsv", "tab", "psv", "txt", "dsv"]);

async function sniffText(file) {
  const bytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  return { bytes, text: new TextDecoder("utf-8").decode(bytes) };
}

const EXT_FORMAT = { xls: "legacy", ods: "legacy", xlsx: "xlsx", xlsm: "xlsx", ndjson: "ndjson", jsonl: "ndjson", ldjson: "ndjson" };

function looksLikeNdjson(text) {
  const lines = text.replace(/^\s+/, "").split(/\r?\n/).filter((l) => l.trim());
  return lines.length > 1 && lines.slice(0, 5).every((l) => l.startsWith("{") && l.trimEnd().endsWith("}"));
}

function magicFormat(bytes) {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return "legacy";
  return bytes[0] === 0x50 && bytes[1] === 0x4b ? "xlsx" : null;
}

const extOf = (file, info) => String((info && info.ext) || file.name.split(".").pop() || "").toLowerCase();

/** Which reader? Extension first, content sniffing second (the shell's detectKind may be a stub). */
export async function detectFormat(file, info) {
  const ext = extOf(file, info);
  const { bytes, text } = await sniffText(file);
  const byMagic = magicFormat(bytes);
  if (byMagic === "legacy" || EXT_FORMAT[ext] === "legacy") return "legacy";
  if (byMagic || EXT_FORMAT[ext]) return EXT_FORMAT[ext] || byMagic;
  const jsonish = ext === "json" || (!CSV_EXT.has(ext) && /^\s*[[{]/.test(text));
  if (!jsonish) return "csv";
  return looksLikeNdjson(text) ? "ndjson" : "json";
}

function reportPhase(ctx, fraction, message, counters) {
  if (ctx.onProgress) ctx.onProgress(fraction, message, counters);
}

function profileAnalysis(file, collected, ctx, extra) {
  reportPhase(ctx, 0.92, tr("Profiling columns"), { rows: collected.rows });
  const a = analyzeCollected(collected, { fileName: file.name, headerFixes: extra.headerFixes || 0 });
  reportPhase(ctx, 0.97, tr("Building charts"), { rows: collected.rows, columns: a.cols });
  return a;
}

async function analyzeFlat(file, ctx, info, format) {
  const readers = { csv: readCsv, ndjson: readNdjson, json: readJson };
  const res = await readers[format](file, { signal: ctx.signal, onProgress: ctx.onProgress, extHint: extOf(file, info), maxRowsKept: ctx.maxRowsKept });
  if (res.unsupported) return messageProfile(file, format, res.unsupported, res.notes);
  if (!res.collected) return messageProfile(file, format, tr("This {format} file has no rows or columns: there is nothing to chart.", { format: formatLabel(format, res.meta) }), res.notes);
  if (res.collected.rows === 0) return headerOnlyProfile(file, res.collected, format, res);
  const a = profileAnalysis(file, res.collected, ctx, { headerFixes: res.meta && res.meta.headerFixes });
  return buildTabs(file, a, { format, meta: res.meta, readerNotes: res.notes });
}

function sheetEntry(name, rows, extra) {
  const parsed = collectSheet(rows, { extra });
  const state = extra ? extra.state : "visible";
  return { name, parsed, rows: parsed.collected ? parsed.collected.rows : 0, state, hidden: state !== "visible" };
}

const sheetSize = (e) => e.rows * Math.max(1, e.parsed.collected.accs.length);

/** The sheet the report is about: the largest visible one with data (a tiny lookup table or a hidden scratch sheet never wins). */
export function pickMainSheet(entries) {
  const withData = entries.map((e, i) => ({ e, i })).filter(({ e }) => e.rows > 0);
  const visible = withData.filter(({ e }) => !e.hidden);
  const pool = visible.length ? visible : withData;
  if (pool.length === 0) return -1;
  return pool.reduce((best, x) => (sheetSize(x.e) > sheetSize(best.e) ? x : best)).i;
}

async function analyzeWorkbook(file, ctx) {
  const sheets = await readWorkbook(file, { signal: ctx.signal, onProgress: ctx.onProgress });
  const entries = sheets.map((s) => sheetEntry(s.name, s.rows, s.extra));
  const mainIdx = pickMainSheet(entries);
  if (mainIdx < 0) {
    const named = entries.find((e) => e.parsed.collected);
    if (named) return headerOnlyProfile(file, named.parsed.collected, "xlsx", { notes: [], meta: {} });
    return messageProfile(file, "xlsx", tr("The workbook has {n} sheet(s) but no cells with data.", { n: fmtInt(sheets.length) }), []);
  }
  const main = entries[mainIdx];
  const a = profileAnalysis(file, main.parsed.collected, ctx, { headerFixes: main.parsed.headerFixes });
  const extras = entries.filter((e, i) => i !== mainIdx && e.rows > 0 && !e.hidden).slice(0, 10).map((e) => ({ e, a: analyzeCollected(e.parsed.collected, { fileName: file.name, headerFixes: e.parsed.headerFixes }) }));
  const overview = workbookTab(entries, mainIdx, extras);
  const profile = buildTabs(file, a, { format: "xlsx", meta: { sheets: sheets.length, decimalComma: main.parsed.decimalComma }, readerNotes: [], sheetOverview: overview.table });
  profile.tabs.push(...overview.tabs);
  profile.notes.push(...overview.notes);
  return profile;
}

/** Entry point. Never throws on bad data: unreadable files become an honest callout profile. */
export async function analyzeTabular(file, ctx = {}, info = {}) {
  try {
    const format = await detectFormat(file, info);
    if (format === "legacy") return messageProfile(file, "legacy", legacyText(file), [], { legacy: true });
    if (format === "xlsx") return await analyzeWorkbook(file, ctx);
    return await analyzeFlat(file, ctx, info, format);
  } catch (e) {
    if (e instanceof AbortError || (e && e.name === "AbortError")) throw e;
    return failureProfile(file, e);
  }
}

function legacyText(file) {
  const ext = file.name.split(".").pop().toLowerCase();
  if (ext === "ods") return tr("This is an OpenDocument spreadsheet (.ods). The browser reader only understands .xlsx and text formats, so no values were read. Save it as .xlsx or .csv and drop it again.");
  return tr("This is a legacy Excel workbook (.xls). The browser reader only understands .xlsx and text formats, so no values were read. Save it as .xlsx or .csv and drop it again.");
}
