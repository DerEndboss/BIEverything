// Data-quality findings and the 0..1 quality score, all measured from the profile.
import { qualityScore } from "./stats.js";
import { pct, plural, fmt, fmtInt } from "./format.js";

const isNumeric = (c) => c.type === "integer" || c.type === "decimal";

function outlierShare(c) {
  const s = c.stats;
  return s && s.count ? s.outliers.share : 0;
}

const issue = (severity, c, text) => ({ severity, column: c.name, text });

function missingIssue(c) {
  if (c.missingShare < 0.02) return null;
  return issue(c.missingShare >= 0.3 ? "critical" : "warning", c, `${c.name} is ${pct(c.missingShare)} empty (${fmtInt(c.missing)} missing values).`);
}

const LIKE = { date: "dates", boolean: "yes/no values" };

function mixedIssue(c) {
  if (!(c.conflicts > 0 && c.conflicts / Math.max(1, c.nonNull) >= 0.01)) return null;
  return issue("warning", c, `${c.name} mixes types: ${plural(c.conflicts, "value")} do not look like ${LIKE[c.type] || "numbers"}.`);
}

const constantIssue = (c) => (c.type === "constant" ? issue("info", c, `${c.name} holds the same value in every row.`) : null);

function outlierIssue(c) {
  return isNumeric(c) && outlierShare(c) >= 0.05 ? issue("info", c, `${c.name} has ${pct(outlierShare(c), 1)} outliers beyond 1.5 x IQR.`) : null;
}

function dateOrderIssue(c) {
  return c.dateOrderAssumed ? issue("info", c, `${c.name} has dates like 03/05/2024; month-first was assumed because no value settles it.`) : null;
}

const CHECKS = [missingIssue, mixedIssue, constantIssue, outlierIssue, dateOrderIssue];

function columnIssues(c) {
  if (c.type === "empty") return [issue("warning", c, `${c.name} is empty in every row.`)];
  return CHECKS.map((check) => check(c)).filter(Boolean);
}

function tableIssues(collected, duplicateHeaders) {
  const out = [];
  if (collected.dupes > 0) {
    out.push({ severity: "warning", column: null, text: `${plural(collected.dupes, "row")} ${collected.dupes === 1 ? "is an exact duplicate" : "are exact duplicates"} of an earlier row (${pct(collected.dupes / Math.max(1, collected.rows), 1)}).` });
  }
  if (collected.ragged > 0) out.push({ severity: "warning", column: null, text: `${plural(collected.ragged, "row")} ${collected.ragged === 1 ? "has" : "have"} a different number of fields than the header.` });
  if (collected.emptyRows > 0) out.push({ severity: "info", column: null, text: `${plural(collected.emptyRows, "completely empty row")} ${collected.emptyRows === 1 ? "was" : "were"} ignored.` });
  if (duplicateHeaders > 0) out.push({ severity: "info", column: null, text: `${plural(duplicateHeaders, "duplicate or blank header")} had to be renamed.` });
  out.push(...(collected.findings || []));
  return out;
}

const ORDER = { critical: 0, warning: 1, info: 2 };

export function assessQuality(collected, columns, headerFixes = 0) {
  const issues = [...tableIssues(collected, headerFixes), ...columns.flatMap(columnIssues)];
  issues.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const rows = collected.rows;
  const cols = columns.length;
  const numeric = columns.filter(isNumeric);
  const stat = {
    rows,
    cols,
    missingCells: columns.reduce((s, c) => s + c.missing, 0),
    dupRows: collected.dupes,
    conflictCells: columns.reduce((s, c) => s + c.conflicts, 0),
    nonNullCells: columns.reduce((s, c) => s + c.nonNull, 0),
    ragged: collected.ragged,
    outlierCells: numeric.reduce((s, c) => s + (c.stats ? c.stats.outliers.share * c.stats.count : 0), 0),
    numericCells: numeric.reduce((s, c) => s + (c.stats ? c.stats.count : 0), 0),
    emptyCols: columns.filter((c) => c.type === "empty").length,
  };
  const { score, parts } = qualityScore(stat);
  return { score, parts, issues, conflictCells: stat.conflictCells, counted: issues.filter((i) => i.severity !== "info").length, missingCells: stat.missingCells, totalCells: rows * cols, summary: `${fmt(score * 100)}/100` };
}
