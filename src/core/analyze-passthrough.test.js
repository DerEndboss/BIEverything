import { describe, expect, it } from "vitest";
import { assembleProfile } from "./analyze-steps.js";
import { combineProfiles } from "./analyze-combine.js";
import { analyzeFile } from "./analyze.js";
import { makeSample } from "./samples.js";

const file = new File(["a,b\n1,2\n"], "t.csv", { type: "text/csv" });
const info = { kind: "tabular", label: "CSV table", ext: "csv", mime: "text/csv" };
const dna = { sections: [{ id: "d", type: "keyvalue", title: "DNA", pairs: [] }], notes: [] };
const focused = { id: "trend", type: "line", title: "Trend", series: [], xType: "time", focus: { index: 3, label: "peak week" }, priority: "low" };

describe("contract additions pass through the shell untouched", () => {
  it("assembleProfile keeps heroSection and every section field (focus, priority) as the parser set them", () => {
    const partial = { tabs: [{ id: "story", title: "Story", sections: [focused] }], heroSection: "trend" };
    const p = assembleProfile(partial, file, info, dna);
    expect(p.heroSection).toBe("trend");
    expect(p.tabs[0].sections[0]).toBe(focused);
    expect(p.tabs[0].sections[0].focus).toEqual({ index: 3, label: "peak week" });
    expect(p.tabs[0].sections[0].priority).toBe("low");
  });

  it("assembleProfile adds no heroSection when the parser set none, or something that is not an id", () => {
    expect("heroSection" in assembleProfile({ tabs: [] }, file, info, dna)).toBe(false);
    expect("heroSection" in assembleProfile({ tabs: [], heroSection: 7 }, file, info, dna)).toBe(false);
  });

  it("a batch gets the treemap as its signature chart, and each file keeps its sections' focus and priority", async () => {
    const one = await analyzeFile(makeSample("sales"), { useWorker: false });
    const batch = combineProfiles([{ ...one, tabs: [{ id: "story", title: "Story", sections: [focused] }] }, one]);
    expect(batch.heroSection).toBe("ov-treemap");
    expect(batch.tabs[0].sections.some((s) => s.id === "ov-treemap")).toBe(true);
    const kept = batch.tabs.flatMap((t) => t.sections).find((s) => s.id === "f1-trend");
    expect(kept.focus).toEqual({ index: 3, label: "peak week" });
    expect(kept.priority).toBe("low");
  });

  it("a real analysis result carries whatever the tabular parser declared as its hero", async () => {
    const p = await analyzeFile(makeSample("sales"), { useWorker: false });
    if (p.heroSection !== undefined) expect(p.tabs[0].sections.map((s) => s.id)).toContain(p.heroSection);
    expect(p.tabs.at(-1).id).toBe("dna");
  });
});
