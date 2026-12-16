import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { file, contractProblems, findSection, kpiValue } from "./testkit.js";
import { analyzeJson, scanMdLinks } from "./structure.js";
import { redactSecrets } from "./redact.js";
import { article, withArticle, sizeChange, fileExt } from "./util.js";

async function run(content, name, info = {}) {
  const f = file(content, name);
  const p = await analyzeDocument(f, {}, info);
  expect(contractProblems(p, f)).toEqual([]);
  return p;
}

async function timed(content, name) {
  const t0 = Date.now();
  const p = await run(content, name);
  return { p, ms: Date.now() - t0 };
}

describe("JSON structure walker counts every value", () => {
  it("counts a 10,000-key object completely", () => {
    const obj = {};
    for (let i = 0; i < 10000; i++) obj[`k${i}`] = i;
    const r = analyzeJson(JSON.stringify(obj));
    expect(r.st.nodes).toBe(10001);
    expect(r.st.keys.size).toBe(10000);
    expect(r.st.maxDepth).toBe(1);
    expect(r.notes.join(" ")).toContain("cover the whole document");
  });
  it("counts values below the drawn-tree cap", () => {
    const items = {};
    for (let i = 0; i < 4000; i++) items[`user_${i}`] = { name: "n", age: i };
    const r = analyzeJson(JSON.stringify({ id: "x", items }));
    expect(r.st.nodes).toBe(12003);
    expect(r.st.maxDepth).toBe(3);
  });
  it("measures a 10,000-level nested array", () => {
    const r = analyzeJson("[".repeat(10000) + "]".repeat(10000));
    expect(r.st.nodes).toBe(10000);
    expect(r.st.maxDepth).toBe(9999);
  });
  it("says so when a visit budget cuts the walk", () => {
    const r = analyzeJson(JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ i }))), { maxVisit: 100 });
    expect(r.st.truncated).toBe(true);
    expect(r.notes.join(" ")).toContain("walk stopped");
  });
});

describe("hostile markup and markdown stay fast", () => {
  it("unclosed tags in HTML", async () => {
    const { p, ms } = await timed("<a ".repeat(400000), "unclosed.html");
    expect(ms).toBeLessThan(4000);
    expect(p.headline).toMatch(/HTML page/);
  });
  it("unclosed quote and bracket mixes in XML", async () => {
    const { ms } = await timed('<a "'.repeat(250000) + "<b '".repeat(250000), "mixed.xml");
    expect(ms).toBeLessThan(4000);
  });
  it("tags that never close in an HTML table", async () => {
    const { ms } = await timed("<td><a href='x'".repeat(60000), "tds.html");
    expect(ms).toBeLessThan(4000);
  });
  it("a megabyte of opening brackets in Markdown", async () => {
    const { p, ms } = await timed("[".repeat(1000000), "brackets.md");
    expect(ms).toBeLessThan(4000);
    expect(p.headline).toMatch(/Markdown/);
  });
  it("many unfinished links in Markdown", async () => {
    const { ms } = await timed("[a](".repeat(200000) + "\n" + "![".repeat(100000), "links.md");
    expect(ms).toBeLessThan(4000);
  });
  it("YAML with a very long line", async () => {
    const { ms } = await timed(`key: ${"x ".repeat(400000)}\nother: 1\n`, "long.yaml");
    expect(ms).toBeLessThan(4000);
  });
  it("a long run of dots does not slow the sentence counter", async () => {
    const { ms } = await timed(`${".".repeat(1500000)}x\n`, "dots.txt");
    expect(ms).toBeLessThan(4000);
  });
});

describe("markdown links", () => {
  it("scans links and images in one pass", () => {
    const r = scanMdLinks("see [docs](http://a) and ![logo](b.png) and [](x) and [broken] (y)");
    expect(r.links).toBe(1);
    expect(r.images).toBe(1);
    expect(r.text).toContain("see docs and logo and [](x)");
  });
});

