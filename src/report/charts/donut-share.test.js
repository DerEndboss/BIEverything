import { describe, it, expect } from "vitest";
import { donutChart, shareText } from "./donut.js";

const tips = (html) => [...html.matchAll(/data-x="([^"]*)"/g)].map((m) => m[1]);

describe("donut shares never round to a lie", () => {
  it("99.8 stays 99.8% in the tooltip, the legend and the table, never 100%", () => {
    const r = donutChart({ type: "donut", data: [{ label: "A", value: 998 }, { label: "B", value: 1 }, { label: "C", value: 1 }] });
    expect(tips(r.html)[0]).toBe("99.8%");
    expect(r.html).not.toMatch(/data-x="100%"/);
    expect(r.table.rows[0][2]).toBe("99.8%");
  });
  it("shareText handles the edges", () => {
    expect(shareText(1)).toBe("100%");
    expect(shareText(0.998)).toBe("99.8%");
    expect(shareText(0.9999)).toBe(">99.9%");
    expect(shareText(0.5)).toBe("50%");
    expect(shareText(0.05)).toBe("5%");
    expect(shareText(0.0001)).toBe("<0.1%");
    expect(shareText(0)).toBe("0%");
  });
});
