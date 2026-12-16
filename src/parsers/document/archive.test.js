import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { file, contractProblems, findSection, kpiValue, zipSync, gzipSync, strToU8, makeTar } from "./testkit.js";

async function run(bytes, name, info = {}) {
  const f = file(bytes, name);
  const p = await analyzeDocument(f, {}, info);
  expect(contractProblems(p, f)).toEqual([]);
  return p;
}

const TEXT = "lorem ipsum dolor sit amet ".repeat(200);

function sampleZip() {
  return zipSync({
    "src/index.js": strToU8("console.log(1);\n".repeat(50)),
    "src/util/math.js": strToU8("export const x = 1;\n"),
    "docs/readme.md": strToU8(TEXT),
    "assets/logo.png": new Uint8Array(3000).map((_, i) => (i * 7919) % 256),
    "__MACOSX/._junk": strToU8("x"),
    "empty.txt": new Uint8Array(0),
  });
}

describe("zip", () => {
  it("lists files, ratio, tree and treemap", async () => {
    const p = await run(sampleZip(), "pack.zip");
    expect(p.kind).toBe("archive");
    expect(kpiValue(p, "Files")).toBe(6);
    expect(findSection(p, "a-tree").root.children.length).toBeGreaterThan(2);
    expect(findSection(p, "a-treemap").nodes[0].label).toMatch(/logo|readme/);
    expect(findSection(p, "a-types").data.length).toBeGreaterThan(2);
    expect(findSection(p, "a-biggest").rows.length).toBe(6);
    expect(p.insights.map((i) => i.text).join(" ")).toMatch(/junk/);
    expect(p.insights.map((i) => i.text).join(" ")).toMatch(/zero-byte/);
  });
  it("opens nested archives and reports depth", async () => {
    const inner = zipSync({ "deep/a.txt": strToU8("hello"), "b.txt": strToU8("x") });
    const outer = zipSync({ "inner.zip": inner, "top.txt": strToU8("t") });
    const p = await run(outer, "nest.zip");
    expect(kpiValue(p, "Nested archives")).toBe(1);
    expect(JSON.stringify(findSection(p, "a-tree").root)).toMatch(/a\.txt/);
  });
  it("corrupt zip gives a callout, not a throw", async () => {
    const bytes = sampleZip();
    const p = await run(bytes.subarray(0, 60), "cut.zip");
    expect(findSection(p, "z-bad").tone).toBe("warning");
    const p2 = await run(strToU8("not a zip at all"), "fake.zip");
    expect(p2.kind).toBe("archive");
  });
  it("jar facts", async () => {
    const jar = zipSync({ "META-INF/MANIFEST.MF": strToU8("Manifest-Version: 1.0\nMain-Class: com.acme.Main\nCreated-By: 17 (X)\n"), "com/acme/Main.class": new Uint8Array(40), "com/acme/util/A.class": new Uint8Array(40) });
    const p = await run(jar, "app.jar");
    const pairs = findSection(p, "z-jar").pairs;
    expect(pairs.find((x) => x.k === "Main-Class").v).toBe("com.acme.Main");
    expect(pairs.find((x) => x.k === "Java classes").v).toBe("2");
  });
});

describe("tar and gzip", () => {
  it("lists a tar", async () => {
    const tar = makeTar([{ name: "a/one.txt", data: "hello" }, { name: "a/two.bin", data: new Uint8Array(1500) }]);
    const p = await run(tar, "x.tar");
    expect(kpiValue(p, "Files")).toBe(2);
    expect(findSection(p, "a-biggest").rows[0].name).toBe("a/two.bin");
  });
  it("tar.gz unpacks and lists", async () => {
    const tar = makeTar([{ name: "pkg/x.txt", data: TEXT }]);
    const p = await run(gzipSync(tar), "pkg.tar.gz");
    expect(kpiValue(p, "Files")).toBe(1);
    expect(findSection(p, "g-kpis")).toBeTruthy();
  });
  it("gzip of text is analysed like text", async () => {
    const p = await run(gzipSync(strToU8(TEXT)), "notes.txt.gz");
    expect(p.subtitle).toMatch(/GZIP/);
    expect(kpiValue(p, "Gzip ratio")).toMatch(/×/);
    expect(kpiValue(p, "Words")).toBe(1000);
  });
  it("gzip of a pdf is analysed like a pdf", async () => {
    const { makePdf, paragraphPage } = await import("./testkit.js");
    const p = await run(gzipSync(makePdf([paragraphPage(["one two three"])])), "doc.pdf.gz");
    expect(p.kind).toBe("pdf");
    expect(kpiValue(p, "Words")).toBe(3);
  });
  it("broken gzip", async () => {
    const p = await run(new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3, 1, 2, 3]), "bad.gz");
    expect(p.kind).toBe("archive");
  });
});
