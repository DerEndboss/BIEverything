import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { createRibbon } from "./ribbon.js";
import { leaderIndex, barFocus, peakFocus, lengthFocus, leadCentre } from "./signature.js";
import { file, contractProblems, findSection, kpiValue, makePdf, paragraphPage, makeTar, zipSync, gzipSync, strToU8 } from "./testkit.js";

async function run(bytes, name, info = {}, ctx = {}) {
  const f = file(bytes, name);
  const p = await analyzeDocument(f, ctx, info);
  expect(contractProblems(p, f)).toEqual([]);
  return p;
}

function heroOf(p) {
  const all = p.tabs[0].sections;
  return all.find((s) => s.id === p.heroSection);
}

describe("focus and centre helpers", () => {
  it("names a leader only when it clearly leads", () => {
    expect(leaderIndex([1, 9, 2])).toBe(1);
    expect(leaderIndex([5, 5, 1])).toBe(-1);
    expect(leaderIndex([10, 9.5, 1])).toBe(-1);
    expect(leaderIndex([0, 0])).toBe(-1);
    expect(leaderIndex([4])).toBe(-1);
  });
  it("focuses a bar by index, with an optional note", () => {
    const data = [{ label: "a", value: 10 }, { label: "b", value: 40 }, { label: "c", value: 12 }];
    expect(barFocus(data)).toEqual({ index: 1 });
    expect(barFocus(data, "most files")).toEqual({ index: 1, label: "most files" });
    expect(barFocus(data.slice(0, 2))).toBeUndefined();
    expect(barFocus([{ label: "a", value: 3 }, { label: "b", value: 3 }, { label: "c", value: 3 }])).toBeUndefined();
  });
  it("focuses the unique peak of a line only when it stands out from the mean", () => {
    const flat = [1, 1, 1, 1, 1.02].map((y, i) => ({ x: i, y }));
    expect(peakFocus(flat)).toBeUndefined();
    const peak = [1, 2, 9, 2, 1].map((y, i) => ({ x: i + 10, y }));
    expect(peakFocus(peak, "busiest")).toEqual({ x: 12, label: "busiest" });
    expect(peakFocus(peak.slice(0, 3))).toBeUndefined();
  });
  it("never lets the empty-line bin carry a line-length finding", () => {
    const bins = [{ x0: 0, x1: 10, count: 900 }, { x0: 10, x1: 20, count: 100 }, { x0: 20, x1: 30, count: 300 }, { x0: 30, x1: 40, count: 90 }];
    expect(lengthFocus(bins, false)).toEqual({ index: 2, x: 20 });
    expect(lengthFocus(bins, true)).toEqual({ index: 3, x: 30 });
  });
  it("writes the leading share into a donut centre", () => {
    expect(leadCentre([{ label: "Letters", value: 78 }, { label: "Digits", value: 22 }])).toBe("78% letters");
    expect(leadCentre([{ label: "HTML", value: 3 }, { label: "Other", value: 1 }])).toBe("75% HTML");
    expect(leadCentre([{ label: "Letters", value: 5 }], "5 chars")).toBe("5 chars");
    expect(leadCentre([{ label: "Code", value: 9990 }, { label: "Docs", value: 10 }])).toBe(">99% code");
  });
});

describe("ribbon", () => {
  it("keeps every line and never more slices than its cap", () => {
    for (const n of [1, 47, 48, 49, 100, 1000, 12345]) {
      const r = createRibbon(1, 48);
      for (let i = 0; i < n; i++) r.add([2]);
      const bins = r.result();
      expect(bins.length).toBeLessThanOrEqual(48);
      expect(bins.reduce((a, b) => a + b.n, 0)).toBe(n);
      expect(bins.reduce((a, b) => a + b.v[0], 0)).toBe(2 * n);
      expect(bins[0].start).toBe(1);
      bins.slice(1).forEach((b, i) => expect(b.start).toBe(bins[i].start + bins[i].n));
    }
  });
});

