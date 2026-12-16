import { describe, it, expect, vi } from "vitest";

vi.mock("./pdfjsLoader.js", () => ({ loadPdfjs: () => Promise.reject(new Error("Failed to fetch dynamically imported module")) }));

describe("pdf engine failure", () => {
  it("blames the engine, not the file", async () => {
    const { analyzeDocument } = await import("../document.js");
    const { file, makePdf, paragraphPage, contractProblems, findSection } = await import("./testkit.js");
    const f = file(makePdf([paragraphPage(["hello world"])]), "ok.pdf");
    const p = await analyzeDocument(f, {}, {});
    expect(contractProblems(p, f)).toEqual([]);
    expect(p.headline).toMatch(/reader could not start/);
    expect(p.headline).not.toMatch(/damaged/);
    expect(findSection(p, "f-callout").body).toMatch(/Failed to fetch/);
  });
});
