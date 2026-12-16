import { describe, it, expect } from "vitest";
import {
  quantileSorted, numericStats, histogram, topN, pearson, linearTrend, correlationMatrix, strongestPair, scatterSample,
  dateGrain, bucketStart, groupAggregate, qualityScore, inferType, sortedCopy, DAY, fin, resolveDateOrder, numericDateMode, ColumnAcc,
} from "./stats.js";
import { rng } from "./fixtures.js";
import { timeSeries, periodChange, seasonality } from "./series.js";

describe("quantiles and numeric stats", () => {
  it("interpolates quantiles", () => {
    const s = Float64Array.from([1, 2, 3, 4]);
    expect(quantileSorted(s, 0)).toBe(1);
    expect(quantileSorted(s, 0.5)).toBe(2.5);
    expect(quantileSorted(s, 1)).toBe(4);
    expect(quantileSorted(new Float64Array(0), 0.5)).toBeNull();
  });
  it("describes a sample with an outlier", () => {
    const s = numericStats([1, 2, 3, 4, 5, 6, 7, 8, 9, 100]);
    expect(s.count).toBe(10);
    expect(s.min).toBe(1);
    expect(s.max).toBe(100);
    expect(s.mean).toBeCloseTo(14.5, 6);
    expect(s.median).toBe(5.5);
    expect(s.std).toBeCloseTo(30.2, 1);
    expect(s.q1).toBe(3.25);
    expect(s.q3).toBe(7.75);
    expect(s.outliers.count).toBe(1);
    expect(s.outliers.high).toBe(1);
    expect(s.skew).toBeGreaterThan(1.5);
  });
  it("ignores NaN and handles constants and empties", () => {
    expect(numericStats([NaN, 2, 2, null, 2]).count).toBe(3);
    expect(numericStats([2, 2, 2]).std).toBe(0);
    expect(numericStats([2, 2, 2]).skew).toBeNull();
    expect(numericStats([])).toBeNull();
    expect(sortedCopy([3, 1, NaN, 2])).toEqual(Float64Array.from([1, 2, 3]));
  });
  it("huge values never produce NaN or Infinity", () => {
    const s = numericStats([1e308, 1e308, 1e308, 5]);
    expect(JSON.stringify(s)).not.toMatch(/NaN|Infinity/);
    expect(fin(Infinity)).toBeNull();
  });
});

describe("histogram", () => {
  it("counts every value exactly once", () => {
    const r = rng(2);
    const v = Array.from({ length: 5000 }, () => r() * 100);
    const h = histogram(v);
    expect(h.bins.reduce((s, b) => s + b.count, 0)).toBe(5000);
    expect(h.bins.length).toBeGreaterThanOrEqual(5);
    expect(h.bins.length).toBeLessThanOrEqual(40);
    expect(h.rule).toBe("freedman-diaconis");
    expect(h.window).toBeNull();
  });
  it("uses one bin per integer for small integer ranges", () => {
    const h = histogram([1, 1, 2, 3, 3, 3, 5], { integer: true });
    expect(h.rule).toBe("integer");
    expect(h.bins.map((b) => b.count)).toEqual([2, 1, 3, 0, 1]);
  });
  it("falls back to Sturges when the IQR is zero", () => {
    const v = [...Array(100).fill(5), 1, 9];
    expect(histogram(v).rule).toBe("sturges");
  });
  it("clips extreme tails to p1..p99 and reports what was left out", () => {
    const r = rng(5);
    const v = Array.from({ length: 2000 }, () => r() * 10);
    v.push(1e6, 2e6);
    const h = histogram(v);
    expect(h.window).not.toBeNull();
    expect(h.window.above).toBeGreaterThanOrEqual(2);
    expect(h.bins.reduce((s, b) => s + b.count, 0) + h.window.below + h.window.above).toBe(v.length);
  });
  it("handles constant and empty data", () => {
    expect(histogram([4, 4, 4]).bins).toEqual([{ x0: 4, x1: 4, count: 3 }]);
    expect(histogram([]).bins).toEqual([]);
  });
});

describe("top categories", () => {
  it("keeps the top N and folds the rest into Other", () => {
    const m = new Map([["a", 50], ["b", 30], ["c", 10], ["d", 5], ["e", 5]]);
    const t = topN(m, 3);
    expect(t.items.map((i) => i.label)).toEqual(["a", "b", "c"]);
    expect(t.other).toEqual({ count: 10, distinct: 2, share: 0.1 });
    expect(t.total).toBe(100);
    expect(t.items[0].share).toBe(0.5);
    expect(topN(m, 10).other).toBeNull();
  });
});

