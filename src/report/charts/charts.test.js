import { describe, it, expect } from "vitest";
import { niceScale, timeTicks, lttb, linear, extent, sampleEven } from "./scale.js";
import { barChart, prepareBars, foldTail } from "./bar.js";
import { lineChart, prepareLine } from "./line.js";
import { histogramChart } from "./histogram.js";
import { scatterChart, groupSlots } from "./scatter.js";
import { donutChart, prepareDonut } from "./donut.js";
import { heatmapChart } from "./heatmap.js";
import { treemapChart, squarify } from "./treemap.js";
import { gaugeChart } from "./gauge.js";
import { kpisChart, sparkline, statusPill } from "./kpis.js";
import { tableView, barPath, emptyState } from "./kit.js";

const EVIL = `<img src=x onerror=alert(1)>"'&`;

describe("scales", () => {
  it("builds nice linear ticks", () => {
    const s = niceScale(0, 97);
    expect(s.min).toBe(0);
    expect(s.max).toBeGreaterThanOrEqual(97);
    expect(s.ticks.length).toBeGreaterThanOrEqual(4);
    expect(s.ticks.every((t, i) => i === 0 || t > s.ticks[i - 1])).toBe(true);
  });
  it("survives degenerate domains", () => {
    const s = niceScale(5, 5);
    expect(s.min).toBeLessThan(5);
    expect(s.max).toBeGreaterThan(5);
    expect(niceScale(NaN, undefined).ticks.length).toBeGreaterThan(1);
    expect(linear(3, 3, 0, 10)(3)).toBe(5);
    expect(extent([NaN, "a"])).toBeNull();
  });
  it("places time ticks on calendar boundaries", () => {
    const t = timeTicks(Date.UTC(2025, 0, 1), Date.UTC(2025, 11, 31), 6);
    expect(t.ticks.length).toBeGreaterThan(2);
    for (const ms of t.ticks) expect(new Date(ms).getUTCDate()).toBe(1);
    const d = timeTicks(Date.UTC(2025, 0, 1, 8), Date.UTC(2025, 0, 1, 20), 6);
    expect(d.ticks.every((ms) => ms % 36e5 === 0)).toBe(true);
  });
  it("downsamples with real points and keeps the ends", () => {
    const pts = Array.from({ length: 5000 }, (_, i) => ({ x: i, y: Math.sin(i / 20) }));
    const out = lttb(pts, 200);
    expect(out.length).toBe(200);
    expect(out[0]).toBe(pts[0]);
    expect(out[199]).toBe(pts[4999]);
    expect(out.every((p) => pts.includes(p))).toBe(true);
    expect(sampleEven([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4)).toEqual([1, 4, 7, 10]);
  });
});

describe("bar", () => {
  it("renders horizontal rows with direct labels and tooltips", () => {
    const r = barChart({ type: "bar", data: [{ label: "A", value: 3 }, { label: "B", value: 9 }] });
    expect(r.html).toContain('class="hb"');
    expect(r.html.match(/class="hb-r"/g)).toHaveLength(2);
    expect(r.html).toContain('data-v="9"');
    expect(r.table.rows).toEqual([["A", "3"], ["B", "9"]]);
  });
  it("folds a long tail into Other", () => {
    const data = Array.from({ length: 30 }, (_, i) => ({ label: `c${i}`, value: 30 - i }));
    const r = barChart({ type: "bar", data });
    expect(r.html.match(/class="hb-r"/g)).toHaveLength(15);
    expect(r.html).toContain("Other (16 more)");
    expect(r.note).toContain("Other");
    const m = foldTail(prepareBars({ data }), 15);
    const total = m.vals.reduce((a, row) => a + row[0], 0);
    expect(total).toBe(data.reduce((a, d) => a + d.value, 0));
    expect(barChart({ type: "bar", data, additive: false }).html.match(/class="hb-r"/g)).toHaveLength(30);
  });
  it("renders stacked and grouped columns with a legend", () => {
    const data = ["Q1", "Q2"].flatMap((q) => ["x", "y"].map((g) => ({ label: q, group: g, value: 5 })));
    const stacked = barChart({ type: "bar", orientation: "v", stacked: true, data }, { w: 500 });
    expect(stacked.html).toContain("<svg");
    expect(stacked.html).toContain('class="lg"');
    const grouped = barChart({ type: "bar", orientation: "v", data }, { w: 500 });
    expect(grouped.html.match(/class="mk"/g)).toHaveLength(4);
    const hStacked = barChart({ type: "bar", stacked: true, data });
    expect(hStacked.html).toContain("hb-st");
  });
  it("supports negative values and empties", () => {
    const r = barChart({ type: "bar", data: [{ label: "up", value: 4 }, { label: "down", value: -2 }] });
    expect(r.html).toContain("hb-z");
    expect(barChart({ type: "bar", data: [] })).toBeNull();
    expect(barChart({ type: "bar", data: [{ label: "x", value: "nope" }] })).toBeNull();
  });
  it("caps bar thickness and rounds only the data end", () => {
    const d = barPath(0, 100, 20, 40, 4);
    expect(d.startsWith("M0 100V24")).toBe(true);
    expect(barPath(0, 100, 100, 10, 4)).toContain("h10");
  });
});

describe("line", () => {
  const series = [
    { name: "A", points: Array.from({ length: 50 }, (_, i) => ({ x: Date.UTC(2025, 0, 1 + i), y: i * 2 })) },
    { name: "B", points: Array.from({ length: 50 }, (_, i) => ({ x: Date.UTC(2025, 0, 1 + i), y: 100 - i })) },
  ];
  it("draws time series with legend, crosshair data and hit layer", () => {
    const r = lineChart({ type: "line", xType: "time", series }, { w: 600 });
    expect(r.html).toContain("data-line=");
    expect(r.html).toContain('class="hit"');
    expect(r.html).toContain('class="lg"');
    expect(r.html.match(/class="ln"/g)).toHaveLength(2);
    expect(r.table.head).toEqual(["x", "A", "B"]);
    expect(r.table.rows).toHaveLength(50);
  });
  it("downsamples big series but keeps the table complete", () => {
    const big = [{ name: "S", points: Array.from({ length: 5000 }, (_, i) => ({ x: i, y: Math.sin(i / 30) })) }];
    const r = lineChart({ type: "line", xType: "linear", series: big }, { w: 600 });
    expect(r.table.rows).toHaveLength(5000);
    expect(r.html.length).toBeLessThan(60000);
    expect(r.note).toContain("downsampled");
  });
  it("handles category axes, single series end labels and area", () => {
    const sec = { type: "line", xType: "category", area: true, series: [{ name: "V", points: ["a", "b", "c"].map((x, i) => ({ x, y: i + 1 })) }] };
    const r = lineChart(sec, { w: 500 });
    expect(r.html).toContain('class="ar"');
    expect(r.html).toContain('class="el"');
    expect(r.html).not.toContain('class="lg"');
    expect(prepareLine(sec).labels).toEqual(["a", "b", "c"]);
  });
  it("never cycles past eight series and rejects junk", () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ name: `s${i}`, points: [{ x: 0, y: i }, { x: 1, y: i + 1 }] }));
    const r = lineChart({ type: "line", xType: "linear", series: many }, { w: 600 });
    expect(r.html.match(/class="ln"/g)).toHaveLength(8);
    expect(r.note).toContain("3 more series");
    expect(lineChart({ type: "line", series: [{ name: "x", points: [{ x: "a", y: "b" }] }] })).toBeNull();
    expect(lineChart({ type: "line" })).toBeNull();
  });
  it("draws a single point without throwing", () => {
    const r = lineChart({ type: "line", xType: "linear", series: [{ name: "one", points: [{ x: 1, y: 1 }] }] });
    expect(r.html).toContain("<svg");
  });
});

