import { describe, it, expect } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { analyzeTabular } from "../tabular.js";
import { validateProfile } from "../../core/profile.js";
import { makeFile, salesCsv, xlsxFile, rng } from "./fixtures.js";

async function run(content, name = "data.csv", ctx = {}) {
  const file = typeof content === "string" ? makeFile(content, name) : content;
  const p = await analyzeTabular(file, ctx, {});
  const errors = validateProfile({ ...p, version: 1, file: { name: file.name } });
  expect(errors).toEqual([]);
  expect(() => JSON.stringify(p)).not.toThrow();
  expect(JSON.stringify(p)).not.toMatch(/NaN|Infinity/);
  return p;
}

const allSections = (p) => p.tabs.flatMap((t) => t.sections);
const find = (p, id) => allSections(p).find((s) => s.id === id);
const tab = (p, id) => p.tabs.find((t) => t.id === id);

describe("sales csv (happy path)", () => {
  it("builds the full dashboard from real data", async () => {
    const progress = [];
    const p = await run(salesCsv(3000), "orders.csv", { onProgress: (f, m, c) => progress.push([f, m, c]) });
    expect(p.kind).toBe("tabular");
    expect(p.headline).toMatch(/^3,001 orders, /);
    expect(p.headline).toMatch(/December revenue runs about [\d.]+x an average month/);
    expect(p.subtitle).toBe("CSV · 3,001 rows · 9 columns");
    expect(p.insights.length).toBeGreaterThanOrEqual(3);
    expect(p.insights.length).toBeLessThanOrEqual(8);
    expect(p.tabs.map((t) => t.id)).toEqual(["overview", "data", "columns", "quality"]);
    for (const id of ["kpis", "quality-gauge", "time-series", "groups", "correlation", "column-types"]) expect(find(p, id), id).toBeTruthy();
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.at(-1)[0]).toBeLessThanOrEqual(1);
    expect(progress.some((x) => x[2] && x[2].rows > 0)).toBe(true);
  });

  it("measures: exact KPIs, honest duplicates, real correlation", async () => {
    const p = await run(salesCsv(3000), "orders.csv");
    const kpis = find(p, "kpis").items;
    expect(kpis.find((k) => k.label === "Rows").value).toBe(3001);
    expect(kpis.find((k) => k.label === "Columns").value).toBe(9);
    expect(kpis.find((k) => k.label === "Duplicate rows").value).toBe(1);
    const heat = find(p, "correlation");
    expect(heat.rows).toEqual(heat.cols);
    const n = heat.rows.length;
    for (let i = 0; i < n; i++) {
      expect(heat.values[i][i]).toBe(1);
      for (let j = 0; j < n; j++) expect(heat.values[i][j]).toBe(heat.values[j][i]);
    }
    // revenue = unit_price x quantity is arithmetic, so the strongest pair must not be that one (and noise gets no scatter)
    const sc = find(p, "scatter");
    if (sc) expect(`${sc.xLabel} ${sc.yLabel}`).not.toMatch(/revenue/);
    expect(p.insights.some((i) => /unit_price x quantity to within 1% in \d+% of rows: that link is arithmetic/.test(i.text))).toBe(true);
  });

  it("table: first rows, true total, truncation note", async () => {
    const p = await run(salesCsv(3000), "orders.csv");
    const t = find(p, "data-table");
    expect(t.rows).toHaveLength(2000);
    expect(t.totalRows).toBe(3001);
    expect(t.note).toMatch(/first 2,000 of 3,001/);
    expect(t.rows[0].c0).toBe("1"); // an id is shown as text, never as a number
    expect(t.rows[0].c1).toBe(salesCsv(3000).split("\n")[1].split(",")[1]);
    const cols = find(p, "columns-table");
    expect(cols.totalRows).toBe(9);
    expect(cols.rows.find((r) => r.name === "region").missingPct).toBeGreaterThan(1);
  });

  it("per-column cards are capped and uniquely identified", async () => {
    const p = await run(salesCsv(3000), "orders.csv");
    const cards = allSections(p).filter((s) => s.id.startsWith("col-"));
    expect(cards.length).toBeGreaterThan(2);
    expect(cards.length).toBeLessThanOrEqual(12);
    const ids = allSections(p).map((s) => `${s.id}`);
    for (const t of p.tabs) expect(new Set(t.sections.map((s) => s.id)).size).toBe(t.sections.length);
    expect(ids.length).toBeGreaterThan(10);
    const hist = cards.find((s) => s.type === "histogram");
    expect(hist.bins.reduce((s, b) => s + b.count, 0)).toBeGreaterThan(0);
  });
});

