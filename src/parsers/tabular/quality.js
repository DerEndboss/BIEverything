// Data-quality findings and the 0..1 quality score, all measured from the profile.
import { qualityScore } from "./stats.js";
import { tr, trn } from "../../i18n/core.js";
import { pct, fmt, fmtInt } from "./format.js";

const isNumeric = (c) => c.type === "integer" || c.type === "decimal";

function outlierShare(c) {
  const s = c.stats;
  return s && s.count ? s.outliers.share : 0;
}

const issue = (severity, c, text) => ({ severity, column: c.name, text });

function missingIssue(c) {
  if (c.missingShare < 0.02) return null;
  return issue(c.missingShare >= 0.3 ? "critical" : "warning", c, tr("{name} is {share} empty ({n} missing values).", { name: c.name, share: pct(c.missingShare), n: fmtInt(c.missing) }));
}

function mixedText(c) {
  const vars = { name: c.name, n: fmtInt(c.conflicts) };
  if (c.type === "date") return trn(c.conflicts, "{name} mixes types: {n} value does not look like dates.", "{name} mixes types: {n} values do not look like dates.", vars);
  if (c.type === "boolean") return trn(c.conflicts, "{name} mixes types: {n} value does not look like yes/no values.", "{name} mixes types: {n} values do not look like yes/no values.", vars);
  return trn(c.conflicts, "{name} mixes types: {n} value does not look like numbers.", "{name} mixes types: {n} values do not look like numbers.", vars);
}

function mixedIssue(c) {
  if (!(c.conflicts > 0 && c.conflicts / Math.max(1, c.nonNull) >= 0.01)) return null;
  return issue("warning", c, mixedText(c));
}

const constantIssue = (c) => (c.type === "constant" ? issue("info", c, tr("{name} holds the same value in every row.", { name: c.name })) : null);

function outlierIssue(c) {
  return isNumeric(c) && outlierShare(c) >= 0.05 ? issue("info", c, tr("{name} has {share} outliers beyond 1.5 x IQR.", { name: c.name, share: pct(outlierShare(c), 1) })) : null;
}

function dateOrderIssue(c) {
  return c.dateOrderAssumed ? issue("info", c, tr("{name} has dates like 03/05/2024; month-first was assumed because no value settles it.", { name: c.name })) : null;
}

const CHECKS = [missingIssue, mixedIssue, constantIssue, outlierIssue, dateOrderIssue];

function columnIssues(c) {
  if (c.type === "empty") return [issue("warning", c, tr("{name} is empty in every row.", { name: c.name }))];
  return CHECKS.map((check) => check(c)).filter(Boolean);
}

function duplicateText(collected) {
  return trn(collected.dupes, "{n} row is an exact duplicate of an earlier row ({share}).", "{n} rows are exact duplicates of an earlier row ({share}).", { n: fmtInt(collected.dupes), share: pct(collected.dupes / Math.max(1, collected.rows), 1) });
}

function tableIssues(collected, duplicateHeaders) {
  const out = [];
  const add = (severity, text) => out.push({ severity, column: null, text });
  if (collected.dupes > 0) add("warning", duplicateText(collected));
  if (collected.ragged > 0) add("warning", trn(collected.ragged, "{n} row has a different number of fields than the header.", "{n} rows have a different number of fields than the header.", { n: fmtInt(collected.ragged) }));
  if (collected.emptyRows > 0) add("info", trn(collected.emptyRows, "{n} completely empty row was ignored.", "{n} completely empty rows were ignored.", { n: fmtInt(collected.emptyRows) }));
  if (duplicateHeaders > 0) add("info", trn(duplicateHeaders, "{n} duplicate or blank header had to be renamed.", "{n} duplicate or blank headers had to be renamed.", { n: fmtInt(duplicateHeaders) }));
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
