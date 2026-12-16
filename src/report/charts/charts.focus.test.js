import { describe, it, expect } from "vitest";
import { barChart, barFocusIndex, prepareBars, foldTail } from "./bar.js";
import { histogramChart, histFocusIndex, prepareBins } from "./histogram.js";
import { lineChart, lineFocusPoint, prepareLine } from "./line.js";
import { heatmapChart, isMirrored, prepareHeatmap } from "./heatmap.js";
import { scatterChart, scatterMode, pairCounts, discreteAxis } from "./scatter.js";
import { donutChart, centreText } from "./donut.js";
import { focusSpec, fitLabel, CTX_FILL } from "./kit.js";
import { swatchesBlock } from "../blocks.js";
import { clientScript } from "../client/bundle.js";

const count = (html, re) => (html.match(re) || []).length;

describe("focus spec", () => {
  it("accepts index, x or label and ignores everything else", () => {
    expect(focusSpec({ focus: { index: 2 } })).toEqual({ index: 2, x: null, label: "" });
    expect(focusSpec({ focus: { x: "Jul", label: " peak " } })).toEqual({ index: null, x: "Jul", label: "peak" });
    expect(focusSpec({ focus: {} })).toBeNull();
    expect(focusSpec({ focus: { index: -1 } })).toBeNull();
    expect(focusSpec({})).toBeNull();
    expect(focusSpec(null)).toBeNull();
  });
  it("fits a label inside the plot, shortening it before letting it leave", () => {
    expect(fitLabel(["a long label here"], 200, 0, 400).anchor).toBe("middle");
    expect(fitLabel(["a rather long label here", "short"], 100, 40, 200, 12).text).toBe("short");
    expect(fitLabel(["a rather long label here", "short"], 330, 40, 400, 12).anchor).toBe("end");
    expect(fitLabel(["Peak week · Sep 29, 2025 · 73,372", "73,372"], 270, 60, 306).text).toBe("73,372");
  });
});

const names = ["Alpha", "Beta", "Gamma", "Delta"];
const bars = (extra) => ({ type: "bar", title: "T", data: names.map((n, i) => ({ label: n, value: 40 - i * 8 })), ...extra });

describe("bar focus", () => {
  it("draws the focus bar in the accent and every other bar in grey-blue, tooltips without a series chip", () => {
    const r = barChart(bars({ focus: { label: "Gamma" } }));
    expect(count(r.html, /background:var\(--accent\)/g)).toBe(1);
    expect(count(r.html, /background:color-mix/g)).toBe(3);
    expect(r.html).not.toContain('data-k="s1"');
    expect(r.html).toContain("font-weight:700");
  });
  it("leaves a chart without focus (or with an unknown one) in the series colour", () => {
    for (const focus of [undefined, { label: "Nope" }, { index: 99 }]) {
      const r = barChart(bars({ focus }));
      expect(r.html).not.toContain("--accent");
      expect(r.html).not.toContain(CTX_FILL);
      expect(count(r.html, /data-k="s1"/g)).toBe(4);
    }
  });
  it("resolves focus by index and by x, case-insensitively, against the unfolded data", () => {
    const sec = bars({ focus: { index: 1 } });
    const base = prepareBars(sec);
    expect(barFocusIndex(sec, base, foldTail(base, 15))).toBe(1);
    expect(barFocusIndex(bars({ focus: { x: "DELTA" } }), base, foldTail(base, 15))).toBe(3);
    const many = { type: "bar", data: Array.from({ length: 30 }, (_, i) => ({ label: `c${i}`, value: 100 - i })), focus: { index: 0 } };
    const b2 = prepareBars(many);
    expect(barFocusIndex(many, b2, foldTail(b2, 15))).toBe(0);
  });
  it("adds the parser's words to the value only when they are not the category name", () => {
    expect(barChart(bars({ focus: { index: 0, label: "best seller" } })).html).toContain("40 · best seller");
    expect(barChart(bars({ focus: { label: "Alpha" } })).html).not.toContain("Alpha ·");
  });
  it("labels only the focus column in a vertical chart", () => {
    const data = Array.from({ length: 12 }, (_, i) => ({ label: `m${i}`, value: 10 + i }));
    const r = barChart({ type: "bar", orientation: "v", data, focus: { index: 11, label: "Peak" } }, { w: 600 });
    expect(count(r.html, /class="vl"/g)).toBe(1);
    expect(r.html).toContain("21 · Peak");
    expect(count(r.html, /fill:var\(--accent\)/g)).toBeGreaterThanOrEqual(2);
  });
  it("labels every column of a short chart, and only the peak of a long one", () => {
    const mk = (n) => ({ type: "bar", orientation: "v", data: Array.from({ length: n }, (_, i) => ({ label: `m${i}`, value: 10 + (i === 3 ? 20 : i) })) });
    expect(count(barChart(mk(6), { w: 600 }).html, /class="vl"/g)).toBe(6);
    expect(count(barChart(mk(14), { w: 600 }).html, /class="vl"/g)).toBe(1);
  });
  it("sizes the label column to the longest name (wrapping, not an ellipsis)", () => {
    const r = barChart({ type: "bar", data: [{ label: "Merino Base Layer Long Sleeve", value: 5 }, { label: "Cap", value: 3 }] });
    expect(r.html).toMatch(/grid-template-columns:minmax\(70px,min\(\d{3}px,46%\)\) 1fr/);
    expect(r.html).toContain("white-space:normal");
  });
  it("turns a single bar into a stat tile", () => {
    const r = barChart({ type: "bar", valueLabel: "Rows", data: [{ label: "only", value: 1234 }] });
    expect(r.html).not.toContain("hb-r");
    expect(r.html).toContain("1,234");
    expect(r.table.rows).toHaveLength(1);
  });
});

