import { describe, it, expect } from "vitest";
import { renderReport } from "./render.js";
import { headlineHtml } from "./hero.js";
import { hero, dedupeInsights, insightStrip } from "./hero.js";
import { groupTabs, shortTitle, hasGroups, tabsNav } from "./tabs.js";
import { safeName } from "./names.js";
import { kpiColumns } from "./sections.js";
import { keyvalueBlock, imageBlock, wordsBlock, calloutBlock } from "./blocks.js";
import { salesProfile, emptyPdfProfile } from "./fixtures.js";
import { clientScript } from "./client/bundle.js";
import { readFileSync } from "node:fs";

const css = readFileSync(`${globalThis.process.cwd()}/src/report/report.css`, "utf8");

const parse = (html) => new DOMParser().parseFromString(html, "text/html");

describe("hero", () => {
  it("highlights a number together with its unit and skips a lone 1", () => {
    expect(headlineHtml("A 64.0 KiB file", "")).toContain('<span class="hl">64.0 KiB</span>');
    expect(headlineHtml("This PDF has 1 page and 0 words", "")).toContain('<span class="hl">0</span>');
    expect(headlineHtml("Only 1 file", "")).toContain('<span class="hl">1</span>');
    expect(headlineHtml("A 1,600 × 900 photo", "")).toContain('<span class="hl">1,600</span>');
  });
  it("draws the highlight as colour only, without a background box", () => {
    const rule = css.match(/\.hl\{[^}]*\}/)[0];
    expect(rule).not.toMatch(/background|gradient/);
  });
  it("puts the file facts in a meta list and marks the time as UTC", () => {
    const p = { ...salesProfile(10).file, lastModified: Date.UTC(2026, 0, 15, 9, 5) };
    const html = hero({ file: p, title: "x", headline: "A 5 row file", subtitle: "CSV", kind: "tabular", highlight: "" });
    expect(html).toContain("2026-01-15 09:05 UTC");
    expect(html).toContain('class="meta"');
    expect(html).not.toContain('class="tt"');
  });
  it("collapses more than four findings behind a toggle and keeps them all in the markup", () => {
    const insights = Array.from({ length: 6 }, (_, i) => ({ text: `finding ${i}`, tone: "info" }));
    const doc = parse(insightStrip({ insights }));
    expect(doc.querySelectorAll(".in")).toHaveLength(6);
    expect(doc.querySelector(".ins-more").hidden).toBe(true);
    expect(parse(insightStrip({ insights: insights.slice(0, 3) })).querySelector(".ins-more")).toBeNull();
  });
  it("drops insights that repeat the headline or a callout", () => {
    const raw = { headline: "Nothing here.", tabs: [{ sections: [{ type: "callout", headline: "Looks random", body: "Very high entropy." }] }] };
    const list = [{ text: "Nothing here" }, { text: "looks random!" }, { text: "Something else" }, { text: "Something else" }];
    expect(dedupeInsights(list, raw).map((i) => i.text)).toEqual(["Something else"]);
  });
});

describe("preview chrome", () => {
  it("export keeps the shell bar, preview omits it, and a frame hides it before first paint", () => {
    const p = salesProfile(20);
    const exp = parse(renderReport(p, { mode: "export" }));
    expect(exp.querySelector(".top #bi-theme")).not.toBeNull();
    expect(parse(renderReport(p, { mode: "preview" })).querySelector(".top")).toBeNull();
    const head = renderReport(p).split("</head>")[0];
    expect(head).toContain("dataset.framed");
    expect(css).toMatch(/html\[data-framed\] \.top\{display:none\}/);
  });
  it("[hidden] always wins over component display rules (print button, CSV export)", () => {
    expect(css).toMatch(/\[hidden\]\{display:none!important\}/);
  });
});

describe("content security policy", () => {
  it("blocks every connection and form, and allows only inline code with data media", () => {
    const meta = parse(renderReport(salesProfile(10))).querySelector('meta[http-equiv="Content-Security-Policy"]');
    const csp = meta.getAttribute("content");
    for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "img-src data: blob:", "font-src data:"]) expect(csp).toContain(d);
    expect(csp).not.toMatch(/https?:/);
  });
});

