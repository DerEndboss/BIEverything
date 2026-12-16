import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { logicalOrder, noteLink } from "./pdfPages.js";
import { outlineTree } from "./pdfMeta.js";
import { countTokens } from "./words.js";
import { mergeTableFragments, detectTables } from "./pdfTables.js";
import { percentSplit } from "./pdfEmpty.js";
import { file, contractProblems, findSection, kpiValue, makePdf, paragraphPage, textLine } from "./testkit.js";

async function run(bytes, name = "t.pdf") {
  const f = file(bytes, name);
  const p = await analyzeDocument(f, {}, { kind: "pdf" });
  expect(contractProblems(p, f)).toEqual([]);
  return p;
}

const FULL = "The annual report describes revenue growth across all regions and every department of the company.";

describe("text density heatmap spreads a line over its width", () => {
  it("lights up the columns a full-width line covers", async () => {
    const pdf = makePdf([paragraphPage([FULL, FULL, FULL])]);
    const grid = findSection(await run(pdf), "p-density-grid").values;
    const cols = Array.from({ length: 8 }, (_, c) => grid.reduce((a, row) => a + row[c], 0));
    expect(cols.filter((v) => v > 0).length).toBeGreaterThanOrEqual(5);
    expect(cols[0]).toBeLessThan(cols.reduce((a, b) => a + b, 0) * 0.5);
  });
});

describe("compact tables", () => {
  // item geometry as LibreOffice writes it: narrow gaps (about 5 pt) between the cells of a 12 pt table
  const cell = (str, x, y, w) => ({ str, x, y, w, h: 12 });
  const compact = [
    ["Quarter", 58.1, 41.9], ["Revenue", 105.7, 43.9], ["Cost", 155.3, 23.3], ["Profit", 185.3, 29.9],
  ];
  function tableItems() {
    const items = compact.map(([s, x, w]) => cell(s, x, 700, w));
    const body = [["Q1", "1200", "800", "400"], ["Q2", "1500", "900", "600"], ["Q3", "1700", "1000", "700"], ["Q4", "2100", "1100", "1000"]];
    const xs = [56.5, 104.5, 153.7, 182.9];
    const ws = [14.7, 24, 18, 18];
    body.forEach((r, i) => r.forEach((c, k) => items.push(cell(c, xs[k], 684 - i * 16, c.length > 3 && k > 1 ? ws[k] + 6 : ws[k]))));
    return items;
  }
  it("keeps narrow columns apart", () => {
    const tables = detectTables(tableItems());
    expect(tables.length).toBe(1);
    expect(tables[0].cols).toBe(4);
    expect(tables[0].rows[0]).toEqual(["Quarter", "Revenue", "Cost", "Profit"]);
    expect(tables[0].rows[3]).toEqual(["Q3", "1700", "1000", "700"]);
  });
  it("joins a wrapped cell to its row and keeps a sparse subtotal row", () => {
    const x = [72, 150, 300, 360];
    const row = (cells, y) => cells.map((c, i) => (c ? cell(c, x[i], y, c.length * 6) : null)).filter(Boolean);
    const items = [
      ...row(["SKU", "Description", "Qty", "Total"], 700), ...row(["A-100", "Industrial widget with", "10", "99.90"], 684),
      ...row(["", "extended warranty", "", ""], 668), ...row(["B-220", "Gasket set", "4", "78.00"], 652),
      ...row(["C-330", "Compressor", "1", "1249.00"], 636), ...row(["", "", "Sum", "1426.90"], 620),
    ];
    const [t] = detectTables(items);
    expect(t.rows.length).toBe(5);
    expect(t.rows[1][1]).toBe("Industrial widget with extended warranty");
    expect(t.rows[4]).toEqual(["", "", "Sum", "1426.90"]);
  });
  it("does not pull a paragraph line into the table", () => {
    const row = (cells, y) => cells.map((c, i) => cell(c, [72, 150, 260][i], y, 30));
    const items = [...row(["A", "B", "C"], 700), ...row(["1", "2", "3"], 684), ...row(["4", "5", "6"], 668), cell("Back to the text of the report", 72, 652, 150)];
    expect(detectTables(items)[0].rows.length).toBe(3);
  });
});