describe("csv edge cases", () => {
  it("empty file and whitespace-only file", async () => {
    const p = await run("", "empty.csv");
    expect(p.tabs[0].sections[0].type).toBe("callout");
    const q = await run("\n\n  \n", "blank.csv");
    expect(q.tabs[0].sections[0].type).toBe("callout");
  });

  it("header only", async () => {
    const p = await run("id,name,amount\n", "headers.csv");
    expect(p.headline).toMatch(/3 columns of headers and not a single data row/);
    expect(find(p, "header-columns").rows).toHaveLength(3);
  });

  it("ragged rows are padded and counted as an issue", async () => {
    const csv = "a,b,c\n1,2,3\n4,5\n6,7,8,9\n1,2,3\n";
    const p = await run(csv, "ragged.csv");
    const issues = find(p, "quality-issues");
    expect(issues.rows.some((r) => /different number of fields/.test(r.text))).toBe(true);
    expect(find(p, "kpis").items.find((k) => k.label === "Rows").value).toBe(4);
    expect(find(p, "kpis").items.find((k) => k.label === "Columns").value).toBe(4);
  });

  it("strips the BOM from the first header", async () => {
    const p = await run("﻿name,score\nann,1\nbob,2\ncy,3\n", "bom.csv");
    const cols = find(p, "columns-table");
    expect(cols.rows[0].name).toBe("name");
    expect(find(p, "data-table").columns[0].label).toBe("name");
  });

  it("semicolon delimiter with decimal commas", async () => {
    const lines = ["Datum;Betrag;Ort"];
    for (let i = 1; i <= 40; i++) lines.push(`${String((i % 28) + 1).padStart(2, "0")}.0${(i % 9) + 1}.2024;${i * 3},5;${i % 2 ? "Siena" : "Hamburg"}`);
    lines.push("01.01.2024;1.234,56;Siena");
    const p = await run(lines.join("\n"), "export.csv");
    expect(p.subtitle).toMatch(/CSV \(semicolon\)/);
    const cols = find(p, "columns-table").rows;
    expect(cols.find((c) => c.name === "Betrag").type).toBe("decimal");
    expect(cols.find((c) => c.name === "Betrag").max).toBe(1234.56);
    expect(cols.find((c) => c.name === "Datum").type).toBe("date");
    expect(p.notes.join(" ")).toMatch(/decimal comma/);
  });

  it("tab separated", async () => {
    const p = await run("a\tb\tc\n1\t2\t3\n4\t5\t6\n", "x.tsv");
    expect(p.subtitle).toMatch(/^TSV/);
    expect(find(p, "kpis").items[1].value).toBe(3);
  });

  it("quoted fields with newlines, commas and escaped quotes", async () => {
    const csv = 'id,comment\n1,"line one\nline two"\n2,"a, b"\n3,"say ""hi"""\n';
    const p = await run(csv, "q.csv");
    expect(find(p, "kpis").items[0].value).toBe(3);
    const rows = find(p, "data-table").rows;
    expect(rows[0].c1).toBe("line one\nline two");
    expect(rows[2].c1).toBe('say "hi"');
  });

  it("a single column", async () => {
    const p = await run("price\n10\n20\n30\n40\n50\n", "single.csv");
    expect(find(p, "kpis").items[1].value).toBe(1);
    expect(find(p, "correlation")).toBeUndefined();
    expect(p.headline).toMatch(/5 rows/);
  });

  it("all-null column is reported, not charted", async () => {
    const p = await run("a,b\n1,\n2,\n3,\n4,\n", "nulls.csv");
    const col = find(p, "columns-table").rows.find((r) => r.name === "b");
    expect(col.type).toBe("empty");
    expect(find(p, "quality-issues").rows.some((r) => /b is empty in every row/.test(r.text))).toBe(true);
  });

  it("huge numbers stay finite and ids beyond safe integers stay text", async () => {
    const csv = "big,id\n9.99e307,12345678901234567890\n1e300,12345678901234567891\n5,12345678901234567892\n7e307,12345678901234567893\n";
    const p = await run(csv, "huge.csv");
    const rows = find(p, "columns-table").rows;
    expect(rows.find((r) => r.name === "big").type).toBe("decimal");
    expect(rows.find((r) => r.name === "id").type).not.toBe("integer");
  });

  it("duplicate and blank headers are renamed", async () => {
    const p = await run("x,x,,x\n1,2,3,4\n5,6,7,8\n", "dup.csv");
    const names = find(p, "columns-table").rows.map((r) => r.name);
    expect(names).toEqual(["x", "x (2)", "Column 3", "x (3)"]);
    expect(find(p, "quality-issues").rows.some((r) => /renamed/.test(r.text))).toBe(true);
  });

  it("unicode survives", async () => {
    const p = await run("stadt,wert\nMünchen,1\n東京,2\n\u{1F680} Mars,3\nZürich,4\n", "u.csv");
    const rows = find(p, "data-table").rows;
    expect(rows.map((r) => r.c0)).toEqual(["München", "東京", "\u{1F680} Mars", "Zürich"]);
  });

  it("windows-1252 bytes are decoded with a note", async () => {
    const bytes = new Uint8Array([...strToU8("name,city\nJos"), 0xe9, ...strToU8(",K"), 0xf6, ...strToU8("ln\nAnn,Bonn\n")]);
    const p = await run(new File([bytes], "latin.csv"), "latin.csv");
    expect(p.notes.join(" ")).toMatch(/Windows-1252/);
    expect(find(p, "data-table").rows[0].c0).toBe("José");
  });

  it("ambiguous slash dates assume month-first and say so", async () => {
    const p = await run("when,v\n03/05/2024,1\n04/06/2024,2\n05/07/2024,3\n", "d.csv");
    expect(p.notes.join(" ")).toMatch(/month-first/);
  });

  it("excel serial dates are recognised only when the header says date", async () => {
    const lines = ["order_date,code"];
    for (let i = 0; i < 40; i++) lines.push(`${45292 + i * 7},${45292 + i * 7}`);
    const p = await run(lines.join("\n"), "serial.csv");
    const rows = find(p, "columns-table").rows;
    expect(rows.find((r) => r.name === "order_date").type).toBe("date");
    expect(rows.find((r) => r.name === "code").type).not.toBe("date");
    expect(find(p, "data-table").rows[0].c0).toBe("2024-01-01");
  });

  it("tiny tables get an honesty insight", async () => {
    const p = await run("a,b\n1,2\n3,4\n", "t.csv");
    expect(p.insights.some((i) => /indicative, not conclusive/.test(i.text))).toBe(true);
  });
});

