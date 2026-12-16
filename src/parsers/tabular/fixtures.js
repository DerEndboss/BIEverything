// Test fixtures generated in code (no binaries in the repo): CSV text, sales data, minimal .xlsx files.
import { zipSync, strToU8 } from "fflate";

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function makeFile(content, name = "data.csv", type = "text/csv") {
  return new File([content], name, { type });
}

/** Deterministic pseudo random generator for reproducible fixtures. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REGIONS = ["West", "East", "North", "South"];
const PRODUCTS = ["Widget", "Gadget", "Doohickey", "Gizmo", "Thingamajig"];

/** Sales table with a December seasonal peak over `years` years, a real price*qty relationship and a few planted problems. */
export function salesCsv(rows = 3000, { years = 3, startYear = 2021 } = {}) {
  const r = rng(7);
  const lines = ["order_id,order_date,region,product,quantity,unit_price,revenue,returned,notes"];
  for (let i = 1; i <= rows; i++) {
    const y = startYear + Math.floor(r() * years);
    const m = r() < 0.18 ? 11 : Math.floor(r() * 12);
    const d = 1 + Math.floor(r() * MONTH_DAYS[m]);
    const qty = 1 + Math.floor(r() * 9);
    const price = Math.round((5 + r() * 95) * 100) / 100;
    const rev = (qty * price * (m === 11 ? 1.3 : 1)).toFixed(2);
    const region = REGIONS[Math.floor(r() * r() * 4)];
    const missing = r() < 0.04;
    lines.push([i, `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`, missing ? "" : region, PRODUCTS[Math.floor(r() * 5)], qty, price, rev, r() < 0.1 ? "yes" : "no", `note ${i % 7}`].join(","));
  }
  lines.push(lines[5]);
  return `${lines.join("\n")}\n`;
}

const X = (s) => strToU8(s);
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function colName(i) {
  return String.fromCharCode(65 + i);
}

/** Special cells: {error}, {formula} (no cached value), {pct} (percent format), {time} (h:mm:ss format). */
function specialCell(v, ref) {
  if (v.error) return `<c r="${ref}" t="e"><v>${v.error}</v></c>`;
  if (v.formula) return `<c r="${ref}"><f>${v.formula}</f></c>`;
  if (v.pct !== undefined) return `<c r="${ref}" s="2"><v>${v.pct}</v></c>`;
  return `<c r="${ref}" s="3"><v>${v.time}</v></c>`;
}

function cellXml(v, r, c) {
  const ref = `${colName(c)}${r + 1}`;
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "object" && !(v instanceof Date)) return specialCell(v, ref);
  if (v instanceof Date) return `<c r="${ref}" s="1"><v>${v.getTime() / 86400000 + 25569}</v></c>`;
  if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
  if (typeof v === "boolean") return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t>${String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</t></is></c>`;
}

function sheetXml(rows, merges = []) {
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cellXml(v, r, c)).join("")}</row>`).join("");
  const merged = merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "";
  return `<?xml version="1.0"?><worksheet ${NS}><sheetData>${body}</sheetData>${merged}</worksheet>`;
}

/** Build a minimal .xlsx from [{name, rows: any[][], state?, merges?: ["A2:A5"]}]; Date cells use a date style. Returns a Uint8Array. */
export function xlsxBytes(sheets) {
  const files = {
    "[Content_Types].xml": X('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    "_rels/.rels": X(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": X(`<?xml version="1.0"?><workbook ${NS} xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ""} r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": X(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId99" Type="${REL}/styles" Target="styles.xml"/></Relationships>`),
    "xl/styles.xml": X(`<?xml version="1.0"?><styleSheet ${NS}><fonts count="1"><font><sz val="11"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="9" applyNumberFormat="1"/><xf numFmtId="21" applyNumberFormat="1"/></cellXfs></styleSheet>`),
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = X(sheetXml(s.rows, s.merges));
  });
  return zipSync(files);
}

export function xlsxFile(sheets, name = "book.xlsx") {
  return new File([xlsxBytes(sheets)], name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