describe("tab bar", () => {
  const files = (n, per) => Array.from({ length: n }, (_, f) => Array.from({ length: per }, (_, t) => ({ id: `f${f}-${t}`, title: `file${f}.csv · Tab${t}`, group: `file${f}.csv`, sections: [] })));
  const many = [{ id: "overview", title: "Overview", sections: [] }, ...files(4, 4).flat()];

  it("keeps a short report as one flat row of numbered tabs", () => {
    const tabs = [{ id: "a", title: "A", sections: [] }, { id: "b", title: "B", sections: [] }];
    const { nav } = tabsNav(tabs, ["a", "b"]);
    expect(hasGroups(tabs)).toBe(false);
    expect(nav).not.toContain("grouped");
    expect(parse(nav).querySelectorAll('[role="tab"]')).toHaveLength(2);
  });
  it("groups a multi-file report: file switcher plus only the active file's tabs", () => {
    expect(hasGroups(many)).toBe(true);
    const slugs = many.map((t) => t.id);
    const doc = parse(tabsNav(many, slugs).nav);
    expect(doc.querySelectorAll('[role="tab"]')).toHaveLength(17);
    expect(doc.querySelectorAll('[role="tab"]:not([hidden])')).toHaveLength(1);
    expect(doc.querySelectorAll(".gp")).toHaveLength(5);
    expect(doc.querySelector(".tl").classList.contains("solo")).toBe(true);
    expect([...doc.querySelectorAll('[role="tab"][data-g="1"]')].map((b) => b.textContent)).toEqual(["01Tab0", "02Tab1", "03Tab2", "04Tab3"]);
  });
  it("uses a select once there are more than six files", () => {
    const tabs = [{ id: "o", title: "Overview", sections: [] }, ...files(10, 2).flat()];
    const doc = parse(tabsNav(tabs, tabs.map((t) => t.id)).nav);
    expect(doc.querySelectorAll(".gp-sel option")).toHaveLength(11);
    expect(doc.querySelectorAll(".gp")).toHaveLength(0);
  });
  it("strips the repeated file name from a grouped title, also for shortened names", () => {
    expect(shortTitle({ group: "a.csv", title: "a.csv · Quality" })).toBe("Quality");
    const long = "quarterly_sales_export_final_v2_approved.csv";
    expect(shortTitle({ group: long, title: `${long.slice(0, 27)}… · Data` })).toBe("Data");
    expect(shortTitle({ group: "", title: "Overview" })).toBe("Overview");
    expect(groupTabs(many).groups).toHaveLength(5);
  });
  it("the full report renders every panel but marks only the first group's tab visible", () => {
    const p = { ...salesProfile(10), tabs: many };
    const doc = parse(renderReport(p));
    expect(doc.querySelectorAll('[role="tabpanel"]')).toHaveLength(17);
    expect(doc.querySelectorAll('[role="tab"]:not([hidden])')).toHaveLength(1);
  });
});

describe("names", () => {
  it("makes bidi controls and zero-width characters visible", () => {
    expect(safeName("‮txt.exe.csv")).toBe("<U+202E>txt.exe.csv");
    expect(safeName("a​b⁦c")).toBe("a<U+200B>b<U+2066>c");
    expect(safeName("plain.csv")).toBe("plain.csv");
  });
  it("is applied to the file name chip, the title and archive trees", () => {
    const html = renderReport({ ...salesProfile(5), file: { name: "‮txt.exe.csv", size: 5, mime: "text/csv", ext: "csv" }, title: "‮txt.exe.csv" });
    expect(html).not.toContain("‮");
    expect(html).toContain("&lt;U+202E&gt;txt.exe.csv");
    const tree = { id: "t", type: "tree", title: "T", root: { name: "r", children: [{ name: "‮gpj.exe", value: 1 }] } };
    const doc = parse(renderReport({ ...salesProfile(5), tabs: [{ id: "x", title: "X", sections: [tree] }] }));
    expect(doc.querySelector(".tr").textContent).toContain("<U+202E>gpj.exe");
  });
});

