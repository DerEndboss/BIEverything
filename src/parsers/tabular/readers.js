// Format readers: CSV/TSV (chunked, record-aligned), NDJSON (chunked), JSON arrays, XLSX workbooks.
// Every reader pushes rows into a streaming collector and returns the collected result plus notes.
import Papa from "papaparse";
import { createCollector as createRawCollector } from "./accumulate.js";
import { startExact } from "./exact.js";
import { scanWorkbook } from "./xlsxmeta.js";
import { fillMerged, fixClockCells, scalePercent, trimTrailing, sheetFindings, TOTAL_LABEL } from "./sheets.js";
import { classify, SHAPE, cleanNumberText } from "./values.js";
import { tr, trn } from "../../i18n/core.js";
import { fmtInt } from "./format.js";
import { createRecordSplitter, opensObjectArray } from "./jsonstream.js";

const CHUNK_BYTES = 4 * 1024 * 1024;
const SNIFF_BYTES = 256 * 1024;
const MAX_COLUMNS = 400;
const MAX_CARRY = 48 * 1024 * 1024;

export class AbortError extends Error {
  constructor() {
    super("Analysis aborted");
    this.name = "AbortError";
  }
}

export function checkAbort(signal) {
  if (signal && signal.aborted) throw new AbortError();
}

export const stripBom = (s) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// ---------------- shared helpers ----------------

/** Every reader streams rows into a collector that also keeps exact per-bucket sums once the table outgrows its sample. */
const createCollector = (opts) => createRawCollector({ ...opts, exactFactory: startExact });

/** Unique, non-empty column names: blanks become "Column N", repeats get " (2)", " (3)". */
export function uniqueNames(raw) {
  const seen = new Map();
  const notes = { blank: 0, duplicate: 0 };
  const names = raw.map((cell, i) => {
    let name = cell === null || cell === undefined ? "" : stripBom(String(cell)).trim();
    if (name === "") {
      name = tr("Column {n}", { n: i + 1 });
      notes.blank++;
    }
    const count = (seen.get(name) || 0) + 1;
    seen.set(name, count);
    if (count === 1) return name;
    notes.duplicate++;
    return `${name} (${count})`;
  });
  return { names, notes };
}

function cellKind(c) {
  const k = classify(c);
  if (k === SHAPE.NULL) return "null";
  return k === SHAPE.TEXT || k === SHAPE.BOOL ? "text" : "other";
}

/** Header heuristic: the first row is a header unless most of its filled cells look like numbers/dates. */
export function looksLikeHeader(row) {
  let text = 0;
  let filled = 0;
  for (const c of row) {
    const kind = cellKind(c);
    if (kind === "null") continue;
    filled++;
    if (kind === "text") text++;
  }
  return filled > 0 && text / filled >= 0.5;
}

// Evidence for the decimal separator. Only shapes that cannot be read both ways count as strong evidence.
const EU_STRONG = [/^-?[1-9]\d{0,2}(?:\.\d{3})+,\d+$/, /^-?\d+,(?:\d{1,2}|\d{4,})$/, /^-?0,\d+$/, /^-?[1-9]\d{0,2}(?:\.\d{3}){2,}$/];
const US_STRONG = [/^-?[1-9]\d{0,2}(?:,\d{3})+\.\d+$/, /^-?\d+\.(?:\d{1,2}|\d{4,})$/, /^-?0\.\d+$/, /^-?[1-9]\d{0,2}(?:,\d{3}){2,}$/];
const AMBIGUOUS = /^-?[1-9]\d{0,2}[.,]\d{3}$/;

function cellEvidence(cell) {
  const c = cleanNumberText(cell);
  if (c === null) return 0;
  if (EU_STRONG.some((re) => re.test(c))) return 1;
  if (US_STRONG.some((re) => re.test(c))) return -1;
  return AMBIGUOUS.test(c) ? 0.01 : 0;
}

/**
 * Does the file write decimals with a comma? Votes of unambiguous values decide; only when there are none, a non-comma
 * delimiter (";" or tab) tips "1,234" towards a decimal, because the comma is then not needed as a field separator.
 */
