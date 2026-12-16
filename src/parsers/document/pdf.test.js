import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { file, contractProblems, findSection, kpiValue, makePdf, paragraphPage, tablePage, textLine, strToU8 } from "./testkit.js";

async function run(bytes, name = "t.pdf") {
  const f = file(bytes, name);
  const p = await analyzeDocument(f, {}, { kind: "pdf" });
  expect(contractProblems(p, f)).toEqual([]);
  return p;
}

const LOREM = ["The annual report describes revenue growth across all regions.", "Customers renewed their contracts and the dashboard shows the trend.", "Data quality improved while costs stayed flat this year."];

describe("pdf with text", () => {
  it("counts pages, words and fonts", async () => {
    const info = "<</Title(Annual)/Author(Jane)/Producer(UnitTest)/CreationDate(D:20240131093045+01'00')>>";
    const pdf = makePdf([paragraphPage(LOREM), paragraphPage(LOREM), paragraphPage([LOREM[0]])], { info });
    const p = await run(pdf);
    expect(p.kind).toBe("pdf");
    expect(kpiValue(p, "Pages")).toBe(3);
    expect(kpiValue(p, "Words")).toBe(65);
    expect(findSection(p, "p-wpp")).toBeTruthy();
    expect(findSection(p, "p-density-grid").values.length).toBe(12);
    const meta = findSection(p, "p-meta").pairs;
    expect(meta.find((x) => x.k === "Author").v).toBe("Jane");
    expect(meta.find((x) => x.k === "Created").v).toBe("2024-01-31 09:30:45 +01:00");
    expect(findSection(p, "p-fonts").rows[0].font).toBe("Helvetica");
    expect(findSection(p, "p-sizes").data[0].label).toMatch(/A4/);
    expect(findSection(p, "p-words").data.length).toBeGreaterThan(5);
  });
  it("detects a likely table", async () => {
    const rows = [["Region", "Revenue", "Units"], ["North", "1200", "30"], ["South", "980", "25"], ["East", "1500", "41"], ["West", "700", "12"]];
    const pdf = makePdf([paragraphPage(["Quarterly numbers"], 780) + tablePage(rows)]);
    const p = await run(pdf);
    expect(kpiValue(p, "Likely tables")).toBe(1);
    const t = findSection(p, "p-table");
    expect(t.columns.map((c) => c.label)).toEqual(["Region", "Revenue", "Units"]);
    expect(t.columns[1].type).toBe("number");
    expect(t.rows.length).toBe(4);
  });
  it("plain prose is not a table", async () => {
    const p = await run(makePdf([paragraphPage(LOREM)]));
    expect(kpiValue(p, "Likely tables")).toBe(0);
  });
});

describe("pdf without text", () => {
  it("empty page: forensic emptiness report", async () => {
    const pdf = makePdf([""], { info: "<</Producer(Nothing Inc)>>" });
    const p = await run(pdf, "empty.pdf");
    expect(p.headline).toBe("This PDF has 1 page and 0 words. Here is the forensic evidence.");
    const c = findSection(p, "e-callout");
    expect(["fun", "empty"]).toContain(c.tone);
    expect(kpiValue(p, "Words")).toBe(0);
    expect(kpiValue(p, "Pages")).toBe(1);
    const facts = findSection(p, "e-anatomy").pairs;
    expect(facts.find((x) => x.k === "Matches A4").v).toMatch(/yes/);
    expect(facts.find((x) => x.k === "Producer (PDF writer)").v).toBe("Nothing Inc");
    expect(findSection(p, "words")).toBeNull();
  });
  it("page with an image and no text reads like a scan", async () => {
    const img = "<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8/Length 1>>\nstream\n\u0000\nendstream";
    const pdf = makePdf(["q 100 0 0 100 10 10 cm /Im1 Do Q"], { extraObjects: [img] });
    const p = await run(pdf, "scan.pdf");
    expect(p.headline).toMatch(/0 words/);
    expect(JSON.stringify(p)).toMatch(/scan/);
  });
  it("zero pages", async () => {
    const pdf = strToU8("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R/Size 3>>\n%%EOF");
    const p = await run(pdf, "zero.pdf");
    expect(p.kind).toBe("pdf");
    expect(p.headline).toMatch(/0 pages|0 words/);
  });
});

describe("pdf failures never throw", () => {
  it("not a pdf", async () => {
    const p = await run(strToU8("hello, I am not a pdf at all"), "fake.pdf");
    expect(findSection(p, "f-callout").tone).toBe("warning");
    expect(p.headline).toMatch(/does not start with a PDF header/);
  });
  it("truncated pdf", async () => {
    const full = makePdf([paragraphPage(LOREM)]);
    const p = await run(full.subarray(0, 120), "cut.pdf");
    expect(p.kind).toBe("pdf");
    expect(p.tabs[0].sections.length).toBeGreaterThan(0);
  });
  it("garbage after a header", async () => {
    const bytes = new Uint8Array(2000).map((_, i) => (i * 31) % 251);
    bytes.set(strToU8("%PDF-1.7\n"), 0);
    const p = await run(bytes, "junk.pdf");
    expect(p.kind).toBe("pdf");
  });
});

describe("textLine helper", () => {
  it("escapes", () => { expect(textLine("a(b)", 1, 2)).toContain("\\(b\\)"); });
});
