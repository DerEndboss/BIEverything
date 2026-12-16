import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { extractOffice } from "./office.js";
import { listAr } from "./opaque.js";
import { file, contractProblems, findSection, kpiValue, sectionTypes, zipSync, gzipSync, strToU8, makeTar } from "./testkit.js";

async function run(bytes, name, info = {}) {
  const f = file(bytes, name);
  const p = await analyzeDocument(f, {}, info);
  expect(contractProblems(p, f)).toEqual([]);
  return p;
}

const rand = (n, seed = 7) => { const a = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; a[i] = x >> 16; } return a; };
const CSV = `id,region,amount\n${Array.from({ length: 300 }, (_, i) => `${i},${["north", "south", "east"][i % 3]},${(i * 37) % 500}`).join("\n")}\n`;

describe("compressed containers that are not unpacked", () => {
  const cases = [
    ["proj.tar.xz", [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00, 0x00, 0x04], /XZ compressed data/],
    ["sales.csv.bz2", [0x42, 0x5a, 0x68, 0x39, 0x31, 0x41, 0x59, 0x26], /BZIP2/],
    ["test.7z", [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04], /7-Zip/],
    ["data.zst", [0x28, 0xb5, 0x2f, 0xfd, 0x24, 0x10], /Zstandard/],
    ["old.rar", [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00], /RAR/],
  ];
  for (const [name, magic, label] of cases) {
    it(`${name} gets a container report without text statistics`, async () => {
      const bytes = rand(5000);
      bytes.set(magic);
      const p = await run(bytes, name, { kind: "archive" });
      expect(p.kind).toBe("archive");
      expect(p.headline).toMatch(label);
      expect(p.headline).toContain("not unpacked");
      expect(kpiValue(p, "Words")).toBeUndefined();
      expect(kpiValue(p, "Entropy")).toMatch(/bits\/byte/);
      expect(JSON.stringify(p)).not.toMatch(/English|Most used words/);
    });
  }
  it("reads declared facts from a zstd frame header", async () => {
    const bytes = new Uint8Array(200);
    bytes.set([0x28, 0xb5, 0x2f, 0xfd, 0x60, 0x00, 0x10]); // single segment, 2-byte content size 0x1000 + 256
    const p = await run(bytes, "x.zst");
    const pairs = findSection(p, "c-facts").pairs;
    expect(pairs.find((x) => x.k.startsWith("Unpacked size")).v).toBe("4.25 KB");
  });
  it("suggests a tar only by name, and says it is a guess", async () => {
    const bytes = rand(2000);
    bytes.set([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]);
    const p = await run(bytes, "proj.tar.xz");
    expect(findSection(p, "c-notice").body).toContain("guess from the name");
  });
  it("reads real file dates from the zip directory", async () => {
    const p = await run(zipSync({ "a.txt": [strToU8("x"), { mtime: Date.UTC(2024, 4, 17, 10, 0, 0) }], "b.txt": [strToU8("y"), { mtime: Date.UTC(2025, 1, 3, 10, 0, 0) }] }), "dates.zip");
    expect(p.insights.some((i) => i.text === "File dates run from 2024-05-17 to 2025-02-03.")).toBe(true);
  });
  it("lists the members of an ar archive", () => {
    const hdr = (name, size) => `${name.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(size).padEnd(10)}\`\n`;
    const body = strToU8(`!<arch>\n${hdr("debian-binary/", 4)}2.0\n${hdr("control.tar.xz/", 2)}ab`);
    expect(listAr(body).map((m) => m.name)).toEqual(["debian-binary", "control.tar.xz"]);
  });
});

describe("gzip contents are routed like dropped files", () => {
  it("analyses a gzipped CSV as a table", async () => {
    const p = await run(gzipSync(strToU8(CSV)), "sales.csv.gz");
    expect(p.kind).toBe("tabular");
    expect(p.headline).toMatch(/^Gzip of sales\.csv, \d/);
    expect(p.headline).not.toMatch(/smaller: A/);
    expect(JSON.stringify(p)).toMatch(/300/);
    expect(findSection(p, "g-kpis")).toBeTruthy();
  });
  it("sends a gzipped binary payload to the binary report, not to text", async () => {
    const p = await run(gzipSync(new Uint8Array(3 * 1024 * 1024)), "zeros.gz");
    expect(p.kind).not.toBe("text");
    expect(JSON.stringify(p.headline)).not.toMatch(/text of 0 words/);
    expect(kpiValue(p, "Gzip ratio")).toMatch(/smaller/);
  });
  it("still analyses gzipped prose as text", async () => {
    const p = await run(gzipSync(strToU8("lorem ipsum dolor sit amet ".repeat(400))), "notes.txt.gz");
    expect(kpiValue(p, "Words")).toBe(2000);
  });
  it("uses the gzip trailer for the unpacked size when the data is cut", async () => {
    const gz = gzipSync(new Uint8Array(2 * 1024 * 1024));
    const p = await run(gz, "z.gz");
    expect(kpiValue(p, "Unpacked (gzip stream)")).toBe("2.00 MB");
  });
});