describe("tables that continue over pages count once", () => {
  const rows = [["Id", "Name", "Score"], ["1", "Ann", "10"], ["2", "Bob", "20"], ["3", "Cy", "30"]];
  const more = [["Id", "Name", "Score"], ["4", "Di", "40"], ["5", "Ed", "50"], ["6", "Flo", "60"]];
  const tab = (r) => r.map((cells, i) => cells.map((c, k) => textLine(c, 72 + k * 110, 700 - i * 16)).join("")).join("");
  it("merges the same header on the next page", async () => {
    const p = await run(makePdf([tab(rows), tab(more)]));
    expect(kpiValue(p, "Likely tables")).toBe(1);
    const t = findSection(p, "p-table");
    expect(t.title).toContain("pages 1 to 2");
    expect(t.totalRows).toBe(6);
  });
  it("does not merge tables with different headers", () => {
    const a = { page: 1, cols: 3, header: true, rows: [["A", "B", "C"], ["1", "2", "3"]] };
    const b = { page: 2, cols: 3, header: true, rows: [["X", "Y", "Z"], ["4", "5", "6"]] };
    expect(mergeTableFragments([a, b]).length).toBe(2);
  });
});

describe("bookmarks", () => {
  it("adds a '+N more' node and no value bars", () => {
    const items = Array.from({ length: 300 }, (_, i) => ({ title: `Chapter ${i + 1}`, items: [] }));
    const root = outlineTree(items);
    expect(root.total).toBe(300);
    expect(root.shown).toBe(220);
    expect(root.children[root.children.length - 1].name).toBe("+80 more bookmarks not listed");
    expect(root.children[0].value).toBeNull();
  });
});

describe("words, links and scripts", () => {
  it("counts numbers with separators as one word", async () => {
    const p = await run(makePdf([paragraphPage(["Total 70,239 units at 3.14 each and 1,249.00 now"])]));
    expect(kpiValue(p, "Words")).toBe(9);
  });
  it("counts only http(s) links as web addresses", () => {
    const ex = { links: 0, externalLinks: 0, mailLinks: 0, scriptLinks: 0 };
    for (const url of ["https://a.example", "http://b.example", "mailto:x@y.example", "javascript:alert(1)"]) noteLink(ex, { url });
    expect(ex).toEqual({ links: 4, externalLinks: 2, mailLinks: 1, scriptLinks: 1 });
  });
  it("counts CJK per character", () => {
    expect(countTokens("これは日本語のテキストです data 12")).toEqual({ words: 2, cjk: 13 });
  });
});

describe("right-to-left text", () => {
  const item = (str, x, dir = "rtl", y = 10) => ({ str, dir, transform: [1, 0, 0, 1, x, y] });
  it("puts a right-to-left run back in reading order", () => {
    const visual = [item(".", 10, "ltr"), item("c", 20), item(" ", 30, "ltr"), item("b", 40), item(" ", 50, "ltr"), item("a", 60)];
    expect(logicalOrder(visual).map((i) => i.str).join("")).toBe("a b c.");
  });
  it("keeps lines apart", () => {
    const items = [item("b", 20, "rtl", 20), item("a", 60, "rtl", 20), item("d", 20, "rtl", 4), item("c", 60, "rtl", 4)];
    expect(logicalOrder(items).map((i) => i.str).join("")).toBe("abcd");
  });
});

