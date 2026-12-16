import { describe, it, expect } from "vitest";
import { analyzeDocument, sniffDocumentFamily } from "../document.js";
import { file, contractProblems, findSection, kpiValue, zipSync, strToU8, makePdf, paragraphPage } from "./testkit.js";
import { describePageSize } from "./pdfRaw.js";
import { parsePdfDate } from "./pdfMeta.js";
import { decodeEntities } from "./markup.js";
import { isNumericCell } from "./pdfTables.js";

describe("zero-byte and tiny inputs never throw", () => {
  for (const name of ["a.txt", "a.pdf", "a.zip", "a.gz", "a.tar", "a.json", "a.docx", "a.log", "a.html", "a.md", "a.py"]) {
    it(name, async () => {
      const f = file(new Uint8Array(0), name);
      const p = await analyzeDocument(f, {}, {});
      expect(contractProblems(p, f)).toEqual([]);
      expect(p.headline.length).toBeGreaterThan(5);
    });
  }
  it("one byte", async () => {
    const f = file("x", "x.txt");
    const p = await analyzeDocument(f, {}, {});
    expect(kpiValue(p, "Characters")).toBe(1);
  });
});

describe("dispatcher", () => {
  it("routes by magic bytes before extension", () => {
    expect(sniffDocumentFamily("x.txt", strToU8("%PDF-1.4"))).toBe("pdf");
    expect(sniffDocumentFamily("x.txt", zipSync({ a: strToU8("x") }))).toBe("zip");
    expect(sniffDocumentFamily("x.bin", new Uint8Array([0x1f, 0x8b, 8, 0]))).toBe("gzip");
    expect(sniffDocumentFamily("x.docx", strToU8("nope"))).toBe("zip");
    expect(sniffDocumentFamily("x.md", strToU8("# hi"))).toBe("text");
  });
  it("reports progress between 0 and 1", async () => {
    const calls = [];
    const f = file(makePdf([paragraphPage(["a b c"])]), "p.pdf");
    await analyzeDocument(f, { onProgress: (x, msg) => calls.push([x, msg]) }, {});
    expect(calls.length).toBeGreaterThan(2);
    expect(calls.every(([x]) => x >= 0 && x <= 1)).toBe(true);
  });
  it("aborts on signal", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(analyzeDocument(file("hello ".repeat(100), "a.txt"), { signal: ac.signal }, {})).rejects.toMatchObject({ name: "AbortError" });
  });
  it("misnamed binary is flagged, not fabricated", async () => {
    const bytes = new Uint8Array(4000).map((_, i) => (i % 7 === 0 ? 0 : (i * 13) % 256));
    const f = file(bytes, "mystery.txt");
    const p = await analyzeDocument(f, {}, {});
    expect(contractProblems(p, f)).toEqual([]);
    expect(p.notes.join(" ")).toMatch(/NUL|binary|not valid/);
  });
});

describe("helpers", () => {
  it("page sizes", () => {
    expect(describePageSize(595, 842).name).toBe("A4");
    expect(describePageSize(842, 595)).toMatchObject({ name: "A4", orientation: "landscape", a4: true });
    expect(describePageSize(612, 792).name).toBe("US Letter");
    expect(describePageSize(300, 300).name).toBe("Custom");
  });
  it("pdf dates", () => {
    expect(parsePdfDate("D:20240131093045+01'00'")).toBe("2024-01-31 09:30:45 +01:00");
    expect(parsePdfDate("D:2024")).toBe("2024-01-01 00:00:00");
    expect(parsePdfDate("D:20240131Z")).toBe("2024-01-31 00:00:00 UTC");
    expect(parsePdfDate("garbage")).toBe("garbage");
  });
  it("entities and numeric cells", () => {
    expect(decodeEntities("a &amp; b &#65; &#x42; &nbsp;&unknown;")).toBe("a & b A B  &unknown;");
    expect(isNumericCell("1,234.50")).toBe(true);
    expect(isNumericCell("(12%)")).toBe(true);
    expect(isNumericCell("North")).toBe(false);
  });
  it("svg is treated as xml", async () => {
    const f = file('<svg xmlns="http://www.w3.org/2000/svg"><g><rect/><rect/></g></svg>', "i.svg");
    const p = await analyzeDocument(f, {}, {});
    expect(contractProblems(p, f)).toEqual([]);
    expect(findSection(p, "x-tags").data[0]).toEqual({ label: "rect", value: 2 });
  });
});
