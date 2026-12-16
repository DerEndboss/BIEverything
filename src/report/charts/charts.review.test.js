// Tests for the chart review round: honest axes, no folding of ordered data, stable colours, readable labels.
import { describe, it, expect } from "vitest";
import { barChart, isAdditive } from "./bar.js";
import { histogramChart, binLayout, prepareBins } from "./histogram.js";
import { scatterChart, robustWindow, pearsonOf, olsOf, sampleKeepingExtremes } from "./scatter.js";
import { lineChart } from "./line.js";
import { donutChart, centreText } from "./donut.js";
import { heatmapChart } from "./heatmap.js";
import { treemapChart } from "./treemap.js";
import { labelColors } from "./kit.js";
import { fmtNum, fmtPct, fmtDec, stepDecimals, fmtTimeTick } from "../format.js";

const bands = (n) => Array.from({ length: n }, (_, i) => ({ label: `${20 + i * 40} Hz`, value: (i * 7) % 60 }));

describe("bar: no folding of ordered or non-additive data (M7, VD-04)", () => {
  it("draws all 32 spectrum bands as a contiguous axis with a unit title", () => {
    const sec = { type: "bar", orientation: "v", valueLabel: "dB above a floor 60 dB below the loudest band", data: bands(32) };
    const r = barChart(sec, { w: 760 });
    expect(r.html.match(/class="mk"/g)).toHaveLength(32);
    expect(r.html).not.toContain("Other");
    expect(r.note).toBeUndefined();
    expect(r.html).toContain("dB above a floor");
  });
  it("shows every 32 byte-range bars instead of one summed Other bar", () => {
    const data = Array.from({ length: 32 }, (_, i) => ({ label: `${(i * 8).toString(16).padStart(2, "0")}-${(i * 8 + 7).toString(16).padStart(2, "0")}`, value: 2000 }));
    const r = barChart({ type: "bar", orientation: "v", valueLabel: "Bytes", data }, { w: 760 });
    expect(r.html.match(/class="mk"/g)).toHaveLength(32);
    expect(r.html).not.toContain("Other");
  });
  it("thins the x labels instead of clipping them to an ellipsis", () => {
    const r = barChart({ type: "bar", orientation: "v", data: bands(32) }, { w: 390 });
    const labels = [...r.html.matchAll(/class="tk"[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(labels.length).toBeGreaterThan(3);
    expect(labels.length).toBeLessThan(32);
    expect(labels.every((l) => !l.includes("…"))).toBe(true);
  });
  it("honours ordered:true even for hundreds of columns", () => {
    const r = barChart({ type: "bar", orientation: "v", ordered: true, data: bands(100) }, { w: 900 });
    expect(r.html.match(/class="mk"/g)).toHaveLength(100);
  });
  it("still folds a long nominal additive tail, in the neutral colour and with plain wording", () => {
    const data = Array.from({ length: 30 }, (_, i) => ({ label: `c${i}`, value: 30 - i }));
    const r = barChart({ type: "bar", valueLabel: "Rows", data });
    expect(r.html).toContain("background:var(--other)");
    expect(r.note).toContain("grey");
    const v = barChart({ type: "bar", orientation: "v", valueLabel: "Rows", data: [...data, ...data.map((d) => ({ ...d, label: `${d.label}b` }))] }, { w: 800 });
    expect(v.html).toContain("fill:var(--other)");
  });
  it("draws a parser-supplied Other bar in the neutral colour", () => {
    const data = [{ label: "a", value: 5 }, { label: "Other (4)", value: 9 }];
    expect(barChart({ type: "bar", valueLabel: "Rows", data }).html).toContain("background:var(--other)");
    expect(barChart({ type: "bar", orientation: "v", valueLabel: "Rows", data }, { w: 400 }).html).toContain("fill:var(--other)");
  });
  it("never sums averages into Other", () => {
    const data = Array.from({ length: 30 }, (_, i) => ({ label: `c${i}`, value: i + 1 }));
    const r = barChart({ type: "bar", valueLabel: "Average", data });
    expect(r.html.match(/class="hb-r"/g)).toHaveLength(30);
    expect(r.html).not.toContain("Other");
  });
});

describe("bar: share of total only for additive measures (VD-06)", () => {
  const data = [{ label: "North", value: 40 }, { label: "South", value: 60 }];
  it("matches whole words only", () => {
    expect(isAdditive({ valueLabel: "Rows", title: "Generated files by underscore index_name" })).toBe(true);
    expect(isAdditive({ valueLabel: "Rows", title: "Average order value" })).toBe(false);
    expect(isAdditive({ valueLabel: "Rate", title: "x" })).toBe(false);
  });
  it("classifies measures", () => {
    expect(isAdditive({ valueLabel: "Total" })).toBe(true);
    expect(isAdditive({ valueLabel: "Rows" })).toBe(true);
    expect(isAdditive({ valueLabel: "Average" })).toBe(false);
    expect(isAdditive({ valueLabel: "% of rows empty" })).toBe(false);
    expect(isAdditive({ valueLabel: "Bytes", additive: false })).toBe(false);
    expect(isAdditive({ valueLabel: "Average", additive: true })).toBe(true);
  });
  it("adds the share for totals and leaves it out for averages", () => {
    expect(barChart({ type: "bar", valueLabel: "Total", data }).html).toContain("60% of total");
    const avg = barChart({ type: "bar", valueLabel: "Average", data });
    expect(avg.html).not.toContain("of total");
    expect(avg.html).toContain("Average");
    expect(barChart({ type: "bar", orientation: "v", valueLabel: "% of rows empty", data }, { w: 500 }).html).not.toContain("of total");
  });
});

describe("bar: value labels stay inside the card (VD-07, E4, X15)", () => {
  it("reserves room for the widest label with a calc() track", () => {
    const r = barChart({ type: "bar", data: [{ label: "West", value: 64241.6 }, { label: "East", value: 20000 }] });
    const rr = Number(r.html.match(/--rr:(\d+)px/)[1]);
    expect(rr).toBeGreaterThanOrEqual(Math.ceil("64,241.6".length * 7.2));
    expect(r.html).toContain("calc(var(--rl) + (100% - var(--rl) - var(--rr)) * 1");
    expect(r.html).not.toMatch(/left:[\d.]+%/);
  });
  it("mirrors the reserve on the left for negative bars", () => {
    const r = barChart({ type: "bar", data: [{ label: "up", value: 4 }, { label: "down", value: -2000 }] });
    expect(Number(r.html.match(/--rl:(\d+)px/)[1])).toBeGreaterThan(30);
    expect(r.html).toContain("right:calc(100%");
  });
});

describe("histogram: integer columns and one x scale (VD-03)", () => {
  const ints = [1, 2, 3, 4, 5].map((v, i) => ({ x0: v, x1: v + 1, count: 10 + i * 5 }));
  it("centres unit-width integer bins on their value", () => {
    const lay = binLayout({ integer: true, binWidth: 1 }, prepareBins({ bins: ints }));
    expect(lay.mode).toBe("point");
    expect(lay.edges.map((b) => (b.x0 + b.x1) / 2)).toEqual([1, 2, 3, 4, 5]);
  });
  it("labels bars 1..5, never '5 - 6', and puts every tick under a bar centre", () => {
    const r = histogramChart({ type: "histogram", integer: true, binWidth: 1, bins: ints }, { w: 560 });
    expect(r.html).toContain('data-t="5"');
    expect(r.html).not.toContain("5 – 6");
    const ticks = [...r.html.matchAll(/class="tmk" x1="([\d.]+)"/g)].map((m) => Number(m[1]));
    const bars = [...r.html.matchAll(/class="mk" d="M([\d.]+) [\d.]+V[\d.]+q[^h]*h([\d.]+)/g)].map((m) => Number(m[1]) + (Number(m[2]) + 8) / 2);
    expect(ticks).toHaveLength(5);
    ticks.forEach((t, i) => expect(Math.abs(t - bars[i])).toBeLessThan(0.6));
    expect(r.table.head[0]).toBe("Value");
  });
  it("labels grouped integer bins as inclusive ranges", () => {
    const wide = [0, 5, 10].map((x0) => ({ x0, x1: x0 + 5, count: 4 }));
    expect(histogramChart({ type: "histogram", integer: true, bins: wide }).html).toContain('data-t="5 – 9"');
  });
  it("draws a constant column as one centred bar, not a 1 px sliver", () => {
    const r = histogramChart({ type: "histogram", bins: [{ x0: 7, x1: 7, count: 12 }] }, { w: 400 });
    const w = Number(r.html.match(/class="mk" d="M[\d.]+ [\d.]+V[\d.]+q[^h]*h([\d.]+)/)[1]) + 8;
    expect(w).toBeGreaterThan(20);
    expect(r.html).toContain('data-t="7"');
  });
  it("keeps range ticks on the bar scale and rounds tooltip edges to the bin width", () => {
    const bins = Array.from({ length: 10 }, (_, i) => ({ x0: 71.756 + i * 48.955, x1: 71.756 + (i + 1) * 48.955, count: i + 1 }));
    const r = histogramChart({ type: "histogram", bins }, { w: 560 });
    expect(r.html).toContain('data-t="71.8 – 120.7"');
    expect(r.html.match(/class="tmk"/g).length).toBeGreaterThanOrEqual(3);
  });
});

describe("histogram: markers do not strike their labels (VD-12)", () => {
  const bins = Array.from({ length: 20 }, (_, i) => ({ x0: i * 10, x1: i * 10 + 10, count: 5 + (i % 5) }));
  it("starts each marker line below its own label and rounds the numbers", () => {
    const r = histogramChart({ type: "histogram", bins, markers: [{ x: 95.2, label: "median" }, { x: 100.4399, label: "mean" }] }, { w: 560 });
    const rows = [...r.html.matchAll(/class="rf" x1="[\d.]+" x2="[\d.]+" y1="([\d.]+)"/g)].map((m) => Number(m[1]));
    const labelY = [...r.html.matchAll(/class="tl" x="[\d.]+" y="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(new Set(labelY).size).toBe(2);
    expect(rows.every((y) => labelY.some((ly) => y > ly))).toBe(true);
    expect(r.html).toContain("mean 100");
    expect(r.html).not.toContain("100.4399");
  });
  it("merges mean and median into one label when they print the same value", () => {
    const r = histogramChart({ type: "histogram", bins, markers: [{ x: 100, label: "median" }, { x: 100.002, label: "mean" }] }, { w: 560 });
    expect(r.html.match(/class="tl"/g)).toHaveLength(1);
    expect(r.html).toContain("median / mean 100");
    expect(r.html.match(/class="rf"/g)).toHaveLength(2);
  });
  it("keeps a lower label clear of the line to its right", () => {
    const r = histogramChart({ type: "histogram", bins, markers: [{ x: 98, label: "median" }, { x: 101, label: "mean" }] }, { w: 560 });
    expect(r.html).toMatch(/text-anchor="end">median/);
  });
});

describe("scatter: outliers do not flatten the plot (VD-05)", () => {
  const cloud = Array.from({ length: 600 }, (_, i) => ({ x: 10 + (i % 60), y: ((i * 37) % 100) + (i % 60) * 2 }));
  const pts = [...cloud, { x: 480, y: 36312 }];
  it("clips the axes to the 1st-99th percentile band only for extreme tails", () => {
    expect(robustWindow(cloud.map((p) => p.x)).clipped).toBe(false);
    const w = robustWindow(pts.map((p) => p.y));
    expect(w.clipped).toBe(true);
    expect(w.hi).toBeLessThan(2000);
  });
  it("does not draw the outlier, says so, and reports r for the drawn points", () => {
    const r = scatterChart({ type: "scatter", points: pts, xLabel: "units", yLabel: "revenue", trend: { slope: 70, intercept: -500, r: 0.9957 } }, { w: 560 });
    expect(r.html.match(/class="sd"/g)).toHaveLength(600);
    expect(r.note).toContain("1 extreme point is outside");
    expect(r.html).toMatch(/r = 1\.00 · [\d.]+ in view/);
    expect(r.html).toContain("class=\"rf trend\"");
  });
  it("always draws the points that set the axis extremes", () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ x: i % 97, y: (i * 7) % 101, group: i % 2 ? "a" : "b" }));
    many[1234] = { x: 500, y: 50, group: "a" };
    many[2001] = { x: 5, y: -40, group: "a" };
    const r = scatterChart({ type: "scatter", points: many }, { w: 560 });
    expect(r.html.match(/class="sd"/g)).toHaveLength(700);
    const cells = JSON.parse(r.html.match(/data-pts="([^"]*)"/)[1].replace(/&quot;/g, '"')).p;
    expect(cells.some((c) => c[3] === "500")).toBe(true);
    expect(cells.some((c) => c[4] === "-40")).toBe(true);
    expect(sampleKeepingExtremes([{ x: 1, y: 1 }], 5)).toHaveLength(1);
  });
  it("reports one consistent count and no outlier note for ordinary data", () => {
    const many = Array.from({ length: 1500 }, (_, i) => ({ x: i % 97, y: (i * 7) % 101, group: i % 2 ? "a" : "b" }));
    const r = scatterChart({ type: "scatter", points: many }, { w: 560 });
    expect(r.note).toBe("Showing an even sample of 700 of 1,500 points.");
    expect(r.html.match(/class="sd"/g)).toHaveLength(700);
  });
  it("computes correlation and trend with the usual formulas", () => {
    const line = [1, 2, 3, 4].map((x) => ({ x, y: 2 * x + 1 }));
    expect(pearsonOf(line)).toBeCloseTo(1, 9);
    expect(olsOf(line)).toEqual({ slope: 2, intercept: 1 });
    expect(pearsonOf(line.slice(0, 2))).toBeNull();
    expect(pearsonOf([{ x: 1, y: 1 }, { x: 1, y: 2 }, { x: 1, y: 3 }])).toBeNull();
    expect(olsOf([{ x: 1, y: 1 }, { x: 1, y: 2 }, { x: 1, y: 3 }])).toBeNull();
  });
});

describe("colours follow the label across charts (TC-6, VD-12b)", () => {
  const levels = ["INFO", "DEBUG", "WARN", "ERROR"];
  it("gives a level one colour wherever it appears and keeps other names off its slot", () => {
    const a = labelColors(["All events", "ERROR", "WARN", "INFO", "DEBUG"]);
    const b = labelColors(["INFO", "DEBUG", "WARN", "ERROR"]);
    for (const l of levels) expect(a[["All events", "ERROR", "WARN", "INFO", "DEBUG"].indexOf(l)].css).toBe(b[levels.indexOf(l)].css);
    expect(new Set(a.map((c) => c.css)).size).toBe(5);
    expect(a[0].css).toBe("var(--ink2)");
  });
  it("draws the same level in the same colour in the line chart and the donut", () => {
    const series = levels.map((name, k) => ({ name, points: [{ x: 0, y: k + 1 }, { x: 1, y: k + 2 }] }));
    const line = lineChart({ type: "line", xType: "linear", series }, { w: 600 });
    const donut = donutChart({ type: "donut", data: levels.map((label, k) => ({ label, value: k + 1 })) });
    for (const l of levels) {
      const lineColor = line.html.match(new RegExp(`--c:([^"]+)"></i>${l}<`))[1];
      expect(donut.html).toContain(`--c:${lineColor}"></i><span class="dn-n" title="${l}"`);
    }
  });
  it("maps colour channels to their own colour and luma to neutral", () => {
    const c = labelColors(["Luma", "Red", "Green", "Blue"]);
    expect(c.map((x) => x.css)).toEqual(["var(--ink2)", "var(--s8)", "var(--s6)", "var(--s1)"]);
  });
  it("sends Other and overflow to the neutral colour", () => {
    expect(labelColors(["Other (3)"])[0].css).toBe("var(--other)");
  });
});

describe("donut: honest centres and two-part splits (VD-12c)", () => {
  it("does not repeat the total in the centre label", () => {
    expect(centreText({ centerLabel: "12 columns" }, 12)).toEqual({ main: "12", caption: "columns" });
    expect(centreText({ centerLabel: "572 B", unit: "bytes" }, 572)).toEqual({ main: "572 B", caption: "total" });
    expect(centreText({ centerLabel: "of pixels" }, 100)).toEqual({ main: "100%", caption: "of pixels" });
    expect(centreText({}, 7)).toEqual({ main: "7", caption: "total" });
  });
  it("draws a two-part split as one segmented bar", () => {
    const r = donutChart({ type: "donut", unit: "bytes", centerLabel: "572 B", data: [{ label: "Content", value: 571 }, { label: "Header", value: 1 }] });
    expect(r.html).not.toContain("<svg");
    expect(r.html).toContain("height:28px");
    expect(r.html).toContain("min-width:3px");
    expect(r.html.match(/class="mk dn-s"/g)).toHaveLength(2);
    expect(r.table.rows).toHaveLength(2);
  });
  it("prints percent splits once", () => {
    const r = donutChart({ type: "donut", data: [{ label: "a", value: 62.6 }, { label: "b", value: 20.4 }, { label: "c", value: 17 }] });
    expect(r.html).toContain("<b>62.6%</b>");
    expect(r.html).not.toContain('class="dn-p">63%');
  });
});

describe("heatmap and treemap details (X15, AO-09, VD-07)", () => {
  it("prints 0 instead of -0 in cells", () => {
    const r = heatmapChart({ type: "heatmap", rows: ["a", "b"], cols: ["x", "y"], values: [[-0.0004, 0.5], [0.2, -1]], scale: "diverging" });
    expect(r.html).not.toContain(">-0");
    expect(r.html).toContain(">0.00<");
  });
  it("turns long column names into vertical headers with a header height that fits them", () => {
    const r = heatmapChart({ type: "heatmap", rows: ["revenue", "units"], cols: ["unit_price", "units"], values: [[1, 0.1], [0.1, 1]], scale: "diverging" });
    expect(r.html).toContain("hm-ch vt");
    expect(Number(r.html.match(/--hh:(\d+)px/)[1])).toBeGreaterThanOrEqual(48);
  });
  it("keeps short headers on one line", () => {
    const r = heatmapChart({ type: "heatmap", rows: ["a", "b"], cols: ["x", "y"], values: [[1, 0], [0, 1]] });
    expect(r.html).not.toContain("hm-ch vt");
  });
  it("draws the aggregate block and a group called Other in the neutral colour", () => {
    const nodes = [{ label: "a.js", value: 50, group: "Code" }, { label: "b.png", value: 30, group: "Images" }, { label: "5,940 smaller files", value: 20, group: "Other" }];
    const r = treemapChart({ type: "treemap", nodes });
    expect(r.html).toContain("background:var(--other)");
    expect(r.html).toContain('--c:var(--other)"></i>Other');
    expect(r.html).not.toContain('data-k="s9"');
    const big = treemapChart({ type: "treemap", nodes: Array.from({ length: 90 }, (_, i) => ({ label: `f${i}`, value: 10 })) });
    expect(big.note).toContain('"31 smaller items"');
    expect(big.note).not.toContain('"Other"');
  });
});

describe("line axes (M13, VD-12d)", () => {
  it("never starts a non-negative flat series below zero", () => {
    const r = lineChart({ type: "line", xType: "linear", series: [{ name: "Brightness", points: [0, 1, 2, 3].map((x) => ({ x, y: 0 })) }] }, { w: 500 });
    const ticks = [...r.html.matchAll(/class="tk"[^>]*dominant-baseline="central">([^<]*)</g)].map((m) => m[1]);
    expect(ticks).not.toContain("-1");
    expect(ticks[0]).toBe("0");
    const flat = lineChart({ type: "line", xType: "linear", series: [{ name: "x", points: [0, 1, 2].map((x) => ({ x, y: 5 })) }] }, { w: 500 });
    expect([...flat.html.matchAll(/dominant-baseline="central">(-?[\d.]+)</g)].every((m) => Number(m[1]) >= 0)).toBe(true);
  });
  it("labels month ticks with the full year so 'Apr 25' cannot be read as a day", () => {
    expect(fmtTimeTick(Date.UTC(2025, 3, 1), 30.44 * 864e5)).toBe("Apr 2025");
    expect(fmtTimeTick(Date.UTC(2025, 0, 1), 30.44 * 864e5)).toBe("Jan 2025");
    expect(fmtTimeTick(Date.UTC(2025, 3, 5), 864e5)).toBe("Apr 5");
  });
});

describe("number formatting (X15)", () => {
  it("never prints a signed zero", () => {
    expect(fmtNum(-0)).toBe("0");
    expect(fmtNum(-0.0000001)).not.toMatch(/^-0/);
    expect(fmtPct(-0.0001, 0)).toBe("0%");
    expect(fmtPct(-0.0001, 1)).toBe("0%");
    expect(fmtNum(-3)).toBe("-3");
  });
  it("rounds to the precision of a step", () => {
    expect(fmtDec(269.939, 1)).toBe("269.9");
    expect(fmtDec(3, 3)).toBe("3");
    expect(stepDecimals(48.95)).toBe(1);
    expect(stepDecimals(0.5)).toBe(3);
    expect(stepDecimals(1)).toBe(2);
    expect(stepDecimals(0)).toBe(2);
  });
});