describe("correlation", () => {
  it("pearson on exact and inverse relationships", () => {
    const x = [1, 2, 3, 4, 5];
    expect(pearson(x, x.map((v) => 2 * v + 1)).r).toBeCloseTo(1, 10);
    expect(pearson(x, x.map((v) => -v)).r).toBeCloseTo(-1, 10);
    expect(linearTrend(x, x.map((v) => 3 * v + 2))).toEqual({ slope: 3, intercept: 2, r: 1 });
  });
  it("is null for constants, tiny samples and uses pairwise-complete data", () => {
    expect(pearson([1, 1, 1, 1], [1, 2, 3, 4]).r).toBeNull();
    expect(pearson([1, 2], [1, 2]).r).toBeNull();
    const p = pearson([1, 2, 3, NaN, 5, 6], [2, 4, 6, 100, 10, 12]);
    expect(p.n).toBe(5);
    expect(p.r).toBeCloseTo(1, 10);
  });
  it("builds a symmetric matrix and finds the strongest pair", () => {
    const r = rng(9);
    const a = Float64Array.from({ length: 200 }, () => r());
    const b = a.map((v) => v * 2 + r() * 0.05);
    const c = Float64Array.from({ length: 200 }, () => r());
    const m = correlationMatrix([{ name: "a", values: a }, { name: "b", values: b }, { name: "c", values: c }]);
    expect(m.values[0][1]).toBe(m.values[1][0]);
    expect(m.values[0][0]).toBe(1);
    const best = strongestPair(m);
    expect([best.i, best.j]).toEqual([0, 1]);
    expect(best.r).toBeGreaterThan(0.99);
    expect(correlationMatrix([{ name: "k", values: [3, 3, 3] }, { name: "m", values: [1, 2, 3] }]).values[0][0]).toBeNull();
  });
  it("caps the number of columns", () => {
    const cols = Array.from({ length: 20 }, (_, i) => ({ name: `c${i}`, values: [1, 2, 3, 4 + i] }));
    expect(correlationMatrix(cols, 12).names).toHaveLength(12);
  });
  it("samples at most max scatter points from complete pairs", () => {
    const x = Array.from({ length: 5000 }, (_, i) => i);
    const y = x.map((v) => v * 2);
    y[10] = NaN;
    const s = scatterSample(x, y, 1500);
    expect(s.points).toHaveLength(1500);
    expect(s.total).toBe(4999);
    expect(s.points.every((p) => p.y === p.x * 2)).toBe(true);
  });
});

describe("time", () => {
  const d = (s) => Date.parse(`${s}T00:00:00Z`);
  it("bucket starts", () => {
    expect(new Date(bucketStart(d("2024-03-14") + 5000, "day")).toISOString()).toBe("2024-03-14T00:00:00.000Z");
    expect(new Date(bucketStart(d("2024-03-14"), "week")).toISOString()).toBe("2024-03-11T00:00:00.000Z");
    expect(new Date(bucketStart(d("2024-03-14"), "month")).toISOString()).toBe("2024-03-01T00:00:00.000Z");
    expect(new Date(bucketStart(d("2024-08-14"), "quarter")).toISOString()).toBe("2024-07-01T00:00:00.000Z");
    expect(new Date(bucketStart(d("2024-08-14"), "year")).toISOString()).toBe("2024-01-01T00:00:00.000Z");
    expect(new Date(bucketStart(d("2024-03-10"), "week")).toISOString()).toBe("2024-03-04T00:00:00.000Z");
  });
  it("picks a sensible grain", () => {
    const daily = Array.from({ length: 60 }, (_, i) => d("2024-01-01") + i * DAY);
    expect(dateGrain(daily)).toBe("day");
    const longDaily = Array.from({ length: 800 }, (_, i) => d("2022-01-01") + i * DAY);
    expect(dateGrain(longDaily)).toBe("week");
    const monthly = Array.from({ length: 60 }, (_, i) => Date.UTC(2019, i, 1));
    expect(dateGrain(monthly)).toBe("month");
    const hourly = Array.from({ length: 48 }, (_, i) => d("2024-01-01") + i * 3600000);
    expect(dateGrain(hourly)).toBe("hour");
    expect(dateGrain([])).toBeNull();
  });
  it("aggregates a measure per bucket without inventing empty buckets", () => {
    const ms = [d("2024-01-02"), d("2024-01-20"), d("2024-03-05")];
    const pts = timeSeries(ms, [10, 20, 5], { grain: "month", agg: "sum" });
    expect(pts.map((p) => p.y)).toEqual([30, 5]);
    expect(timeSeries(ms, [10, 20, 5], { grain: "month", agg: "mean" }).map((p) => p.y)).toEqual([15, 5]);
    expect(timeSeries(ms, null, { grain: "month", agg: "count", scale: 2 }).map((p) => p.y)).toEqual([4, 2]);
  });
  it("measures a recurring December peak, and does not invent one in noise", () => {
    const ms = [];
    const vals = [];
    const r = rng(4);
    for (let y = 2020; y < 2024; y++) {
      for (let m = 0; m < 12; m++) {
        for (let k = 0; k < 3; k++) {
          ms.push(Date.UTC(y, m, 1 + k * 5));
          vals.push(10 + r() * 5 + (m === 11 ? 50 : 0));
        }
      }
    }
    const season = seasonality(ms, vals, "sum");
    expect(season).toMatchObject({ month: 11, hits: 4, years: 4, every: true });
    expect(season.lift).toBeGreaterThan(2);
    const noise = vals.map(() => 10 + r() * 5);
    expect(seasonality(ms, noise, "mean")).toBeNull();
    expect(seasonality(ms.slice(0, 40), vals.slice(0, 40), "sum")).toBeNull();
  });
  it("trend change of a rising line", () => {
    const pts = Array.from({ length: 12 }, (_, i) => ({ x: i, y: 100 + i * 10 }));
    const c = periodChange(pts);
    expect(c.pct).toBeCloseTo(1.1, 6);
    expect(c.r).toBeCloseTo(1, 6);
    expect(periodChange(pts.slice(0, 3))).toBeNull();
  });
});

