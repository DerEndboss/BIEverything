import { describe, it, expect } from "vitest";
import { renderReport, normalizeProfile } from "./render.js";
import { arrangeTabs, packSections } from "./arrange.js";
import { headlineHtml, hero } from "./hero.js";
import { meterStrip } from "./meter.js";
import { salesProfile, archiveProfile, binaryProfile } from "./fixtures.js";
import { readFileSync } from "node:fs";

const css = readFileSync(`${globalThis.process.cwd()}/src/report/report.css`, "utf8");
const parse = (html) => new DOMParser().parseFromString(html, "text/html");
const bar = (id, span) => ({ id, type: "bar", title: id, span, data: [{ label: "a", value: 1 }] });
const hl = (text) => (headlineHtml(text, "").match(/<span class="hl">([^<]*)<\/span>/) || [])[1];

describe("headline highlight", () => {
  it("never lands inside a word, a file name, a version or a date", () => {
    expect(hl("bomb2g.gz expands to 268.2x its size")).toBe("268.2x");
    expect(hl("report2024.csv has 3,400 rows")).toBe("3,400");
    expect(hl("song.mp3 plays for 4 minutes")).toBe("4");
    expect(hl("H.264 video, 1,600 frames")).toBe("1,600");
    expect(hl("Changed on 2026-12-14 09:30")).toBeUndefined();
    expect(hl("Image 3.png is 64.0 KiB")).toBe("64.0 KiB");
    expect(hl("A 1.05M total and 40% share")).toBe("1.05M");
    expect(hl("Only 12abc and 40%")).toBe("40%");
  });
  it("keeps a trailing comma out of the figure", () => {
    expect(hl("10, 20 and 30 rows")).toBe("10");
  });
});

describe("file box", () => {
  it("shows a friendly name for a long MIME type and keeps the full string in the tooltip", () => {
    const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const html = hero({ file: { name: "budget.xlsx", size: 10, mime, ext: "xlsx", lastModified: null }, title: "budget.xlsx", headline: "A 5 row file", subtitle: "", kind: "tabular", highlight: "" });
    expect(html).toContain("Excel workbook");
    expect(html).toContain(`title=".xlsx · ${mime}"`);
    expect(html).not.toMatch(/>[^<]*vnd\.openxmlformats[^<]*</);
  });
});

describe("signature chart", () => {
  it("renders heroSection first, full width, above the KPI tiles, and keeps data-sp pointing at its own section", () => {
    const html = renderReport(salesProfile(30));
    const doc = parse(html);
    const first = doc.querySelector(".panel.on .grid > .sec");
    expect(first.className).toContain("sec-hero");
    expect(first.className).toContain("sp-12");
    expect(first.id).toContain("daily");
    expect(doc.querySelector(".panel.on .t-kpis").compareDocumentPosition(first) & 2).toBeTruthy(); // hero precedes the KPIs
    const data = JSON.parse(doc.getElementById("bi-data").textContent);
    doc.querySelectorAll(".viz[data-sp]").forEach((viz) => {
      const [ti, si] = viz.dataset.sp.split(".").map(Number);
      expect(`s-${data.tabs[ti].id}-${data.tabs[ti].sections[si].id}`).toBe(viz.closest(".sec").id.replace(/-\d+$/, ""));
    });
    expect(first.querySelector(".viz").dataset.mh).toBe("260");
  });
  it("falls back to the first line, histogram or treemap when no heroSection is given", () => {
    const p = archiveProfile();
    expect(p.heroSection).toBeUndefined();
    const doc = parse(renderReport(p));
    expect(doc.querySelector(".panel.on .grid > .sec").className).toContain("t-treemap");
    expect(doc.querySelector(".sec-hero")).not.toBeNull();
  });
  it("ignores an unknown heroSection id and a low-priority candidate", () => {
    const tabs = [{ id: "s", title: "S", sections: [{ id: "g", type: "histogram", title: "G", priority: "low", bins: [{ x0: 0, x1: 1, count: 2 }] }, bar("b", 6)] }];
    expect(arrangeTabs(tabs, "missing")[0].sections.some((s) => s._role === "hero")).toBe(false);
  });
  it("promotes the picture itself, not a histogram, when an image report names no hero", () => {
    const tabs = [{ id: "s", title: "S", sections: [{ id: "h", type: "histogram", title: "H", bins: [{ x0: 0, x1: 1, count: 2 }] }, { id: "i", type: "image", title: "I", dataUrl: "data:image/png;base64,AAAA", alt: "a" }] }];
    expect(arrangeTabs(tabs, "")[0].sections[0]).toMatchObject({ id: "i", _role: "hero", span: 12 });
  });
  it("only the first tab gets a signature chart; other tabs keep their order", () => {
    const doc = parse(renderReport(binaryProfile()));
    expect(doc.querySelectorAll(".sec-hero")).toHaveLength(1);
  });
});