export function sniffDecimalComma(rows, delimiter) {
  let eu = 0;
  let us = 0;
  let weak = 0;
  for (const row of rows.slice(0, 400)) {
    for (const c of row) {
      if (typeof c !== "string") continue;
      const e = cellEvidence(c);
      if (e === 1) eu++;
      else if (e === -1) us++;
      else if (e > 0) weak++;
    }
  }
  if (eu !== us) return eu > us;
  return weak > 0 && delimiter !== ",";
}

/** Width of the first line of a parse: a delimiter that does not occur in the header line is almost never the delimiter. */
function delimiterScore(text, d) {
  const rows = Papa.parse(text, { delimiter: d, preview: 40, skipEmptyLines: true }).data;
  if (rows.length === 0) return 0;
  const counts = new Map();
  for (const r of rows) counts.set(r.length, (counts.get(r.length) || 0) + 1);
  const [width, hits] = [...counts.entries()].sort((x, y) => y[1] - x[1] || y[0] - x[0])[0];
  if (width <= 1) return 0;
  const consistency = (hits / rows.length) * (1 + Math.log2(width) / 10);
  const headerWidth = rows[0].length;
  if (headerWidth <= 1) return consistency * 0.5;
  return headerWidth === width ? consistency + 0.15 : consistency;
}

/** Delimiter by consistency of the field counts of the first rows, anchored on the header line. Ragged rows do not change the winner. */
export function guessDelimiter(text, preferred) {
  const candidates = [preferred, ",", ";", "\t", "|"].filter((d, i, a) => d && a.indexOf(d) === i);
  let best = null;
  for (const d of candidates) {
    const score = delimiterScore(text, d);
    if (score >= 0.6 && (!best || score > best.score + 1e-9)) best = { d, score };
  }
  return best ? best.d : preferred || ",";
}

const FIELD_START = new Set([",", ";", "\t", "|", "\n", "\r"]);

function opensField(text, q) {
  return q === 0 || FIELD_START.has(text[q - 1]);
}

function lastBreakBefore(text, q, from) {
  const nl = text.lastIndexOf("\n", q);
  return nl >= from ? nl : -1;
}

/**
 * Split text at the last newline that is outside quotes: [complete records, rest].
 * A quote only opens a field when it starts one (so 27" monitor stays literal) and "" inside quotes is an escape.
 */
export function splitAtRecordBoundary(text) {
  const st = { inQuote: false, boundary: -1, segStart: 0 };
  let q = text.indexOf('"');
  while (q !== -1) {
    if (st.inQuote && text.charCodeAt(q + 1) === 34) {
      q = text.indexOf('"', q + 2);
      continue;
    }
    if (st.inQuote) {
      st.inQuote = false;
      st.segStart = q + 1;
    } else if (opensField(text, q)) {
      st.boundary = Math.max(st.boundary, lastBreakBefore(text, q, st.segStart));
      st.inQuote = true;
      st.segStart = q + 1;
    }
    q = text.indexOf('"', q + 1);
  }
  if (!st.inQuote) st.boundary = Math.max(st.boundary, lastBreakBefore(text, text.length, st.segStart));
  return st.boundary < 0 ? ["", text] : [text.slice(0, st.boundary + 1), text.slice(st.boundary + 1)];
}

function makeDecoder(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { label: "utf-16le", fallback: false };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { label: "utf-16be", fallback: false };
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    return { label: "utf-8", fallback: false };
  } catch {
    return { label: "windows-1252", fallback: true };
  }
}

