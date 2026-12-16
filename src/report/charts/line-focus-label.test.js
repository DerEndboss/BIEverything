import { describe, it, expect } from "vitest";
import { renderReport } from "../render.js";

const html = (label) =>
  renderReport({
    version: 1,
    file: { name: "x.csv", size: 1, mime: "text/csv", ext: "csv" },
    kind: "tabular",
    title: "x",
    headline: "x",
    insights: [],
    tabs: [{
      id: "t",
      title: "T",
      sections: [{
        id: "s", type: "line", title: "L", xType: "time", focus: { x: Date.UTC(2025, 6, 1), label },
        series: [{ name: "v", points: Array.from({ length: 12 }, (_, i) => ({ x: Date.UTC(2025, i, 1), y: i === 6 ? 90 : 10 })) }],
      }],
    }],
  });

describe("line focus label", () => {
  it("does not repeat the date when the label already names the period", () => {
    expect(html("one row, Jul 2025")).toContain("one row, Jul 2025 · 90");
  });
  it("adds the axis position to a label without a date", () => {
    expect(html("peak")).toMatch(/peak · [^<·]*Jul[^<·]* · 90/);
  });
});
