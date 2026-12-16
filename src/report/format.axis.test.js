import { describe, it, expect } from "vitest";
import { fmtAxis, fmtValue } from "./format.js";
import { niceScale } from "./charts/scale.js";

const labels = (min, max) => {
  const sc = niceScale(min, max, 5);
  return sc.ticks.map((t) => fmtAxis(t, sc.step));
};

describe("axis tick decimals follow the step (2.5 x 10^n)", () => {
  it("prints 0.025, 0.25, 2.5 and 25 steps exactly", () => {
    expect(labels(0, 0.0833)).toEqual(["0", "0.025", "0.05", "0.075", "0.1"]);
    expect(labels(0, 0.9)).toEqual(["0", "0.25", "0.5", "0.75", "1"]);
    expect(labels(0, 9)).toEqual(["0", "2.5", "5", "7.5", "10"]);
    expect(labels(0, 90)).toEqual(["0", "25", "50", "75", "100"]);
  });
  it("keeps whole and tenth steps unchanged", () => {
    expect(labels(0, 4)).toEqual(["0", "1", "2", "3", "4"]);
    expect(labels(0, 0.4)).toEqual(["0", "0.1", "0.2", "0.3", "0.4"]);
    expect(fmtAxis(2500, 500)).toBe("2,500");
    expect(fmtAxis(0.25, 0.05)).toBe("0.25");
  });
  it("never rounds a compact tick to a wrong value", () => {
    expect(labels(0, 30000)).toEqual(["0", "10K", "20K", "30K"]);
    expect(labels(0, 1e5).at(-1)).toBe("100K");
    // 2,500 steps above 10,000: 12.5K must not become 12.5K -> 13K or 10.3K
    const sc = niceScale(10000, 20000, 5);
    expect(sc.step).toBe(2500);
    expect(sc.ticks.map((t) => fmtAxis(t, sc.step))).toEqual(["10K", "12.5K", "15K", "17.5K", "20K"]);
    expect(fmtAxis(10250, 250)).toBe("10.25K");
    expect(fmtAxis(2.5e6, 2.5e5)).toBe("2.5M");
  });
  it("copes with odd steps", () => {
    expect(fmtAxis(3, undefined)).toBe("3");
    expect(fmtAxis(3, 0)).toBe("3");
    expect(fmtAxis(0.0000025, 0.0000025)).toBe("0.0000025");
    expect(fmtAxis(NaN, 1)).toBe("");
  });
});

describe("unit pluralisation", () => {
  it("uses the singular for exactly one", () => {
    expect(fmtValue(1, "values")).toBe("1 value");
    expect(fmtValue(1, "files")).toBe("1 file");
    expect(fmtValue(2, "values")).toBe("2 values");
    expect(fmtValue(1, "ms")).toBe("1 ms");
    expect(fmtValue(1, "status")).toBe("1 status");
    expect(fmtValue(1, "bytes")).toBe("1 B");
  });
});
