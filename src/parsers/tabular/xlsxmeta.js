// What the cell values of a workbook cannot say: which sheets are hidden, which cells are merged, which cells hold
// Excel errors or formulas that were never calculated, and which columns are formatted as percent.
// Read straight from the XML parts with fflate; any problem simply means "no extra information".
import { unzipSync, strFromU8 } from "fflate";

const MAX_SHEET_XML = 80 * 1024 * 1024;
const PERCENT_BUILTIN = new Set([9, 10]);

const unescapeXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function attr(tag, name) {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
}

/** Column letters to a zero-based index: A -> 0, AB -> 27. */
export function columnIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  return m ? { col: columnIndex(m[1]), row: Number(m[2]) - 1 } : null;
}

function parseWorkbook(xml) {
  const out = [];
  for (const m of xml.matchAll(/<sheet\b[^>]*>/g)) {
    out.push({ name: unescapeXml(attr(m[0], "name") || ""), rid: attr(m[0], "r:id"), state: attr(m[0], "state") || "visible" });
  }
  return out;
}

function parseRels(xml) {
  const map = new Map();
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) map.set(attr(m[0], "Id"), attr(m[0], "Target") || "");
  return map;
}

function sheetPath(target) {
  const t = target.replace(/^\/+/, "");
  return t.startsWith("xl/") ? t : `xl/${t}`;
}

/** Style ids (positions in cellXfs) whose number format is a percentage. */
function percentStyles(xml) {
  const custom = new Map();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], "numFmtId")), unescapeXml(attr(m[0], "formatCode") || ""));
  const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  const ids = new Set();
  if (!block) return ids;
  let index = 0;
  for (const m of block[1].matchAll(/<xf\b[^>]*>/g)) {
    const fmtId = Number(attr(m[0], "numFmtId") || 0);
    const code = custom.get(fmtId);
    if (PERCENT_BUILTIN.has(fmtId) || (code !== undefined && /%/.test(code.replace(/"[^"]*"/g, "")))) ids.add(index);
    index++;
  }
  return ids;
}

function parseMerges(xml) {
  const merges = [];
  const at = xml.lastIndexOf("<mergeCells");
  if (at < 0) return merges;
  for (const m of xml.slice(at).matchAll(/<mergeCell\b[^>]*>/g)) {
    const [a, b] = (attr(m[0], "ref") || "").split(":");
    const from = parseRef(a || "");
    const to = parseRef(b || a || "");
    if (from && to) merges.push({ r1: from.row, c1: from.col, r2: to.row, c2: to.col });
  }
  return merges;
}

function bump(map, key, by = 1) {
  map.set(key, (map.get(key) || 0) + by);
}

function cellColumn(tag) {
  const ref = attr(tag, "r");
  return ref ? columnIndex(/^[A-Z]+/.exec(ref)[0]) : -1;
}

const TEXTY = new Set(["s", "str", "b", "inlineStr"]);

function tallyCell(tag, body, pctStyles, t) {
  const col = cellColumn(tag);
  const type = attr(tag, "t");
  if (type === "e") {
    t.errors.count++;
    bump(t.errors.byCol, col);
    const code = /<v>([^<]*)<\/v>/.exec(body);
    if (code) bump(t.errors.codes, code[1]);
  } else if (body.includes("<f") && !body.includes("<v>")) {
    t.uncached.count++;
    bump(t.uncached.byCol, col);
  } else if (body.includes("<v>") && !TEXTY.has(type)) {
    bump(t.numeric, col);
    if (pctStyles.has(Number(attr(tag, "s")))) bump(t.percent, col);
  }
}

/** One pass over the cells of a sheet: errors, uncached formulas and the percent-style votes per column. */
function scanCells(xml, pctStyles) {
  const t = { errors: { count: 0, byCol: new Map(), codes: new Map() }, uncached: { count: 0, byCol: new Map() }, percent: new Map(), numeric: new Map() };
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) tallyCell(m[1], m[2] || "", pctStyles, t);
  const percentCols = new Set([...t.percent].filter(([c, n]) => n / (t.numeric.get(c) || 1) >= 0.6).map(([c]) => c));
  return { errors: t.errors, uncached: t.uncached, percentCols };
}

/**
 * Per-sheet extras keyed by sheet name: {state, merges, errors, uncached, percentCols}.
 * Returns an empty Map when the file cannot be inspected.
 */
export function scanWorkbook(bytes) {
  const out = new Map();
  try {
    const files = unzipSync(bytes, {
      filter: (f) => f.name === "xl/workbook.xml" || f.name === "xl/_rels/workbook.xml.rels" || f.name === "xl/styles.xml" || (/^xl\/worksheets\/[^/]+\.xml$/.test(f.name) && f.originalSize <= MAX_SHEET_XML),
    });
    if (!files["xl/workbook.xml"]) return out;
    const sheets = parseWorkbook(strFromU8(files["xl/workbook.xml"]));
    const rels = files["xl/_rels/workbook.xml.rels"] ? parseRels(strFromU8(files["xl/_rels/workbook.xml.rels"])) : new Map();
    const pct = files["xl/styles.xml"] ? percentStyles(strFromU8(files["xl/styles.xml"])) : new Set();
    for (const s of sheets) {
      const part = files[sheetPath(rels.get(s.rid) || "")];
      const info = { state: s.state, merges: [], errors: { count: 0, byCol: new Map(), codes: new Map() }, uncached: { count: 0, byCol: new Map() }, percentCols: new Set() };
      if (part) {
        const xml = strFromU8(part);
        info.merges = parseMerges(xml);
        Object.assign(info, scanCells(xml, pct));
      }
      out.set(s.name, info);
    }
  } catch {
    out.clear();
  }
  return out;
}
