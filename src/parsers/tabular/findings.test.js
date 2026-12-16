import { describe, it, expect } from "vitest";
import { analyzeTabular } from "../tabular.js";
import { validateProfile } from "../../core/profile.js";
import { makeFile, salesCsv, xlsxFile, rng } from "./fixtures.js";
import { parseNumber, classify, reg, SHAPE } from "./values.js";
import { Hll } from "./accumulate.js";
import { sniffDecimalComma, guessDelimiter } from "./readers.js";
import { rowNoun, measureLabel, spanText, periodLabel } from "./format.js";
import { scanPairs, findDerived, isDerivedPair, rankTransform, correlationP, readableSlope } from "./relations.js";
import { peakVerdict, findGaps, trimPartialEdges, seasonality } from "./series.js";
import { measureScore } from "./charts.js";

async function run(content, name = "data.csv", ctx = {}) {
  const file = typeof content === "string" ? makeFile(content, name) : content;
  const p = await analyzeTabular(file, ctx, {});
  expect(validateProfile({ ...p, version: 1, file: { name: file.name } })).toEqual([]);
  expect(JSON.stringify(p)).not.toMatch(/NaN|Infinity/);
  return p;
}
const sections = (p) => p.tabs.flatMap((t) => t.sections);
const find = (p, id) => sections(p).find((s) => s.id === id);
const colRow = (p, name) => find(p, "columns-table").rows.find((r) => r.name === name);
const texts = (p) => p.insights.map((i) => i.text);

describe("number formats (csv-1, csv-2, csv-4)", () => {
  it("reads decimal commas, grouping and currency by shape", () => {
    expect(parseNumber("0,233", true)).toBe(0.233);
    expect(parseNumber("12,5", true)).toBe(12.5);
    expect(parseNumber("1.234,56", true)).toBe(1234.56);
    expect(parseNumber("1,234.56")).toBe(1234.56);
    expect(parseNumber("1.234.567", true)).toBe(1234567);
    expect(parseNumber("1,234", false)).toBe(1234);
    expect(parseNumber("1,234", true)).toBe(1.234);
    expect(parseNumber("1.234", true)).toBe(1234);
    expect(parseNumber("1 234,50", true)).toBe(1234.5);
    expect(parseNumber("1'262.50")).toBe(1262.5);
    expect(parseNumber("(12.50)")).toBe(-12.5);
    expect(parseNumber("\u221212")).toBe(-12);
    expect(parseNumber("12-", false)).toBe(-12);
    expect(parseNumber("EUR 12,50", true)).toBe(12.5);
    expect(parseNumber("12,5 %", true)).toBe(12.5);
    expect(parseNumber("00:09:40")).toBe(580);
  });

  it("keeps leading-zero digit strings out of the numbers", () => {
    expect(Number.isNaN(parseNumber("01234"))).toBe(true);
    classify("01234");
    expect(reg.zeroLead).toBe(true);
  });

  it("reports units and the decimal-comma file setting", () => {
    expect(classify("12,50 EUR", true)).toBe(SHAPE.DEC);
    expect(reg.unit).toBe("EUR");
    expect(classify("45%")).toBe(SHAPE.INT);
    expect(reg.unit).toBe("%");
    expect(classify("00:01:30")).toBe(SHAPE.INT);
    expect(reg.unit).toBe("s");
  });

  it("detects semicolon files with decimal commas and sums them correctly", async () => {
    const rows = ["Datum;Umsatz;Menge"];
    let total = 0;
    for (let i = 0; i < 300; i++) {
      const v = 1000 + ((i * 37) % 900) + 0.5;
      total += v;
      rows.push(`2024-01-${String((i % 28) + 1).padStart(2, "0")};${String(v).replace(".", ",")};${i % 7}`);
    }
    const p = await run(rows.join("\n"), "eu.csv");
    expect(p.subtitle).toMatch(/semicolon/);
    const k = find(p, "kpis").items.find((x) => /Total Umsatz|Sum of Umsatz/.test(x.label));
    expect(k.value).toBeCloseTo(total, 1);
  });

  it("sniffDecimalComma leans on strong evidence", () => {
    const eu = Array.from({ length: 40 }, (_, i) => ["a", `${i},25`, `${i}.000,50`]);
    expect(sniffDecimalComma(eu, ";")).toBe(true);
    const us = Array.from({ length: 40 }, (_, i) => ["a", `${i}.25`, `${i},000.50`]);
    expect(sniffDecimalComma(us, ",")).toBe(false);
  });

  it("guesses the delimiter from the header, not from commas inside numbers", () => {
    const text = "a;b;c\n1,5;2,5;3,5\n4,5;5,5;6,5\n";
    expect(guessDelimiter(text)).toBe(";");
  });

  it("makes leading-zero codes identifiers, never sums", async () => {
    const rows = ["zip,amount"];
    for (let i = 0; i < 120; i++) rows.push(`${String(1000 + (i % 40)).padStart(5, "0")},${i + 1}`);
    const p = await run(rows.join("\n"), "zip.csv");
    expect(colRow(p, "zip").type).not.toMatch(/integer|decimal/);
  });

  it("types hh:mm:ss as seconds with a unit", async () => {
    const rows = ["call,duration"];
    for (let i = 0; i < 80; i++) rows.push(`c${i},00:0${i % 6}:${String(10 + (i % 40))}`);
    const p = await run(rows.join("\n"), "calls.csv");
    expect(colRow(p, "duration").type).toMatch(/s$/);
  });
});