describe("page counts beyond the read limit", () => {
  it("reports the real page count and says what was read", async () => {
    const pages = Array.from({ length: 1520 }, (_, i) => (i === 0 ? textLine("Only the first page has words in it.", 6, 50, 6) : ""));
    const p = await run(makePdf(pages, { size: [200, 100] }));
    expect(kpiValue(p, "Pages")).toBe(1520);
    expect(p.headline).toContain("1,520-page");
    expect(p.headline).toContain("first 1,500 pages");
    expect(p.insights[0].text).toMatch(/first 1,500 of 1,520 pages/);
  }, 60000);
  it("does not claim every page was measured when an empty PDF is cut", async () => {
    const pages = Array.from({ length: 1510 }, () => "");
    const p = await run(makePdf(pages, { size: [200, 100] }));
    expect(p.headline).toContain("1,510 pages");
    expect(p.insights[0].text).toContain("first 1,500 of 1,510 pages");
    expect(p.notes.join(" ")).toContain("real page count");
  }, 60000);
});

describe("empty PDF copy", () => {
  it("gives the verdict its own headline and no OCR note without images", async () => {
    const p = await run(makePdf([""]));
    expect(findSection(p, "e-callout").headline).toBe("Zero. On the only page.");
    expect(findSection(p, "e-callout").headline).not.toBe(p.headline);
    expect(p.notes.join(" ")).not.toContain("OCR");
    const three = await run(makePdf(["", "", ""]));
    expect(findSection(three, "e-callout").body).toContain("pages are simply blank");
  });
});

describe("empty and scanned PDFs: one rounding rule for the byte split", () => {
  const img = "<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8/Length 1>>\nstream\n\u0000\nendstream";
  const drawn = "q 100 0 0 100 10 10 cm /Im1 Do Q";

  it("percentSplit adds up to exactly 100 and never shows a real part as 0", () => {
    expect(percentSplit([571, 1])).toEqual([99.8, 0.2]);
    expect(percentSplit([985, 15])).toEqual([98.5, 1.5]);
    expect(percentSplit([1, 1, 1])).toEqual([33.4, 33.3, 33.3]);
    expect(percentSplit([99999, 1])).toEqual([99.999, 0.001]);
    expect(percentSplit([5, 0])).toEqual([100, 0]);
    expect(percentSplit([0, 0])).toEqual([0, 0]);
    for (const v of [[7, 3], [123456, 789], [1, 10000]]) expect(percentSplit(v).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 9);
  });
  it("the shares of the chart add up to 100 and match the anatomy figure", async () => {
    const p = await run(makePdf([""]));
    const bytes = findSection(p, "e-bytes");
    const [stream, structure] = bytes.data.map((d) => d.value);
    expect(stream + structure).toBeCloseTo(100, 9);
    expect(bytes.centerLabel).toMatch(/^of the .+ file$/);
    const anatomy = findSection(p, "e-anatomy").pairs.find((x) => x.k === "Stream data").v;
    expect(anatomy).toContain(`(${stream}% of the file)`);
  });
  it("a scan says 'No text layer' and 'Measured: no text', a blank page keeps its zeros", async () => {
    const scan = await run(makePdf([drawn], { extraObjects: [img], xobjects: { Im1: 0 } }), "scan.pdf");
    expect(findSection(scan, "e-callout").title).toBe("No text layer");
    expect(findSection(scan, "e-callout").headline).toBe("No text. On the only page.");
    expect(findSection(scan, "e-kpis").title).toBe("Measured: no text");
    const blank = await run(makePdf([""]));
    expect(findSection(blank, "e-callout").title).toBe("Verdict");
    expect(findSection(blank, "e-kpis").title).toBe("Everything measured, everything zero");
  });
});

describe("page density wording", () => {
  it("says so when every page holds the same amount of text", async () => {
    const page = paragraphPage(["one two three four five six seven eight"]);
    const p = await run(makePdf([page, page, page]));
    const text = p.insights.map((i) => i.text).join(" ");
    expect(text).toContain("Every page holds 8 words");
    expect(text).not.toContain("Densest page");
  });
});