describe("first-screen findings", () => {
  it("chooses the article from the label: an Excel workbook", async () => {
    const p = await run(strToU8("not a zip at all"), "bad.xlsx", { kind: "archive" });
    expect(p.headline).toBe("This looks like an Excel workbook, but its structure is damaged.");
    const bad = await run(strToU8("not a zip at all"), "bad.zip", { kind: "archive" });
    expect(bad.headline).toBe("This looks like a ZIP archive, but its structure is damaged.");
    expect(findSection(p, "z-bad").body).toContain("not really an Excel workbook");
  });

  it("a capped gzip stream states the slice, not the whole, in the headline", async () => {
    const gz = gzipSync(new Uint8Array(3 * 1024 * 1024));
    const p = await run(gz, "zeros.gz", {}, { gzipCap: 1024 * 1024 });
    expect(p.headline).toMatch(/^Gzip of zeros, [\d,.]+× smaller\. The first 1\.00 MB of 3\.00 MB unpacked are /);
    expect(p.headline).not.toMatch(/ an? 1\.00 MB/);
    expect(kpiValue(p, "Unpacked (gzip stream)")).toBe("3.00 MB");
    expect(kpiValue(p, "Analysed")).toBe("1.00 MB");
    expect(p.insights[0].text).toMatch(/first 1\.00 MB of the 3\.00 MB unpacked data were analysed; the rest was not inflated/);
    expect(p.notes.join(" ")).toMatch(/first 1\.00 MB/);
    const g = findSection(p, "g-kpis");
    expect(g.priority).toBe("low");
    expect(findSection(p, "story-kpis").subtitle).toMatch(/first 1\.00 MB of 3\.00 MB/);
  });

  it("a complete gzip stream reports the measured size as fully inflated", async () => {
    const p = await run(gzipSync(strToU8("lorem ipsum dolor sit amet ".repeat(400))), "notes.txt.gz");
    const item = findSection(p, "g-kpis").items.find((i) => i.label === "Unpacked (gzip stream)");
    expect(item.hint).toBe("fully inflated");
    expect(p.headline).not.toMatch(/first/);
  });

  it("does not trust the 32-bit gzip trailer when the packed size allows a wrap-around", async () => {
    const gz = gzipSync(new Uint8Array(3 * 1024 * 1024));
    const big = new Uint8Array(gz.length);
    big.set(gz);
    // pretend the file is huge: the trailer is only used when size * 1032 < 4 GiB
    const f = new File([big], "big.gz");
    Object.defineProperty(f, "size", { value: 5 * 1024 * 1024 });
    const p = await analyzeDocument(f, { gzipCap: 1024 * 1024 }, {});
    expect(kpiValue(p, "Unpacked (gzip stream)")).toMatch(/^≥ /);
    expect(p.headline).toMatch(/at least/);
  });

  it("a capped gzip of source code keeps proper nouns in its headline", async () => {
    const src = "const total = items.map((x) => x.price * 2).reduce((a, b) => a + b, 0); // sum\n".repeat(60000);
    const p = await run(gzipSync(strToU8(src)), "app.js.gz", {}, { gzipCap: 1024 * 1024 });
    expect(p.headline).toMatch(/^Gzip of app\.js/);
    expect(p.headline).not.toMatch(/\b[a-z][A-Z][a-z]+/); // no "javaScript"
    expect(p.headline).toContain("In the first 1.00 MB of 4.52 MB unpacked: JavaScript source");
  });

  it("a scan gets its own headline with the image count of the Images tile", async () => {
    const img = "<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8/Length 1>>\nstream\n\u0000\nendstream";
    const pdf = makePdf(["q 100 0 0 100 10 10 cm /Im1 Do Q"], { extraObjects: [img], xobjects: { Im1: 0 } });
    const p = await run(pdf, "scan.pdf", { kind: "pdf" });
    expect(p.headline).toBe("This looks like a scan: 1 page, 1 image, 0 words of text layer. It needs OCR to be read.");
    expect(kpiValue(p, "Images")).toBe(1);
    expect(p.heroSection).toBe("e-bytes");
    expect(heroOf(p).unit).toBeUndefined(); // shares in percent, so the legend and the centre print the same numbers
    expect(heroOf(p).data.reduce((a, d) => a + d.value, 0)).toBeCloseTo(100, 9);
  });

  it("an image stream that is never drawn is not called a scan", async () => {
    const img = "<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8/Length 1>>\nstream\n\u0000\nendstream";
    const p = await run(makePdf(["q Q"], { extraObjects: [img] }), "blank.pdf", { kind: "pdf" });
    expect(p.headline).toBe("This PDF has 1 page and 0 words. Here is the forensic evidence.");
    expect(kpiValue(p, "Images")).toBe(0);
  });
});

