// Table-like sections: the Data table, the per-column profile table, the quality findings.
import { section } from "../../core/profile.js";
import { displayCell } from "./columns.js";
import { fmt, fmtInt, pct, isoDateTime } from "./format.js";
import { sig } from "./stats.js";

const MAX_TABLE_COLUMNS = 60;
const isNumeric = (c) => c.type === "integer" || c.type === "decimal";

const TABLE_TYPE = { integer: "number", decimal: "number", date: "date", boolean: "bool" };

export function dataTable(a, { id = "data-table", title = "Data", maxRows = 2000 } = {}) {
  const { collected } = a;
  const shown = a.columns.slice(0, MAX_TABLE_COLUMNS);
  const columns = shown.map((c) => ({ key: `c${c.index}`, label: c.name, type: TABLE_TYPE[c.type] || "string", align: isNumeric(c) ? "right" : "left" }));
  const rows = collected.head.slice(0, maxRows).map((r) => {
    const out = {};
    for (const c of shown) out[`c${c.index}`] = displayCell(r[c.index], c, collected.decimalComma);
    return out;
  });
  const notes = [];
  if (collected.rows > rows.length) notes.push(`Showing the first ${fmtInt(rows.length)} of ${fmtInt(collected.rows)} rows; statistics cover all rows.`);
  if (a.columns.length > shown.length) notes.push(`Showing the first ${shown.length} of ${fmtInt(a.columns.length)} columns; the Columns tab lists them all.`);
  return section("table", id, title, {
    subtitle: `${fmtInt(collected.rows)} rows x ${fmtInt(a.columns.length)} columns`,
    span: 12,
    columns,
    rows,
    totalRows: collected.rows,
    ...(notes.length ? { note: notes.join(" ") } : {}),
  });
}

function detailText(c) {
  if (c.type === "date" && c.dates) return `${isoDateTime(c.dates.min)} to ${isoDateTime(c.dates.max)}`;
  if (c.type === "id") return c.distinctCapped ? `about ${pct(c.uniqueShare, 1)} distinct values (estimated)` : `${pct(c.uniqueShare, 1)} distinct values`;
  const top = c.top && c.top.items[0];
  if (!top) return c.type === "empty" ? "no values" : "";
  if (top.count < 2 && c.type === "text") return "mostly unique values";
  return `${top.label} (${pct(top.share)})`;
}

function columnTypeText(c) {
  const base = c.discrete ? `${c.type} (discrete)` : c.type;
  return c.unit && (c.type === "integer" || c.type === "decimal") ? `${base}, ${c.unit}` : base;
}

function columnRow(c) {
  const s = c.stats;
  return {
    name: c.name,
    type: columnTypeText(c),
    nonNull: c.nonNull,
    missingPct: Math.round(c.missingShare * 1000) / 10,
    distinct: c.distinctCapped ? sig(c.distinct, 2) : c.distinct,
    min: s ? s.min : null,
    max: s ? s.max : null,
    mean: s ? s.mean : null,
    median: s ? s.median : null,
    std: s ? s.std : null,
    outliers: s ? (s.outliers.approx ? sig(s.outliers.count, 2) : s.outliers.count) : null,
    detail: detailText(c),
  };
}

export function columnsTable(a) {
  const cols = [
    ["name", "Column", "string"], ["type", "Type", "string"], ["nonNull", "Filled", "number"], ["missingPct", "Missing %", "number"],
    ["distinct", "Distinct", "number"], ["min", "Min", "number"], ["max", "Max", "number"], ["mean", "Mean", "number"],
    ["median", "Median", "number"], ["std", "Std dev", "number"], ["outliers", "Outliers", "number"], ["detail", "Top value / range", "string"],
  ].map(([key, label, type]) => ({ key, label, type, align: type === "number" ? "right" : "left" }));
  const capped = a.columns.some((c) => c.distinctCapped);
  const approx = a.columns.some((c) => c.stats && c.stats.outliers.approx);
  const notes = [];
  if (capped) notes.push("Distinct counts above the tracking cap (20,000 or fewer in wide tables) are estimates with about 2% error, shown to two significant digits.");
  if (approx) notes.push("Outlier counts are estimated from the sample: the share found in the sample, applied to all rows.");
  return section("table", "columns-table", "Column profile", {
    subtitle: `${fmtInt(a.columns.length)} columns, one row each`,
    span: 12,
    columns: cols,
    rows: a.columns.map(columnRow),
    totalRows: a.columns.length,
    ...(notes.length ? { note: notes.join(" ") } : {}),
  });
}

const PART_LABELS = [
  ["completeness", "Completeness", "share of cells that are filled (weight 40%)"],
  ["uniqueness", "Uniqueness", "share of rows that are not exact duplicates (20%)"],
  ["consistency", "Consistency", "values that fit their column's type (20%)"],
  ["outliers", "Outlier burden", "outliers beyond 2% of numeric cells cost points (10%)"],
  ["structure", "Structure", "rows with the right field count, no empty columns (10%)"],
];

export function qualityParts(a) {
  return section("keyvalue", "quality-parts", "How the score is made", {
    subtitle: `${fmt(a.quality.score * 100)} out of 100`,
    span: 8,
    pairs: PART_LABELS.map(([k, label, how]) => ({ k: label, v: `${pct(a.quality.parts[k], 1)}  ${how}` })),
  });
}

export function issuesTable(a) {
  const issues = a.quality.issues;
  if (issues.length === 0) {
    return section("callout", "quality-issues", "Findings", {
      span: 12,
      tone: "info",
      headline: "Nothing to fix",
      body: "Checked for empty and mostly-empty columns, mixed types, exact duplicate rows, rows with the wrong number of fields, duplicate headers, constant columns and outliers. None of them were found above their thresholds.",
    });
  }
  return section("table", "quality-issues", "Findings", {
    subtitle: `${issues.length} finding${issues.length === 1 ? "" : "s"}, most serious first`,
    span: 12,
    columns: [
      { key: "severity", label: "Severity", type: "string" },
      { key: "column", label: "Column", type: "string" },
      { key: "text", label: "Finding", type: "string" },
    ],
    rows: issues.slice(0, 200).map((i) => ({ severity: i.severity, column: i.column || "(table)", text: i.text })),
    totalRows: issues.length,
  });
}