describe("grouping", () => {
  it("aggregates, ranks and folds into Other", () => {
    const labels = ["a", "a", "b", "b", "b", "c", "d", null];
    const vals = [1, 2, 10, 10, 10, 5, 1, 99];
    const g = groupAggregate(labels, vals, { agg: "sum", top: 2 });
    expect(g.items).toEqual([{ label: "b", value: 30, count: 3 }, { label: "c", value: 5, count: 1 }]);
    expect(g.other).toEqual({ value: 4, count: 3, distinct: 2 });
    expect(g.groups).toBe(4);
    expect(groupAggregate(labels, vals, { agg: "mean", top: 1 }).items[0].value).toBe(10);
    expect(groupAggregate(labels, null, { agg: "count", top: 1 }).items[0]).toEqual({ label: "b", value: 3, count: 3 });
  });
});

describe("quality score", () => {
  const base = { rows: 100, cols: 5, missingCells: 0, dupRows: 0, conflictCells: 0, nonNullCells: 500, ragged: 0, outlierCells: 0, numericCells: 300, emptyCols: 0 };
  it("is 1 for perfect data and drops with every problem", () => {
    expect(qualityScore(base).score).toBe(1);
    const worse = qualityScore({ ...base, missingCells: 100, dupRows: 10, conflictCells: 50 }).score;
    expect(worse).toBeLessThan(0.9);
    expect(worse).toBeGreaterThan(0);
    expect(qualityScore({ ...base, rows: 0 }).score).toBe(0);
  });
});

describe("type inference", () => {
  it("recognises the basic types", () => {
    expect(inferType(["1", "2", "3", "4"]).type).toBe("integer");
    expect(inferType(["1.5", "2", "3.25"]).type).toBe("decimal");
    expect(inferType(["yes", "no", "yes", "no"]).type).toBe("boolean");
    expect(inferType([0, 1, 1, 0, 1]).type).toBe("boolean");
    expect(inferType(["2024-01-01", "2024-02-03", "2024-03-04"]).type).toBe("date");
    expect(inferType(["05.01.2024", "06.01.2024", "07.01.2024"]).type).toBe("date");
    expect(inferType(["", "", null]).type).toBe("empty");
    expect(inferType(["x", "x", "x"]).type).toBe("constant");
  });
  it("splits categorical, id-like and free text", () => {
    const cats = Array.from({ length: 200 }, (_, i) => ["red", "green", "blue"][i % 3]);
    expect(inferType(cats).type).toBe("categorical");
    const ids = Array.from({ length: 200 }, (_, i) => `u${100000 + i}`);
    expect(inferType(ids).type).toBe("id");
    const seq = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(inferType(seq, { name: "row" }).type).toBe("id");
    expect(inferType(seq.map((v) => (v * 37) % 101), { name: "customer_id" }).type).toBe("id");
    const text = Array.from({ length: 100 }, (_, i) => `This is a long free text comment number ${i} about something that people wrote down in the form`);
    expect(inferType(text).type).toBe("text");
  });
  it("counts values that break the type", () => {
    const v = [...Array(95).fill("12"), "n/a?", "abc", "x1", "oops", "zzz"];
    const r = inferType(v);
    expect(r.type).toBe("integer");
    expect(r.conflicts).toBe(5);
  });
  it("keeps zip codes as text and decimal comma numbers numeric", () => {
    expect(inferType(["01234", "02345", "01234", "04567"]).type).not.toBe("integer");
    expect(inferType(["1,5", "2,25", "3,0"], { decimalComma: true }).type).toBe("decimal");
  });
  it("resolves day/month order from evidence", () => {
    const a = new ColumnAcc("d");
    ["25/12/2024", "01/02/2024"].forEach((v) => a.add(v));
    expect(resolveDateOrder(a)).toEqual({ order: "dmy", assumed: false });
    const b = new ColumnAcc("d");
    ["03/05/2024", "04/06/2024"].forEach((v) => b.add(v));
    expect(resolveDateOrder(b)).toEqual({ order: "mdy", assumed: true });
  });
  it("numeric date modes need a date-like header", () => {
    expect(numericDateMode("order_date", 45000, 45500)).toBe("serial");
    expect(numericDateMode("amount", 45000, 45500)).toBeNull();
    expect(numericDateMode("created_at", 1.7e9, 1.71e9)).toBe("epoch_s");
    expect(numericDateMode("timestamp", 1.7e12, 1.71e12)).toBe("epoch_ms");
  });
});