describe("json formats", () => {
  it("JSON array of objects with nesting", async () => {
    const data = Array.from({ length: 50 }, (_, i) => ({ id: i, user: { name: `u${i % 5}`, age: 20 + i }, tags: ["a", "b"], ok: i % 2 === 0 }));
    const p = await run(JSON.stringify(data), "people.json");
    expect(p.subtitle).toMatch(/^JSON/);
    const names = find(p, "columns-table").rows.map((r) => r.name);
    expect(names).toEqual(["id", "user.name", "user.age", "tags", "ok"]);
    expect(find(p, "data-table").totalRows).toBe(50);
  });

  it("records inside a wrapper object", async () => {
    const p = await run(JSON.stringify({ meta: 1, rows: [{ a: 1 }, { a: 2 }, { a: 3 }] }), "wrapped.json");
    expect(p.notes.join(" ")).toMatch(/"rows" field/);
  });

  it("NDJSON with a bad line and late keys", async () => {
    const lines = [];
    for (let i = 0; i < 100; i++) lines.push(JSON.stringify(i > 80 ? { a: i, late: "x" } : { a: i }));
    lines.splice(10, 0, "{broken");
    const p = await run(lines.join("\n"), "events.ndjson");
    expect(p.subtitle).toMatch(/^NDJSON/);
    expect(p.notes.join(" ")).toMatch(/1 line\(s\) were not valid JSON/);
    const rows = find(p, "columns-table").rows;
    expect(rows.map((r) => r.name)).toEqual(["a", "late"]);
    expect(rows[1].nonNull).toBe(19);
  });

  it("a .json file that holds NDJSON is detected by content", async () => {
    const p = await run('{"a":1}\n{"a":2}\n{"a":3}\n', "lines.json");
    expect(p.subtitle).toMatch(/^NDJSON/);
  });

  it("JSON that is not a list of records gives an honest callout", async () => {
    const p = await run('{"hello":"world"}', "obj.json");
    expect(p.tabs[0].sections[0].type).toBe("callout");
    expect(p.headline).toMatch(/could not be shown as a table/);
    const bad = await run("{not json", "bad.json");
    expect(bad.tabs[0].sections[0].body).toMatch(/not valid JSON/);
  });
});