describe("grid and cards", () => {
  it("balances KPI strips without holes", () => {
    const n = (k) => kpiColumns({ items: Array.from({ length: k }, () => ({ label: "a", value: 1 })) });
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20].map(n)).toEqual([1, 2, 3, 4, 5, 6, 4, 4, 5, 5, 6, 6, 6]);
    const doc = parse(renderReport(emptyPdfProfile()));
    expect(doc.querySelector(".t-kpis").getAttribute("style")).toMatch(/--kc:\d/);
  });
  it("folds a six-tile strip to 3+3 on a medium screen and keeps it one row on a wide one", () => {
    const six = { type: "kpis", title: "x", items: Array.from({ length: 6 }, (_, i) => ({ label: `k${i}`, value: i })) };
    const style = parse(renderReport({ ...emptyPdfProfile(), tabs: [{ id: "t", title: "T", sections: [six] }] })).querySelector(".t-kpis").getAttribute("style");
    expect(style).toMatch(/--kc:6;--km:3/);
    expect(css).toMatch(/@media \(max-width:1180px\)\{\.kg\{--e:var\(--km/);
  });
  it("cards follow their content height and the grid packs densely", () => {
    expect(css).toMatch(/\.grid\{[^}]*grid-auto-flow:dense[^}]*align-items:stretch/);
  });
  it("an image is never squeezed into half a row and only gets a checkerboard for real alpha", () => {
    const doc = parse(renderReport({ ...salesProfile(5), tabs: [{ id: "x", title: "X", sections: [{ id: "i", type: "image", title: "I", span: 6, dataUrl: "data:image/png;base64,AAAA", alt: "a" }] }] }));
    expect(doc.querySelector(".sec").className).toMatch(/sp-(8|12)\b/);
    expect(imageBlock({ dataUrl: "data:image/png;base64,AAAA" }).html).not.toContain("alpha");
    expect(imageBlock({ dataUrl: "data:image/png;base64,AAAA", hasAlpha: true }).html).toContain("im-f alpha");
  });
  it("the word cloud is a capped, small-step flow so it stays about as tall as its neighbours", () => {
    const data = Array.from({ length: 80 }, (_, i) => ({ word: `w${i}`, count: 100 - i }));
    const html = wordsBlock({ data }).html;
    expect(html.match(/class="wd /g)).toHaveLength(40);
    const sizes = [...html.matchAll(/font-size:([\d.]+)rem/g)].map((m) => Number(m[1]));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1.7);
  });
});

describe("key/value and callouts", () => {
  it("renders prose at word boundaries and long tokens as breakable mono", () => {
    const html = keyvalueBlock({ pairs: [{ k: "Format", v: "treated as raw binary data, nothing else" }, { k: "SHA", v: "a".repeat(64) }] }).html;
    const doc = parse(html);
    const dds = doc.querySelectorAll("dd");
    expect(dds[0].className).toBe("");
    expect(dds[1].className).toBe("tok");
  });
  it("sets hex rows as one monospace block", () => {
    const pairs = [{ k: "Signature", v: "ELF" }, { k: "00000000", v: "7f 45 4c 46 02 01 01 00 00 00 00 00 00 00 00 00   .ELF............" }, { k: "00000010", v: "03 00 3e 00 01 00 00 00 00 10 00 00 00 00 00 00   ..>............." }];
    const doc = parse(keyvalueBlock({ pairs }).html);
    expect(doc.querySelectorAll(".kvr")).toHaveLength(1);
    expect(doc.querySelectorAll(".hx pre")).toHaveLength(1);
    expect(doc.querySelector(".hx pre").textContent.split("\n")).toHaveLength(2);
  });
  it("shows a small glyph instead of a decorative burst", () => {
    const html = calloutBlock({ tone: "fun", headline: "Looks random", body: "x" }).html;
    expect(html).toContain("co-ic");
    expect(html).not.toContain("co-art");
  });
});

describe("picture block", () => {
  const png = "data:image/png;base64,AAAA";
  it("prints the dominant colours beside the picture, normalised, with the hex as text", () => {
    const html = imageBlock({ dataUrl: png, caption: "cap", palette: [{ hex: "#ff0000", share: 3 }, { hex: "#00ff00", share: 1 }, { hex: "not a colour", share: 9 }] }).html;
    const doc = parse(html);
    expect([...doc.querySelectorAll(".pl-h")].map((n) => n.textContent)).toEqual(["#FF0000", "#00FF00"]);
    expect([...doc.querySelectorAll(".pl-s")].map((n) => n.textContent)).toEqual(["75%", "25%"]);
    expect(doc.querySelector("figure > figcaption").textContent).toBe("cap");
  });
  it("has no palette block without a usable palette and lets the caption sit beside the picture", () => {
    expect(imageBlock({ dataUrl: png, palette: [] }).html).not.toContain("im-pal");
    expect(imageBlock({ dataUrl: png }).html).not.toContain("im-pal");
    expect(css).toMatch(/@container \(min-width:720px\)\{[^@]*grid-template-areas:"pic pal" "pic cap"/);
  });
});

describe("client runtime source", () => {
  const js = clientScript();
  it("never decodes a hash without a guard", () => {
    expect(js).not.toMatch(/decodeURIComponent\(location\.hash/);
    expect(js).toContain("safeDecode");
  });
});