async function readBytes(file, start, end) {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** Yields decoded text chunks (aligned by `split`) of a file; reports bytes read. */
async function* textChunks(file, { signal, split, onBytes, decoderInfo }) {
  const head = await readBytes(file, 0, Math.min(file.size, SNIFF_BYTES));
  const info = makeDecoder(head);
  decoderInfo.label = info.label;
  decoderInfo.fallback = info.fallback;
  const decoder = new TextDecoder(info.label);
  let carry = "";
  for (let offset = 0; offset < file.size; ) {
    checkAbort(signal);
    const end = Math.min(file.size, offset + CHUNK_BYTES);
    const bytes = await readBytes(file, offset, end);
    offset = end;
    const text = carry + decoder.decode(bytes, { stream: offset < file.size });
    let body = text;
    carry = "";
    if (offset < file.size) {
      [body, carry] = split(text);
      if (carry.length > MAX_CARRY) [body, carry] = [text, ""];
    }
    onBytes(offset);
    if (body) yield body;
    await tick();
  }
  if (carry) yield carry;
}

function parseCsvText(text, delimiter, stats) {
  const res = Papa.parse(text, { delimiter, skipEmptyLines: true, quoteChar: '"' });
  for (const e of res.errors) if (e.code === "MissingQuotes") stats.badQuotes++;
  return res.data;
}

function describeDelimiter(d) {
  return { ",": "comma", ";": "semicolon", "\t": "tab", "|": "pipe" }[d] || "custom";
}

// ---------------- CSV ----------------

const isBlankCell = (c) => c === null || c === undefined || String(c).trim() === "";

/** Width of the header after dropping trailing columns whose header is blank and whose values are all empty (trailing delimiters). */
function usefulWidth(headerRow, data) {
  let w = headerRow.length;
  while (w > 1 && isBlankCell(headerRow[w - 1]) && data.every((r) => isBlankCell(r[w - 1]))) w--;
  return w;
}

function csvSetup(rows, delimiter, notes) {
  const header = looksLikeHeader(rows[0]);
  const body = header ? rows.slice(1) : rows;
  const fullRaw = header ? rows[0] : rows[0].map((_, i) => tr("Column {n}", { n: i + 1 }));
  const width = header ? usefulWidth(fullRaw, body) : fullRaw.length;
  const ignored = fullRaw.length - width;
  if (ignored > 0) notes.push(trn(ignored, "Ignored {n} empty trailing column (a delimiter at the end of every line).", "Ignored {n} empty trailing columns (a delimiter at the end of every line).", { n: fmtInt(ignored) }));
  const raw = fullRaw.slice(0, width);
  const { names, notes: n } = uniqueNames(raw);
  if (!header) notes.push(tr("No header row detected; columns are named Column 1, Column 2, ..."));
  if (n.blank) notes.push(tr("{n} column header(s) were empty and got generic names.", { n: n.blank }));
  if (n.duplicate) notes.push(tr("{n} duplicate column header(s) were renamed (name (2), name (3), ...).", { n: n.duplicate }));
  return { names, data: body, decimalComma: sniffDecimalComma(body, delimiter), headerFixes: n.blank + n.duplicate };
}

const TAIL_KEEP = 3;

/** "Summe;;;;" or "Total;;1234;5678": a label that says total, and nothing but numbers or blanks beside it. */
function isTotalRow(row, decimalComma) {
  const first = row.findIndex((c) => !isBlankCell(c));
  if (first < 0 || !TOTAL_LABEL.test(String(row[first]).trim())) return false;
  const numeric = (c) => [SHAPE.INT, SHAPE.DEC].includes(classify(c, decimalComma));
  return row.every((c, i) => i <= first || isBlankCell(c) || numeric(c));
}

function totalRowsNote(totals) {
  const label = String(totals[0].find((c) => !isBlankCell(c))).trim();
  return trn(totals.length, "{n} total row at the bottom (\"{label}\") was left out: it summarises the rows above and would double every total.", "{n} total rows at the bottom (\"{label}\") were left out: they summarise the rows above and would double every total.", { n: fmtInt(totals.length), label });
}

/** The last rows of a CSV are held back so a footer total row can be recognised and left out before it reaches any statistic. */
function createCsvFeeder(preferred, notes, maxRowsKept) {
  const stats = { badQuotes: 0 };
  const state = { session: null, delimiter: ",", tail: [], totals: [] };
  const push = (row) => {
    state.tail.push(row);
    if (state.tail.length > TAIL_KEEP) state.session.collector.push(state.tail.shift());
  };
  const open = (text) => {
    state.delimiter = guessDelimiter(text.slice(0, SNIFF_BYTES), preferred);
    const rows = parseCsvText(text, state.delimiter, stats);
    if (rows.length === 0) return;
    const setup = csvSetup(rows, state.delimiter, notes);
    const collector = createCollector({ names: setup.names, decimalComma: setup.decimalComma, countRagged: true, maxRowsKept });
    state.session = { collector, decimalComma: setup.decimalComma, headerFixes: setup.headerFixes };
    for (const r of setup.data) push(r);
  };
  const consume = (text) => {
    if (!state.session) return open(text);
    for (const r of parseCsvText(text, state.delimiter, stats)) push(r);
  };
  const finish = () => {
    const s = state.session;
    if (!s) return;
    while (state.tail.length > 1 && isTotalRow(state.tail[state.tail.length - 1], s.decimalComma)) state.totals.push(state.tail.pop());
    for (const r of state.tail) s.collector.push(r);
    state.tail = [];
    if (state.totals.length) notes.push(totalRowsNote(state.totals));
  };
  return { consume, finish, stats, state, rows: () => (state.session ? state.session.collector.rows + state.tail.length : 0) };
}

function addCsvNotes(notes, decoderInfo, stats) {
  if (decoderInfo.fallback) notes.push(tr("The file is not valid UTF-8; it was decoded as Windows-1252, so some special characters may look different."));
  if (stats.badQuotes) notes.push(tr("Some quoted fields were not closed properly; the rows around them may be merged."));
}

/** Read a CSV/TSV/semicolon file into a collector. */
export async function readCsv(file, { signal, onProgress, extHint, maxRowsKept } = {}) {
  const notes = [];
  const decoderInfo = {};
  const preferred = extHint === "tsv" || extHint === "tab" ? "\t" : undefined;
  const feeder = createCsvFeeder(preferred, notes, maxRowsKept);
  let bytes = 0;
  for await (const text of textChunks(file, { signal, split: splitAtRecordBoundary, decoderInfo, onBytes: (b) => (bytes = b) })) {
    feeder.consume(text);
    onProgress?.(Math.min(0.9, (bytes / Math.max(1, file.size)) * 0.9), tr("Reading rows"), { rows: feeder.rows(), bytes });
  }
  feeder.finish();
  addCsvNotes(notes, decoderInfo, feeder.stats);
  const { session, delimiter } = feeder.state;
  const collected = session ? session.collector.finish() : null;
  return { collected, notes, meta: { delimiter, delimiterName: describeDelimiter(delimiter), encoding: decoderInfo.label, decimalComma: !!session?.decimalComma, headerFixes: session ? session.headerFixes : 0 } };
}

// ---------------- JSON / NDJSON ----------------

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) && Object.prototype.toString.call(v) === "[object Object]";
}