describe("low priority", () => {
  const gauge = (extra = {}) => ({ id: "q", type: "gauge", title: "Data quality", value: 0.97, label: "Data quality", bands: [{ to: 0.8, status: "critical" }, { to: 1, status: "good" }], ...extra });
  it("keeps a low-priority section out of the first tab and puts a meter strip on top of the Quality tab", () => {
    const tabs = [
      { id: "s", title: "Story", sections: [bar("a", 6), gauge({ priority: "low" })] },
      { id: "quality", title: "Quality", sections: [bar("z", 12)] },
    ];
    const out = arrangeTabs(tabs, "");
    expect(out[0].sections.map((s) => s.id)).toEqual(["a"]);
    expect(out[1].sections[0]).toMatchObject({ id: "q", _role: "meter" });
  });
  it("does not duplicate a gauge the Quality tab already shows, and falls back to the end of its own tab", () => {
    const twin = arrangeTabs([{ id: "s", title: "S", sections: [gauge({ priority: "low" })] }, { id: "quality", title: "Quality", sections: [gauge({ id: "quality-score" })] }], "");
    expect(twin[1].sections).toHaveLength(1);
    const own = arrangeTabs([{ id: "s", title: "S", sections: [gauge({ priority: "low" }), bar("a", 12)] }], "");
    expect(own[0].sections.map((s) => s.id)).toEqual(["a", "q"]);
  });
  it("draws the low gauge as a compact meter with a status, not a dial", () => {
    const m = meterStrip(gauge());
    expect(m.html).toContain("97%");
    expect(m.html).toContain("Good");
    expect(m.html).not.toContain("<svg class=\"gg\"");
    expect(meterStrip({ type: "gauge", value: "nope" })).toBeNull();
    const doc = parse(renderReport({ ...salesProfile(30) }));
    expect(doc.querySelector(".panel.on .t-gauge")).toBeNull();
  });
  it("shows the meter in the Quality panel of the sales fixture", () => {
    const doc = parse(renderReport(salesProfile(30)));
    const panel = [...doc.querySelectorAll(".panel")].find((p) => p.id.includes("quality"));
    expect(panel.querySelector(".sec-meter .mt-bar")).not.toBeNull();
  });
});

describe("12-column packing", () => {
  const rowSums = (list) => {
    const rows = [];
    let acc = 0;
    for (const s of list) {
      acc += s.span;
      if (acc >= 12) {
        rows.push(acc);
        acc = 0;
      }
    }
    return { rows, rest: acc };
  };
  it("pairs short cards and grows the last card so no row ends in a hole", () => {
    const out = packSections([bar("a", 8), bar("b", 6), bar("c", 4), bar("d", 4), bar("e", 3)]);
    const { rows, rest } = rowSums(out);
    expect(rest).toBe(0);
    expect(rows.every((n) => n === 12)).toBe(true);
    expect(new Set(out.map((s) => s.span)).size).toBeLessThanOrEqual(5);
    expect(out.every((s) => [3, 4, 6, 8, 12].includes(s.span))).toBe(true);
  });
  it("widens a lone card and splits three 3-wide cards evenly", () => {
    expect(packSections([bar("a", 6)]).map((s) => s.span)).toEqual([12]);
    expect(packSections([bar("a", 3), bar("b", 3), bar("c", 3)]).map((s) => s.span)).toEqual([4, 4, 4]);
    expect(packSections([bar("a", 6), bar("b", 4)]).map((s) => s.span)).toEqual([6, 6]);
  });
  it("looks a few cards ahead for a partner but never crosses a full-width card or a table", () => {
    const out = packSections([bar("a", 8), bar("b", 8), bar("c", 4)]);
    expect(out.map((s) => s.id)).toEqual(["a", "c", "b"]);
    const barrier = packSections([bar("a", 8), { id: "t", type: "table", title: "T", columns: [], rows: [] }, bar("c", 4)]);
    expect(barrier.map((s) => s.id)).toEqual(["a", "t", "c"]);
    expect(barrier[0].span).toBe(12);
  });
  it("makes every KPI strip a full row and keeps a single tile at its own width", () => {
    const doc = parse(renderReport(archiveProfile()));
    expect(doc.querySelector(".t-kpis").className).toContain("sp-12");
    const one = parse(renderReport({ ...salesProfile(5), tabs: [{ id: "x", title: "X", sections: [{ id: "k", type: "kpis", title: "K", span: 4, items: [{ label: "Only", value: 1 }] }] }] }));
    expect(one.querySelector(".t-kpis").getAttribute("style")).toContain("--kc:1");
    expect(css).toMatch(/\.kg\{[^}]*max-width:calc\(var\(--kc,4\) \* 340px\)/);
    expect(css).not.toMatch(/\.t-kpis\{[^}]*align-self:stretch/);
  });
  it("is part of the normalised profile, so the embedded JSON and the markup agree", () => {
    const n = normalizeProfile(salesProfile(10));
    expect(n.heroSection).toBe("daily");
    expect(n.tabs[0].sections[0]._role).toBe("hero");
    expect(n.tabs[0].sections.every((s) => s.priority !== "low")).toBe(true);
  });
});
