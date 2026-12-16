// Table-like sections: the Data table, the per-column profile table, the quality findings.
import { section } from "../../core/profile.js";
import { displayCell } from "./columns.js";
import { tr, trn, msg } from "../../i18n/core.js";
import { fmt, fmtInt, pct, joinSentences, typeName, isoDateTime } from "./format.js";
import { sig } from "./stats.js";

const MAX_TABLE_COLUMNS = 60;
const isNumeric = (c) => c.type === "integer" || c.type === "decimal";

const TABLE_TYPE = { integer: "number", decimal: "number", date: "date", boolean: "bool" };

export function dataTable(a, { id = "data-table", title = tr("Data"), maxRows = 2000 } = {}) {
  const { collected } = a;
  const shown = a.columns.slice(0, MAX_TABLE_COLUMNS);
  const columns = shown.map((c) => ({ key: `c${c.index}`, label: c.name, type: TABLE_TYPE[c.type] || "string", align: isNumeric(c) ? "right" : "left" }));
  const rows = collected.head.slice(0, maxRows).map((r) => {
    const out = {};
    for (const c of shown) out[`c${c.index}`] = displayCell(r[c.index], c, collected.decimalComma);
    return out;
  });
  const notes = [];
  if (collected.rows > rows.length) notes.push(tr("Showing the first {shown} of {total} rows; statistics cover all rows.", { shown: fmtInt(rows.length), total: fmtInt(collected.rows) }));
  if (a.columns.length > shown.length) notes.push(tr("Showing the first {shown} of {total} columns; the Columns tab lists them all.", { shown: shown.length, total: fmtInt(a.columns.length) }));
  return section("table", id, title, {
    subtitle: tr("{rows} rows x {columns} columns", { rows: fmtInt(collected.rows), columns: fmtInt(a.columns.length) }),
    span: 12,
    columns,
    rows,
    totalRows: collected.rows,
    ...(notes.length ? { note: joinSentences(notes) } : {}),
  });
}

function idText(c) {
  const vars = { share: pct(c.uniqueShare, 1) };
  return c.distinctCapped ? tr("about {share} distinct values (estimated)", vars) : tr("{share} distinct values", vars);
}

function detailText(c) {
  if (c.type === "date" && c.dates) return tr("{from} to {to}", { from: isoDateTime(c.dates.min), to: isoDateTime(c.dates.max) });
  if (c.type === "id") return idText(c);
  const top = c.top && c.top.items[0];
  if (!top) return c.type === "empty" ? tr("no values") : "";
  if (top.count < 2 && c.type === "text") return tr("mostly unique values");
  return `${top.label} (${pct(top.share)})`;
}

function columnTypeText(c) {
  const type = typeName(c.type);
  const base = c.discrete ? tr("{type} (discrete)", { type }) : type;
  return c.unit && (c.type === "integer" || c.type === "decimal") ? tr("{type}, {unit}", { type: base, unit: c.unit }) : base;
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
    ["name", msg("Column"), "string"], ["type", msg("Type"), "string"], ["nonNull", msg("Filled"), "number"], ["missingPct", msg("Missing %"), "number"],
    ["distinct", msg("Distinct"), "number"], ["min", msg("Min"), "number"], ["max", msg("Max"), "number"], ["mean", msg("Mean"), "number"],
    ["median", msg("Median"), "number"], ["std", msg("Std dev"), "number"], ["outliers", msg("Outliers"), "number"], ["detail", msg("Top value / range"), "string"],
  ].map(([key, label, type]) => ({ key, label: tr(label), type, align: type === "number" ? "right" : "left" }));
  const capped = a.columns.some((c) => c.distinctCapped);
  const approx = a.columns.some((c) => c.stats && c.stats.outliers.approx);
  const notes = [];
  if (capped) notes.push(tr("Distinct counts above the tracking cap (20,000 or fewer in wide tables) are estimates with about 2% error, shown to two significant digits."));
  if (approx) notes.push(tr("Outlier counts are estimated from the sample: the share found in the sample, applied to all rows."));
  return section("table", "columns-table", tr("Column profile"), {
    subtitle: tr("{n} columns, one row each", { n: fmtInt(a.columns.length) }),
    span: 12,
    columns: cols,
    rows: a.columns.map(columnRow),
    totalRows: a.columns.length,
    ...(notes.length ? { note: joinSentences(notes) } : {}),
  });
}

const PART_LABELS = [
  ["completeness", msg("Completeness"), msg("{share}  share of cells that are filled (weight 40%)")],
  ["uniqueness", msg("Uniqueness"), msg("{share}  share of rows that are not exact duplicates (20%)")],
  ["consistency", msg("Consistency"), msg("{share}  values that fit their column's type (20%)")],
  ["outliers", msg("Outlier burden"), msg("{share}  outliers beyond 2% of numeric cells cost points (10%)")],
  ["structure", msg("Structure"), msg("{share}  rows with the right field count, no empty columns (10%)")],
];

export function qualityParts(a) {
  return section("keyvalue", "quality-parts", tr("How the score is made"), {
    subtitle: tr("{score} out of 100", { score: fmt(a.quality.score * 100) }),
    span: 8,
    pairs: PART_LABELS.map(([k, label, how]) => ({ k: tr(label), v: tr(how, { share: pct(a.quality.parts[k], 1) }) })),
  });
}

const SEVERITY_LABEL = { critical: msg("critical"), warning: msg("warning"), info: msg("info") };

export function issuesTable(a) {
  const issues = a.quality.issues;
  if (issues.length === 0) {
    return section("callout", "quality-issues", tr("Findings"), {
      span: 12,
      tone: "info",
      headline: tr("Nothing to fix"),
      body: tr("Checked for empty and mostly-empty columns, mixed types, exact duplicate rows, rows with the wrong number of fields, duplicate headers, constant columns and outliers. None of them were found above their thresholds."),
    });
  }
  return section("table", "quality-issues", tr("Findings"), {
    subtitle: trn(issues.length, "{n} finding, most serious first", "{n} findings, most serious first", { n: issues.length }),
    span: 12,
    columns: [
      { key: "severity", label: tr("Severity"), type: "string" },
      { key: "column", label: tr("Column"), type: "string" },
      { key: "text", label: tr("Finding"), type: "string" },
    ],
    rows: issues.slice(0, 200).map((i) => ({ severity: SEVERITY_LABEL[i.severity] ? tr(SEVERITY_LABEL[i.severity]) : i.severity, column: i.column || tr("(table)"), text: i.text })),
    totalRows: issues.length,
  });
}