function flattenInto(value, prefix, out, depth) {
  if (isPlainObject(value) && depth < 3) {
    const keys = Object.keys(value);
    if (keys.length === 0 && prefix) out[prefix] = null;
    for (const k of keys) flattenInto(value[k], prefix ? `${prefix}.${k}` : k, out, depth + 1);
    return;
  }
  out[prefix || "value"] = Array.isArray(value) ? JSON.stringify(value) : value;
}

export function flattenRecord(rec) {
  const out = {};
  flattenInto(rec, "", out, 0);
  return out;
}

function createObjectSink(maxRowsKept) {
  const names = [];
  const index = new Map();
  const collector = createCollector({ names, maxRowsKept });
  const st = { dropped: 0 };
  const push = (rec) => {
    const flat = flattenRecord(rec);
    const row = [];
    for (const k of Object.keys(flat)) {
      let idx = index.get(k);
      if (idx === undefined) {
        if (names.length >= MAX_COLUMNS) {
          st.dropped++;
          continue;
        }
        idx = names.length;
        names.push(k);
        index.set(k, idx);
      }
      row[idx] = flat[k];
    }
    collector.push(row);
  };
  return { push, collector, st, names };
}

const droppedKeysNote = (dropped) => tr("Only the first {max} distinct keys are shown; {n} further values were left out.", { max: MAX_COLUMNS, n: dropped });

