// The report in the other four languages: logic that used to match English display text, and the inlined client strings.
import { afterEach, describe, expect, it } from "vitest";
import { loadLang, tr } from "../i18n/core.js";
import { barChart, isAdditive } from "./charts/bar.js";
import { isOtherName, labelColors } from "./charts/kit.js";
import { clientScript } from "./client/bundle.js";
import { dedupeInsights, headlineHtml } from "./hero.js";
import { renderReport } from "./render.js";
import { salesProfile } from "./fixtures.js";
import { toPreview, withTheme } from "../app/preview.js";

afterEach(() => loadLang("en"));

describe.each(["en", "de", "es", "zh", "hi"])("report logic in %s", (lang) => {
  it("keeps the neutral colour of the all-events series and the channel colours", async () => {
    await loadLang(lang);
    const [all, red] = labelColors([tr("All events"), tr("Red")]);
    expect(all).toEqual({ css: "var(--ink2)", key: null });
    expect(red).toEqual({ css: "var(--s8)", key: "s8" });
  });

  it("does not treat averages, rates per unit or coefficients as additive", async () => {
    await loadLang(lang);
    for (const name of ["Words per page", "Words per section", "Pearson r", "average", "median"]) {
      expect(isAdditive({ title: tr(name) }), name).toBe(false);
      expect(isAdditive({ valueLabel: tr(name) }), name).toBe(false);
    }
    expect(isAdditive({ title: tr("Files by kind"), valueLabel: tr("files") })).toBe(true);
    expect(isAdditive({ title: tr("Words per page"), additive: true })).toBe(true);
  });

  it("draws the translated remainder bar in the neutral colour", async () => {
    await loadLang(lang);
    for (const label of [tr("Other"), tr("Other ({n})", { n: 4 }), tr("Other ({n} more)", { n: 4 })]) expect(isOtherName(label), label).toBe(true);
    expect(isOtherName("Berlin")).toBe(false);
    const data = [{ label: "a", value: 5 }, { label: "b", value: 3 }, { label: tr("Other ({n})", { n: 4 }), value: 2 }];
    expect(barChart({ orientation: "h", data }).html).toContain("background:var(--other)");
  });

  it("sets the document language and keeps the preview and theme rewrites working", async () => {
    await loadLang(lang);
    const html = renderReport(salesProfile(20));
    expect(html.startsWith(`<!doctype html>\n<html lang="${lang === "zh" ? "zh-CN" : lang}" data-theme="dark"`)).toBe(true);
    expect(withTheme(html, "light")).toContain('data-theme="light" data-mode="export"');
    expect(toPreview(html)).toContain('data-mode="preview"');
  });

  it("carries its runtime strings inside a standalone classic script", async () => {
    await loadLang(lang);
    const js = clientScript();
    expect(() => new Function(js)).not.toThrow();
    expect(js).not.toMatch(/<\/script|<!--/i);
    if (lang !== "en") expect(js).toContain(JSON.stringify(tr("No rows match your search.")));
  });
});

describe("insight de-duplication in other scripts", () => {
  it.each([
    ["Chinese", ["收入主要来自东部", "缺失值集中在评分列", "有一行远大于其他行"]],
    ["Hindi", ["कुल आय पूर्व से", "कुल आयु पूर्व से", "एक पंक्ति बाकी से बड़ी"]],
  ])("keeps distinct %s findings and still drops a verbatim repeat", (_name, texts) => {
    const insights = [...texts, texts[0]].map((text) => ({ text }));
    expect(dedupeInsights(insights, {}).map((i) => i.text)).toEqual(texts);
    expect(dedupeInsights(insights, { headline: texts[1] }).map((i) => i.text)).toEqual([texts[0], texts[2]]);
  });
});

describe("headline figure in other languages", () => {
  it.each([
    ["de", "Umsatz von 161.963,1 aus 600 Aufträgen", "161.963,1"],
    ["de", "12,5 % der Zellen fehlen", "12,5"],
    ["es", "Ingresos de 161.963,1 en 600 pedidos", "161.963,1"],
    ["hi", "600 में से नहीं, 1,61,963.1 की आय", "600"],
    ["hi", "आय 1,61,963.1 रही", "1,61,963.1"],
    ["zh", "来自 600 个订单的收入", "600"],
  ])("%s: %s", async (lang, text, figure) => {
    await loadLang(lang);
    expect(headlineHtml(text, "")).toContain(`<span class="hl">${figure}`);
  });
});