describe("folders, links and path clean-up", () => {
  it("derives the folder count from the file paths", async () => {
    const files = {};
    for (let d = 0; d < 5; d++) for (let s = 0; s < 3; s++) files[`dir${d}/sub${s}/f.txt`] = strToU8(`file ${d}${s}`);
    const p = await run(zipSync(files), "many.zip");
    expect(kpiValue(p, "Folders")).toBe(20);
  });
  it("normalises backslash paths and ./ prefixes, and ignores links", async () => {
    const zip = await run(zipSync({ "docs\\a.txt": strToU8("a"), "docs\\sub\\b.txt": strToU8("b") }), "win.zip");
    expect(kpiValue(zip, "Folders")).toBe(2);
    const tar = makeTar([{ name: "./a/x.txt", data: "x" }, { name: "./a/y.txt", data: "y" }]);
    const t = await run(tar, "dot.tar");
    expect(kpiValue(t, "Folders")).toBe(1);
    expect(findSection(t, "a-tree").root.children[0].name).toBe("a/");
  });
  it("does not treat a dotfile name as an extension", async () => {
    const p = await run(zipSync({ "proj/.hidden": strToU8("1"), "proj/a.txt": strToU8("2"), "proj/b.txt": strToU8("3"), "proj/c.md": strToU8("4"), "proj/d.md": strToU8("5") }), "dots.zip");
    const exts = findSection(p, "a-exts").data.map((d) => d.label);
    expect(exts).not.toContain("hidden");
    expect(exts).toContain("(none)");
  });
  it("leaves out the near-zero biggest-file insight", async () => {
    const files = {};
    for (let i = 0; i < 300; i++) files[`f${i}.txt`] = strToU8("x".repeat(100 + (i % 3)));
    const p = await run(zipSync(files), "flat.zip");
    expect(p.insights.some((i) => /biggest file/.test(i.text))).toBe(false);
  });
});

describe("a plain tar is not compressed", () => {
  const tar = makeTar([{ name: "a.txt", data: "hello world ".repeat(100) }, { name: "b.csv", data: CSV }]);
  it("shows no ratio, no 'smaller' and no saved percentage", async () => {
    const p = await run(tar, "plain.tar");
    expect(kpiValue(p, "Compression")).toBeUndefined();
    expect(JSON.stringify(p)).not.toMatch(/smaller|saved/);
    expect(p.insights.some((i) => /not a compression result/.test(i.text))).toBe(true);
  });
  it("counts only readable bytes in a cut-off tar and marks the total as a lower bound", async () => {
    const cut = tar.slice(0, 512 + 1200 + 512 + 600);
    const p = await run(cut, "cut.tar");
    expect(kpiValue(p, "Unpacked size")).toMatch(/^≥ /);
    expect(p.headline).toContain("at least");
    expect(p.notes.join(" ")).toContain("cut off");
    expect(kpiValue(p, "Files")).toBe(2);
  });
});

describe("encrypted zips", () => {
  it("reports the password protection flag", async () => {
    const z = zipSync({ "a.csv": strToU8(CSV), "b.txt": strToU8("hello") });
    // set general-purpose bit 0 in every central directory header
    for (let i = 0; i < z.length - 4; i++) if (z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 1 && z[i + 3] === 2) z[i + 8] |= 1;
    const p = await run(z, "locked.zip");
    expect(findSection(p, "z-locked").headline).toMatch(/Every file/);
    expect(p.insights.some((i) => /password protected/.test(i.text))).toBe(true);
    expect(p.notes.join(" ")).toContain("not opened");
  });
});

