// Assembles tabs, notes and the fallback (callout) profiles for the tabular parser.
import { section } from "../../core/profile.js";
import { kpiSection, gaugeSection, timeSection, eventsSection, groupsSection, heatmapSection, scatterSection, typeDonut, missingBars, scoredColumnCards } from "./sections.js";
import { dataTable, columnsTable, qualityParts, issuesTable } from "./tables.js";
import { tr, trn, msg } from "../../i18n/core.js";
import { fmtInt, pct, joinList } from "./format.js";

const compact = (list) => list.filter(Boolean);

const FORMAT_LABEL = { ndjson: "NDJSON", json: "JSON", xlsx: "Excel", legacy: msg("Spreadsheet") };

function csvLabel(delimiter) {
  if (delimiter === "\t") return "TSV";
  if (delimiter === ";") return tr("CSV (semicolon)");
  return delimiter === "|" ? tr("CSV (pipe)") : "CSV";
}

export function formatLabel(format, meta = {}) {
  if (format === "csv") return csvLabel(meta.delimiter);
  return tr(FORMAT_LABEL[format] || msg("Table"));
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
  (a, c) => !c.sampleExact && tr("Charts, quartiles and correlations use a uniform random sample of {n} of {total} rows. Row counts, missing values, duplicates, minimum, maximum and mean cover all rows.", { n: fmtInt(c.sample.length), total: fmtInt(c.rows) }),
  (a) => a.columns.some((x) => x.distinctCapped) && tr("For very high-cardinality columns the distinct count is an estimate (about 2% error, HyperLogLog) and top values are counted among the values seen before the tracking cap."),
  (a, c) => c.dupCapped && tr("Duplicate detection stopped adding new rows to its lookup after 2 million distinct rows, so duplicates of later rows may be undercounted."),
  (a, c) => c.emptyRows > 0 && trn(c.emptyRows, "{n} completely empty row was skipped.", "{n} completely empty rows were skipped.", { n: fmtInt(c.emptyRows) }),
  (a) => a.cols > 60 && tr("Wide table: {n} columns. The Data tab shows the first 60; the Columns tab lists all of them.", { n: fmtInt(a.cols) }),
  (a, c) => c.rows > c.head.length && tr("The Data tab embeds the first {shown} of {total} rows.", { shown: fmtInt(c.head.length), total: fmtInt(c.rows) }),
  (a) => a.columns.some((x) => x.dateOrderAssumed) && tr("Some slash dates are ambiguous (day/month vs month/day); month-first was assumed where no value settled it."),
  (a, c, meta) => meta.decimalComma && tr("Numbers use a decimal comma (for example 1.234,56); they were read that way."),
];

export function buildNotes(a, readerNotes = [], meta = {}) {
  const found = NOTE_RULES.map((rule) => rule(a, a.collected, meta || {})).filter(Boolean);
  return [...readerNotes, ...found];
}

const rowCount = (n) => trn(n, "{n} row", "{n} rows", { n: fmtInt(n) });
const columnCount = (n) => trn(n, "{n} column", "{n} columns", { n: fmtInt(n) });
const sheetCount = (n) => trn(n, "{n} sheet", "{n} sheets", { n: fmtInt(n) });

function tableSubtitle(a, format, meta) {
  const sheets = meta && meta.sheets > 1 ? [sheetCount(meta.sheets)] : [];
  return [formatLabel(format, meta), rowCount(a.rows), columnCount(a.cols), ...sheets].join(" · ");
}

/** Full profile of a table analysed from rows. */
export function buildTabs(file, a, { format, meta, readerNotes, sheetOverview }) {
  const plan = overviewPlan(a);
  const overview = sheetOverview ? [plan.sections[0], sheetOverview, ...plan.sections.slice(1)] : plan.sections;
  const tabs = [
    { id: "overview", title: tr("Overview"), sections: overview },
    { id: "data", title: tr("Data"), sections: [dataTable(a)] },
    { id: "columns", title: tr("Columns"), sections: compact([columnsTable(a), missingBars(a, { id: "columns-missing", span: 12 })]) },
    { id: "quality", title: tr("Quality"), sections: [{ ...gaugeSection(a), id: "quality-score", span: 4, priority: undefined }, qualityParts(a), issuesTable(a)] },
  ];
  return {
    kind: "tabular",
    ...(plan.hero ? { heroSection: plan.hero } : {}),
    title: file.name,
    subtitle: tableSubtitle(a, format, meta),
    headline: a.headline,
    insights: a.insights,
    tabs,
    notes: buildNotes(a, readerNotes, meta),
  };
}

function sheetTab(a, id, title) {
  const text = section("text", "highlights", tr("Highlights"), { span: 12, paragraphs: a.insights.map((i) => i.text) });
  const body = [text, ...overviewSections(a, { cardMax: 6 }), dataTable(a, { id: "data", title: tr("Data"), maxRows: 1000 })];
  return { id, title: title.length > 28 ? `${title.slice(0, 27)}...` : title, sections: prefixIds(body, id) };
}

const STATE_LABEL = { visible: msg("visible"), hidden: msg("hidden"), veryHidden: msg("very hidden") };

function sheetLocation(e, i, mainIdx, tabFor) {
  if (i === mainIdx) return tr("Overview tab");
  if (e.rows === 0) return tr("empty");
  if (e.hidden && !tabFor.has(e)) return tr("hidden, not analysed");
  return tabFor.has(e) ? tr("Tab: {title}", { title: tabFor.get(e).title }) : tr("listed here only");
}