describe("signature charts per kind", () => {
  it("PDF with several pages: words per page, the densest page in focus", async () => {
    const pages = [3, 4, 12, 5, 4, 3].map((n) => paragraphPage(Array.from({ length: n }, (_, i) => `line ${i} has some words in it today`)));
    const p = await run(makePdf(pages), "doc.pdf", { kind: "pdf" });
    expect(p.heroSection).toBe("p-wpp");
    const hero = heroOf(p);
    expect(hero.type).toBe("line");
    expect(hero.focus).toEqual({ x: "3", label: "densest page" });
    expect(hero.series[0].points.find((pt) => pt.x === "3").y).toBeGreaterThan(50);
  });

  it("PDF with one page: the text map of the page is the signature", async () => {
    const p = await run(makePdf([paragraphPage(["one two three", "four five six"])]), "one.pdf", { kind: "pdf" });
    expect(p.heroSection).toBe("p-density-grid");
  });

  it("zip: a treemap of folders when there are many files, coloured by main type", async () => {
    const files = {};
    for (let d = 0; d < 6; d++) for (let i = 0; i < 12; i++) files[`pkg${d}/src/f${i}.js`] = strToU8("x".repeat(50 + d * 40 + i));
    files["README.md"] = strToU8("# readme");
    const p = await run(zipSync(files), "proj.zip");
    expect(p.heroSection).toBe("a-treemap");
    const t = heroOf(p);
    expect(t.unit).toBe("bytes");
    expect(t.nodes.length).toBe(7);
    expect(t.nodes[0].label).toMatch(/^pkg\d\/src\/$/);
    expect(t.nodes.filter((n) => n.group === "Code").length).toBe(6);
    expect(findSection(p, "a-types").unit).toBe("bytes");
    expect(findSection(p, "a-types").centerLabel).toBe(">99% code");
  });

  it("zip: a flat archive keeps one tile per file and folds the rest into one tile below 60", async () => {
    const files = {};
    for (let i = 0; i < 90; i++) files[`f${i}.txt`] = strToU8("y".repeat(10 + i));
    const t = heroOf(await run(zipSync(files), "flat.zip"));
    expect(t.nodes.length).toBe(60);
    expect(t.nodes[59].label).toBe("31 smaller files");
  });

  it("tar.gz keeps the archive treemap as its signature", async () => {
    const tar = makeTar(Array.from({ length: 5 }, (_, i) => ({ name: `a/f${i}.bin`, data: "z".repeat(100 * (i + 1)) })));
    const p = await run(gzipSync(tar), "pkg.tar.gz");
    expect(p.heroSection).toBe("a-treemap");
  });

  it("log: events over time is the signature; severity centre is the error share", async () => {
    const lines = [];
    for (let i = 0; i < 400; i++) lines.push(`2025-03-0${1 + (i % 5)} 1${i % 10}:00:00 ${i % 4 === 0 ? "ERROR" : "INFO"} something happened ${i}`);
    const p = await run(strToU8(lines.join("\n")), "app.log");
    expect(p.heroSection).toBe("l-time");
    expect(heroOf(p).span).toBe(12);
    expect(findSection(p, "l-levels").centerLabel).toBe("25% errors");
  });

  it("access log: the server-error class is the focus bar", async () => {
    const lines = [];
    for (let i = 0; i < 300; i++) {
      const status = i % 10 === 0 ? 502 : i % 7 === 0 ? 404 : 200;
      lines.push(`10.0.0.1 - - [10/Mar/2025:10:${String(i % 60).padStart(2, "0")}:00 +0000] "GET /p/${i % 5} HTTP/1.1" ${status} 123`);
    }
    const p = await run(strToU8(lines.join("\n")), "access.log");
    const http = findSection(p, "l-http");
    expect(http.data[http.focus.index].label).toBe("5xx");
    expect(http.focus.label).toBe("server errors");
  });

  it("code: the line-length ribbon along the file is the signature", async () => {
    const src = Array.from({ length: 120 }, (_, i) => (i % 9 === 0 ? `// section ${i}` : i % 13 === 0 ? "" : `const value${i} = compute(${i}, "${"x".repeat(i % 40)}");`)).join("\n");
    const p = await run(strToU8(src), "mod.js");
    expect(p.heroSection).toBe("ribbon");
    const hero = heroOf(p);
    expect(hero.type).toBe("line");
    expect(hero.series[0].points.length).toBeGreaterThanOrEqual(6);
    expect(findSection(p, "classes").centerLabel).toMatch(/^\d+% letters$/);
  });

  it("code with real comments adds the code/comment/blank shape", async () => {
    const src = Array.from({ length: 120 }, (_, i) => (i % 3 === 0 ? `// note ${i}` : `const v${i} = ${i};`)).join("\n");
    const p = await run(strToU8(src), "mod.js");
    const shape = findSection(p, "shape");
    expect(p.heroSection).toBe("ribbon");
    expect(shape.stacked).toBe(true);
    expect(new Set(shape.data.map((d) => d.group))).toEqual(new Set(["Code", "Comment", "Blank"]));
  });

  it("short prose gets no ribbon: it leads with its top words, the leading term in focus", async () => {
    const text = `${"dashboard ".repeat(9)}report report report chart chart table\nand another line about dashboard data\n`;
    const p = await run(strToU8(text), "small.txt");
    expect(findSection(p, "ribbon")).toBeNull();
    expect(p.heroSection).toBe("topwords");
    const hero = heroOf(p);
    expect(hero.type).toBe("bar");
    expect(hero.data[0]).toEqual({ label: "dashboard", value: 10 });
    expect(hero.focus).toEqual({ index: 0, label: "most used" });
  });

  it("prose with fewer than three distinct words has no signature chart", async () => {
    const p = await run(strToU8("hello hello hello world\n"), "tiny.txt");
    expect(findSection(p, "topwords")).toBeNull();
    expect(p.heroSection).toBeUndefined();
  });

  it("long prose keeps the line-length ribbon as its signature", async () => {
    const text = Array.from({ length: 80 }, (_, i) => (i % 5 === 0 ? "" : `${"word ".repeat(3 + (i % 11))}number${i}`)).join("\n");
    const p = await run(strToU8(text), "long.txt");
    expect(p.heroSection).toBe("ribbon");
    expect(findSection(p, "topwords")).toBeNull();
  });

  it("JSON object: a treemap of values per key; JSON with a long key tail falls back to nesting levels", async () => {
    const doc = { meta: { v: 1 }, users: Array.from({ length: 30 }, (_, i) => ({ id: i, name: `u${i}` })), orders: Array.from({ length: 20 }, (_, i) => ({ id: i, total: i })), settings: { a: 1, b: 2 } };
    const p = await run(strToU8(JSON.stringify(doc)), "doc.json");
    expect(p.heroSection).toBe("j-shape");
    const shape = heroOf(p);
    expect(shape.nodes[0].label).toBe("users");
    expect(shape.nodes.map((n) => n.label)).toEqual(expect.arrayContaining(["orders", "meta", "settings"]));
    expect(shape.nodes.every((n) => n.group === "Object" || n.group === "Array")).toBe(true);
    const wide = {};
    for (let i = 0; i < 80; i++) wide[`key${i}`] = { a: i, b: [i] };
    const q = await run(strToU8(JSON.stringify(wide)), "wide.json");
    expect(q.heroSection).toBe("j-depth");
    expect(findSection(q, "j-types").centerLabel).toMatch(/^\d+% \w+ values$/);
  });

  it("Markdown: words per section with the densest section in focus", async () => {
    const sec = (title, n) => `## ${title}\n\n${"alpha beta gamma delta ".repeat(n)}\n`;
    const md = `# Guide\n\nIntro text here.\n\n${sec("Setup", 5)}\n${sec("Usage", 40)}\n${sec("Limits", 8)}\n${sec("License", 2)}`;
    const p = await run(strToU8(md), "GUIDE.md");
    expect(p.heroSection).toBe("m-units");
    const hero = heroOf(p);
    expect(hero.type).toBe("bar");
    expect(hero.data[hero.focus.index].label).toBe("Usage");
    expect(hero.data.find((d) => d.label === "Usage").value).toBe(160);
  });

  it("Word document with chapters: words per chapter, the densest chapter in focus", async () => {
    const para = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const head = (t) => `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`;
    const body = [1, 2, 3, 4].map((i) => head(`Chapter ${i}`) + para(("word ".repeat(i === 3 ? 200 : 30)).trim())).join("");
    const z = zipSync({
      "[Content_Types].xml": strToU8("<Types/>"),
      "word/document.xml": strToU8(`<w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`),
    });
    const p = await run(z, "chapters.docx");
    expect(p.heroSection).toBe("o-units");
    const hero = heroOf(p);
    expect(hero.span).toBe(12);
    expect(hero.data[hero.focus.index].value).toBeGreaterThan(150);
  });
});