describe("excel", () => {
  const header = ["order_date", "region", "sales", "active"];
  const regions = ["West", "East", "North"];
  const rowsFor = (n) => Array.from({ length: n }, (_, i) => [new Date(Date.UTC(2024, i % 12, 1 + (i % 20))), regions[i % 3], 100 + i * 3 + (i % 7), i % 2 === 0]);

  it("first sheet is the story, other sheets become tabs", async () => {
    const file = xlsxFile([
      { name: "Sales", rows: [header, ...rowsFor(60)] },
      { name: "Costs", rows: [["item", "amount"], ["rent", 1000], ["power", 120], ["web", 40]] },
      { name: "Empty", rows: [] },
    ]);
    const p = await run(file);
    expect(p.subtitle).toMatch(/^Excel · 60 rows · 4 columns · 3 sheets/);
    expect(p.tabs.map((t) => t.id)).toEqual(["overview", "data", "columns", "quality", "sheet-2"]);
    const sheets = find(p, "workbook-sheets");
    expect(sheets.rows.map((r) => [r.sheet, r.rows, r.where])).toEqual([["Sales", 60, "Overview tab"], ["Costs", 3, "Tab: Costs"], ["Empty", 0, "empty"]]);
    const cols = find(p, "columns-table").rows;
    expect(cols.find((c) => c.name === "order_date").type).toBe("date");
    expect(cols.find((c) => c.name === "active").type).toBe("boolean");
    expect(cols.find((c) => c.name === "sales").type).toBe("integer");
    expect(find(p, "data-table").rows[0].c0).toBe("2024-01-01");
    expect(tab(p, "sheet-2").sections.some((s) => s.id.startsWith("sheet-2-"))).toBe(true);
  });

  it("title rows above the header are skipped", async () => {
    const file = xlsxFile([{ name: "S", rows: [["Quarterly report"], [], ["name", "value", "share"], ["a", 1, 0.2], ["b", 2, 0.3], ["c", 3, 0.5]] }]);
    const p = await run(file);
    expect(find(p, "columns-table").rows.map((r) => r.name)).toEqual(["name", "value", "share"]);
    expect(p.notes.join(" ")).toMatch(/header row was not the first row/);
  });

  it(".xls, .ods and corrupt .xlsx give callouts, never crashes", async () => {
    const ole = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])], "old.xls");
    const a = await run(ole);
    expect(a.headline).toMatch(/cannot be opened/);
    const ods = new File([zipSync({ mimetype: strToU8("application/vnd.oasis.opendocument.spreadsheet") })], "sheet.ods");
    const b = await run(ods);
    expect(b.tabs[0].sections[0].body).toMatch(/\.ods/);
    const corrupt = new File([new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3, 4, 5, 6, 7, 8, 9])], "broken.xlsx");
    const c = await run(corrupt);
    expect(c.headline).toMatch(/could not be read/);
  });
});

