// Collected rows -> a full analysis object (typed columns, quality, chart data, insights, headline).
import { profileColumns } from "./columns.js";
import { assessQuality } from "./quality.js";
import { pickMeasure, pickDimension, pickDate, buildTimeSeries, buildCountSeries, buildGroups, buildCorrelation, pickEventDimension, buildEventSeries } from "./charts.js";
import { buildInsights, buildHeadline } from "./insights.js";

export function analyzeCollected(collected, { fileName, headerFixes = 0 }) {
  const columns = profileColumns(collected);
  const a = { fileName, rows: collected.rows, cols: columns.length, columns, collected };
  a.quality = assessQuality(collected, columns, headerFixes);
  a.measure = pickMeasure(columns);
  a.dateCol = pickDate(columns);
  a.dimension = pickDimension(columns, a.rows);
  a.series = a.dateCol ? buildTimeSeries(a.dateCol, a.measure, collected) : null;
  a.countSeries = a.dateCol && a.series && a.series.measure ? buildCountSeries(a.dateCol, collected) : null;
  a.groups = a.dimension ? buildGroups(a.dimension, a.measure, collected) : null;
  a.corr = buildCorrelation(columns, a.measure);
  const eventDim = a.dateCol && a.series ? pickEventDimension(columns, a.rows) : null;
  a.events = eventDim ? buildEventSeries(a.dateCol, eventDim, collected, a.series) : null;
  const { insights, short } = buildInsights(a);
  a.insights = insights;
  a.headline = buildHeadline(a, short);
  return a;
}