describe("distinct counts at scale (IT-03, IT-04, X-hll)", () => {
  it("HyperLogLog estimates within a few percent", () => {
    const h = new Hll();
    for (let i = 0; i < 200000; i++) h.add(`value-${i}`);
    expect(Math.abs(h.estimate() - 200000) / 200000).toBeLessThan(0.05);
  });

  it("keeps small column cardinalities exact and flags estimates only when capped", async () => {
    const p = await run(salesCsv(3000), "orders.csv");
    const region = colRow(p, "region");
    expect(region.distinct).toBeLessThan(10);
  });
});

describe("exact totals on tall data (IT-01, IT-02, BF-04)", () => {
  it("group totals come from every row, not a scaled sample", async () => {
    const csv = salesCsv(3000);
    const lines = csv.trim().split("\n");
    const head = lines[0].split(",");
    const iRev = head.indexOf("revenue");
    const iProd = head.indexOf("product");
    const byProduct = new Map();
    for (const l of lines.slice(1)) {
      const c = l.split(",");
      byProduct.set(c[iProd], (byProduct.get(c[iProd]) || 0) + Number(c[iRev]));
    }
    const p = await run(makeFile(csv, "orders.csv"), "orders.csv", { maxRowsKept: 300 });
    const g = find(p, "groups");
    expect(g.subtitle).not.toMatch(/scaled up/);
    for (const item of g.items || g.bars || []) {
      const want = byProduct.get(item.label);
      if (want !== undefined) expect(item.value).toBeCloseTo(want, 0);
    }
  });
});