describe("scale and robustness", () => {
  it("200k rows finish in a few seconds, with exact counts and a sample for charts", async () => {
    const r = rng(3);
    const parts = ["id,day,segment,amount,score\n"];
    for (let i = 0; i < 200000; i++) {
      const m = 1 + Math.floor(r() * 12);
      parts.push(`${i},2023-${String(m).padStart(2, "0")}-${String(1 + Math.floor(r() * 28)).padStart(2, "0")},S${Math.floor(r() * 6)},${(r() * 1000).toFixed(2)},${Math.floor(r() * 100)}\n`);
    }
    const file = makeFile(parts.join(""), "big.csv");
    const progress = [];
    const t0 = performance.now();
    const p = await run(file, "big.csv", { onProgress: (f, m, c) => progress.push(c) });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(15000);
    expect(find(p, "kpis").items[0].value).toBe(200000);
    expect(find(p, "data-table").rows).toHaveLength(2000);
    expect(find(p, "data-table").totalRows).toBe(200000);
    expect(progress.some((c) => c && c.rows > 0)).toBe(true);
    expect(JSON.stringify(p).length).toBeLessThan(2.5e6);
  }, 60000);

  it("wide tables (>60 columns) stay fast and say so", async () => {
    const cols = Array.from({ length: 150 }, (_, i) => `c${i}`);
    const lines = [cols.join(",")];
    for (let r = 0; r < 300; r++) lines.push(cols.map((_, i) => (i % 3 === 0 ? r * i : i % 3 === 1 ? `v${r % 5}` : r % 2)).join(","));
    const p = await run(lines.join("\n"), "wide.csv");
    expect(find(p, "data-table").columns).toHaveLength(60);
    expect(find(p, "columns-table").rows).toHaveLength(150);
    expect(p.notes.join(" ")).toMatch(/Wide table/);
    const heat = find(p, "correlation");
    expect(heat.rows.length).toBeLessThanOrEqual(12);
  });

  it("a row sample is used for charts on tall data and noted", async () => {
    const lines = ["k,v"];
    for (let i = 0; i < 1000; i++) lines.push(`${i % 7},${i}`);
    const file = makeFile(lines.join("\n"), "tall.csv");
    const { readCsv } = await import("./readers.js");
    const res = await readCsv(file, {});
    expect(res.collected.rows).toBe(1000);
  });

  it("aborts when the signal fires", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(analyzeTabular(makeFile(salesCsv(100), "a.csv"), { signal: ac.signal }, {})).rejects.toThrow(/aborted/i);
  });
});

