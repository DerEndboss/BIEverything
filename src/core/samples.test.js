import { describe, expect, it } from "vitest";
import Papa from "papaparse";
import { SAMPLES, emptyPdfBytes, makeSample, noiseBytes, salesCsvText, seededRandom } from "./samples.js";
import { detectKind } from "./detect.js";
import { KINDS } from "./profile.js";

const latin1 = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

function entropy(bytes) {
  const counts = new Array(256).fill(0);
  bytes.forEach((b) => { counts[b] += 1; });
  return -counts.reduce((s, c) => (c ? s + (c / bytes.length) * Math.log2(c / bytes.length) : s), 0);
}

describe("samples", () => {
  it("seeded random is deterministic", () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(seededRandom(8)()).not.toBe(seededRandom(7)());
  });

  it("sales.csv is a believable, stable shop dataset", () => {
    expect(salesCsvText()).toBe(salesCsvText());
    const parsed = Papa.parse(salesCsvText(), { header: true, skipEmptyLines: true });
    expect(parsed.errors).toEqual([]);
    expect(parsed.data).toHaveLength(600);
    const missing = (key) => parsed.data.filter((r) => r[key] === "").length;
    expect(missing("rating")).toBeGreaterThan(5);
    expect(missing("discount")).toBeGreaterThan(5);
    expect(missing("region")).toBeGreaterThan(0);
    const dates = parsed.data.map((r) => r.date);
    expect([...dates].sort()).toEqual(dates);
    expect(dates[0] >= "2025-01-01" && dates.at(-1) <= "2025-12-31").toBe(true);
    const revenue = parsed.data.map((r) => Number(r.revenue)).sort((a, b) => a - b);
    const median = revenue[300];
    expect(revenue.at(-1)).toBeGreaterThan(median * 50); // the one bulk order
    expect(new Set(parsed.data.map((r) => r.order_id)).size).toBe(600);
  });

  it("empty.pdf is structurally valid: every xref offset points at its object", () => {
    const bytes = emptyPdfBytes();
    const text = latin1(bytes);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    const xrefAt = Number(/startxref\n(\d+)/.exec(text)[1]);
    expect(text.slice(xrefAt, xrefAt + 4)).toBe("xref");
    const entries = [...text.slice(xrefAt).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    expect(entries).toHaveLength(5);
    entries.forEach((offset, i) => expect(text.slice(offset, offset + 8)).toBe(`${i + 1} 0 obj\n`));
    expect(text).not.toMatch(/\bBT\b|\bTj\b/); // no text operators at all
    expect(emptyPdfBytes()).toEqual(bytes);
  });

  it("noise.bin is 64 KB of deterministic, high entropy bytes", () => {
    const noise = noiseBytes();
    expect(noise).toHaveLength(65536);
    expect(noiseBytes()).toEqual(noise);
    expect(entropy(noise)).toBeGreaterThan(7.99);
  });

  it("makeSample returns named Files and detect accepts all of them", async () => {
    const kinds = {};
    for (const s of SAMPLES) {
      const file = makeSample(s.id);
      expect(file.name).toBe(s.name);
      expect(file.size).toBeGreaterThan(0);
      const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
      const info = await detectKind(file, head);
      expect(KINDS).toContain(info.kind);
      kinds[s.name] = info.kind;
    }
    expect(kinds).toEqual({ "sales.csv": "tabular", "empty.pdf": "pdf", "noise.bin": "binary" });
  });
});

describe("salesPlateData (the landing plate)", () => {
  it("is summed from the very rows of sales.csv", async () => {
    const { salesPlateData } = await import("./samples.js");
    const d = salesPlateData();
    const rows = Papa.parse(salesCsvText(), { header: true, skipEmptyLines: true }).data;
    expect(d.orders).toBe(rows.length);
    expect(d.months).toHaveLength(12);
    expect(d.months.reduce((s, m) => s + m.orders, 0)).toBe(rows.length);
    const total = rows.reduce((s, r) => s + Number(r.revenue), 0);
    expect(d.revenue).toBeCloseTo(total, 2);
    expect(d.months.reduce((s, m) => s + m.revenue, 0)).toBeCloseTo(total, 2);
    const max = Math.max(...d.months.map((m) => m.revenue));
    expect(d.months[d.peak].revenue).toBe(max);
    const online = rows.filter((r) => r.channel === d.topChannel).length;
    expect(d.topShare).toBeCloseTo(online / rows.length, 10);
    expect(d.topShare).toBeGreaterThan(0.3);
  });
});
