import { describe, expect, it } from "vitest";
import { STAGES, STAGE_EDGES } from "../core/analyze.js";
import { activeStageIndex, railFraction } from "./stage-rail.js";

describe("railFraction", () => {
  it("gives every stage one fifth of the rail, whatever share of the work it is", () => {
    STAGE_EDGES.forEach((edge, i) => expect(railFraction(edge)).toBeCloseTo(i / STAGES.length));
  });

  it("is monotonic, clamped and safe for garbage", () => {
    let prev = -1;
    for (let f = 0; f <= 1.0001; f += 0.01) {
      const r = railFraction(f);
      expect(r).toBeGreaterThanOrEqual(prev);
      prev = r;
    }
    expect(railFraction(-3)).toBe(0);
    expect(railFraction(9)).toBe(1);
    expect(railFraction(NaN)).toBe(0);
    expect(railFraction(undefined)).toBe(0);
  });

  it("moves through the profiling stage in proportion to its progress", () => {
    expect(railFraction((0.08 + 0.8) / 2)).toBeCloseTo(2.5 / 5);
  });
});

describe("activeStageIndex", () => {
  it("finds the stage, treats 'done' as past the last, and falls back to the first", () => {
    expect(activeStageIndex("profile")).toBe(2);
    expect(activeStageIndex("build")).toBe(STAGES.length - 1);
    expect(activeStageIndex("done")).toBe(STAGES.length);
    expect(activeStageIndex("nonsense")).toBe(0);
  });
});
