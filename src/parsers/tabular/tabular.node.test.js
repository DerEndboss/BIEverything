// @vitest-environment node
// Runs the parser without any DOM (as in a Web Worker): CSV, XLSX and JSON paths must not touch window/document.
import { describe, it, expect } from "vitest";
import { analyzeTabular } from "../tabular.js";
import { validateProfile } from "../../core/profile.js";
import { salesCsv, xlsxFile } from "./fixtures.js";

const sectionsOf = (p) => p.tabs.flatMap((t) => t.sections);

async function runNode(file) {
  expect(typeof document).toBe("undefined");
  const p = await analyzeTabular(file, {}, {});
  expect(validateProfile({ ...p, version: 1, file: { name: file.name } })).toEqual([]);
  return p;
}

describe("without a DOM", () => {
  it("csv", async () => {
    const p = await runNode(new File([salesCsv(400)], "orders.csv"));
    expect(p.headline).toMatch(/^401 orders/);
  });

  it("xlsx, with dates intact", async () => {
    const date = new Date(Date.UTC(2024, 0, 1));
    const p = await runNode(xlsxFile([{ name: "S", rows: [["when", "amount"], [date, 5], [new Date(Date.UTC(2024, 0, 2)), 7], [new Date(Date.UTC(2024, 0, 3)), 9]] }]));
    expect(sectionsOf(p).find((s) => s.id === "data-table").rows[0].c0).toBe("2024-01-01");
  });

  it("json and ndjson", async () => {
    const j = await runNode(new File([JSON.stringify([{ a: 1 }, { a: 2 }, { a: 3 }])], "x.json"));
    expect(j.subtitle).toMatch(/^JSON/);
    const n = await runNode(new File(['{"a":1}\n{"a":2}\n'], "x.ndjson"));
    expect(n.subtitle).toMatch(/^NDJSON/);
  });
});