/** Newline-delimited JSON, streamed. */
export async function readNdjson(file, { signal, onProgress, maxRowsKept } = {}) {
  const sink = createObjectSink(maxRowsKept);
  const decoderInfo = {};
  const notes = [];
  let bad = 0;
  let bytes = 0;
  const split = (t) => {
    const i = t.lastIndexOf("\n");
    return i < 0 ? ["", t] : [t.slice(0, i + 1), t.slice(i + 1)];
  };
  for await (const text of textChunks(file, { signal, split, decoderInfo, onBytes: (b) => (bytes = b) })) {
    for (const line of text.split("\n")) {
      const t = stripBom(line.trim());
      if (t === "") continue;
      try {
        sink.push(JSON.parse(t));
      } catch {
        bad++;
      }
    }
    onProgress?.(Math.min(0.9, (bytes / Math.max(1, file.size)) * 0.9), tr("Reading records"), { rows: sink.collector.rows, bytes });
  }
  if (bad) notes.push(tr("{n} line(s) were not valid JSON and were skipped.", { n: bad }));
  if (sink.st.dropped) notes.push(droppedKeysNote(sink.st.dropped));
  return { collected: sink.collector.finish(), notes, meta: { encoding: decoderInfo.label } };
}

const KEYED_PATH = "(keyed objects)";

/** Find the list of records inside a parsed JSON value. */
export function findRecords(value) {
  if (Array.isArray(value)) return { records: value, path: "" };
  if (value === null || typeof value !== "object") return null;
  const entries = Object.entries(value);
  const arrays = entries.filter(([, v]) => Array.isArray(v) && v.length > 0 && v.every((x) => x !== null && typeof x === "object"));
  if (arrays.length > 0) {
    arrays.sort((a, b) => b[1].length - a[1].length);
    return { records: arrays[0][1], path: arrays[0][0] };
  }
  const keyed = entries.length > 1 && entries.every(([, v]) => v !== null && typeof v === "object" && !Array.isArray(v));
  if (keyed) return { records: entries.map(([key, v]) => ({ key, ...v })), path: KEYED_PATH };
  return null;
}

function pushRecords(sink, records) {
  const arrayRows = records.length > 1 && records.every((r) => Array.isArray(r));
  if (arrayRows) return false;
  for (const rec of records) sink.push(rec);
  return true;
}

function pushArrayRows(records, notes) {
  const header = looksLikeHeader(records[0]);
  const { names } = uniqueNames(header ? records[0] : records[0].map((_, i) => tr("Column {n}", { n: i + 1 })));
  const collector = createCollector({ names });
  for (const r of header ? records.slice(1) : records) collector.push(r.map((c) => (c !== null && typeof c === "object" ? JSON.stringify(c) : c)));
  if (!header) notes.push(tr("No header row detected; columns are named Column 1, Column 2, ..."));
  return collector.finish();
}

const MAX_JSON_BYTES = 300 * 1024 * 1024;
const STREAM_JSON_BYTES = 8 * 1024 * 1024;

/** A top-level array of objects, streamed record by record: no size limit, memory stays flat. */
async function readJsonStream(file, { signal, onProgress, maxRowsKept }) {
  const sink = createObjectSink(maxRowsKept);
  const splitter = createRecordSplitter();
  const decoderInfo = {};
  const notes = [];
  let bad = 0;
  let bytes = 0;
  for await (const text of textChunks(file, { signal, split: (t) => [t, ""], decoderInfo, onBytes: (b) => (bytes = b) })) {
    for (const record of splitter.feed(text)) {
      try {
        sink.push(JSON.parse(record));
      } catch {
        bad++;
      }
    }
    onProgress?.(Math.min(0.9, (bytes / Math.max(1, file.size)) * 0.9), tr("Reading records"), { rows: sink.collector.rows, bytes });
  }
  if (splitter.unfinished) notes.push(tr("The JSON ends in the middle of a record (the file looks cut off); that last record was left out."));
  if (bad) notes.push(tr("{n} record(s) were not valid JSON and were skipped.", { n: bad }));
  if (sink.st.dropped) notes.push(droppedKeysNote(sink.st.dropped));
  return { collected: sink.collector.finish(), notes, meta: { path: "", encoding: decoderInfo.label } };
}

async function streamable(file) {
  if (file.size < STREAM_JSON_BYTES) return false;
  const head = new TextDecoder("utf-8").decode(await readBytes(file, 0, 4096));
  return opensObjectArray(head);
}

const fieldNote = (path) => tr("The records were read from the \"{path}\" field.", { path: path === KEYED_PATH ? tr("(keyed objects)") : path });