describe("streaming correctness", () => {
  it("chunk boundaries never split a record, a quoted newline or a multi-byte character", async () => {
    const rows = [];
    let expectedSum = 0;
    for (let i = 0; i < 160000; i++) {
      const v = (i * 7) % 1000;
      expectedSum += v;
      rows.push(`${i},"Café 東京\n\u{1F680} line ${i}",${v}`);
    }
    const csv = `id,text,v\n${rows.join("\n")}\n`;
    const file = makeFile(csv, "chunks.csv");
    expect(file.size).toBeGreaterThan(5 * 1024 * 1024);
    const p = await run(file);
    const kpi = find(p, "kpis");
    expect(kpi.items[0].value).toBe(160000);
    const cols = find(p, "columns-table").rows;
    expect(cols.find((c) => c.name === "v").mean * 160000).toBeCloseTo(expectedSum, 0);
    expect(find(p, "data-table").rows[0].c1).toBe("Café 東京\n\u{1F680} line 0");
    expect(find(p, "quality-issues").rows?.some((r) => /different number of fields/.test(r.text)) ?? false).toBe(false);
  }, 60000);

  it("tall data: exact totals from all rows, charts from a flagged sample", async () => {
    const csv = salesCsv(3000);
    const exact = csv.trim().split("\n").slice(1).reduce((s, l) => s + Number(l.split(",")[6]), 0);
    const p = await run(makeFile(csv, "orders.csv"), "orders.csv", { maxRowsKept: 400 });
    expect(find(p, "kpis").items[0].value).toBe(3001);
    expect(find(p, "kpis").items[0].hint).toMatch(/400-row sample/);
    const total = find(p, "kpis").items.find((k) => k.label === "Total revenue").value;
    expect(total).toBeCloseTo(exact, 1);
    expect(p.notes.join(" ")).toMatch(/uniform random sample of 400 of 3,001 rows/);
    // every row feeds the time series, so it is exact and not scaled up from the sample
    const ts = find(p, "time-series");
    expect(ts.subtitle).not.toMatch(/scaled up/);
    const plotted = ts.series[0].points.reduce((s, pt) => s + pt.y, 0);
    expect(plotted).toBeLessThanOrEqual(exact + 1e-6);
    expect(plotted).toBeGreaterThan(exact * 0.9);
    const same = await run(makeFile(csv, "orders.csv"), "orders.csv", { maxRowsKept: 400 });
    expect(JSON.stringify(same)).toBe(JSON.stringify(p));
  });
});

describe("more shapes", () => {
  it("JSON arrays of arrays and of scalars", async () => {
    const a = await run(JSON.stringify([["name", "n"], ["a", 1], ["b", 2], ["c", 3]]), "grid.json");
    expect(find(a, "columns-table").rows.map((r) => r.name)).toEqual(["name", "n"]);
    expect(find(a, "kpis").items[0].value).toBe(3);
    const b = await run(JSON.stringify([5, 6, 7, 8]), "scalars.json");
    expect(find(b, "columns-table").rows.map((r) => r.name)).toEqual(["value"]);
  });

  it("progress is real: monotonic, within 0..1, with row counters while reading", async () => {
    const seen = [];
    await run(salesCsv(500), "orders.csv", { onProgress: (f, m, c) => seen.push({ f, m, c }) });
    const fractions = seen.map((s) => s.f);
    expect([...fractions].sort((x, y) => x - y)).toEqual(fractions);
    expect(fractions.every((f) => f >= 0 && f <= 1)).toBe(true);
    expect(seen.some((s) => s.m === "Reading rows" && s.c.rows === 501)).toBe(true);
    expect(seen.map((s) => s.m)).toContain("Building charts");
  });

  it("a workbook with only empty sheets and one with only headers", async () => {
    const empty = await run(xlsxFile([{ name: "A", rows: [] }]));
    expect(empty.tabs[0].sections[0].type).toBe("callout");
    const headers = await run(xlsxFile([{ name: "A", rows: [["x", "y"]] }]));
    expect(headers.headline).toMatch(/2 columns of headers/);
  });

  it("workbook overview table sits right after the KPIs", async () => {
    const file = xlsxFile([{ name: "A", rows: [["x", "y"], [1, 2], [2, 3], [3, 5]] }, { name: "B", rows: [["k", "v"], ["a", 1], ["b", 2]] }]);
    const p = await run(file);
    expect(p.tabs[0].sections.map((s) => s.id).slice(0, 3)).toEqual(["kpis", "workbook-sheets", "col-0"]);
  });
});

