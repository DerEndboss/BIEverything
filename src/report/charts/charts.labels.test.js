import { describe, it, expect } from "vitest";
import { treemapChart, commonPrefix } from "./treemap.js";
import { heatmapChart } from "./heatmap.js";
import { lineChart } from "./line.js";
import { fmtSig } from "../format.js";

describe("treemap labels", () => {
  const nodes = [
    { label: "proj/src/components/Button.jsx", value: 50 },
    { label: "proj/src/components/Card.jsx", value: 30 },
    { label: "proj/src/util.js", value: 15 },
    { label: "proj/src/a.js", value: 0.4 },
  ];
  it("finds the shared path prefix on whole segments only", () => {
    expect(commonPrefix(["proj/src/a.js", "proj/src/b.js"])).toBe("proj/src/");
    expect(commonPrefix(["proj/src/a.js", "proj/srcx/b.js"])).toBe("proj/");
    expect(commonPrefix(["a.js", "b.js"])).toBe("");
    expect(commonPrefix(["only/one.js"])).toBe("");
    expect(commonPrefix(["proj/", "proj/src/b.js"])).toBe("");
  });
  it("shows names without the prefix, names it once in the note and keeps full names in tips and table", () => {
    const r = treemapChart({ type: "treemap", unit: "bytes", nodes });
    expect(r.html).toContain('<span class="tm-n">components/Button.jsx</span>');
    expect(r.html).toContain('data-t="proj/src/components/Button.jsx"');
    expect(r.note).toContain('"proj/src/"');
    expect(r.table.rows[0][0]).toBe("proj/src/components/Button.jsx");
  });
  it("leaves the aggregate tile and plain labels alone", () => {
    const r = treemapChart({ type: "treemap", nodes: [{ label: "a/x.js", value: 5 }, { label: "a/y.js", value: 4 }, { label: "9 smaller files", value: 3, group: "Other" }] });
    expect(r.html).toContain(">9 smaller files<");
    expect(r.html).toContain(">x.js<");
    expect(treemapChart({ type: "treemap", nodes: [{ label: "x", value: 1 }, { label: "y", value: 1 }] }).note).toBeUndefined();
  });
  it("gives each label a width below which it hides, and no label to slivers", () => {
    const many = [{ label: "dir/main-module.js", value: 1000 }, ...Array.from({ length: 30 }, (_, i) => ({ label: `dir/file-${i}.js`, value: 0.5 }))];
    const r = treemapChart({ type: "treemap", nodes: many });
    expect(r.html).toContain("container:tm/inline-size");
    expect(r.html).toMatch(/@container tm \(max-width:\d+px\)\{\.tm-t\[data-lm=/);
    const tiles = [...r.html.matchAll(/<div class="tm-t[^>]*>/g)].map((m) => m[0]);
    const sliver = tiles.find((t) => /width:[0-3]\.\d%/.test(t));
    expect(sliver).toBeDefined();
    expect(sliver).not.toContain("data-lm");
    expect(tiles[0]).toContain("data-lm");
  });
  it("says 1 value, not 1 values", () => {
    const r = treemapChart({ type: "treemap", unit: "values", nodes: [{ label: "k", value: 1 }, { label: "j", value: 1 }] });
    expect(r.html).toContain('data-v="1 value"');
  });
});

describe("heatmap coefficients", () => {
  it("shows every cell of a -1..1 matrix with two decimals", () => {
    const r = heatmapChart({ type: "heatmap", rows: ["a", "b"], cols: ["a", "b"], values: [[1, 0.996], [0.996, 1]], scale: "diverging" });
    expect(r.html).toContain(">1.00<");
    expect(r.html).toContain('data-v="0.996">1.00<');
    const plain = heatmapChart({ type: "heatmap", rows: ["a"], cols: ["x", "y"], values: [[3, 4.5]] });
    expect(plain.html).toContain(">4.5<");
  });
});

describe("line labels", () => {
  const sec = (ys, focus) => ({ type: "line", xType: "linear", focus, series: [{ name: "Total", points: ys.map((y, x) => ({ x, y })) }] });
  it("rounds chart labels to four significant digits", () => {
    expect([109.108, 37720.7, 0.083312, 145.2, 0, 1547.1].map(fmtSig)).toEqual(["109.1", "37,721", "0.08331", "145.2", "0", "1,547"]);
    const r = lineChart(sec([100, 120, 109.108]), { w: 700 });
    expect(r.html).toContain(">109.1<");
  });
  it("puts a peak label that would sit above the plot beside the point, not on the drop line", () => {
    const r = lineChart(sec([1, 2, 1, 40000, 2, 1, 2], { label: "one row", x: 3 }), { w: 700 });
    const m = r.html.match(/<text class="vl" x="([\d.]+)" y="([\d.]+)" text-anchor="(\w+)"/);
    expect(m).not.toBeNull();
    const drop = Number(r.html.match(/<line x1="([\d.]+)" x2="[\d.]+" y1="[\d.]+" y2="[\d.]+" style="stroke:var\(--accent\)/)[1]);
    expect(Math.abs(Number(m[1]) - drop)).toBeGreaterThanOrEqual(11);
    expect(["start", "end"]).toContain(m[3]);
  });
});