describe("histogram focus", () => {
  const bins = [0, 10, 20, 30].map((x0, i) => ({ x0, x1: x0 + 10, count: [5, 30, 12, 2][i] }));
  const sec = (focus) => ({ type: "histogram", bins, focus });
  it("finds the bin by index or by the x it contains", () => {
    const pb = prepareBins(sec());
    expect(histFocusIndex(sec({ index: 2 }), pb)).toBe(2);
    expect(histFocusIndex(sec({ x: 14 }), pb)).toBe(1);
    expect(histFocusIndex(sec({ x: 40 }), pb)).toBe(3);
    expect(histFocusIndex(sec({ x: 99 }), pb)).toBe(-1);
    expect(histFocusIndex(sec({ index: 9 }), pb)).toBe(-1);
    expect(histFocusIndex(sec(), pb)).toBe(-1);
  });
  it("accents one bar, greys the rest and labels the focus bar", () => {
    const r = histogramChart(sec({ x: 14, label: "outlier bin" }));
    expect(count(r.html, /fill:var\(--accent\)/g)).toBe(2);
    expect(count(r.html, /fill:color-mix/g)).toBe(3);
    expect(r.html).toContain("30 · outlier bin");
    expect(r.html).not.toContain('data-k="s1"');
  });
  it("is unchanged without focus", () => {
    const r = histogramChart(sec());
    expect(r.html).not.toContain("--accent");
    expect(count(r.html, /fill:var\(--s1\)/g)).toBe(4);
  });
});

describe("line focus", () => {
  const pts = Array.from({ length: 12 }, (_, i) => ({ x: Date.UTC(2025, i, 1), y: i === 7 ? 90 : 10 + i }));
  const line = (focus, extra = {}) => ({ type: "line", xType: "time", series: [{ name: "Revenue", points: pts }], focus, ...extra });
  it("marks the point nearest to x with an accent dot and a direct label", () => {
    const r = lineChart(line({ x: Date.UTC(2025, 7, 5), label: "Peak" }), { w: 700 });
    expect(r.html).toContain("var(--accent)");
    expect(r.html).toMatch(/Peak · Aug 2025 · 90|Peak · Aug 1, 2025 · 90/);
  });
  it("accepts an ISO date, an index and a category label", () => {
    const prep = prepareLine(line());
    expect(lineFocusPoint(line({ x: "2025-08-01" }), prep).y).toBe(90);
    expect(lineFocusPoint(line({ index: 7 }), prep).y).toBe(90);
    const cat = { type: "line", xType: "category", series: [{ name: "v", points: [{ x: "Mon", y: 1 }, { x: "Tue", y: 5 }] }], focus: { x: "Tue" } };
    expect(lineFocusPoint(cat, prepareLine(cat)).y).toBe(5);
  });
  it("only marks single-series charts and never without a focus", () => {
    const two = line({ index: 1 }, { series: [{ name: "a", points: pts }, { name: "b", points: pts }] });
    expect(lineChart(two).html).not.toContain("var(--accent)");
    expect(lineChart(line()).html).not.toContain("var(--accent)");
  });
  it("keeps the label inside a narrow chart", () => {
    const r = lineChart(line({ x: Date.UTC(2025, 11, 1), label: "A very long annotation text" }), { w: 300 });
    const tx = r.html.match(/<text class="vl" x="([\d.]+)"[^>]*text-anchor="(\w+)"[^>]*>([^<]*)</);
    expect(tx).not.toBeNull();
    const [x, anchor, text] = [Number(tx[1]), tx[2], tx[3]];
    const width = text.length * 12 * 0.58;
    const [from, to] = anchor === "end" ? [x - width, x] : anchor === "start" ? [x, x + width] : [x - width / 2, x + width / 2];
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeLessThanOrEqual(300);
  });
});