describe("HTML visible text", () => {
  it("excludes the title from the visible words", async () => {
    const p = await run("<html><head><title>Test Page</title></head><body><p>Hello</p><p>Some <b>bold</b> text and a <a href='x'>link</a>.</p></body></html>", "page.html");
    expect(p.headline).toContain("7 visible words");
    expect(p.headline).toContain("Test Page");
  });
});

describe("minified one-line files", () => {
  it("counts the single line and its length", async () => {
    const big = JSON.stringify({ items: Array.from({ length: 60000 }, (_, i) => ({ id: i, name: `item${i}`, tags: ["a", "b"] })) });
    expect(big.length).toBeGreaterThan(2 * 1024 * 1024);
    const p = await run(big, "min.json");
    const src = findSection(p, "s-kpis");
    expect(kpiValue({ tabs: [{ sections: [src] }] }, "Lines")).toBe(1);
    const facts = findSection(p, "s-facts").pairs;
    expect(facts.find((x) => x.k === "Longest line").v).toContain(big.length.toLocaleString("en-US"));
    expect(p.tabs.find((t) => t.id === "source").sections.some((s) => s.id === "s-words")).toBe(false);
  });
  it("reports exact percentiles for lines beyond the histogram", async () => {
    const p = await run("word ".repeat(30000) + "\n", "one.txt");
    const facts = findSection(p, "facts").pairs;
    expect(facts.find((x) => x.k.startsWith("Median")).v).toBe("150,000 chars");
  });
});

describe("words are never cut at chunk boundaries", () => {
  it("counts a one-line file of long words exactly", async () => {
    const p = await run("internationalization ".repeat(130000), "long.txt");
    expect(kpiValue(p, "Words")).toBe(130000);
    const top = findSection(p, "words").data.map((d) => d.word);
    expect(top).toEqual(["internationalization"]);
  });
  it("counts a single huge token as one word and keeps it out of the table", async () => {
    const p = await run("a".repeat(3000000), "aaa.txt");
    expect(kpiValue(p, "Words")).toBe(1);
    expect(findSection(p, "words")).toBeFalsy();
    expect(JSON.stringify(p).length).toBeLessThan(200000);
  });
});

describe("encoding", () => {
  it("reads Latin-1 text as Windows-1252", async () => {
    const bytes = Uint8Array.from(Array.from("Größe, Straße, Übung, ähnlich, Äpfel, Öl. ".repeat(20)).map((c) => c.charCodeAt(0)));
    const p = await run(bytes, "latin1.txt");
    expect(findSection(p, "facts").pairs.find((x) => x.k === "Encoding").v).toMatch(/Windows-1252/);
    const words = findSection(p, "words").data.map((d) => d.word);
    expect(words).toContain("größe");
    expect(p.notes.join(" ")).toContain("Windows-1252");
  });
  it("keeps valid UTF-8 as UTF-8", async () => {
    const p = await run("Größe Straße ähnlich ".repeat(50), "u8.txt");
    expect(findSection(p, "facts").pairs.find((x) => x.k === "Encoding").v).toBe("UTF-8");
  });
});

describe("access logs", () => {
  const lines = [];
  for (let i = 0; i < 60; i++) {
    const status = i % 6 === 0 ? 500 : i % 5 === 0 ? 404 : 200;
    lines.push(`10.0.0.5 - - [01/Dec/2026:00:00:${String(i).padStart(2, "0")} +0000] "GET /api/users/${i} HTTP/1.1" ${status} 1234 "-" "Mozilla/5.0"`);
  }
  it("counts 5xx as errors and 4xx as warnings and keeps the status in the problem table", async () => {
    const p = await run(lines.join("\n"), "access.log");
    expect(p.headline).toMatch(/10 errors and 10 warnings/);
    expect(kpiValue(p, "Errors")).toBe(10);
    const rows = findSection(p, "l-errors").rows;
    expect(rows.some((r) => r.message.startsWith("500 GET /api/users/#"))).toBe(true);
    expect(rows.some((r) => r.message.startsWith("404 GET "))).toBe(true);
    expect(p.insights.some((i) => /HTTP status decided/.test(i.text))).toBe(true);
  });
  it("does not print prose metrics for a log", async () => {
    const p = await run(lines.join("\n"), "access.log");
    expect(kpiValue(p, "Reading time")).toBeUndefined();
    expect(kpiValue(p, "Tokens")).toBeGreaterThan(0);
  });
});