describe("other charts", () => {
  it("histogram draws bars and markers inside the domain only", () => {
    const bins = Array.from({ length: 10 }, (_, i) => ({ x0: i * 10, x1: i * 10 + 10, count: i + 1 }));
    const r = histogramChart({ type: "histogram", bins, unit: "ms", markers: [{ x: 35, label: "mean" }, { x: 999, label: "out" }] }, { w: 560 });
    expect(r.html.match(/class="mk"/g)).toHaveLength(10);
    expect(r.html).toContain("mean");
    expect(r.html).not.toContain("out 999");
    expect(histogramChart({ type: "histogram", bins: [] })).toBeNull();
  });
  it("scatter limits groups to three plus Other and draws the trend", () => {
    const pts = ["a", "b", "c", "d", "e"].flatMap((g, i) => [{ x: i, y: i * 2, group: g }, { x: i + 0.5, y: i, group: g }]);
    const gs = groupSlots(pts.map((p) => ({ ...p, label: "" })));
    expect(gs.names).toHaveLength(3);
    expect(gs.hasOther).toBe(true);
    const r = scatterChart({ type: "scatter", points: pts, xLabel: "x", yLabel: "y", trend: { slope: 1, intercept: 0, r: 0.8 } }, { w: 600 });
    expect(r.html).toContain("trend");
    expect(r.html).toContain("r = 0.80");
    expect(r.html).toContain("Other");
    expect(scatterChart({ type: "scatter", points: [] })).toBeNull();
  });
  it("scatter samples big inputs", () => {
    const points = Array.from({ length: 3000 }, (_, i) => ({ x: i, y: i % 17, group: i % 2 ? "a" : "b" }));
    const r = scatterChart({ type: "scatter", points }, { w: 600 });
    expect(r.html.match(/class="sd"/g)).toHaveLength(700);
    expect(r.note).toContain("700 of 3,000");
  });
  it("donut folds to six parts plus Other and keeps shares", () => {
    const data = Array.from({ length: 10 }, (_, i) => ({ label: `p${i}`, value: 10 - i }));
    const { parts, folded } = prepareDonut({ data });
    expect(parts).toHaveLength(7);
    expect(folded).toBe(4);
    const r = donutChart({ type: "donut", data, centerLabel: "things" });
    expect(r.html).toContain("things");
    expect(r.html).toContain("var(--other)");
    expect(donutChart({ type: "donut", data: [{ label: "only", value: 1, color: "#123456" }] }).html).toContain("#123456");
    expect(donutChart({ type: "donut", data: [{ label: "x", value: 0 }] })).toBeNull();
    expect(donutChart({ type: "donut", data: [{ label: "x", value: 1, color: 'red;" onload="x' }] }).html).not.toContain("onload");
  });
  it("heatmap buckets values and marks missing cells", () => {
    const r = heatmapChart({ type: "heatmap", rows: ["r1", "r2"], cols: ["a", "b"], values: [[0, 1], [null, 0.5]], valueLabel: "v" });
    expect(r.html).toContain("hn");
    expect(r.html).toContain("h0");
    expect(r.html).toContain("h8");
    const d = heatmapChart({ type: "heatmap", scale: "diverging", rows: ["r"], cols: ["a", "b", "c"], values: [[-1, 0, 1]] });
    expect(d.html).toContain("d0");
    expect(d.html).toContain("d4");
    expect(d.html).toContain("d8");
    expect(heatmapChart({ type: "heatmap", rows: ["r"], cols: ["a"], values: [[null]] })).toBeNull();
  });
  it("treemap squarifies to the full area", () => {
    const items = [6, 6, 4, 3, 2, 2, 1].map((v) => ({ area: v * 10 }));
    const rects = squarify(items, { x: 0, y: 0, w: 10, h: 24 });
    expect(rects.reduce((a, r) => a + r.w * r.h, 0)).toBeCloseTo(240, 5);
    const r = treemapChart({ type: "treemap", nodes: [{ label: "a", value: 5, group: "g1" }, { label: "b", value: 3, group: "g2" }, { label: "c", value: 0 }] });
    expect(r.html.match(/class="tm-t/g)).toHaveLength(2);
    expect(treemapChart({ type: "treemap", nodes: [] })).toBeNull();
  });
  it("gauge shows status for its band and clamps", () => {
    const r = gaugeChart({ type: "gauge", value: 0.9, label: "Quality", bands: [{ to: 0.5, status: "critical" }, { to: 1, status: "good" }] });
    expect(r.html).toContain("st-good");
    expect(r.html).toContain("90%");
    expect(gaugeChart({ type: "gauge", value: 7, label: "x" }).html).toContain("700%");
    expect(gaugeChart({ type: "gauge", value: "x" })).toBeNull();
    // a gauge is a semicircle: no arc segment may ever use the large-arc flag
    const wide = gaugeChart({ type: "gauge", value: 0.5, label: "w", bands: [{ to: 0.9, status: "good" }, { to: 1, status: "warning" }] });
    expect(wide.html).not.toMatch(/A92 92 0 1 1/);
  });
  it("kpis render sparkline, status with icon+label and count-up hooks", () => {
    const r = kpisChart({ items: [{ label: "Rows", value: 1234, spark: [1, 2, 3], status: "good" }, { label: "Type", value: "text/csv" }] });
    expect(r.html).toContain('data-count="1234"');
    expect(r.html).toContain("sp-b");
    expect(r.html).toContain("Good");
    expect(sparkline([1])).toBe("");
    expect(statusPill("bogus")).toBe("");
    expect(kpisChart({ items: [] })).toBeNull();
    expect(kpisChart({ items: [null, 5] }).html).toContain("kt");
  });
  it("table twin escapes and caps rows", () => {
    const html = tableView({ head: ["a", EVIL], rows: Array.from({ length: 600 }, () => [EVIL, "1"]) });
    expect(new DOMParser().parseFromString(html, "text/html").querySelector("img")).toBeNull();
    expect(html).toContain("Showing the first 500 of 600 rows");
    expect(emptyState("none", "detail")).toContain("detail");
  });
});

describe("escaping inside charts", () => {
  it("never lets labels out of their text/attribute context", () => {
    const outs = [
      barChart({ type: "bar", data: [{ label: EVIL, value: 1 }] }).html,
      barChart({ type: "bar", orientation: "v", data: [{ label: EVIL, value: 1 }] }, { w: 400 }).html,
      lineChart({ type: "line", xType: "category", series: [{ name: EVIL, points: [{ x: EVIL, y: 1 }, { x: "b", y: 2 }] }] }, { w: 500 }).html,
      donutChart({ type: "donut", data: [{ label: EVIL, value: 2 }] }).html,
      treemapChart({ type: "treemap", nodes: [{ label: EVIL, value: 2, group: EVIL }] }).html,
      heatmapChart({ type: "heatmap", rows: [EVIL], cols: [EVIL], values: [[1]] }).html,
      scatterChart({ type: "scatter", points: [{ x: 1, y: 1, label: EVIL, group: EVIL }], xLabel: EVIL, yLabel: EVIL }, { w: 500 }).html,
      gaugeChart({ type: "gauge", value: 0.5, label: EVIL }).html,
    ];
    for (const html of outs) {
      const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
      expect(doc.querySelector("img,script,[onerror],[onload]")).toBeNull();
    }
  });
});
