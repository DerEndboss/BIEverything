import { describe, it, expect } from "vitest";
import { analyzeTabular } from "../tabular.js";
import { validateProfile } from "../../core/profile.js";
import { makeFile, rng } from "./fixtures.js";
import { createRecordSplitter, opensObjectArray } from "./jsonstream.js";
import { KeyCounter, ColumnAcc } from "./accumulate.js";

async function run(content, name = "data.csv") {
  const file = typeof content === "string" ? makeFile(content, name) : content;
  const p = await analyzeTabular(file, {}, {});
  expect(validateProfile({ ...p, version: 1, file: { name: file.name } })).toEqual([]);
  expect(JSON.stringify(p)).not.toMatch(/NaN|Infinity/);
  return p;
}
const sections = (p) => p.tabs.flatMap((t) => t.sections);
const find = (p, id) => sections(p).find((s) => s.id === id);
const texts = (p) => p.insights.map((i) => i.text);

/** Box-Muller normal from the seeded generator. */
function normal(r) {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

function ordersCsv(rows, { percent = false } = {}) {
  const r = rng(11);
  const lines = ["order_id,date,qty,unit_price,discount,revenue"];
  for (let i = 0; i < rows; i++) {
    const qty = 1 + Math.floor(r() * 20);
    const price = Math.round((10 + r() * 200) * 100) / 100;
    const disc = [0, 0.05, 0.1, 0.15, 0.2][Math.floor(r() * 5)];
    const rev = (qty * price * (1 - disc)).toFixed(2);
    const day = 1 + (i % 28);
    const month = 1 + (Math.floor(i / 28) % 12);
    lines.push([i + 1, `2023-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, qty, price, percent ? disc * 100 : disc, rev].join(","));
  }
  return `${lines.join("\n")}\n`;
}

describe("derived columns with three factors", () => {
  it("revenue = qty x price x (1 - discount) is arithmetic, not a headline", async () => {
    const p = await run(ordersCsv(600));
    expect(p.headline).not.toMatch(/revenue/);
    expect(texts(p).some((t) => /revenue is qty x unit_price x \(1 - discount\) to within 1%/.test(t))).toBe(true);
    for (const s of ["scatter", "correlation"]) {
      const sec = find(p, s);
      if (sec && s === "scatter") expect(`${sec.xLabel} ${sec.yLabel}`).not.toMatch(/revenue/);
    }
  });

  it("also with the discount written as a percentage", async () => {
    const p = await run(ordersCsv(600, { percent: true }));
    expect(texts(p).some((t) => /x \(1 - discount \/ 100\)/.test(t))).toBe(true);
    expect(p.headline).not.toMatch(/revenue/);
  });

  it("a measure that only looks similar is still reported", async () => {
    const r = rng(5);
    const lines = ["qty,unit_price,discount,revenue"];
    for (let i = 0; i < 300; i++) {
      const qty = 1 + Math.floor(r() * 20);
      const price = 10 + r() * 90;
      lines.push([qty, price.toFixed(2), (r() * 0.2).toFixed(2), (qty * price * (0.5 + r())).toFixed(2)].join(","));
    }
    const p = await run(`${lines.join("\n")}\n`);
    expect(texts(p).some((t) => /arithmetic/.test(t))).toBe(false);
  });
});

describe("weak but significant links", () => {
  function pairCsv(rho, n = 800, discrete = false) {
    const r = rng(3);
    const lines = ["effort,result,units"];
    for (let i = 0; i < n; i++) {
      const x = normal(r);
      const y = rho * x + Math.sqrt(1 - rho * rho) * normal(r);
      lines.push(discrete ? [Math.round(x), Math.round(y), 1 + (i % 7)].join(",") : [x.toFixed(3), y.toFixed(3), 1 + (i % 7)].join(","));
    }
    return `${lines.join("\n")}\n`;
  }

  it("says weak link, never chance, and keeps a scatter for continuous columns", async () => {
    const p = await run(pairCsv(-0.25));
    const link = texts(p).find((t) => /^Weak link/.test(t));
    expect(link).toMatch(/statistically detectable/);
    expect(link).toMatch(/only about \d+(\.\d+)?% of the variation/);
    expect(texts(p).some((t) => /chance/.test(t))).toBe(false);
    const sc = find(p, "scatter");
    expect(sc.type).toBe("scatter");
    expect(sc.insight).toMatch(/\(a weak link\)/);
    expect(sc.insight).not.toMatch(/chance/);
    expect(p.heroSection).not.toBe("scatter");
  });

  it("a strong link is still called linked and may be the hero", async () => {
    const p = await run(pairCsv(0.8));
    expect(texts(p).some((t) => /^Linked: higher/.test(t))).toBe(true);
    expect(find(p, "scatter").insight).toMatch(/each extra/);
  });

  it("no link at all is not drawn as a scatter", async () => {
    const p = await run(pairCsv(0.0));
    expect(find(p, "scatter")).toBeUndefined();
    expect(texts(p).some((t) => /^Linked|^Weak link/.test(t))).toBe(false);
  });

  it("two discrete axes with a weak link get no overplotted scatter", async () => {
    const p = await run(pairCsv(-0.25, 800, true));
    const sc = find(p, "scatter");
    expect(sc === undefined || sc.type !== "scatter").toBe(true);
  });

  it("two discrete axes with a strong link become a count grid", async () => {
    const p = await run(pairCsv(0.85, 900, true));
    const grid = find(p, "scatter");
    expect(grid.type).toBe("heatmap");
    expect(grid.scale).toBe("sequential");
    expect(grid.values.flat().filter((v) => v !== null).reduce((a, b) => a + b, 0)).toBe(900);
    expect(grid.rows.length).toBeGreaterThan(2);
  });
});

describe("epoch timestamps", () => {
  it("a ts column in epoch seconds is the time axis of an ndjson log", async () => {
    const r = rng(2);
    const lines = [];
    for (let i = 0; i < 1500; i++) lines.push(JSON.stringify({ ts: 1700000000 + i * 61, level: r() < 0.2 ? "ERROR" : "INFO", ms: Math.round(r() * 200) }));
    const p = await run(new File([lines.join("\n")], "events.ndjson"));
    const line = find(p, "time-series");
    expect(line.xType).toBe("time");
    expect(line.xLabel).toBe("ts");
    expect(find(p, "scatter")).toBeUndefined();
    expect(sections(p).some((s) => s.type === "histogram" && s.title === "ts")).toBe(false);
  });

  it("an unnamed, never-decreasing epoch clock is recognised too", async () => {
    const lines = ["clock,value"];
    for (let i = 0; i < 400; i++) lines.push(`${1700000000 + i * 3600},${10 + (i % 17)}`);
    const p = await run(`${lines.join("\n")}\n`);
    expect(find(p, "time-series")).toBeTruthy();
  });

  it("an ordinary counter that is not in the epoch range stays a number", async () => {
    const lines = ["seq,value"];
    for (let i = 0; i < 400; i++) lines.push(`${5000 + i * 3},${10 + (i % 17)}`);
    const p = await run(`${lines.join("\n")}\n`);
    expect(find(p, "time-series")).toBeUndefined();
  });
});

describe("stock measures", () => {
  function budgetCsv() {
    const lines = ["Month,Department,Budget,Actual,Headcount"];
    const r = rng(9);
    for (let m = 0; m < 24; m++) {
      const date = `${2024 + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01`;
      for (const d of ["Eng", "Sales", "Ops"]) lines.push([date, d, Math.round(40000 + r() * 30000), Math.round(40000 + r() * 30000), Math.round(10 + r() * 20)].join(","));
    }
    return `${lines.join("\n")}\n`;
  }

  it("headcount is averaged and never the main measure when money columns exist", async () => {
    const p = await run(budgetCsv());
    const kpi = find(p, "kpis").items.find((k) => /Budget|Actual/.test(k.label));
    expect(kpi).toBeTruthy();
    expect(find(p, "kpis").items.some((k) => /Total Headcount/.test(k.label))).toBe(false);
    expect(find(p, "time-series").title).toMatch(/Budget|Actual/);
  });

  it("when headcount is all there is, it is averaged and labelled so", async () => {
    const lines = ["month,headcount"];
    for (let m = 0; m < 24; m++) lines.push(`${2024 + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01,${100 + m * 2}`);
    const p = await run(`${lines.join("\n")}\n`);
    expect(find(p, "time-series").title).toMatch(/^Average headcount per month/);
  });
});

describe("csv footer total rows", () => {
  const body = (n) => Array.from({ length: n }, (_, i) => `${i + 1};${10 + i};${(i % 5) + 1}`);

  it("drops a Summe row and says so", async () => {
    const rows = body(50);
    const p = await run(`id;amount;qty\n${rows.join("\n")}\nSumme;1725;150\n`);
    expect(p.subtitle).toMatch(/50 rows/);
    expect(p.notes.some((n) => /1 total row at the bottom \("Summe"\) was left out/.test(n))).toBe(true);
  });

  it("drops a row of delimiters after the label as well", async () => {
    const p = await run(`id;amount;qty\n${body(40).join("\n")}\nSumme;;\n`);
    expect(p.subtitle).toMatch(/40 rows/);
  });

  it("keeps a real row whose first cell merely starts with Total", async () => {
    const p = await run(`customer;region;amount\n${body(30).map((r, i) => `C${i};N;${i}`).join("\n")}\nTotal Wine Market;North;40\n`);
    expect(p.subtitle).toMatch(/31 rows/);
    expect(p.notes.some((n) => /total row/.test(n))).toBe(false);
  });

  it("tiny files are untouched", async () => {
    const p = await run("a;b\n1;2\n3;4\n");
    expect(p.subtitle).toMatch(/2 rows/);
  });
});

describe("first-screen design fields", () => {
  it("quality gauge is low priority, a hero is named, focus marks the peak", async () => {
    const p = await run(ordersCsv(600));
    const gauge = find(p, "quality-gauge");
    expect(gauge.priority).toBe("low");
    expect(find(p, "quality-score").priority).toBeUndefined();
    expect(p.tabs[0].sections.map((s) => s.id).indexOf("quality-gauge")).toBe(p.tabs[0].sections.length - 1);
    expect(p.tabs[0].sections[0].id).toBe("kpis");
    const hero = p.tabs[0].sections.find((s) => s.id === p.heroSection);
    expect(hero).toBeTruthy();
    expect(["line", "histogram", "bar", "scatter", "heatmap"]).toContain(hero.type);
  });

  it("focus only where there is a finding", async () => {
    const lines = ["segment,amount"];
    for (let i = 0; i < 300; i++) lines.push(`${["a", "b", "c", "d"][i % 4]},${i}`);
    const even = await run(`${lines.join("\n")}\n`);
    expect(find(even, "col-0").focus).toBeUndefined();
    const lead = ["segment,amount", ...Array.from({ length: 300 }, (_, i) => `${i % 3 === 0 ? "b" : "a"},${i}`)];
    const p = await run(`${lead.join("\n")}\n`);
    expect(find(p, "col-0").focus).toEqual({ index: 0, label: "a" });
  });

  it("the column-type donut names the leading type", async () => {
    const p = await run(ordersCsv(100));
    expect(find(p, "column-types").centerLabel).toMatch(/^\d+% \w/);
  });

  it("sections sort the strongest finding first: events before plain cards", async () => {
    const r = rng(2);
    const lines = [];
    for (let i = 0; i < 1500; i++) lines.push(JSON.stringify({ ts: 1700000000 + i * 61, level: r() < 0.2 ? "ERROR" : "INFO", ms: Math.round(r() * 200) }));
    const p = await run(new File([lines.join("\n")], "events.ndjson"));
    const ids = p.tabs[0].sections.map((s) => s.id);
    expect(ids.indexOf("time-series")).toBeLessThan(ids.indexOf("events-by-class"));
    expect(ids.indexOf("events-by-class")).toBeLessThan(ids.indexOf("col-2"));
  });
});

describe("json streaming", () => {
  const records = (chunks) => {
    const sp = createRecordSplitter();
    return chunks.flatMap((c) => sp.feed(c)).map((r) => JSON.parse(r));
  };

  it("splits an array of objects across any chunk boundary, with braces and escapes inside strings", () => {
    const text = JSON.stringify([{ a: 1, s: 'he said "}{" \\' }, { a: 2, nested: { x: [1, { y: "]" }] } }, { a: 3 }], null, 1);
    const whole = records([text]);
    expect(whole).toHaveLength(3);
    expect(whole[0].s).toBe('he said "}{" \\');
    for (let cut = 1; cut < text.length; cut += 7) expect(records([text.slice(0, cut), text.slice(cut)])).toEqual(whole);
    expect(records(text.split(""))).toEqual(whole);
  });

  it("reports a record that never closes", () => {
    const sp = createRecordSplitter();
    expect(sp.feed('[{"a":1},{"a":2')).toHaveLength(1);
    expect(sp.unfinished).toBeGreaterThan(0);
  });

  it("recognises only arrays of objects", () => {
    expect(opensObjectArray('\uFEFF  [\n {"a":1}')).toBe(true);
    expect(opensObjectArray('[[1,2],[3,4]]')).toBe(false);
    expect(opensObjectArray('{"data":[{"a":1}]}')).toBe(false);
  });

  it("a big array is streamed and gives the same table as a small one", async () => {
    const rows = Array.from({ length: 70000 }, (_, i) => ({ id: i, city: ["Rome", "Siena", "Oslo"][i % 3], amount: (i % 97) + 0.5, note: "x".repeat(100) }));
    const text = JSON.stringify(rows);
    expect(text.length).toBeGreaterThan(8 * 1024 * 1024);
    const big = await run(new File([text], "big.json"));
    expect(big.subtitle).toMatch(/^JSON · 70,000 rows · 4 columns/);
    const small = await run(new File([JSON.stringify(rows.slice(0, 500))], "small.json"));
    expect(small.subtitle).toMatch(/^JSON · 500 rows · 4 columns/);
    expect(find(big, "col-1").data.map((d) => d.label).sort()).toEqual(find(small, "col-1").data.map((d) => d.label).sort());
  }, 30000);
});

describe("distinct tracking", () => {
  it("KeyCounter tells apart keys with the same hash and keeps insertion order", () => {
    const kc = new KeyCounter();
    kc.add("a", 7);
    kc.add("b", 7);
    kc.find("a", 7).count++;
    expect([...kc]).toEqual([["a", 2], ["b", 1]]);
    expect(kc.find("c", 7)).toBeUndefined();
    expect(kc.size).toBe(2);
    expect(kc.get("a")).toBeUndefined();
  });

  it("counts exactly below the cap and estimates above it", () => {
    const acc = new ColumnAcc("c", { maxDistinct: 1000 });
    for (let i = 0; i < 5000; i++) acc.add(`key${i % 800}`);
    expect(acc.distinct).toBe(800);
    expect(acc.map.get("key5")).toBe(7);
    const big = new ColumnAcc("c", { maxDistinct: 1000 });
    for (let i = 0; i < 20000; i++) big.add(`key${i}`);
    expect(big.overflow).toBe(true);
    expect(Math.abs(big.distinct - 20000) / 20000).toBeLessThan(0.05);
  });
});