/** JSON document that contains (or is) an array of records. */
export async function readJson(file, { signal, onProgress, maxRowsKept } = {}) {
  const notes = [];
  if (await streamable(file)) return readJsonStream(file, { signal, onProgress, maxRowsKept });
  if (file.size > MAX_JSON_BYTES) return { collected: null, notes, unsupported: tr("This JSON file is too large to parse in the browser (over 300 MB) unless it is one plain array of objects. Newline-delimited JSON (.ndjson) is streamed and works at any size.") };
  checkAbort(signal);
  let value;
  try {
    value = JSON.parse(stripBom(await file.text()));
  } catch (e) {
    return { collected: null, notes, unsupported: tr("This file is not valid JSON ({message}).", { message: e.message }) };
  }
  const found = findRecords(value);
  if (!found || found.records.length === 0) return { collected: null, notes, unsupported: tr("This JSON does not contain a list of records, so it cannot be shown as a table.") };
  if (found.path) notes.push(fieldNote(found.path));
  const sink = createObjectSink(maxRowsKept);
  if (!pushRecords(sink, found.records)) return { collected: pushArrayRows(found.records, notes), notes, meta: { path: found.path } };
  if (sink.st.dropped) notes.push(droppedKeysNote(sink.st.dropped));
  return { collected: sink.collector.finish(), notes, meta: { path: found.path } };
}

// ---------------- XLSX ----------------

function trimRow(row) {
  const out = row.slice();
  while (out.length && (out[out.length - 1] === null || out[out.length - 1] === undefined || out[out.length - 1] === "")) out.pop();
  return out;
}

/** Index of the header row: the first row (within the first 10) that is nearly as wide as the widest. */
export function findHeaderRow(rows) {
  const widths = rows.slice(0, 10).map((r) => trimRow(r).length);
  const widest = Math.max(0, ...widths);
  if (widest === 0) return -1;
  const need = widest >= 3 ? Math.ceil(widest * 0.6) : widest;
  return widths.findIndex((w) => w >= need);
}

/** Turn a sheet (array of rows) into a collector result. `extra` is what xlsxmeta.js read from the XML (merges, formats, errors). */
export function collectSheet(rows, { maxRowsKept, extra = null } = {}) {
  const at = findHeaderRow(rows);
  if (at < 0) return { collected: null, skippedTitleRows: 0, noHeader: false };
  const prep = { mergedFilled: fillMerged(rows, extra && extra.merges), clockCells: fixClockCells(rows), removed: { totals: 0, footnotes: 0 } };
  const { names, notes } = uniqueNames(trimRow(rows[at]));
  const pctCols = extra ? [...extra.percentCols].filter((c) => c < names.length) : [];
  const { end, removed } = trimTrailing(rows, at + 1, names.length);
  prep.removed = removed;
  const body = rows.slice(at + 1, end).map((r) => r.slice(0, names.length));
  scalePercent(body, pctCols);
  const forcedUnits = Object.fromEntries(pctCols.map((c) => [c, "%"]));
  const decimalComma = sniffDecimalComma(body, ",");
  const collector = createCollector({ names, decimalComma, countRagged: false, maxRowsKept, forcedUnits });
  for (const r of body) collector.push(r);
  const collected = collector.finish();
  collected.findings = sheetFindings(extra, names, prep);
  return { collected, skippedTitleRows: at, headerFixes: notes.blank + notes.duplicate, decimalComma };
}

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];

export async function isLegacyOle(file) {
  const b = await readBytes(file, 0, 4);
  return OLE_MAGIC.every((v, i) => b[i] === v);
}

/** Read every sheet of an .xlsx workbook: [{name, rows, extra}] (cells: string | number | boolean | Date | null). */
export async function readWorkbook(file, { signal, onProgress } = {}) {
  checkAbort(signal);
  onProgress?.(0.05, tr("Opening workbook"), { bytes: file.size });
  const mod = await import("read-excel-file/universal-single-thread");
  const buffer = await file.arrayBuffer();
  const extras = scanWorkbook(new Uint8Array(buffer));
  const sheets = await mod.default(buffer);
  checkAbort(signal);
  onProgress?.(0.5, tr("Workbook read"), { sheets: sheets.length, bytes: file.size });
  return sheets.map((s) => ({ name: s.sheet, rows: s.data, extra: extras.get(s.sheet) || null }));
}
