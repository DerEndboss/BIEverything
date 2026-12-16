// Assembles tabs, notes and the fallback (callout) profiles for the tabular parser.
import { section } from "../../core/profile.js";
import { kpiSection, gaugeSection, timeSection, eventsSection, groupsSection, heatmapSection, scatterSection, typeDonut, missingBars, scoredColumnCards } from "./sections.js";
import { dataTable, columnsTable, qualityParts, issuesTable } from "./tables.js";
import { fmtInt, plural, pct } from "./format.js";

const compact = (list) => list.filter(Boolean);

export function formatLabel(format, meta = {}) {
  if (format === "csv") {
    if (meta.delimiter === "\t") return "TSV";
    if (meta.delimiter === ";") return "CSV (semicolon)";
    return meta.delimiter === "|" ? "CSV (pipe)" : "CSV";
  }
  return { ndjson: "NDJSON", json: "JSON", xlsx: "Excel", legacy: "Spreadsheet" }[format] || "Table";
}

const HERO_TYPES = new Set(["line", "histogram", "bar", "scatter", "heatmap"]);
const NOT_HERO = new Set(["missing-bars", "column-types"]);

/** Every section of the story tab with a score for how strong a finding it carries (higher = earlier). */
function scoredSections(a, cardMax) {
  const strongPair = !!(a.corr && a.corr.best && a.corr.best.strong);
  const worstGap = a.columns.reduce((m, c) => (c.type === "empty" ? m : Math.max(m, c.missingShare)), 0);
  const groups = groupsSection(a);
  const fixed = [
    [timeSection(a), 10], [eventsSection(a), 9], [scatterSection(a), strongPair ? 8.5 : 3], [groups, groups && groups.focus ? 8 : 3.2],
    [heatmapSection(a), strongPair ? 7 : 2.6], [missingBars(a), worstGap >= 0.05 ? 4.5 : 1.5], [typeDonut(a), 1], [gaugeSection(a), 0.5],
  ].map(([section, score]) => ({ section, score }));
  const cards = scoredColumnCards(a, { max: cardMax }).map(({ section, score }) => ({ section, score: score + 2 }));
  return [...fixed, ...cards].filter((x) => x.section).sort((x, y) => y.score - x.score);
}

/**
 * The story tab: the KPI block first, then the findings from strongest to weakest, the structural cards (types, gaps)
 * and the quality gauge (priority "low") last. `hero` is the id of the strongest chart, shown full width above the KPIs.
 */
export function overviewPlan(a, { cardMax = 12 } = {}) {
  const ranked = scoredSections(a, cardMax);
  const hero = ranked.find(({ section: s }) => HERO_TYPES.has(s.type) && !NOT_HERO.has(s.id) && (s.id !== "correlation" || (a.corr.best && a.corr.best.strong)));
  return { sections: [kpiSection(a), ...ranked.map((x) => x.section)], hero: hero ? hero.section.id : undefined };
}

export function overviewSections(a, opts) {
  return overviewPlan(a, opts).sections;
}

function prefixIds(sections, prefix) {
  return sections.map((s) => ({ ...s, id: `${prefix}-${s.id}` }));
}

const NOTE_RULES = [
  (a, c) => !c.sampleExact && `Charts, quartiles and correlations use a uniform random sample of ${fmtInt(c.sample.length)} of ${fmtInt(c.rows)} rows. Row counts, missing values, duplicates, minimum, maximum and mean cover all rows.`,
  (a) => a.columns.some((x) => x.distinctCapped) && "For very high-cardinality columns the distinct count is an estimate (about 2% error, HyperLogLog) and top values are counted among the values seen before the tracking cap.",
  (a, c) => c.dupCapped && "Duplicate detection stopped adding new rows to its lookup after 2 million distinct rows, so duplicates of later rows may be undercounted.",
  (a, c) => c.emptyRows > 0 && `${plural(c.emptyRows, "completely empty row")} ${c.emptyRows === 1 ? "was" : "were"} skipped.`,
  (a) => a.cols > 60 && `Wide table: ${fmtInt(a.cols)} columns. The Data tab shows the first 60; the Columns tab lists all of them.`,
  (a, c) => c.rows > c.head.length && `The Data tab embeds the first ${fmtInt(c.head.length)} of ${fmtInt(c.rows)} rows.`,
  (a) => a.columns.some((x) => x.dateOrderAssumed) && "Some slash dates are ambiguous (day/month vs month/day); month-first was assumed where no value settled it.",
  (a, c, meta) => meta.decimalComma && "Numbers use a decimal comma (for example 1.234,56); they were read that way.",
];

export function buildNotes(a, readerNotes = [], meta = {}) {
  const found = NOTE_RULES.map((rule) => rule(a, a.collected, meta || {})).filter(Boolean);
  return [...readerNotes, ...found];
}

/** Full profile of a table analysed from rows. */
export function buildTabs(file, a, { format, meta, readerNotes, sheetOverview }) {
  const plan = overviewPlan(a);
  const overview = sheetOverview ? [plan.sections[0], sheetOverview, ...plan.sections.slice(1)] : plan.sections;
  const tabs = [
    { id: "overview", title: "Overview", sections: overview },
    { id: "data", title: "Data", sections: [dataTable(a)] },
    { id: "columns", title: "Columns", sections: compact([columnsTable(a), missingBars(a, { id: "columns-missing", span: 12 })]) },
    { id: "quality", title: "Quality", sections: [{ ...gaugeSection(a), id: "quality-score", span: 4, priority: undefined }, qualityParts(a), issuesTable(a)] },
  ];
  return {
    kind: "tabular",
    ...(plan.hero ? { heroSection: plan.hero } : {}),
    title: file.name,
    subtitle: `${formatLabel(format, meta)} · ${plural(a.rows, "row")} · ${plural(a.cols, "column")}${meta && meta.sheets > 1 ? ` · ${plural(meta.sheets, "sheet")}` : ""}`,
    headline: a.headline,
    insights: a.insights,
    tabs,
    notes: buildNotes(a, readerNotes, meta),
  };
}