function workbookNotes(entries, mainIdx, tabFor) {
  const notes = [];
  const hiddenSheets = entries.filter((e) => e.hidden).length;
  if (hiddenSheets) notes.push(trn(hiddenSheets, "{n} sheet in this workbook is hidden in Excel and was not analysed.", "{n} sheets in this workbook are hidden in Excel and were not analysed.", { n: fmtInt(hiddenSheets) }));
  const hidden = entries.filter((e, i) => i !== mainIdx && e.rows > 0 && !e.hidden && !tabFor.has(e)).length;
  if (hidden) notes.push(trn(hidden, "{n} more sheet with data is listed in the sheet table but got no tab of their own (limit 10).", "{n} more sheets with data are listed in the sheet table but got no tab of their own (limit 10).", { n: fmtInt(hidden) }));
  const skipped = entries.filter((e) => e.parsed.skippedTitleRows > 0).length;
  if (skipped) notes.push(trn(skipped, "On {n} sheet the header row was not the first row; rows above it were treated as a title and left out.", "On {n} sheets the header row was not the first row; rows above it were treated as a title and left out.", { n: fmtInt(skipped) }));
  return notes;
}

/** Overview table of all sheets plus one tab per extra sheet (max 10). */
export function workbookTab(entries, mainIdx, extras) {
  const tabFor = new Map(extras.map(({ e, a }) => [e, sheetTab(a, `sheet-${entries.indexOf(e) + 1}`, e.name)]));
  const table = section("table", "workbook-sheets", tr("Workbook sheets"), {
    span: 12,
    subtitle: trn(entries.length, "{n} sheet in this workbook", "{n} sheets in this workbook", { n: fmtInt(entries.length) }),
    columns: [
      { key: "sheet", label: tr("Sheet"), type: "string" }, { key: "state", label: tr("State"), type: "string" }, { key: "rows", label: tr("Rows"), type: "number", align: "right" },
      { key: "cols", label: tr("Columns"), type: "number", align: "right" }, { key: "where", label: tr("Shown in"), type: "string" },
    ],
    rows: entries.map((e, i) => ({ sheet: e.name, state: STATE_LABEL[e.state] ? tr(STATE_LABEL[e.state]) : e.state, rows: e.rows, cols: e.parsed.collected ? e.parsed.collected.accs.length : 0, where: sheetLocation(e, i, mainIdx, tabFor) })),
    totalRows: entries.length,
  });
  return { table, tabs: [...tabFor.values()], notes: workbookNotes(entries, mainIdx, tabFor) };
}

// ---- fallback profiles (honest callouts, never a crash) ----

function sizeKpi(file) {
  return section("kpis", "file-size", tr("What was measured"), { span: 12, items: [{ label: tr("File size"), value: file.size, unit: "bytes" }] });
}

function basics(file, headline, body, tone, notes, extra = []) {
  const size = fmtInt(file.size);
  return {
    kind: "tabular",
    title: file.name,
    subtitle: tr("{n} bytes", { n: size }),
    headline,
    insights: [{ text: body, tone: "warning" }, { text: tr("The file is {n} bytes.", { n: size }), tone: "info" }],
    tabs: [{ id: "overview", title: tr("Overview"), sections: [section("callout", "table-status", tr("Table status"), { span: 12, tone, headline, body }), sizeKpi(file), ...extra] }],
    notes: notes || [],
  };
}

function messageHeadline(file, opts) {
  if (opts.legacy) return tr("This spreadsheet format cannot be opened in the browser.");
  return file.size === 0 ? tr("There is no table in an empty file.") : tr("This file could not be shown as a table.");
}

export function messageProfile(file, format, body, notes, opts = {}) {
  return basics(file, messageHeadline(file, opts), body, "warning", notes);
}

export function failureProfile(file, err) {
  const reason = err && err.message ? err.message : tr("unknown error");
  const body = tr("Reading failed: {reason}. The file may be corrupted, password-protected or not what its extension says.", { reason });
  return basics(file, tr("This file looks like a table but could not be read."), body, "warning", []);
}

export function headerOnlyProfile(file, collected, format, res) {
  const names = collected.names;
  const list = joinList([...names.slice(0, 8), ...(names.length > 8 ? ["..."] : [])]);
  const vars = { n: fmtInt(names.length), list };
  const body = trn(names.length, "{n} column found ({list}) but not a single data row, so there is nothing to average, count or plot yet.", "{n} columns found ({list}) but not a single data row, so there is nothing to average, count or plot yet.", vars);
  const table = section("table", "header-columns", tr("Columns found"), {
    span: 12,
    columns: [{ key: "n", label: "#", type: "number", align: "right" }, { key: "name", label: tr("Column"), type: "string" }],
    rows: names.map((name, i) => ({ n: i + 1, name })),
    totalRows: names.length,
  });
  const p = basics(file, trn(names.length, "{n} column of headers and not a single data row.", "{n} columns of headers and not a single data row.", vars), body, "empty", res.notes || [], [table]);
  p.subtitle = [formatLabel(format, res.meta), rowCount(0), columnCount(names.length)].join(" · ");
  p.insights = [{ text: body, tone: "warning" }, { text: tr("Headers: {list}.", { list }), tone: "info" }, { text: tr("Quality cannot be scored ({share} of cells exist).", { share: pct(0) }), tone: "info" }];
  return p;
}