describe("heatmap: mirrored matrices", () => {
  const vars = ["a", "b", "c"];
  const R = [[1, 0.5, -0.2], [0.5, 1, 0.1], [-0.2, 0.1, 1]];
  const sec = (values, extra = {}) => ({ type: "heatmap", scale: "diverging", rows: vars, cols: vars, values, ...extra });
  it("detects a symmetric matrix with a constant diagonal", () => {
    expect(isMirrored(prepareHeatmap(sec(R)))).toBe(true);
    expect(isMirrored(prepareHeatmap(sec([[1, 0.5, 0], [0.4, 1, 0], [0, 0, 1]])))).toBe(false);
    expect(isMirrored(prepareHeatmap(sec([[2, 0.5, 0], [0.5, 1, 0], [0, 0, 1]])))).toBe(false);
    expect(isMirrored(prepareHeatmap({ rows: ["x", "y"], cols: ["a", "b"], values: [[1, 1], [1, 1]] }))).toBe(false);
  });
  it("blanks the diagonal and the upper triangle and colours only the real links", () => {
    const r = heatmapChart(sec(R));
    expect(count(r.html, /visibility:hidden/g)).toBe(3);
    expect(count(r.html, /background:var\(--track\)/g)).toBe(3);
    expect(count(r.html, /<i class="hm-c d\d"/g)).toBe(3);
    expect(r.note).toContain("mirrored upper half");
    expect(r.table.rows[0]).toEqual(["a", "1", "0.5", "-0.2"]);
  });
  it("pins coefficient scales to -1..1 so a weak correlation stays pale", () => {
    const weak = [[1, 0.12, 0], [0.12, 1, 0], [0, 0, 1]];
    const r = heatmapChart(sec(weak));
    expect(r.html).toContain("<span>-1</span>");
    expect(r.html).toContain("<span>1</span>");
    expect(r.html).toMatch(/class="hm-c d4"[^>]*>0\.12/);
  });
  it("leaves other matrices alone", () => {
    const r = heatmapChart({ type: "heatmap", rows: ["r"], cols: ["a", "b"], values: [[1, 2]] });
    expect(r.html).not.toContain("visibility:hidden");
    expect(r.note).toBeUndefined();
  });
});