function sheetTab(a, id, title) {
  const text = section("text", "highlights", "Highlights", { span: 12, paragraphs: a.insights.map((i) => i.text) });
  const body = [text, ...overviewSections(a, { cardMax: 6 }), dataTable(a, { id: "data", title: "Data", maxRows: 1000 })];
  return { id, title: title.length > 28 ? `${title.slice(0, 27)}...` : title, sections: prefixIds(body, id) };
}

const STATE_LABEL = { visible: "visible", hidden: "hidden", veryHidden: "very hidden" };

/** Overview table of all sheets plus one tab per extra sheet (max 10). */
export function workbookTab(entries, mainIdx, extras) {
  const tabFor = new Map(extras.map(({ e, a }) => [e, sheetTab(a, `sheet-${entries.indexOf(e) + 1}`, e.name)]));
  const where = (e, i) => {
    if (i === mainIdx) return "Overview tab";
    if (e.rows === 0) return "empty";
    if (e.hidden && !tabFor.has(e)) return "hidden, not analysed";
    return tabFor.has(e) ? `Tab: ${tabFor.get(e).title}` : "listed here only";
  };
  const table = section("table", "workbook-sheets", "Workbook sheets", {
    span: 12,
    subtitle: `${plural(entries.length, "sheet")} in this workbook`,
    columns: [
      { key: "sheet", label: "Sheet", type: "string" }, { key: "state", label: "State", type: "string" }, { key: "rows", label: "Rows", type: "number", align: "right" },
      { key: "cols", label: "Columns", type: "number", align: "right" }, { key: "where", label: "Shown in", type: "string" },
    ],
    rows: entries.map((e, i) => ({ sheet: e.name, state: STATE_LABEL[e.state] || e.state, rows: e.rows, cols: e.parsed.collected ? e.parsed.collected.accs.length : 0, where: where(e, i) })),
    totalRows: entries.length,
  });
  const notes = [];
  const hiddenSheets = entries.filter((e) => e.hidden).length;
  if (hiddenSheets) notes.push(`${plural(hiddenSheets, "sheet")} in this workbook ${hiddenSheets === 1 ? "is" : "are"} hidden in Excel and ${hiddenSheets === 1 ? "was" : "were"} not analysed.`);
  const hidden = entries.filter((e, i) => i !== mainIdx && e.rows > 0 && !e.hidden && !tabFor.has(e)).length;
  if (hidden) notes.push(`${plural(hidden, "more sheet")} with data ${hidden === 1 ? "is" : "are"} listed in the sheet table but got no tab of their own (limit 10).`);
  const skipped = entries.filter((e) => e.parsed.skippedTitleRows > 0).length;
  if (skipped) notes.push(`On ${plural(skipped, "sheet")} the header row was not the first row; rows above it were treated as a title and left out.`);
  return { table, tabs: [...tabFor.values()], notes };
}

// ---- fallback profiles (honest callouts, never a crash) ----

function sizeKpi(file) {
  return section("kpis", "file-size", "What was measured", { span: 12, items: [{ label: "File size", value: file.size, unit: "bytes" }] });
}

function basics(file, headline, body, tone, notes, extra = []) {
  return {
    kind: "tabular",
    title: file.name,
    subtitle: `${fmtInt(file.size)} bytes`,
    headline,
    insights: [{ text: body, tone: "warning" }, { text: `The file is ${fmtInt(file.size)} bytes.`, tone: "info" }],
    tabs: [{ id: "overview", title: "Overview", sections: [section("callout", "table-status", "Table status", { span: 12, tone, headline, body }), sizeKpi(file), ...extra] }],
    notes: notes || [],
  };
}

export function messageProfile(file, format, body, notes, opts = {}) {
  const headline = opts.legacy ? "This spreadsheet format cannot be opened in the browser." : file.size === 0 ? "There is no table in an empty file." : "This file could not be shown as a table.";
  return basics(file, headline, body, "warning", notes);
}

export function failureProfile(file, err) {
  const reason = err && err.message ? err.message : "unknown error";
  const body = `Reading failed: ${reason}. The file may be corrupted, password-protected or not what its extension says.`;
  return basics(file, "This file looks like a table but could not be read.", body, "warning", []);
}

export function headerOnlyProfile(file, collected, format, res) {
  const names = collected.names;
  const list = names.slice(0, 8).join(", ") + (names.length > 8 ? ", ..." : "");
  const body = `${plural(names.length, "column")} found (${list}) but not a single data row, so there is nothing to average, count or plot yet.`;
  const table = section("table", "header-columns", "Columns found", {
    span: 12,
    columns: [{ key: "n", label: "#", type: "number", align: "right" }, { key: "name", label: "Column", type: "string" }],
    rows: names.map((name, i) => ({ n: i + 1, name })),
    totalRows: names.length,
  });
  const p = basics(file, `${plural(names.length, "column")} of headers and not a single data row.`, body, "empty", res.notes || [], [table]);
  p.subtitle = `${formatLabel(format, res.meta)} · 0 rows · ${plural(names.length, "column")}`;
  p.insights = [{ text: body, tone: "warning" }, { text: `Headers: ${list}.`, tone: "info" }, { text: `Quality cannot be scored (${pct(0)} of cells exist).`, tone: "info" }];
  return p;
}
