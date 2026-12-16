import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { file, contractProblems, findSection, kpiValue, sectionTypes } from "./testkit.js";

async function run(content, name, info = {}) {
  const f = file(content, name);
  const p = await analyzeDocument(f, {}, info);
  expect(contractProblems(p, f)).toEqual([]);
  return p;
}

const EN = "The quick brown fox jumps over the lazy dog. Data is the new oil, and the dashboard is the refinery.\n".repeat(30);
const DE = "Der schnelle braune Fuchs springt über den faulen Hund. Das ist nicht nur ein Test, sondern auch ein Beispiel für die Sprache.\n".repeat(30);

describe("prose", () => {
  it("counts words, lines and guesses English", async () => {
    const p = await run(EN, "notes.txt");
    expect(p.kind).toBe("text");
    expect(kpiValue(p, "Lines")).toBe(30);
    expect(kpiValue(p, "Words")).toBe(30 * 20);
    expect(kpiValue(p, "Language")).toBe("English");
    expect(sectionTypes(p)).toEqual(expect.arrayContaining(["kpis", "words", "donut", "histogram", "keyvalue", "table"]));
    const words = findSection(p, "words").data.map((d) => d.word);
    expect(words).toContain("dashboard");
    expect(words).not.toContain("the");
  });
  it("guesses German", async () => {
    const p = await run(DE, "text.txt");
    expect(kpiValue(p, "Language")).toBe("German");
  });
  it("handles whitespace-only and one-line files", async () => {
    const ws = await run("   \n\n  \n", "blank.txt");
    expect(findSection(ws, "t-empty")).toBeTruthy();
    const one = await run("hello", "one.txt");
    expect(kpiValue(one, "Words")).toBe(1);
    expect(kpiValue(one, "Lines")).toBe(1);
  });
  it("copes with CRLF, BOM and UTF-16", async () => {
    const crlf = await run("a b c\r\nd e f\r\n", "w.txt");
    expect(kpiValue(crlf, "Lines")).toBe(2);
    const bom = await run("﻿hello world\n", "bom.txt");
    expect(kpiValue(bom, "Words")).toBe(2);
    const u16 = new Uint8Array([0xff, 0xfe, ...[..."hi you\n"].flatMap((c) => [c.charCodeAt(0), 0])]);
    const p16 = await run(u16, "u16.txt");
    expect(kpiValue(p16, "Words")).toBe(2);
  });
  it("samples big text but keeps exact counts", async () => {
    const line = "alpha beta gamma delta epsilon\n";
    const big = line.repeat(400000); // ~12 MB
    const p = await run(big, "big.txt");
    expect(kpiValue(p, "Lines")).toBe(400000);
    expect(kpiValue(p, "Words")).toBe(2000000);
    expect(p.notes.join(" ")).toMatch(/exact/);
  }, 30000);
  it("handles one gigantic line", async () => {
    const p = await run("word ".repeat(1_000_000), "long.txt");
    expect(kpiValue(p, "Lines")).toBe(1);
    expect(kpiValue(p, "Words")).toBe(1_000_000);
  });
});

describe("source code", () => {
  it("measures comment ratio", async () => {
    const src = ["// header", "/* block", "still comment */", "const a = 1;", "", "function f(x) { return x * 2; }", "// tail"].join("\n");
    const p = await run(src, "app.js");
    expect(kpiValue(p, "Code lines")).toBe(2);
    expect(kpiValue(p, "Comment lines")).toBe(4);
    expect(kpiValue(p, "Blank lines")).toBe(1);
    expect(p.headline).toMatch(/JavaScript/);
  });
  it("detects python docstrings and shebangs", async () => {
    const py = '#!/usr/bin/env python3\n"""doc\nmore"""\nprint("x")\n';
    const p = await run(py, "script");
    expect(p.headline).toMatch(/Python/);
    expect(kpiValue(p, "Comment lines")).toBe(3);
  });
});

