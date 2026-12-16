import { describe, it, expect } from "vitest";
import { analyzeTabular } from "../tabular.js";
import { peakVerdict, findHoles, bucketEnd, trimPartialEdges, unevenBuckets } from "./series.js";
import { makeFile } from "./fixtures.js";
import { timeSection } from "./sections.js";

const sections = (p) => p.tabs.flatMap((t) => t.sections);
const hero = (p) => sections(p).find((s) => s.id === "time-series");
const texts = (p) => p.insights.map((i) => i.text);
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Month buckets with `count` rows of `max` each carrying `sum`. */
const month = (i, sum, count, max) => ({ x: Date.UTC(2023, i, 1), sum, count, rows: count, max });

describe("one-row accent needs a row that really carries the bucket", () => {
  it("two near-equal rows per month in a smooth uptrend are never a one-row finding", async () => {
    const lines = ["date,region,revenue_eur"];
    for (let i = 0; i < 24; i++) {
      const base = 10000 + i * 400;
      const date = `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;
      lines.push(`${date},North,${base + 30}`, `${date},South,${base - 30}`);
    }
    const p = await analyzeTabular(makeFile(`${lines.join("\n")}\n`, "pnl.csv"), {}, {});
    const h = hero(p);
    expect(h).toBeTruthy();
    expect(h.focus).toBeUndefined();
    expect(texts(p).join("\n")).not.toMatch(/one single row/);
  });

  it("two rows per bucket, one of them 90 percent, still need three rows to count", () => {
    const b = Array.from({ length: 12 }, (_, i) => month(i, 100, 2, 60));
    b[5] = month(5, 300, 2, 270);
    expect(peakVerdict(b, "sum").oneRow).toBe(false);
  });

  it("a bucket whose biggest row is just the usual biggest row is a plain pattern", () => {
    const b = Array.from({ length: 12 }, (_, i) => month(i, 100 + i, 3, 80 + i));
    expect(peakVerdict(b, "sum").oneRow).toBe(false);
  });

  it("one outsized row among several still counts", () => {
    const b = Array.from({ length: 12 }, (_, i) => month(i, 100, 3, 40));
    b[5] = month(5, 600, 4, 560);
    expect(peakVerdict(b, "sum")).toMatchObject({ oneRow: true, stands: false });
  });

  it("the share must beat 2 fair shares of a large bucket", () => {
    const b = Array.from({ length: 12 }, (_, i) => month(i, 100, 3, 40));
    b[5] = month(5, 600, 3, 300);
    expect(peakVerdict(b, "sum").oneRow).toBe(false);
  });
});

describe("calendar buckets of a fixed cadence", () => {
  /** One row per 30 days: some months get two periods, some none. */
  function cadenceCsv(n) {
    const lines = ["period_start,actual"];
    for (let i = 0; i < n; i++) {
      const ms = Date.UTC(2023, 0, 1) + i * 30 * 86400000;
      lines.push(`${iso(ms)},${1000 + (i % 3) * 10}`);
    }
    return `${lines.join("\n")}\n`;
  }

  it("a month that merely caught two periods is not called a peak", async () => {
    const p = await analyzeTabular(makeFile(cadenceCsv(40), "budget.csv"), {}, {});
    const all = texts(p).join("\n");
    expect(all).not.toMatch(/far above the usual level/);
    expect(hero(p).focus).toBeUndefined();
    const high = texts(p).find((t) => t.startsWith("High:"));
    expect(high).toMatch(/holds 2 rows against a typical 1/);
    expect(high).toMatch(/per row it averages/);
  });

  it("reports the empty month the line connects across", async () => {
    const p = await analyzeTabular(makeFile(cadenceCsv(40), "budget.csv"), {}, {});
    expect(texts(p).join("\n")).toMatch(/Gap: no rows in [A-Z][a-z]{2} 20\d\d inside the series; the line connects across it/);
    expect(hero(p).subtitle).toMatch(/1 empty month in between/);
  });

  it("a real per-row peak with more rows still stands", () => {
    const b = Array.from({ length: 24 }, (_, i) => month(i, 3000 + (i % 3) * 20, 3, 1010));
    b[10] = month(10, 12000, 6, 2000);
    expect(peakVerdict(b, "sum")).toMatchObject({ stands: true, uneven: null });
  });

  it("an extra row at the same level is uneven, not a peak", () => {
    const b = Array.from({ length: 24 }, (_, i) => month(i, 3000 + (i % 3) * 20, 3, 1010));
    b[10] = month(10, 6030, 6, 1010);
    const v = peakVerdict(b, "sum");
    expect(v.stands).toBe(false);
    expect(v.uneven).toMatchObject({ rows: 6, typical: 3 });
  });

  it("many rows per bucket are real activity, not calendar luck", () => {
    const b = Array.from({ length: 24 }, (_, i) => month(i, 300000 + (i % 3) * 2000, 300, 2000));
    b[10] = month(10, 900000, 500, 2000);
    expect(peakVerdict(b, "sum").uneven).toBeNull();
  });

  it("findHoles lists empty buckets of a dense series only", () => {
    const dense = Array.from({ length: 12 }, (_, i) => month(i, 1, 1, 1)).filter((_, i) => i !== 4);
    expect(findHoles(dense, "month")).toEqual([Date.UTC(2023, 4, 1)]);
    expect(findHoles(dense, "day")).toEqual([]);
    const sparse = [0, 2, 4, 6, 8, 10, 12].map((i) => month(i % 12, 1, 1, 1));
    expect(bucketEnd(sparse[0].x, "month")).toBe(Date.UTC(2023, 1, 1));
    expect(findHoles(Array.from({ length: 8 }, (_, i) => month(i * 2, 1, 1, 1)), "month")).toEqual([]);
  });
});

describe("derived-column sentence says how many rows it holds for", () => {
  it("states the share when some rows break the formula", async () => {
    const lines = ["id,qty,unit_price,revenue"];
    for (let i = 0; i < 200; i++) {
      const qty = 1 + (i % 9);
      const price = 10 + (i % 17) * 3;
      lines.push(`${i},${qty},${price},${qty * price * (i % 10 === 0 ? 2 : 1)}`);
    }
    const p = await analyzeTabular(makeFile(`${lines.join("\n")}\n`, "orders.csv"), {}, {});
    const t = texts(p).find((x) => x.includes("arithmetic"));
    expect(t).toMatch(/to within 1% in 90% of rows/);
  });

  it("keeps the short wording when every row holds", async () => {
    const lines = ["id,qty,unit_price,revenue"];
    for (let i = 0; i < 200; i++) lines.push(`${i},${1 + (i % 9)},${10 + (i % 17) * 3},${(1 + (i % 9)) * (10 + (i % 17) * 3)}`);
    const p = await analyzeTabular(makeFile(`${lines.join("\n")}\n`, "orders.csv"), {}, {});
    expect(texts(p).find((x) => x.includes("arithmetic"))).toMatch(/ to within 1%: that link/);
  });
});

describe("round 4: edge buckets, uneven rows, plan-vs-actual headline", () => {
  const monthly15 = (n) => {
    const lines = ["date,store,sales"];
    for (let i = 0; i < n; i++) lines.push(`${iso(Date.UTC(2025, i, 15))},A,${100 + i}`);
    return `${lines.join("\n")}\n`;
  };

  it("a regular 15th-of-month cadence keeps January and December alike", async () => {
    const p = await analyzeTabular(makeFile(monthly15(12), "sales.csv"), {}, {});
    const sub = hero(p).subtitle;
    expect(sub).toMatch(/12 months with data/);
    expect(sub).not.toMatch(/partial/);
    expect(hero(p).series[0].points[0].x).toBe(Date.UTC(2025, 0, 1));
  });

  it("trims both edges of daily data that starts and ends mid-month, and treats them alike", () => {
    const b = Array.from({ length: 8 }, (_, i) => ({ x: Date.UTC(2025, i, 1), sum: 1, count: 1, rows: 1, max: 1 }));
    const range = { min: Date.UTC(2025, 0, 15), max: Date.UTC(2025, 7, 15) };
    const out = trimPartialEdges(b, "month", range, { unit: 86400000, dateOnly: true });
    expect(out.dropped.map((d) => d.side)).toEqual(["first", "last"]);
    const monthlyCadence = trimPartialEdges(b, "month", range, { unit: 30 * 86400000, dateOnly: true });
    expect(monthlyCadence.dropped).toEqual([]);
  });

  it("the one-row focus label names the month, not a bare bucket start", () => {
    const series = { grain: "month", agg: "sum", points: [{ x: Date.UTC(2025, 6, 1), y: 9 }], measure: "amount", unit: "", origin: "exact", peak: { x: Date.UTC(2025, 6, 1), y: 9, stands: false, oneRow: true }, low: { x: Date.UTC(2025, 0, 1), y: 1 }, droppedEdges: [] };
    const sec = timeSection({ series, dateCol: { name: "date" } });
    expect(sec.focus).toEqual({ x: Date.UTC(2025, 6, 1), label: "one row, Jul 2025" });
  });

  it("unevenBuckets lists every extra-row bucket above the median, not only the peak", () => {
    const b = Array.from({ length: 24 }, (_, i) => month(i, 3000 + (i % 3) * 20, 3, 1010));
    b[0] = month(0, 6030, 6, 1010);
    b[4] = month(4, 6040, 6, 1010);
    b[9] = month(9, 100, 6, 20);
    const u = unevenBuckets(b, "sum", b[0]);
    expect(u.typical).toBe(3);
    expect(u.items.map((i) => i.x)).toEqual([b[4].x]);
    expect(unevenBuckets(b, "mean")).toBeNull();
  });

  it("a 30-day cadence explains the second doubled month too", async () => {
    const lines = ["period_start,actual"];
    for (let i = 0; i < 40; i++) lines.push(`${iso(Date.UTC(2023, 0, 1) + i * 30 * 86400000)},${1000 + (i % 3) * 10}`);
    const p = await analyzeTabular(makeFile(`${lines.join("\n")}\n`, "budget.csv"), {}, {});
    expect(texts(p).some((t) => t.startsWith("Uneven rows:") && /more rows than a typical month/.test(t))).toBe(true);
  });

  it("Budget vs Actual never becomes the headline relation", async () => {
    const lines = ["month,Budget,Actual,Region"];
    for (let i = 0; i < 40; i++) lines.push(`${iso(Date.UTC(2023, i % 12, 1 + (i % 20)))},${1000 + i * 7 + (i % 5) * 90},${1010 + i * 7 + (i % 4) * 85},${i % 2 ? "N" : "S"}`);
    const p = await analyzeTabular(makeFile(`${lines.join("\n")}\n`, "bva.csv"), {}, {});
    expect(texts(p).some((t) => /Linked: .*Budget/.test(t))).toBe(true);
    expect(p.headline).not.toMatch(/higher (Budget|Actual) goes with/);
  });
});