// Fake credentials are assembled at run time so that no line of this file matches a secret scanner.
const FAKE = {
  stripe: ["sk", "live", "51H8abcdefghijklmnop"].join("_"),
  github: ["gh" + "p", "abcdefghijklmnopqrstuvwxyz0123456789"].join("_"),
  awsSecret: ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/"),
  jwtHead: ["eyJ", "hbGciOiJIUzI1NiJ9"].join(""),
  dbUrl: ["postgres:", "", "admin:SuperSecret123@db.example.com:5432/app"].join("/"),
};
FAKE.jwt = [FAKE.jwtHead, ["eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0"].join(""), "abcdefghijk"].join(".");

describe("secrets are masked", () => {
  const env = [
    `DATABASE_URL=${FAKE.dbUrl}`,
    `STRIPE_SECRET_KEY=${FAKE.stripe}`,
    `GITHUB_TOKEN=${FAKE.github}`,
    "PASSWORD=hunter2hunter2",
    `AWS_SECRET_ACCESS_KEY=${FAKE.awsSecret}`,
    `JWT_SECRET=${FAKE.jwt}`,
    "APP_NAME=demo", "LONG=" + "x".repeat(300),
  ].join("\n");
  it("never lets a secret reach the profile", async () => {
    const p = await run(env, "prod.env");
    const json = JSON.stringify(p);
    for (const secret of ["SuperSecret123", FAKE.stripe, FAKE.github.slice(0, 30), "hunter2hunter2", FAKE.awsSecret.slice(0, 13), `${FAKE.jwtHead}.`]) {
      expect(json).not.toContain(secret);
    }
    expect(p.insights[0].text).toMatch(/secret-looking value/);
  });
  it("redactSecrets keeps token prefixes and harmless text", () => {
    expect(redactSecrets(`key ${FAKE.stripe}kl here`).text).toContain(`${["sk", "live"].join("_")}_`);
    expect(redactSecrets("plain sentence without anything").count).toBe(0);
    expect(redactSecrets("name=value other=thing").count).toBe(0);
  });
});

describe("Chinese and Japanese text", () => {
  it("counts characters, not clause-sized words", async () => {
    const zh = "今天天气很好，我们一起去公园散步吧。这是一个用于测试的中文文本文件。数据分析是商业智能的核心。".repeat(30);
    const p = await run(zh, "chinese.txt");
    expect(kpiValue(p, "CJK characters")).toBe(1290);
    expect(kpiValue(p, "Words")).toBe(0);
    expect(kpiValue(p, "Sentences")).toBe(90);
    expect(kpiValue(p, "Language")).toBe("Chinese");
    expect(p.headline).toContain("CJK characters");
  });
  it("names Japanese by its kana", async () => {
    const p = await run("これは日本語のテキストです。データ分析はとても重要です。".repeat(20), "japanese.txt");
    expect(kpiValue(p, "Language")).toBe("Japanese");
  });
});

describe("code without an extension", () => {
  const py = ["#!/usr/bin/env -S uv run --script", "# /// script", "# dependencies = []", "# ///", "import os", "import sys", "", "def main():", "    print(os.getcwd())", "", "class A:", "    pass", "", "if __name__ == '__main__':", "    main()"].join("\n");
  it("detects the uv shebang", async () => {
    const p = await run(py, "script_noext");
    expect(p.headline).toMatch(/^Python source/);
  });
  it("detects Python in a .txt file by its content", async () => {
    const p = await run(py.split("\n").slice(4).join("\n"), "notes.txt");
    expect(p.headline).toMatch(/^Python source/);
  });
  it("leaves prose alone", async () => {
    const p = await run("This is an ordinary paragraph about import duties and the class of 1999.\n".repeat(10), "essay.txt");
    expect(p.headline).toMatch(/English text/);
  });
});

