import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { file, contractProblems, findSection, kpiValue, zipSync, strToU8 } from "./testkit.js";

async function run(bytes, name) {
  const f = file(bytes, name);
  const p = await analyzeDocument(f, {}, {});
  expect(contractProblems(p, f)).toEqual([]);
  return p;
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = (t, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;

function makeDocx() {
  const body = [
    para("Annual Report", "Heading1"), para("Revenue grew steadily &amp; costs stayed flat across every region this year."),
    para("Outlook", "Heading1"), para("Customers renewed their contracts and the data dashboard shows a clear upward trend."),
    para("Details", "Heading2"), "<w:tbl><w:tr/></w:tbl>",
  ].join("");
  return zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "word/document.xml": strToU8(`<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`),
    "word/media/image1.png": new Uint8Array(10),
    "docProps/core.xml": strToU8("<cp:coreProperties><dc:title>Annual</dc:title><dc:creator>Jane</dc:creator></cp:coreProperties>"),
    "docProps/app.xml": strToU8("<Properties><Application>Word</Application><Words>25</Words><Pages>2</Pages></Properties>"),
  });
}

describe("office", () => {
  it("docx: text, headings, props", async () => {
    const p = await run(makeDocx(), "report.docx");
    expect(p.kind).toBe("text");
    expect(kpiValue(p, "Words")).toBe(28);
    expect(kpiValue(p, "Headings")).toBe(3);
    expect(kpiValue(p, "Tables")).toBe(1);
    expect(kpiValue(p, "Images")).toBe(1);
    expect(findSection(p, "o-props").pairs.find((x) => x.k === "Author").v).toBe("Jane");
    expect(p.tabs.map((t) => t.id)).toEqual(["story", "package"]);
    expect(p.insights.map((i) => i.text).join(" ")).toMatch(/counter says 25/);
    expect(findSection(p, "t-words").data.map((d) => d.word)).toContain("dashboard");
    expect(findSection(p, "o-outline").root.children[0].name).toBe("Annual Report");
  });
  it("pptx: slides and notes", async () => {
    const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
    const slide = (...ts) => `<p:sld ${A}>${ts.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join("")}</p:sld>`;
    const pptx = zipSync({
      "ppt/presentation.xml": strToU8("<p:presentation/>"),
      "ppt/slides/slide1.xml": strToU8(slide("Welcome to the deck", "Agenda for today")),
      "ppt/slides/slide2.xml": strToU8(slide("Numbers", "Revenue up ten percent")),
      "ppt/slides/slide3.xml": strToU8(slide()),
      "ppt/notesSlides/notesSlide1.xml": strToU8(slide("remember to smile")),
      "ppt/media/image1.png": new Uint8Array(4),
    });
    const p = await run(pptx, "deck.pptx");
    expect(kpiValue(p, "Slides")).toBe(3);
    expect(kpiValue(p, "Words")).toBe(12);
    expect(kpiValue(p, "Speaker-note words")).toBe(3);
    expect(findSection(p, "o-slides").rows.length).toBe(3);
    expect(findSection(p, "o-units").data.map((d) => d.value)).toEqual([7, 5, 0]);
  });
  it("odt and epub", async () => {
    const odt = zipSync({
      mimetype: strToU8("application/vnd.oasis.opendocument.text"),
      "META-INF/manifest.xml": strToU8("<m/>"),
      "content.xml": strToU8('<office:text><text:h text:outline-level="1">Title here</text:h><text:p>One two<text:s/>three</text:p></office:text>'),
      "meta.xml": strToU8('<office:meta><dc:title>T</dc:title><meta:document-statistic meta:word-count="5"/></office:meta>'),
    });
    const p = await run(odt, "a.odt");
    expect(kpiValue(p, "Words")).toBe(5);
    const epub = zipSync({
      mimetype: strToU8("application/epub+zip"),
      "META-INF/container.xml": strToU8('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'),
      "OEBPS/content.opf": strToU8('<package><metadata><dc:title>Book</dc:title><dc:creator>Me</dc:creator></metadata><manifest><item id="c1" href="c1.xhtml"/><item id="c2" href="c2.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'),
      "OEBPS/c1.xhtml": strToU8("<html><body><h1>One</h1><p>alpha beta gamma</p></body></html>"),
      "OEBPS/c2.xhtml": strToU8("<html><body><h1>Two</h1><p>delta epsilon</p></body></html>"),
    });
    const e = await run(epub, "b.epub");
    expect(e.title).toBe("Book");
    expect(kpiValue(e, "Chapters / parts")).toBe(2);
    expect(kpiValue(e, "Words")).toBe(7);
  });
  it("xlsx falls back to a package view with a note", async () => {
    const x = zipSync({ "xl/workbook.xml": strToU8("<workbook/>"), "xl/worksheets/sheet1.xml": strToU8("<worksheet/>") });
    const p = await run(x, "t.xlsx");
    expect(p.kind).toBe("archive");
    expect(p.notes.join(" ")).toMatch(/table parser/);
  });
});