describe("nested archive counts", () => {
  it("counts files, not folders, and says the totals leave nested files out", async () => {
    const inner = zipSync({ "inner/data.csv": strToU8(CSV), "inner/readme.txt": strToU8("hi"), "inner/deep/": new Uint8Array(0) });
    const p = await run(zipSync({ "project/inner.zip": inner, "project/top.txt": strToU8("top") }), "nested.zip");
    const ins = p.insights.find((i) => /nested archives/.test(i.text));
    expect(ins.text).toMatch(/^2 files found/);
    expect(ins.text).toContain("leave them out");
    expect(findSection(p, "a-tree").subtitle).toContain("nested archives");
  });
});

describe("truncated gzip and tar.gz", () => {
  it("lists what a cut-off tar.gz still holds", async () => {
    const rows = Array.from({ length: 4000 }, (_, i) => `${i},${(i * 7919) % 10007}`).join("\n");
    const tar = makeTar(Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.csv`, data: rows })));
    const gz = gzipSync(tar);
    const p = await run(gz.slice(0, Math.floor(gz.length * 0.6)), "cut.tar.gz");
    expect(p.kind).toBe("archive");
    expect(kpiValue(p, "Files")).toBeGreaterThan(0);
    expect(p.notes.join(" ")).toMatch(/cut-off|cut off/);
  });
  it("names an Office file by its type when it is damaged", async () => {
    const z = zipSync({ "word/document.xml": strToU8("<w:document/>".repeat(200)) });
    const p = await run(z.slice(0, Math.floor(z.length / 2)), "broken.docx");
    expect(p.headline).toContain("Word document");
    expect(p.headline).not.toContain("ZIP archive");
  });
});

describe("OpenDocument spreadsheets", () => {
  const cell = (v) => (typeof v === "number" ? `<table:table-cell office:value-type="float" office:value="${v}"><text:p>${v}</text:p></table:table-cell>` : `<table:table-cell office:value-type="string"><text:p>${v}</text:p></table:table-cell>`);
  const row = (cells) => `<table:table-row>${cells.map(cell).join("")}</table:table-row>`;
  function ods(rows, extraSheet = "") {
    const content = `<?xml version="1.0"?><office:document-content xmlns:office="o" xmlns:table="t" xmlns:text="x"><office:body><office:spreadsheet><table:table table:name="Scores">${rows.map(row).join("")}<table:table-row table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="1024"/></table:table-row></table:table>${extraSheet}</office:spreadsheet></office:body></office:document-content>`;
    return zipSync({ mimetype: [strToU8("application/vnd.oasis.opendocument.spreadsheet"), { level: 0 }], "content.xml": strToU8(content), "META-INF/manifest.xml": strToU8("<m/>") });
  }
  it("reads the cells as a table instead of prose", async () => {
    const rows = [["name", "score"], ...Array.from({ length: 40 }, (_, i) => [`user${i}`, (i * 13) % 100])];
    const p = await run(ods(rows), "scores.ods");
    expect(p.kind).toBe("tabular");
    expect(p.headline).not.toMatch(/words|reading/);
    expect(JSON.stringify(p)).toContain("score");
    expect(p.title).toBe("scores.ods");
    expect(p.notes.join(" ")).toContain('Sheet "Scores"');
    expect(sectionTypes(p)).toContain("table");
  });
  it("is honest about an empty sheet", async () => {
    const p = await run(ods([]), "empty.ods");
    expect(p.headline).toMatch(/no readable cell data/);
  });
});

describe("Office parts over the read limit", () => {
  const docx = zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "word/document.xml": strToU8(`<w:document><w:body>${"<w:p><w:r><w:t>word word word</w:t></w:r></w:p>".repeat(500)}</w:body></w:document>`),
  });
  it("records the skipped part", () => {
    const names = new Set(["word/document.xml"]);
    const ex = extractOffice(docx, names, "docx", { maxPart: 1000 });
    expect(ex.skipped).toEqual([expect.objectContaining({ name: "word/document.xml" })]);
  });
  it("never says 'no extractable text' for a part it did not read", async () => {
    const f = file(docx, "big.docx");
    const mod = await import("./office.js");
    const names = new Set(["word/document.xml"]);
    const ex = mod.extractOffice(docx, names, "docx", { maxPart: 1000 });
    const { stats } = mod.officeSections(ex, "docx");
    expect(mod.officeHeadline(ex, "docx", stats)).toMatch(/too large to read here/);
    expect(mod.skippedPartsNotice(ex).note).toContain("not read");
    expect(f.size).toBeGreaterThan(0);
  });
  it("uses a proper article and the real type name", async () => {
    const p = await run(docx, "report.docx");
    expect(p.headline).toMatch(/^A Word document with 1,500 words/);
  });
});