describe("analyst-grade insights (STANDING)", () => {
  it("never reports a derived pair as a discovery", () => {
    const r = rng(7);
    const n = 400;
    const price = Array.from({ length: n }, () => 5 + r() * 50);
    const qty = Array.from({ length: n }, () => 1 + Math.floor(r() * 9));
    const rev = price.map((p, i) => p * qty[i]);
    const mk = (name, values, index) => ({ name, index, type: "decimal", values, nonNull: n, stats: { min: Math.min(...values), max: Math.max(...values), median: values.slice().sort((a, b) => a - b)[n >> 1], mean: values.reduce((s, v) => s + v, 0) / n } });
    const cols = [mk("price", price, 0), mk("qty", qty, 1), mk("revenue", rev, 2)];
    const derived = findDerived(cols);
    expect(derived.length).toBeGreaterThan(0);
    expect(isDerivedPair(derived, 2, 0)).toBe(true);
    expect(isDerivedPair(derived, 0, 1)).toBe(false);
  });

  it("flags a real relationship and denies noise (Bonferroni)", async () => {
    const r = rng(11);
    const link = ["income,spend,shoe"];
    for (let i = 0; i < 400; i++) {
      const inc = 20000 + r() * 80000;
      link.push(`${inc.toFixed(0)},${(inc * 0.3 + r() * 6000).toFixed(0)},${(30 + r() * 15).toFixed(1)}`);
    }
    const p = await run(link.join("\n"), "link.csv");
    expect(texts(p).some((t) => /Linked: higher (income goes with higher spend|spend goes with higher income)/.test(t))).toBe(true);
    const noise = ["a,b,c,d"];
    for (let i = 0; i < 300; i++) noise.push([r(), r(), r(), r()].map((x) => x.toFixed(4)).join(","));
    const q = await run(noise.join("\n"), "noise.csv");
    expect(texts(q).join(" ")).not.toMatch(/goes with higher/);
    expect(texts(q).join(" ")).toMatch(/No (strong|reliable)/);
  });

  it("p-values shrink with n and Spearman handles ties", () => {
    expect(correlationP(0.3, 30)).toBeGreaterThan(correlationP(0.3, 300));
    expect(Array.from(rankTransform([5, 5, 1, 9]))).toEqual([2.5, 2.5, 1, 4]);
    const step = readableSlope(0.5, 100);
    expect(step.step).toBeGreaterThan(0);
    expect(step.change).toBeCloseTo(0.5 * step.step, 6);
    // monotone but strongly non-linear: rank correlation sees it, Pearson underrates it
    const x = Array.from({ length: 200 }, (_, i) => i + 1);
    const y = x.map((v) => Math.exp(v / 20));
    const [pair] = scanPairs([{ values: x }, { values: y }]);
    expect(pair.rho).toBeCloseTo(1, 6);
    expect(pair.r).toBeLessThan(0.95);
  });

  it("states the seasonal lift and says 'every' only when it holds", () => {
    const ms = [];
    const vals = [];
    for (let y = 2020; y < 2024; y++) for (let m = 0; m < 12; m++) for (let k = 0; k < 3; k++) {
      ms.push(Date.UTC(y, m, 1 + k * 5));
      vals.push(10 + (k % 2) + (m === 11 ? 40 : 0));
    }
    const s = seasonality(ms, vals, "sum");
    expect(s.every).toBe(true);
    expect(s.lift).toBeGreaterThan(2);
  });

  it("measureLabel avoids Total Total and noun is a whitelist", () => {
    expect(measureLabel("sum", "Total")).not.toMatch(/Total Total/);
    expect(measureLabel("sum", "revenue")).toBe("Total revenue");
    expect(rowNoun("orders.csv")).toBe("orders");
    expect(rowNoun("zebra_stuff.csv")).toBe("rows");
  });

  it("span and period wording follows the date resolution", () => {
    const a = Date.UTC(2024, 0, 1);
    expect(spanText(a, Date.UTC(2024, 11, 1), { dateOnly: true, monthly: true })).toBe("12 months");
    expect(spanText(a, Date.UTC(2025, 11, 1), { dateOnly: true, monthly: true })).toBe("2 years (24 months)");
    expect(spanText(a, a + 5 * 3600000)).toBe("5 hours");
    expect(periodLabel(a, Date.UTC(2024, 11, 1))).toMatch(/Jan 2024/);
  });

  it("measure ranking prefers money over ratings and ids", () => {
    const col = (name, unit = "") => ({ name, unit, missingShare: 0, discrete: false, stats: { count: 100, min: 0, max: 10, mean: 5, std: 2 } });
    expect(measureScore(col("revenue", "EUR"))).toBeGreaterThan(measureScore(col("rating")));
    expect(measureScore(col("revenue"))).toBeGreaterThan(measureScore(col("status_code")));
  });
});

describe("time series honesty (IT-05..IT-09, csv-3)", () => {
  const day = (i) => Date.UTC(2024, 0, 1) + i * 86400000;
  const buckets = (ys) => ys.map((y, i) => ({ x: day(i), sum: y, count: 1, rows: 1, max: y }));

  it("a spike in noise is a peak, a flat line is not", () => {
    const flat = buckets(Array.from({ length: 60 }, (_, i) => 100 + (i % 3)));
    expect(peakVerdict(flat, "sum").stands).toBeFalsy();
    const spike = buckets(Array.from({ length: 60 }, (_, i) => (i === 30 ? 400 : 100 + (i % 3))));
    expect(peakVerdict(spike, "sum").stands).toBe(true);
  });

  it("a peak carried by one row is not a trend", () => {
    const b = buckets(Array.from({ length: 60 }, (_, i) => (i === 30 ? 400 : 100 + (i % 3))));
    b[30].count = 4;
    b[30].max = 390;
    expect(peakVerdict(b, "sum")).toMatchObject({ stands: false, oneRow: true });
  });

  it("finds a real gap but not scatter in sparse data", () => {
    const xs = [];
    for (let i = 0; i < 100; i++) if (i < 40 || i > 55) xs.push(i);
    const gaps = findGaps(xs.map((i) => ({ x: day(i), sum: 1, count: 1, rows: 1, max: 1 })), "day");
    expect(gaps.length).toBe(1);
    const sparse = [0, 3, 4, 9, 11, 17, 19, 20, 27, 30, 33, 41].map((i) => ({ x: day(i), sum: 1, count: 1, rows: 1, max: 1 }));
    expect(findGaps(sparse, "day")).toHaveLength(0);
  });

  it("drops a partial first and last bucket", () => {
    const wk = (i) => Date.UTC(2024, 0, 1) + i * 7 * 86400000;
    const b = Array.from({ length: 10 }, (_, i) => ({ x: wk(i), sum: 10, count: 1, rows: 2, max: 10 }));
    const range = { min: wk(0) + 4 * 86400000, max: wk(9) + 2 * 86400000 };
    const out = trimPartialEdges(b, "week", range, { unit: 86400000, dateOnly: true });
    expect(out.buckets.length).toBe(8);
    expect(out.dropped.map((d) => d.side)).toEqual(["first", "last"]);
  });
});