describe("scatter: discrete axes and large clouds", () => {
  const disc = [];
  for (let i = 0; i < 300; i += 1) disc.push({ x: [0, 5, 10, 15][i % 4], y: 1 + ((i * 7) % 5) });
  it("chooses the mode from the data", () => {
    expect(scatterMode(disc, false)).toBe("bubble");
    expect(scatterMode(disc, true)).toBe("dots");
    expect(scatterMode(disc.slice(0, 10), false)).toBe("dots");
    const cont = Array.from({ length: 300 }, (_, i) => ({ x: i * 1.37, y: (i * 7.31) % 53 }));
    expect(scatterMode(cont, false)).toBe("dots");
    expect(scatterMode(Array.from({ length: 1500 }, (_, i) => ({ x: i * 1.37, y: (i * 7.31) % 53 })), false)).toBe("density");
  });
  it("counts rows per pair and builds an axis on the real values", () => {
    const c = pairCounts([{ x: 1, y: 2 }, { x: 1, y: 2 }, { x: 3, y: 4 }]);
    expect(c).toEqual([{ x: 1, y: 2, n: 2 }, { x: 3, y: 4, n: 1 }]);
    const ax = discreteAxis([0, 5, 10], 300, 40);
    expect(ax.ticks).toEqual([0, 5, 10]);
    expect(ax.min).toBeLessThan(0);
    expect(ax.max).toBeGreaterThan(10);
  });
  it("draws one bubble per pair (area = count) with a count table and an honest note", () => {
    const r = scatterChart({ type: "scatter", xLabel: "discount", yLabel: "rating", points: disc });
    const pairs = pairCounts(disc).length;
    expect(count(r.html, /<circle class="sd"/g)).toBe(pairs);
    expect(r.table.head).toEqual(["discount", "rating", "Points"]);
    expect(r.table.rows).toHaveLength(pairs);
    expect(r.note).toContain("300 points");
    const cells = JSON.parse(r.html.match(/data-pts="([^"]*)"/)[1].replace(/&quot;/g, '"')).p;
    expect(cells).toHaveLength(pairs);
    expect(cells[0][2]).toMatch(/points?$/);
  });
  it("shows a large continuous cloud as counted cells with a key, not a sample", () => {
    const cloud = Array.from({ length: 2000 }, (_, i) => ({ x: (i * 37) % 211, y: (i * 91) % 173 + ((i * 37) % 211) * 0.5 }));
    const r = scatterChart({ type: "scatter", points: cloud }, { w: 600 });
    expect(r.html).not.toContain('class="sd"');
    expect(r.html).toContain("<rect x=");
    expect(r.html).toContain("points per cell");
    expect(r.note).toContain("Density view");
    expect(r.table.rows.length).toBe(2000);
  });
  it("does not draw a trend line beyond the data", () => {
    const pts = Array.from({ length: 40 }, (_, i) => ({ x: 52 + i, y: i, group: i % 2 ? "a" : "b" }));
    const r = scatterChart({ type: "scatter", points: pts, trend: { slope: 1, intercept: -52, r: 0.9 } }, { w: 600 });
    const left = Number(r.html.match(/<line class="gr" x1="([\d.]+)"/)[1]);
    const x1 = Number(r.html.match(/class="rf trend" x1="([\d.]+)"/)[1]);
    expect(x1).toBeGreaterThan(left + 5);
  });
});

describe("donut centre", () => {
  it("names the leading part of a split that always adds up to 100%", () => {
    expect(centreText({ centerLabel: "of pixels" }, 100, { label: "Midtones", value: 48 })).toEqual({ main: "48%", caption: "Midtones" });
    const r = donutChart({ type: "donut", centerLabel: "of pixels", data: [{ label: "Midtones", value: 48 }, { label: "Shadows", value: 32 }, { label: "Highlights", value: 20 }] });
    expect(r.html).toContain(">48%<");
    expect(r.html).toContain(">Midtones<");
  });
  it("keeps a real total (with a unit) in the centre", () => {
    expect(centreText({ unit: "bytes" }, 5000, { label: "a", value: 3000 }).caption).toBe("total");
  });
});

describe("swatches", () => {
  const frames = Array.from({ length: 24 }, (_, i) => ({ hex: `#${(i * 10).toString(16).padStart(2, "0")}8040`, share: 1 / 24, name: `0:${String(i * 2).padStart(2, "0")} to 0:${String(i * 2 + 2).padStart(2, "0")}` }));
  it("draws many swatches as one strip without padding or labels, with the time span as ticks", () => {
    const r = swatchesBlock({ title: "Average colour per frame", colors: frames });
    expect(count(r.html, /class="sw mk"/g)).toBe(24);
    expect(count(r.html, /padding:0/g)).toBe(24);
    expect(r.html).not.toMatch(/<b>#/);
    expect(r.html).toContain("sws-many");
    expect(r.html).toContain(">0:00<");
    expect(r.html).toContain(">0:48<");
    expect(count(r.html, /data-v="#[0-9A-F]{6}"/g)).toBe(24);
  });
  it("shows hex and share on a few swatches only where they fit", () => {
    const r = swatchesBlock({ colors: frames.slice(0, 5) });
    expect(count(r.html, /<b>#/g)).toBe(5);
    expect(r.html).toContain("container:sw/inline-size");
    expect(r.html).toContain("@container sw (min-width:54px)");
  });
});

describe("client bundle", () => {
  it("still parses as one classic script with the new shared helpers", () => {
    const src = clientScript();
    expect(() => new Function(src)).not.toThrow();
    for (const name of ["focusSpec", "fitLabel", "accentText", "scatterMode", "histFocusIndex", "barFocusIndex", "lineFocusPoint"]) {
      expect(src.match(new RegExp(`function ${name}\\(`, "g"))).toHaveLength(1);
    }
  });
});