describe("structured formats", () => {
  it("JSON object: tree, keys, types", async () => {
    const doc = { users: [{ id: 1, name: "a", tags: ["x"] }, { id: 2, name: "b", tags: [] }, { id: 3, name: null }], meta: { v: 1, ok: true } };
    const p = await run(JSON.stringify(doc, null, 2), "data.json");
    expect(kpiValue(p, "Distinct keys")).toBe(7);
    expect(kpiValue(p, "Max depth")).toBe(4);
    const tree = findSection(p, "j-tree").root;
    expect(tree.children.map((c) => c.name).join("|")).toMatch(/users: array, 3 items/);
    expect(findSection(p, "j-types").data.find((d) => d.label === "object").value).toBe(5);
  });
  it("invalid JSON yields an honest callout, not a throw", async () => {
    const p = await run('{"a": 1,, }', "broken.json");
    expect(findSection(p, "j-bad").tone).toBe("warning");
  });
  it("deeply nested JSON does not blow the stack", async () => {
    const deep = "[".repeat(3000) + "]".repeat(3000);
    const p = await run(deep, "deep.json");
    expect(kpiValue(p, "Max depth")).toBe(2999);
  });
  it("XML tree and tag counts", async () => {
    const xml = '<?xml version="1.0"?><root><item id="1"><n>a</n></item><item id="2"><n>b</n></item><!-- c --></root>';
    const p = await run(xml, "d.xml");
    expect(kpiValue(p, "Elements")).toBe(5);
    expect(kpiValue(p, "Distinct tags")).toBe(3);
    expect(kpiValue(p, "Comments")).toBe(1);
    expect(findSection(p, "x-tree").root.children[0].children.map((c) => c.name)[0]).toMatch(/item/);
  });
  it("HTML: title, links, images, visible words", async () => {
    const html = '<!doctype html><html lang="en"><head><title>Hi there</title><style>p{}</style><script>var x="<b>no</b>"</script></head><body><h1>Big title</h1><p>Hello <a href="https://example.com/x">link</a> world<br><img src="a.png"><img src="b.png" alt="b"></p><h2>Sub</h2></body></html>';
    const p = await run(html, "page.html");
    expect(kpiValue(p, "Links")).toBe(1);
    expect(kpiValue(p, "Images")).toBe(2);
    expect(kpiValue(p, "Headings")).toBe(2);
    expect(kpiValue(p, "Scripts")).toBe(1);
    expect(p.headline).toMatch(/Hi there/);
    expect(findSection(p, "h-links").data[0].label).toBe("example.com");
  });
  it("Markdown outline and prose-only words", async () => {
    const md = "---\ntitle: x\n---\n# Title\n\nSome text with a [link](http://a.b) here.\n\n## Part\n\n```js\nconst code = 1;\n```\n\n- one\n- two\n";
    const p = await run(md, "README.md");
    expect(kpiValue(p, "Headings")).toBe(2);
    expect(kpiValue(p, "Code blocks")).toBe(1);
    expect(kpiValue(p, "Links")).toBe(1);
    expect(findSection(p, "m-outline").root.children[0].name).toBe("Title");
  });
  it("Markdown prose without structure opens on its top words and shows no zero tiles", async () => {
    const md = `# Title\n\n${"Some words about data and dashboards. Data drives every dashboard. ".repeat(40)}\n`;
    const p = await run(md, "notes.md");
    expect(p.heroSection).toBe("p-topwords");
    expect(p.tabs[0].title).toBe("Overview");
    expect(p.tabs.map((t) => t.id)).toEqual(["story", "source"]);
    const hero = p.tabs[0].sections.find((s) => s.id === "p-topwords");
    expect(hero.type).toBe("bar");
    expect(hero.data[0]).toEqual({ label: "data", value: 80 });
    expect(hero.focus).toEqual({ index: 0, label: "most used" });
    const tiles = p.tabs[0].sections.find((s) => s.id === "m-kpis");
    expect(tiles.items).toEqual([expect.objectContaining({ label: "Headings", value: 1 })]);
    const texts = p.insights.map((i) => i.text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts.filter((t) => /heading/i.test(t))).toHaveLength(1);
  });
  it("Markdown with no structure at all has no structure tile row", async () => {
    const p = await run("Plain words about a quiet river and a quiet morning by the river. ".repeat(30), "plain.md");
    expect(findSection(p, "m-kpis")).toBeNull();
    expect(p.insights[0].text).toBe("No headings, links or code blocks: plain running text.");
    expect(p.heroSection).toBe("p-topwords");
  });
  it("structured Markdown keeps its structure first and drops only the zero tiles", async () => {
    const md = ["# One", "intro words here", "## A", "- x", "- y", "## B", "text text text", "# Two", "more words"].join("\n");
    const p = await run(md, "doc.md");
    expect(p.tabs[0].title).toBe("Structure");
    const labels = findSection(p, "m-kpis").items.map((i) => i.label);
    expect(labels).toEqual(["Headings", "List items"]);
  });
  it("YAML / INI / TOML key trees", async () => {
    const y = await run("name: x\nserver:\n  host: a\n  ports:\n    - 1\n    - 2\n# c\n", "c.yaml");
    expect(kpiValue(y, "Keys")).toBe(4);
    const ini = await run("[a]\nx=1\ny=2\n[b]\nz=3\n", "c.ini");
    expect(kpiValue(ini, "Keys")).toBe(3);
    expect(kpiValue(ini, "Sections")).toBe(2);
    const toml = await run('[tool.x]\na = 1\n[tool.y]\nb = "2"\n', "c.toml");
    expect(kpiValue(toml, "Keys")).toBe(2);
  });
});

describe("logs", () => {
  it("parses timestamps, levels and repeats", async () => {
    const lines = [];
    for (let i = 0; i < 40; i++) {
      const t = new Date(Date.UTC(2025, 0, 1, 10, i)).toISOString().replace("T", " ").slice(0, 19);
      lines.push(`${t} ${i % 10 === 0 ? "ERROR" : i % 3 === 0 ? "WARN" : "INFO"} request ${i} failed to load user ${i * 7}`);
      if (i === 5) lines.push("    at stack.frame (file.js:1)");
    }
    const p = await run(lines.join("\n"), "app.log");
    expect(kpiValue(p, "Errors")).toBe(4);
    expect(kpiValue(p, "Timestamped events")).toBe(40);
    expect(kpiValue(p, "Continuation lines")).toBe(1);
    const line = findSection(p, "l-time");
    expect(line.xType).toBe("time");
    expect(findSection(p, "l-patterns").rows[0].count).toBe(24);
    expect(p.headline).toMatch(/4 errors/);
  });
  it("apache access log status classes", async () => {
    const l = '127.0.0.1 - - [10/Oct/2023:13:55:36 +0000] "GET /a HTTP/1.1" 200 12\n127.0.0.1 - - [10/Oct/2023:13:56:36 +0000] "GET /b HTTP/1.1" 404 12\n127.0.0.1 - - [10/Oct/2023:13:57:36 +0000] "GET /c HTTP/1.1" 200 12\n';
    const p = await run(l, "access.log");
    const http = findSection(p, "l-http").data;
    expect(http.find((d) => d.label === "2xx").value).toBe(2);
    expect(http.find((d) => d.label === "4xx").value).toBe(1);
  });
});
