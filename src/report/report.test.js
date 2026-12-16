import { describe, it, expect } from "vitest";
import { renderReport, normalizeProfile, safeJson, headlineHtml, slug } from "./render.js";
import { FIXTURES, salesProfile, allSectionsProfile, pearson } from "./fixtures.js";
import { SECTION_TYPES, validateProfile } from "../core/profile.js";
import { CLIENT_SOURCES, clientScript } from "./client/bundle.js";

const EVIL = `</script><img src=x onerror=alert(1)><svg onload=alert(2)>"'&`;
const parse = (html) => new DOMParser().parseFromString(html, "text/html");

describe("renderReport fixtures", () => {
  it("fixtures are valid profiles", () => {
    for (const make of Object.values(FIXTURES)) expect(validateProfile(make())).toEqual([]);
    expect(pearson([1, 2, 3], [2, 4, 6])).toBeCloseTo(1, 10);
  });

  for (const [name, make] of Object.entries(FIXTURES)) {
    for (const theme of ["dark", "light", "auto"]) {
      it(`${name} (${theme}) is one standalone document without external URLs`, () => {
        const html = renderReport(make(), { theme });
        expect(html.startsWith("<!doctype html>")).toBe(true);
        expect(html).toContain(`data-theme="${theme}"`);
        expect(html.match(/https?:\/\//g)).toBeNull();
        expect(html).not.toMatch(/<link[^>]+(href|src)=["'](?!data:)/);
        expect(html).not.toMatch(/\s(src|href)=["']\/\//);
        const doc = parse(html);
        expect(doc.querySelectorAll("script")).toHaveLength(3);
        expect(doc.querySelector("h1").textContent.length).toBeGreaterThan(5);
        expect(doc.querySelectorAll('[role="tab"]').length).toBe(make().tabs.length);
      });
    }
  }

  it("is deterministic for the same profile", () => {
    const a = renderReport(salesProfile(300));
    const b = renderReport(salesProfile(300));
    expect(a).toBe(b);
    expect(renderReport(salesProfile(300), { theme: "light" })).not.toBe(a);
  });

  it("renders all 17 section types without a fallback state", () => {
    const html = renderReport(allSectionsProfile());
    const doc = parse(html);
    for (const type of SECTION_TYPES) expect(doc.querySelector(`.sec[data-type="${type}"]`), type).not.toBeNull();
    expect(doc.querySelectorAll(".es")).toHaveLength(0);
  });

  it("embeds the profile as safe JSON and strips image data urls once", () => {
    const html = renderReport(allSectionsProfile());
    const json = parse(html).getElementById("bi-data").textContent;
    const p = JSON.parse(json);
    expect(p.tabs[0].sections.find((s) => s.type === "image").dataUrl).toBe("#embedded");
    expect(parse(html).querySelector(".im img").getAttribute("src")).toMatch(/^data:image\/png/);
    expect(html.indexOf("iVBORw0KGgo")).toBe(html.lastIndexOf("iVBORw0KGgo"));
  });

  it("the preview mode drops only the standalone shell bar", () => {
    const p = salesProfile(50);
    const a = renderReport(p, { mode: "preview" });
    const b = renderReport(p, { mode: "export" });
    expect(a).toContain('data-mode="preview"');
    expect(parse(a).querySelector(".top")).toBeNull();
    expect(parse(a).querySelector("#bi-theme")).toBeNull();
    expect(parse(b).querySelector(".top #bi-theme")).not.toBeNull();
    expect(parse(a).querySelector("h1").textContent).toBe(parse(b).querySelector("h1").textContent);
  });
});

describe("robustness", () => {
  it("never throws on junk", () => {
    const junk = [undefined, null, 5, "x", [], {}, { tabs: null }, { tabs: [null, 1, { id: 1 }] }, { tabs: [{ id: "a", title: "A", sections: [null, 1, {}, { type: "nope", id: "x", title: "X" }, { type: "bar", id: "b", title: "B", data: "str" }, { type: "line", id: "l", title: "L", series: [{ points: "x" }, null] }, { type: "table", id: "t", title: "T", columns: [{ key: "a" }], rows: [null, 1, { a: { b: 1 } }] }, { type: "tree", id: "tr", title: "T", root: 5 }, { type: "kpis", id: "k", title: "K", items: [null, { value: NaN }] }] }] }];
    for (const p of junk) {
      const html = renderReport(p);
      expect(html.startsWith("<!doctype html>")).toBe(true);
    }
  });
  it("shows designed empty states for empty datasets", () => {
    const profile = { version: 1, file: { name: "x", size: 0, mime: "", ext: "" }, kind: "empty", title: "x", headline: "Empty", insights: [], tabs: [{ id: "t", title: "T", sections: ["bar", "histogram", "line", "donut", "heatmap", "scatter", "treemap", "table", "keyvalue", "swatches", "words", "tree", "text", "kpis", "image"].map((type) => ({ id: type, type, title: type })) }] };
    const doc = parse(renderReport(profile));
    expect(doc.querySelectorAll(".es").length).toBeGreaterThanOrEqual(14);
    expect(doc.querySelector(".es .es-m").textContent).toBeTruthy();
  });
  it("unknown section types show their name escaped", () => {
    const html = renderReport({ ...salesProfile(10), tabs: [{ id: "t", title: "T", sections: [{ id: "u", type: "<b>zzz</b>", title: "U" }] }] });
    expect(parse(html).querySelector(".es-m").textContent).toContain("<b>zzz</b>");
    expect(parse(html).querySelector(".es b")).toBeNull();
  });
  it("normalises odd profiles", () => {
    const n = normalizeProfile({ title: 5, tabs: [{ sections: [null, { id: 1 }] }] });
    expect(n.title).toBe("5");
    expect(n.tabs[0].sections).toHaveLength(1);
    expect(n.kind).toBe("binary");
  });
  it("ids and slugs are unique and safe", () => {
    expect(slug("Hello World!")).toBe("hello-world");
    expect(slug("###")).toBe("x");
    const p = { ...salesProfile(10), tabs: [{ id: "a", title: "A", sections: [{ id: "s", type: "text", title: "1", paragraphs: ["x"] }, { id: "s", type: "text", title: "2", paragraphs: ["y"] }] }, { id: "a", title: "A2", sections: [] }] };
    const ids = [...parse(renderReport(p)).querySelectorAll("[id]")].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("XSS safety", () => {
  const evilProfile = () => ({
    version: 1,
    file: { name: EVIL, size: 5, mime: EVIL, ext: EVIL },
    kind: "tabular",
    title: EVIL,
    subtitle: EVIL,
    headline: `${EVIL} 12,345 rows`,
    highlight: EVIL,
    insights: [{ text: EVIL, tone: EVIL }],
    notes: [EVIL],
    tabs: [
      {
        id: EVIL,
        title: EVIL,
        sections: [
          { id: EVIL, type: "kpis", title: EVIL, items: [{ label: EVIL, value: EVIL, unit: EVIL, hint: EVIL, status: EVIL }] },
          { id: "b", type: "bar", title: EVIL, subtitle: EVIL, insight: EVIL, orientation: "h", valueLabel: EVIL, data: [{ label: EVIL, value: 3, group: EVIL }] },
          { id: "l", type: "line", title: EVIL, xType: "category", xLabel: EVIL, yLabel: EVIL, series: [{ name: EVIL, points: [{ x: EVIL, y: 1 }, { x: "b", y: 2 }] }] },
          { id: "t", type: "table", title: EVIL, columns: [{ key: EVIL, label: EVIL, type: "string" }], rows: [{ [EVIL]: EVIL }], totalRows: 1, note: EVIL },
          { id: "kv", type: "keyvalue", title: EVIL, pairs: [{ k: EVIL, v: EVIL }] },
          { id: "sw", type: "swatches", title: EVIL, colors: [{ hex: `#fff" onmouseover="alert(1)`, share: 1, name: EVIL }, { hex: "#123456", share: 1, name: EVIL }] },
          { id: "w", type: "words", title: EVIL, data: [{ word: EVIL, count: 3 }] },
          { id: "im", type: "image", title: EVIL, dataUrl: `javascript:alert(1)`, alt: EVIL },
          { id: "im2", type: "image", title: EVIL, dataUrl: `data:image/png;base64,AAAA" onerror="alert(1)`, alt: EVIL },
          { id: "tr", type: "tree", title: EVIL, root: { name: EVIL, children: [{ name: EVIL, value: 1 }] } },
          { id: "c", type: "callout", title: EVIL, tone: EVIL, headline: EVIL, body: EVIL },
          { id: "tx", type: "text", title: EVIL, paragraphs: [EVIL] },
          { id: "d", type: "donut", title: EVIL, centerLabel: EVIL, data: [{ label: EVIL, value: 1, color: `red" onload="alert(1)` }] },
          { id: "g", type: "gauge", title: EVIL, value: 0.5, label: EVIL, bands: [{ to: 1, status: EVIL }] },
        ],
      },
    ],
  });

  it("escapes every user string against HTML and script injection", () => {
    const html = renderReport(evilProfile());
    const doc = parse(html);
    expect(doc.querySelectorAll("script")).toHaveLength(3);
    expect(doc.querySelector("img[onerror],img[src='x'],svg[onload],[onmouseover],[onload],[onerror]")).toBeNull();
    expect([...doc.querySelectorAll("[src]")].every((e) => !/^javascript:/i.test(e.getAttribute("src")))).toBe(true);
    const json = JSON.parse(doc.getElementById("bi-data").textContent);
    expect(json.title).toBe(EVIL);
    expect(safeJson({ a: "</script><!--" })).not.toContain("<");
  });
  it("headline highlighting escapes the matched text", () => {
    expect(headlineHtml("<b>5</b> items", "")).toBe('&lt;b&gt;<span class="hl">5</span>&lt;/b&gt; items');
    expect(headlineHtml("nothing to see", "")).toBe("nothing to see");
    expect(headlineHtml("This is <i>exactly nothing</i>", "<i>exactly nothing</i>")).toContain("&lt;i&gt;exactly nothing&lt;/i&gt;");
    expect(headlineHtml("12,408 rows and 3 columns", "")).toContain('<span class="hl">12,408</span>');
    expect(headlineHtml("Revenue of 1.00M from 2,000 orders", "")).toContain('<span class="hl">1.00M</span>');
  });
  it("the inlined client script never contains a script terminator or comment opener", () => {
    const js = clientScript();
    expect(js).not.toMatch(/<\/script/i);
    expect(js).not.toContain("<!--");
    expect(() => new Function(js)).not.toThrow();
  });
});

describe("client bundle", () => {
  it("has no duplicate top-level names across the concatenated modules", () => {
    const names = [];
    for (const src of CLIENT_SOURCES.slice(0, -1)) {
      for (const m of src.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|(?:const|let|var)\s+(\w+))/gm)) names.push(m[1] || m[2]);
    }
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    expect(dupes).toEqual([]);
  });
});

describe("size and speed", () => {
  it("2,000 table rows and 20 charts stay under 1.5 MB and render fast", () => {
    const p = salesProfile(2000);
    const extra = allSectionsProfile().tabs[0].sections.filter((s) => ["bar", "line", "histogram", "scatter", "donut", "heatmap", "treemap", "gauge"].includes(s.type));
    p.tabs[0].sections.push(...extra.map((s, i) => ({ ...s, id: `x${i}` })), ...extra.map((s, i) => ({ ...s, id: `y${i}` })));
    const charts = p.tabs.flatMap((t) => t.sections).filter((s) => s.type !== "table" && s.type !== "kpis").length;
    expect(charts).toBeGreaterThanOrEqual(20);
    const t0 = performance.now();
    const html = renderReport(p);
    const ms = performance.now() - t0;
    expect(html.length).toBeLessThan(1.5 * 1024 * 1024);
    expect(ms).toBeLessThan(1500);
  });
});