describe("headline grammar", () => {
  it("uses the right article", async () => {
    const p = await run("The quick brown fox jumps over the lazy dog and the cat. ".repeat(10), "english.txt");
    expect(p.headline).toMatch(/^An English text of 120 words/);
    expect(article("OpenDocument text")).toBe("an");
    expect(article("EPUB e-book")).toBe("an");
    expect(article("ZIP archive")).toBe("a");
    expect(article("HTML page")).toBe("an");
    expect(article("one-word text")).toBe("a");
    expect(withArticle("PowerPoint presentation")).toBe("A PowerPoint presentation");
  });
  it("writes a sentence for a one-word file", async () => {
    const p = await run("hi", "hi.txt");
    expect(p.headline).toBe("A one-word text, about 1 s of reading, on 1 line.");
    expect(p.subtitle).toBe("Plain text · 1 word");
  });
  it("singularises JSON counts", async () => {
    expect((await run("42", "scalar.json")).headline).toBe("A JSON document that holds a single number.");
    expect((await run("{}", "empty.json")).headline).toBe("An empty JSON object.");
    expect((await run('{"a":true,"b":null}', "obj.json")).insights[0].text).toBe("0 strings, 0 numbers, 1 boolean, 1 null.");
    expect((await run('{"a":{"b":1}}', "deep.json")).headline).toMatch(/2 levels of nesting/);
  });
  it("uses the whitespace callout as the headline", async () => {
    const p = await run("   \n\t\n  \n".repeat(20), "ws.txt");
    expect(p.headline).toMatch(/^Whitespace only: 180 bytes and not a single word/);
  });
  it("sizeChange says larger below a ratio of 1", () => {
    expect(sizeChange(1000, 250)).toBe("4.00× smaller");
    expect(sizeChange(436, 583)).toBe("34% larger");
    expect(sizeChange(0, 5)).toBe("");
  });
  it("treats dotfiles as having no extension", () => {
    expect(fileExt("proj/.hidden")).toBe("");
    expect(fileExt("proj/a.TXT")).toBe("txt");
  });
});

describe("numbers in text", () => {
  it("counts 70,239 and 3.14 as single tokens", async () => {
    const p = await run("The total was 70,239 units at 3.14 each, 1,249.00 in all.\n".repeat(5), "n.txt");
    expect(kpiValue(p, "Words")).toBe(5 * 11);
  });
});

describe("small wording and note fixes", () => {
  it("uses singular grammar in the credential note", async () => {
    const p = await run(`token = ${FAKE.github}\nhello world\n`, "one.txt");
    expect(p.notes.join(" ")).toContain("1 value that looks like credentials");
    expect(p.notes.join(" ")).toContain("was masked");
  });
  it("does not call UTF-16 text binary", async () => {
    const text = "Hello world, this is a plain sentence in UTF-16.\n".repeat(20);
    const bytes = new Uint8Array(2 + text.length * 2);
    bytes.set([0xff, 0xfe]);
    for (let i = 0; i < text.length; i++) bytes[2 + i * 2] = text.charCodeAt(i);
    const p = await run(bytes, "wide.txt");
    expect(p.notes.join(" ")).not.toContain("binary");
    expect(kpiValue(p, "Words")).toBeGreaterThan(100);
  });
  it("skips the longest-line comparison for a one-line file", async () => {
    const p = await run("word ".repeat(2000), "one-line.txt");
    expect(p.insights.map((i) => i.text).join(" ")).not.toContain("x the median line");
  });
});