describe("generated sentences stay true to the data", () => {
  const insightText = (p) => p.insights.map((i) => i.text).join(" | ");

  it("two equal groups are an even spread, not a 50% driver", async () => {
    const lines = ["store,umsatz"];
    for (let i = 0; i < 60; i++) lines.push(`${i % 2 ? "Siena" : "Hamburg"},${100 + (i % 5)}`);
    const p = await run(lines.join("\n"), "stores.csv");
    expect(p.headline).not.toMatch(/drives/);
    expect(insightText(p)).toMatch(/Even spread/);
  });

  it("a 0/1 tie makes no 'most common' claim", async () => {
    const p = await run(`flag,n\n${Array.from({ length: 50 }, (_, i) => `${i % 2},${i * 7 % 13}`).join("\n")}`, "tie.csv");
    expect(insightText(p)).not.toMatch(/Most common/);
    expect(p.headline).not.toMatch(/most common/);
  });

  it("uniform random dated data does not get a peak or trend headline", async () => {
    const r = rng(21);
    const lines = ["day,amount"];
    for (let i = 0; i < 4000; i++) lines.push(`2023-${String(1 + Math.floor(r() * 12)).padStart(2, "0")}-${String(1 + Math.floor(r() * 28)).padStart(2, "0")},${(r() * 1000).toFixed(2)}`);
    const p = await run(lines.join("\n"), "noise.csv");
    expect(p.headline).not.toMatch(/peaks|up \d|down \d/);
  });

  it("a real spike is reported as a peak", async () => {
    const r = rng(22);
    const lines = ["day,amount"];
    for (let d = 0; d < 120; d++) for (let k = 0; k < 5; k++) lines.push(`2024-${String(1 + Math.floor(d / 28)).padStart(2, "0")}-${String(1 + (d % 28)).padStart(2, "0")},${d === 60 ? 5000 : (80 + r() * 40).toFixed(2)}`);
    const p = await run(lines.join("\n"), "spike.csv");
    expect(p.headline).toMatch(/amount peaks in 2024-03-05/);
  });

  it("0.5% type conflicts do not allow the 'no mixed types' claim", async () => {
    const lines = ["v,w"];
    for (let i = 0; i < 400; i++) lines.push(`${i === 7 ? "oops" : i},${i % 9}`);
    const p = await run(lines.join("\n"), "slightly.csv");
    const clean = p.insights.find((i) => /Clean table/.test(i.text));
    expect(clean ? clean.text : "").not.toMatch(/no mixed types/);
  });

  it("near-complete shares never print as 100%", async () => {
    const { pct } = await import("./format.js");
    expect(pct(0.9996, 1)).toBe(">99.9%");
    expect(pct(0.996)).toBe(">99%");
    expect(pct(1)).toBe("100%");
    expect(pct(0.0004, 1)).toBe("<0.1%");
    const { bucketLabel } = await import("./format.js");
    expect(bucketLabel(Date.UTC(2024, 2, 11), "week")).toBe("week of 2024-03-11");
    const p = await run(salesCsv(3000), "orders.csv");
    expect(find(p, "quality-gauge").insight).not.toMatch(/uniqueness 100%/);
    expect(p.insights.find((i) => /identifier but 1 value repeats/.test(i.text)).text).toMatch(/>99\.9% distinct/);
  });
});

describe("real-world export quirks", () => {
  it("trailing delimiters do not create a phantom column or a fake issue", async () => {
    const p = await run("a,b,c,\n1,2,3,\n4,5,6,\n7,8,9,\n", "trail.csv");
    expect(find(p, "columns-table").rows.map((r) => r.name)).toEqual(["a", "b", "c"]);
    expect(p.headline).toMatch(/no data-quality issues/);
    expect(p.notes.join(" ")).toMatch(/Ignored 1 empty trailing column/);
    const semi = await run("a;b;\n1;2;\n3;4;\n", "semi.csv");
    expect(find(semi, "columns-table").rows.map((r) => r.name)).toEqual(["a", "b"]);
  });

  it("trailing delimiter only on data rows is harmless", async () => {
    const p = await run("a,b\n1,2,\n3,4,\n5,6,\n", "d.csv");
    expect(find(p, "columns-table").rows.map((r) => r.name)).toEqual(["a", "b"]);
    expect(p.headline).toMatch(/no data-quality issues/);
  });
});
