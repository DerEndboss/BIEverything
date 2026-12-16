// Section dispatcher + card chrome. Never throws: broken sections become a designed empty state.
import { esc } from "./format.js";
import { safeName } from "./names.js";
import { emptyState, tableView } from "./charts/kit.js";
import { kpisChart } from "./charts/kpis.js";
import { barChart } from "./charts/bar.js";
import { histogramChart } from "./charts/histogram.js";
import { lineChart } from "./charts/line.js";
import { donutChart } from "./charts/donut.js";
import { heatmapChart } from "./charts/heatmap.js";
import { scatterChart } from "./charts/scatter.js";
import { treemapChart } from "./charts/treemap.js";
import { gaugeChart } from "./charts/gauge.js";
import { meterStrip } from "./meter.js";
import { tr } from "../i18n/core.js";
import { tableBlock, keyvalueBlock, swatchesBlock, wordsBlock, imageBlock, treeBlock, calloutBlock, textBlock } from "./blocks.js";

const SPANS = [3, 4, 6, 8, 12];
/** Height budget (px) the signature chart asks the chart renderers for (ctx.maxH), so it fits above the fold. */
export const HERO_MAX_H = 260;
const FULL_WIDTH = new Set(["kpis", "table", "callout"]);
/** Container width the server assumes per span (the client re-renders when the real width differs). */
const WIDTH_BY_SPAN = { 12: 1150, 8: 760, 6: 540, 4: 350, 3: 245 };

const RENDERERS = {
  kpis: kpisChart,
  bar: barChart,
  histogram: histogramChart,
  line: lineChart,
  donut: donutChart,
  heatmap: heatmapChart,
  scatter: scatterChart,
  treemap: treemapChart,
  gauge: gaugeChart,
  table: tableBlock,
  keyvalue: keyvalueBlock,
  swatches: swatchesBlock,
  words: wordsBlock,
  image: imageBlock,
  tree: treeBlock,
  callout: calloutBlock,
  text: textBlock,
};

export const KNOWN_TYPES = Object.keys(RENDERERS);

export function spanOf(sec) {
  const span = SPANS.includes(sec.span) ? sec.span : FULL_WIDTH.has(sec.type) ? 12 : 6;
  // an image is the subject of its report: never squeeze it into half a row
  return sec.type === "image" && span < 8 ? 8 : span;
}

/** Which chart types can be re-drawn by the client at the real container width. */
function resizeKind(sec) {
  if (sec.type === "line" || sec.type === "histogram" || sec.type === "scatter") return sec.type;
  return sec.type === "bar" && sec.orientation === "v" ? "bar" : null;
}

function safeRender(sec, ctx) {
  try {
    const fn = RENDERERS[sec.type];
    return fn ? fn(sec, ctx) : { error: tr("Unsupported section type \"{type}\"", { type: String(sec.type) }) };
  } catch {
    return { error: tr("This section could not be drawn") };
  }
}

const LINK_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 014 4l-1 1M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1"/></svg>';

function head(sec, anchor, hasTable) {
  const tv = hasTable ? `<button type="button" class="tool tv-btn" aria-pressed="false" title="${esc(tr("Show the data behind this chart as a table"))}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3.5h12v9H2zM2 7h12M6.5 3.5v9"/></svg><span>${esc(tr("Table"))}</span></button>` : "";
  const link = `<a class="tool anchor" href="#${esc(anchor)}" aria-label="${esc(tr("Link to this section"))}">${LINK_ICON}</a>`;
  return (
    `<header class="sh"><div class="sh-t"><h3 class="st">${esc(safeName(sec.title ?? ""))}</h3>${sec.subtitle ? `<p class="ss">${esc(sec.subtitle)}</p>` : ""}</div><div class="sh-x">${tv}${link}</div></header>` +
    (sec.insight ? `<p class="si">${esc(sec.insight)}</p>` : "")
  );
}

function eyebrow(sec, anchor) {
  return sec.title ? `<h3 class="eb"><a href="#${esc(anchor)}">${esc(safeName(sec.title))}</a></h3>` : "";
}

function emptySection(sec, res, open, anchor) {
  const message = res.error || tr("Nothing to show here yet");
  const detail = res.error ? undefined : tr("This section has no data in this file.");
  return `${open}${head(sec, anchor, false)}<div class="viz">${emptyState(message, detail)}</div></section>`;
}

function chartSection(sec, res, open, ctx, width) {
  const rr = resizeKind(sec);
  const mh = ctx.maxH ? ` data-mh="${ctx.maxH}"` : "";
  const vizAttrs = rr ? ` data-rr="${rr}" data-sp="${esc(ctx.sp)}" data-w="${width}"${mh}` : "";
  const tv = res.table ? tableView(res.table) : "";
  const note = res.note ? `<p class="sn">${esc(res.note)}</p>` : "";
  const twin = tv ? `<div class="tvw" hidden>${tv}</div>` : "";
  return `${open}${head(sec, ctx.anchor, Boolean(tv))}<div class="viz"${vizAttrs}>${res.html}</div>${twin}${note}</section>`;
}

const kpiCount = (sec) => (Array.isArray(sec.items) ? sec.items.filter((i) => i !== null && i !== undefined).length : 0);

/** Tiles per row for a KPI strip on a wide screen so that no row is left with a hole: 6 tiles run 6, 7 run 4+3, 9 run 5+4. */
export function kpiColumns(sec) {
  const n = kpiCount(sec);
  return n <= 6 ? Math.max(1, n) : Math.min(6, Math.ceil(n / 2));
}

/** Tiles per row on a medium screen: six tiles fold to 3+3 instead of 5+1. */
function kpiStyle(sec) {
  const mid = kpiCount(sec) === 6 ? ";--km:3" : "";
  return ` style="--kc:${kpiColumns(sec)}${mid}"`;
}

function roleOf(sec) {
  if (sec._role === "hero") return "hero";
  return sec._role === "meter" && sec.type === "gauge" ? "meter" : "";
}

function openTag(sec, span, role, ctx) {
  const type = KNOWN_TYPES.includes(sec.type) ? sec.type : "unknown";
  const cols = type === "kpis" ? kpiStyle(sec) : "";
  const cls = `sec sp-${span} t-${type}${role ? ` sec-${role}` : ""}`;
  return `<section class="${cls}" id="${esc(ctx.anchor)}" data-type="${esc(type)}" aria-label="${esc(safeName(sec.title ?? ""))}"${cols}>`;
}

function draw(sec, role, base) {
  if (role === "meter") return meterStrip(sec) || {};
  return safeRender(sec, role === "hero" ? { ...base, maxH: HERO_MAX_H } : base) || {};
}

/** Renders one section to an HTML string (always succeeds). */
export function renderSection(rawSec, ctx) {
  const sec = rawSec && typeof rawSec === "object" ? rawSec : {};
  const span = spanOf(sec);
  const width = WIDTH_BY_SPAN[span];
  const role = roleOf(sec);
  const maxH = role === "hero" ? HERO_MAX_H : 0;
  const res = draw(sec, role, { w: width, span, sp: ctx.sp });
  const open = openTag(sec, span, res.html ? role : "", ctx);
  if (!res.html) return emptySection(sec, res, open, ctx.anchor);
  if (role === "meter") return `${open}${res.html}</section>`;
  if (res.bare || sec.type === "kpis") return `${open}${eyebrow(sec, ctx.anchor)}${res.html}</section>`;
  return chartSection(sec, res, open, { ...ctx, maxH }, width);
}