describe("tables end to end", () => {
  it("events by class: rows per hour split by a level column", async () => {
    const lines = ["ts,level,ms"];
    const r = rng(3);
    for (let i = 0; i < 3000; i++) {
      const t = new Date(Date.UTC(2026, 2, 1, 8) + i * 60000).toISOString();
      lines.push(`${t},${["INFO", "WARN", "ERROR"][Math.floor(r() * r() * 3)]},${Math.round(20 + r() * 80)}`);
    }
    const p = await run(lines.join("\n"), "log.csv");
    const e = find(p, "events-by-class");
    expect(e).toBeTruthy();
    expect(e.series.length).toBeGreaterThanOrEqual(2);
  });

  it("dates only in the file: period is shown as dates, not 'under an hour'", async () => {
    const lines = ["day,amount"];
    for (let i = 0; i < 40; i++) lines.push(`2024-03-${String(1 + (i % 28)).padStart(2, "0")},${10 + i}`);
    const p = await run(lines.join("\n"), "d.csv");
    const period = find(p, "kpis").items.find((k) => /Period/.test(k.label));
    expect(period.value).not.toMatch(/\d:\d\d/);
  });

  it("booleans keep the original wording", async () => {
    const lines = ["name,active"];
    for (let i = 0; i < 60; i++) lines.push(`n${i},${i % 3 ? "yes" : "no"}`);
    const p = await run(lines.join("\n"), "b.csv");
    expect(colRow(p, "active").detail).toMatch(/yes|no/);
  });
});

describe("xlsx workbooks (X1..X14)", () => {
  const dataRows = (n) => Array.from({ length: n }, (_, i) => [`R${i}`, ["North", "South", "East"][i % 3], 100 + i * 3]);

  it("analyses the largest visible sheet and notes the hidden one", async () => {
    const p = await run(xlsxFile([
      { name: "Secret", state: "hidden", rows: [["h", "v"], ...Array.from({ length: 500 }, (_, i) => [`x${i}`, i])] },
      { name: "Sales", rows: [["id", "region", "amount"], ...dataRows(60)] },
    ]), "w.xlsx");
    expect(find(p, "kpis").items[0].value).toBe(60);
    const t = find(p, "workbook-sheets");
    expect(JSON.stringify(t)).toMatch(/hidden/);
  });

  it("fills vertically merged cells down", async () => {
    const rows = [["region", "amount"], ["North", 10], [null, 20], [null, 30], ["South", 40], [null, 50]];
    const p = await run(xlsxFile([{ name: "S", rows, merges: ["A2:A4", "A5:A6"] }]), "m.xlsx");
    const t = find(p, "data-table");
    expect(t.rows.map((r) => r.c0)).toEqual(["North", "North", "North", "South", "South"]);
  });

  it("drops a trailing total row so it is not double counted", async () => {
    const rows = [["item", "amount"], ...Array.from({ length: 20 }, (_, i) => [`i${i}`, 10]), ["Total", 200]];
    const p = await run(xlsxFile([{ name: "S", rows }]), "t.xlsx");
    expect(find(p, "kpis").items[0].value).toBe(20);
  });

  it("reports Excel error cells and uncached formulas", async () => {
    const rows = [["a", "b"], ...Array.from({ length: 30 }, (_, i) => [i, i % 5 === 0 ? { error: "#DIV/0!" } : { formula: "A2*2" }])];
    const p = await run(xlsxFile([{ name: "S", rows }]), "e.xlsx");
    const issues = JSON.stringify(sections(p).filter((s) => /quality/.test(s.id)));
    expect(issues).toMatch(/#DIV\/0!|error/i);
    expect(issues).toMatch(/formula/i);
  });

  it("scales percent-formatted cells to percent values", async () => {
    const rows = [["name", "share"], ...Array.from({ length: 30 }, (_, i) => [`n${i}`, { pct: 0.1 + (i % 5) * 0.1 }])];
    const p = await run(xlsxFile([{ name: "S", rows }]), "p.xlsx");
    const c = colRow(p, "share");
    expect(c.type).toMatch(/%/);
    expect(c.max).toBeCloseTo(50, 5);
  });

  it("reads time-of-day cells as durations", async () => {
    const rows = [["name", "time"], ...Array.from({ length: 30 }, (_, i) => [`n${i}`, { time: 0.25 + i / 1000 }])];
    const p = await run(xlsxFile([{ name: "S", rows }]), "c.xlsx");
    expect(colRow(p, "time").type).toMatch(/s$/);
  });
});
