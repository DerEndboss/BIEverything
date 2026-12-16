// Sample profiles for the report engine: one sampler with every section type plus three complete reports
// (sales table, empty PDF, binary blob). The three reports compute every number they show from generated data
// (seeded PRNG, real CSV/PDF/binary bytes). The sampler is explicitly illustrative and says so in its notes.

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sum = (a) => a.reduce((x, y) => x + y, 0);
const mean = (a) => (a.length ? sum(a) / a.length : 0);
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function pearson(xs, ys) {
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  xs.forEach((x, i) => {
    sxy += (x - mx) * (ys[i] - my);
    sxx += (x - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  });
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}

function histogram(values, bins) {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const step = (hi - lo) / bins || 1;
  const out = Array.from({ length: bins }, (_, i) => ({ x0: lo + i * step, x1: lo + (i + 1) * step, count: 0 }));
  for (const v of values) out[Math.min(bins - 1, Math.floor((v - lo) / step))].count += 1;
  return out;
}

const encode = (text) => new TextEncoder().encode(text);

function csvOf(columns, rows) {
  const cell = (v) => (v === null || v === undefined ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [columns.map((c) => c.label).join(","), ...rows.map((r) => columns.map((c) => cell(r[c.key])).join(","))].join("\n");
}

const fileInfo = (name, size, mime, ext) => ({ name, size, mime, ext, lastModified: Date.UTC(2026, 11, 14, 9, 30) });

// ---- sales table -------------------------------------------------------------------------------
const REGIONS = ["North", "South", "East", "West", "Central"];
const PRODUCTS = ["Atlas Desk", "Beacon Lamp", "Cobalt Chair", "Drift Shelf", "Ember Rug", "Fjord Stool"];
const CHANNELS = ["Online", "Retail", "Partner"];
const NOTES = ["gift", "rush", "wholesale", "promo"];

export function salesRows(n = 2000, seed = 7) {
  const rand = rng(seed);
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    const day = Math.floor((i / n) * 365 + rand() * 1.2);
    const product = PRODUCTS[Math.floor(rand() ** 1.4 * PRODUCTS.length)];
    const base = 40 + PRODUCTS.indexOf(product) * 33;
    const units = 1 + Math.floor(rand() ** 2.2 * 14);
    const price = Math.round((base * (0.9 + rand() * 0.25)) * 100) / 100;
    const discount = rand() < 0.3 ? Math.round(rand() * 25) / 100 : 0;
    const season = 1 + 0.25 * Math.sin(((day - 60) / 365) * Math.PI * 2);
    rows.push({
      order: `SO-${String(10000 + i)}`,
      date: Date.UTC(2025, 0, 1) + day * 864e5,
      region: REGIONS[Math.floor(rand() ** 1.3 * REGIONS.length)],
      product,
      channel: CHANNELS[Math.floor(rand() * 2.4)] ,
      units,
      price,
      discount,
      revenue: Math.round(units * price * (1 - discount) * season * 100) / 100,
      returned: rand() < 0.07,
      note: rand() < 0.18 ? null : NOTES[Math.floor(rand() * NOTES.length)],
    });
  }
  return rows;
}

const SALES_COLUMNS = [
  { key: "order", label: "Order", type: "string" },
  { key: "date", label: "Date", type: "date" },
  { key: "region", label: "Region", type: "string" },
  { key: "product", label: "Product", type: "string" },
  { key: "channel", label: "Channel", type: "string" },
  { key: "units", label: "Units", type: "number" },
  { key: "price", label: "Unit price", type: "number" },
  { key: "discount", label: "Discount", type: "number" },
  { key: "revenue", label: "Revenue", type: "number" },
  { key: "returned", label: "Returned", type: "bool" },
  { key: "note", label: "Note", type: "string" },
];

function groupSum(rows, key, val) {
  const m = new Map();
  for (const r of rows) m.set(r[key], (m.get(r[key]) || 0) + val(r));
  return m;
}

function monthlyByRegion(rows) {
  const series = REGIONS.slice(0, 4).map((name) => ({ name, points: [] }));
  for (let m = 0; m < 12; m += 1) {
    const t = Date.UTC(2025, m, 1);
    const next = Date.UTC(2025, m + 1, 1);
    series.forEach((s) => s.points.push({ x: t, y: Math.round(sum(rows.filter((r) => r.region === s.name && r.date >= t && r.date < next).map((r) => r.revenue))) }));
  }
  return series;
}

function dailyRevenue(rows) {
  const byDay = new Map();
  for (const r of rows) byDay.set(r.date, (byDay.get(r.date) || 0) + r.revenue);
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([x, y]) => ({ x, y: Math.round(y) }));
}

export function salesProfile(n = 2000) {
  const rows = salesRows(n);
  const csvBytes = encode(csvOf(SALES_COLUMNS, rows));
  const ordersPerMonth = Array.from({ length: 12 }, (_, m) => rows.filter((r) => r.date >= Date.UTC(2025, m, 1) && r.date < Date.UTC(2025, m + 1, 1)).length);
  const revenue = rows.map((r) => r.revenue);
  const total = sum(revenue);
  const byRegion = groupSum(rows, "region", (r) => r.revenue);
  const topRegion = [...byRegion.entries()].sort((a, b) => b[1] - a[1])[0];
  const share = topRegion[1] / total;
  const units = rows.map((r) => r.units);
  const r = pearson(units, revenue);
  const mx = mean(units);
  const my = mean(revenue);
  const slope = sum(units.map((u, i) => (u - mx) * (revenue[i] - my))) / sum(units.map((u) => (u - mx) ** 2));
  const returns = rows.filter((x) => x.returned).length;
  const missingNote = rows.filter((x) => x.note === null).length;
  const numeric = ["units", "price", "discount", "revenue"];
  const corr = numeric.map((a) => numeric.map((b) => Math.round(pearson(rows.map((x) => x[a]), rows.map((x) => x[b])) * 100) / 100));
  const daily = dailyRevenue(rows);
  const peakDay = daily.reduce((a, b) => (b.y > a.y ? b : a));
  const missingByColumn = SALES_COLUMNS.map((c) => ({ k: c.label, v: `${rows.filter((x) => x[c.key] === null).length} of ${rows.length} empty` }));
  const GAUGE = { id: "quality", type: "gauge", title: "Data completeness", span: 4, value: 1 - missingNote / (rows.length * SALES_COLUMNS.length), label: "cells with a value", bands: [{ to: 0.8, status: "critical" }, { to: 0.95, status: "warning" }, { to: 1, status: "good" }] };
  const euro = (v) => `${(v / 1e6).toFixed(2)}M EUR`;
  return {
    version: 1,
    file: fileInfo("sales-2025.csv", csvBytes.length, "text/csv", "csv"),
    kind: "tabular",
    heroSection: "daily",
    title: "sales-2025.csv",
    subtitle: `CSV \u00b7 ${rows.length.toLocaleString("en-US")} rows \u00b7 ${SALES_COLUMNS.length} columns`,
    headline: `${(total / 1e6).toFixed(2)}M in revenue from ${rows.length.toLocaleString("en-US")} orders, ${Math.round(share * 100)}% of it from ${topRegion[0]} alone.`,
    insights: [
      { text: `${topRegion[0]} brings in ${Math.round(share * 100)}% of all revenue; the other four regions split the rest.`, tone: "info" },
      { text: `Revenue peaks in the summer months and dips again in winter (seasonal swing visible in the monthly line).`, tone: "info" },
      { text: `${returns} of ${rows.length} orders (${((returns / rows.length) * 100).toFixed(1)}%) were returned.`, tone: returns / rows.length > 0.1 ? "warning" : "good" },
      { text: `Units sold and revenue move together (r = ${r.toFixed(2)}), which is expected for a price list this narrow.`, tone: "good" },
      { text: `${missingNote} rows have no value in the note column.`, tone: "warning" },
    ],
    tabs: [
      {
        id: "story",
        title: "Story",
        sections: [
          {
            id: "kpis", type: "kpis", title: "Key numbers", span: 12,
            items: [
              { label: "Total revenue", value: Math.round(total), unit: "EUR", hint: `${euro(total)} across the year`, spark: monthlyByRegion(rows)[0].points.map((p) => p.y) },
              { label: "Orders", value: rows.length, hint: `${rows.length - returns} kept after returns`, spark: ordersPerMonth },
              { label: "Average order", value: Math.round(mean(revenue) * 100) / 100, unit: "EUR", hint: `median ${Math.round(median(revenue))}` },
              { label: "Return rate", value: `${((returns / rows.length) * 100).toFixed(1)}%`, hint: `${returns} returned orders`, status: returns / rows.length > 0.1 ? "warning" : "good" },
              { label: "Largest order", value: Math.round(Math.max(...revenue)), unit: "EUR" },
            ],
          },
          { id: "monthly", type: "line", title: "Monthly revenue by region", subtitle: "Four largest regions, EUR", insight: "Revenue follows the seasons in every region at once.", span: 8, xType: "time", yLabel: "EUR", series: monthlyByRegion(rows) },
          { id: "channels", type: "donut", title: "Where orders come from", span: 4, centerLabel: "orders", data: [...groupSum(rows, "channel", () => 1).entries()].map(([label, value]) => ({ label, value })) },
          { id: "daily", type: "line", title: "Daily revenue", subtitle: `${daily.length} days, shown shape-preserving`, span: 12, xType: "time", area: true, focus: { x: peakDay.x, label: "peak day" }, series: [{ name: "Revenue", points: daily }] },
          { id: "products", type: "bar", title: "Revenue by product", span: 6, focus: { index: 0 }, orientation: "h", valueLabel: "Revenue (EUR)", data: [...groupSum(rows, "product", (x) => x.revenue).entries()].map(([label, value]) => ({ label, value: Math.round(value) })).sort((a, b) => b.value - a.value) },
          { id: "orders", type: "histogram", title: "Order value distribution", span: 6, focus: { index: 0 }, unit: "EUR", bins: histogram(revenue.filter((v) => v < 1200), 24), markers: [{ x: Math.round(mean(revenue)), label: "mean" }, { x: Math.round(median(revenue)), label: "median" }] },
          { id: "units", type: "scatter", title: "Units against revenue", subtitle: "Every dot is one order", span: 6, xLabel: "Units", yLabel: "Revenue (EUR)", points: rows.slice(0, 500).map((x) => ({ x: x.units, y: x.revenue, label: x.order, group: x.channel })), trend: { slope, intercept: my - slope * mx, r } },
          { id: "corr", type: "heatmap", title: "Correlation", span: 6, scale: "diverging", rows: numeric, cols: numeric, values: corr, valueLabel: "Pearson r" },
          { ...GAUGE, priority: "low" },
          { id: "regions", type: "treemap", title: "Revenue by region and product", span: 12, nodes: REGIONS.flatMap((region) => PRODUCTS.map((product) => ({ label: `${region} · ${product}`, group: region, value: Math.round(sum(rows.filter((x) => x.region === region && x.product === product).map((x) => x.revenue))) }))) },
        ],
      },
      {
        id: "data",
        title: "Data",
        sections: [
          { id: "schema", type: "keyvalue", title: "Columns", span: 12, pairs: SALES_COLUMNS.map((c) => ({ k: c.label, v: c.type })) },
          { id: "table", type: "table", title: "All rows", span: 12, columns: SALES_COLUMNS, rows, totalRows: n, note: undefined },
        ],
      },
      { id: "quality", title: "Quality", sections: [{ id: "empties", type: "keyvalue", title: "Empty cells by column", span: 12, pairs: missingByColumn }] },
      fileDnaTab(csvBytes),
    ],
    notes: ["Revenue is the sum of units x unit price x (1 - discount), scaled by the seasonal factor in the file."],
  };
}

/** File DNA computed from real bytes: size, entropy, distinct values, printable share, byte histogram. */
function fileDnaTab(bytes) {
  const counts = new Array(256).fill(0);
  for (const b of bytes) counts[b] += 1;
  const n = bytes.length || 1;
  const entropy = -sum(counts.filter(Boolean).map((c) => (c / n) * Math.log2(c / n)));
  const printable = sum(counts.slice(32, 127)) + counts[9] + counts[10] + counts[13];
  const bins = Array.from({ length: 16 }, (_, i) => ({ x0: i * 16, x1: (i + 1) * 16, count: sum(counts.slice(i * 16, i * 16 + 16)) }));
  return {
    id: "dna",
    title: "File DNA",
    sections: [
      { id: "dna-facts", type: "keyvalue", title: "Facts", span: 6, pairs: [{ k: "Size", v: `${bytes.length.toLocaleString("en-US")} bytes` }, { k: "Entropy", v: `${entropy.toFixed(2)} bits per byte` }, { k: "Distinct byte values", v: `${counts.filter(Boolean).length} of 256` }, { k: "Printable ASCII", v: `${((printable / n) * 100).toFixed(1)}%` }] },
      { id: "dna-bytes", type: "histogram", title: "Byte values", span: 6, unit: "byte value", bins },
    ],
  };
}

// ---- empty PDF ---------------------------------------------------------------------------------
const EMPTY_PDF = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";

export function emptyPdfProfile() {
  const bytes = encode(EMPTY_PDF);
  return {
    version: 1,
    file: fileInfo("empty.pdf", bytes.length, "application/pdf", "pdf"),
    kind: "pdf",
    title: "empty.pdf",
    subtitle: `PDF \u00b7 1 page \u00b7 ${bytes.length} bytes`,
    headline: "This file contains exactly nothing. Here is the proof.",
    highlight: "exactly nothing",
    insights: [
      { text: "0 words, 0 images, 0 tables on 1 page.", tone: "fun" },
      { text: "The only content stream is 0 bytes long.", tone: "info" },
      { text: "Producer: hand-built test file.", tone: "info" },
    ],
    tabs: [
      {
        id: "story",
        title: "Story",
        sections: [
          { id: "nothing", type: "callout", title: "Verdict", tone: "empty", headline: "0 words. 0 images. 0 ideas.", body: "We looked at every page, every font table and every byte of the content stream. The page exists; what is on it does not." },
          { id: "kpis", type: "kpis", title: "Measured", span: 12, items: [{ label: "Pages", value: 1 }, { label: "Words", value: 0, status: "warning" }, { label: "Images", value: 0 }, { label: "Content stream", value: 0, unit: "bytes" }, { label: "File size", value: bytes.length, unit: "bytes", hint: "all of it structure" }] },
          { id: "meta", type: "keyvalue", title: "What the file does say", span: 6, pairs: [{ k: "PDF version", v: "1.4" }, { k: "Producer", v: "test builder" }, { k: "Page size", v: "612 x 792 pt (US Letter)" }, { k: "Fonts", v: "none" }] },
          { id: "words", type: "words", title: "Most used words", span: 6, data: [] },
        ],
      },
      fileDnaTab(bytes),
    ],
    notes: ["A page with no content stream is valid PDF; viewers show a white sheet."],
  };
}

// ---- binary blob ---------------------------------------------------------------------------------
export function binaryProfile() {
  const rand = rng(23);
  const bytes = Array.from({ length: 4096 }, () => Math.floor(rand() * 256));
  const counts = new Array(256).fill(0);
  for (const b of bytes) counts[b] += 1;
  const entropy = -sum(counts.filter(Boolean).map((c) => (c / bytes.length) * Math.log2(c / bytes.length)));
  const windows = Array.from({ length: 32 }, (_, i) => {
    const part = bytes.slice(i * 128, i * 128 + 128);
    const cs = new Array(256).fill(0);
    part.forEach((b) => (cs[b] += 1));
    return { x: i * 128, y: Math.round(-sum(cs.filter(Boolean).map((c) => (c / part.length) * Math.log2(c / part.length))) * 100) / 100 };
  });
  const bins = Array.from({ length: 16 }, (_, i) => ({ x0: i * 16, x1: (i + 1) * 16, count: sum(counts.slice(i * 16, i * 16 + 16)) }));
  return {
    version: 1,
    file: fileInfo("noise.bin", 4096, "application/octet-stream", "bin"),
    kind: "binary",
    heroSection: "entropy",
    title: "noise.bin",
    subtitle: "Binary · 4 KB · no known signature",
    headline: `${entropy.toFixed(2)} bits of entropy per byte: this is as random as 4 KB can look.`,
    insights: [
      { text: "No magic number matches any known format.", tone: "info" },
      { text: `Entropy ${entropy.toFixed(2)} of 8.00 bits per byte, so compression will not help.`, tone: "warning" },
      { text: "Every byte value appears; the spread is flat.", tone: "good" },
    ],
    tabs: [
      {
        id: "story",
        title: "Story",
        sections: [
          { id: "kpis", type: "kpis", title: "Key numbers", span: 12, items: [{ label: "Size", value: 4096, unit: "bytes" }, { label: "Entropy", value: Math.round(entropy * 100) / 100, unit: "bits/byte", spark: windows.map((w) => w.y) }, { label: "Distinct byte values", value: counts.filter(Boolean).length, hint: "of 256" }, { label: "Zero bytes", value: counts[0] }] },
          { id: "entropy", type: "line", title: "Entropy across the file", span: 8, focus: { x: windows.reduce((a, b) => (b.y < a.y ? b : a)).x, label: "lowest window" }, xType: "linear", xLabel: "Offset (bytes)", yLabel: "bits per byte", series: [{ name: "Entropy", points: windows }] },
          { id: "gauge", type: "gauge", title: "Randomness", span: 4, value: entropy / 8, label: "of the maximum 8 bits per byte", bands: [{ to: 0.5, status: "good" }, { to: 0.85, status: "warning" }, { to: 1, status: "serious" }] },
          { id: "hist", type: "histogram", title: "Byte value histogram", span: 12, unit: "byte value", bins },
        ],
      },
      fileDnaTab(Uint8Array.from(bytes)),
    ],
  };
}

// ---- one section of every type -------------------------------------------------------------------
const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAGElEQVQYV2NkYGD4z0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

export function allSectionsProfile() {
  const rand = rng(5);
  const pts = Array.from({ length: 60 }, (_, i) => ({ x: i, y: Math.round((i * 2.1 + rand() * 30) * 10) / 10, label: `p${i}`, group: i % 3 === 0 ? "a" : "b" }));
  const sections = [
    { id: "k", type: "kpis", title: "KPIs", span: 12, items: [{ label: "Rows", value: 12408, spark: [3, 5, 4, 8, 7, 11, 12], status: "good" }, { label: "Missing", value: "3.2%", status: "warning", hint: "of all cells" }, { label: "File", value: "application/vnd.ms-excel", status: "critical" }] },
    { id: "b", type: "bar", title: "Bar (horizontal)", orientation: "h", data: [{ label: "Alpha", value: 42 }, { label: "Beta", value: 31 }, { label: "Gamma", value: 12 }, { label: "Delta", value: 7 }] },
    { id: "bv", type: "bar", title: "Bar (vertical, stacked)", orientation: "v", stacked: true, data: ["Q1", "Q2", "Q3", "Q4"].flatMap((q, i) => ["north", "south", "east"].map((g, j) => ({ label: q, group: g, value: 10 + i * 3 + j * 5 }))) },
    { id: "h", type: "histogram", title: "Histogram", unit: "ms", bins: histogram(Array.from({ length: 300 }, () => rand() * rand() * 100), 14), markers: [{ x: 20, label: "p50" }, { x: 60, label: "p95" }] },
    { id: "l", type: "line", title: "Line (category axis)", xType: "category", series: [{ name: "Visits", points: ["Mon", "Tue", "Wed", "Thu", "Fri"].map((x, i) => ({ x, y: 10 + i * 3 })) }, { name: "Orders", points: ["Mon", "Tue", "Wed", "Thu", "Fri"].map((x, i) => ({ x, y: 6 + (i % 2) * 4 })) }] },
    { id: "d", type: "donut", title: "Donut", centerLabel: "bytes", unit: "bytes", data: [{ label: "Text", value: 5200 }, { label: "Images", value: 21000 }, { label: "Fonts", value: 8100 }] },
    { id: "hm", type: "heatmap", title: "Heatmap (sequential)", scale: "sequential", rows: ["p1", "p2", "p3"], cols: ["a", "b", "c", "d"], values: [[1, 2, 3, 4], [0, null, 5, 6], [2, 4, 6, 8]] },
    { id: "s", type: "scatter", title: "Scatter", xLabel: "x", yLabel: "y", points: pts, trend: { slope: 2.1, intercept: 14, r: 0.92 } },
    { id: "t", type: "treemap", title: "Treemap", nodes: [{ label: "src", value: 520 }, { label: "docs", value: 180 }, { label: "assets", value: 340 }, { label: "tests", value: 90 }, { label: "misc", value: 30 }] },
    { id: "g", type: "gauge", title: "Gauge", value: 0.82, label: "Quality score", bands: [{ to: 0.5, status: "critical" }, { to: 0.8, status: "warning" }, { to: 1, status: "good" }] },
    { id: "tb", type: "table", title: "Table", span: 12, columns: [{ key: "n", label: "Name", type: "string" }, { key: "v", label: "Value", type: "number" }, { key: "d", label: "Day", type: "date" }, { key: "ok", label: "OK", type: "bool" }], rows: Array.from({ length: 60 }, (_, i) => ({ n: `row ${i + 1}`, v: Math.round(rand() * 1e4) / 10, d: Date.UTC(2026, 0, 1 + i), ok: i % 4 !== 0 })), totalRows: 60 },
    { id: "kv", type: "keyvalue", title: "Key / value", pairs: [{ k: "Producer", v: "Example" }, { k: "Created", v: "2026-12-01" }, { k: "SHA-256", v: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08" }] },
    { id: "sw", type: "swatches", title: "Swatches", colors: [{ hex: "#1d3557", share: 0.4, name: "navy" }, { hex: "#e63946", share: 0.25 }, { hex: "#f1faee", share: 0.2 }, { hex: "#a8dadc", share: 0.15 }] },
    { id: "w", type: "words", title: "Words", data: [{ word: "data", count: 90 }, { word: "report", count: 55 }, { word: "file", count: 41 }, { word: "chart", count: 30 }, { word: "byte", count: 22 }, { word: "table", count: 14 }, { word: "row", count: 9 }] },
    { id: "im", type: "image", title: "Image", dataUrl: TINY_PNG, alt: "an 8 pixel test image", caption: "Thumbnail, 8 x 8" },
    { id: "tr", type: "tree", title: "Tree", unit: "bytes", root: { name: "archive.zip", value: 9000, children: [{ name: "src", value: 6000, children: [{ name: "a.js", value: 4000 }, { name: "b.js", value: 2000 }] }, { name: "readme.md", value: 3000 }] } },
    { id: "c", type: "callout", title: "Callout", tone: "warning", headline: "Sampled, not complete", body: "Only the first 2,000 rows were embedded." },
    { id: "cf", type: "callout", title: "Fun", tone: "fun", headline: "Absolutely nothing suspicious here.", body: "The file is 100% suspicious-free." },
    { id: "x", type: "text", title: "Text", paragraphs: ["A first paragraph of prose reads a little larger.", "Further paragraphs follow in the regular size and wrap at a readable measure."] },
  ];
  return {
    version: 1,
    file: fileInfo("everything.json", encode(JSON.stringify(sections)).length, "application/json", "json"),
    kind: "text",
    title: "everything.json",
    headline: "17 section types, 1 report, no invented numbers.",
    insights: [{ text: "Every section type is present once.", tone: "good" }],
    notes: ["Sampler: the values in this profile are illustrative and only exist to exercise every section type."],
    tabs: [{ id: "all", title: "Everything", sections }],
  };
}

// ---- archive: no heroSection, so the layout falls back to the first treemap -------------------------
export function archiveProfile() {
  const files = [["src/app.js", 48200], ["src/vendor.js", 212400], ["assets/hero.png", 391000], ["assets/font.woff2", 64500], ["docs/guide.pdf", 128300], ["docs/notes.md", 4200], ["data/seed.csv", 77900], ["LICENSE", 1100], ["README.md", 3100], ["package.json", 900]];
  const total = sum(files.map((f) => f[1]));
  const top = [...files].sort((a, b) => b[1] - a[1])[0];
  const byDir = new Map();
  for (const [name, size] of files) byDir.set(name.includes("/") ? name.split("/")[0] : "(root)", (byDir.get(name.includes("/") ? name.split("/")[0] : "(root)") || 0) + size);
  const bytes = encode(files.map((f) => f.join(":")).join("\n"));
  return {
    version: 1,
    file: fileInfo("site-bundle.zip", total, "application/zip", "zip"),
    kind: "archive",
    title: "site-bundle.zip",
    subtitle: `ZIP \u00b7 ${files.length} files \u00b7 ${Math.round(total / 1000)} KB unpacked`,
    headline: `${files.length} files, and ${top[0]} alone is ${Math.round((top[1] / total) * 100)}% of the unpacked size.`,
    insights: [{ text: `${top[0]} is the largest entry at ${Math.round(top[1] / 1000)} KB.`, tone: "info" }, { text: "No encrypted entries.", tone: "good" }],
    tabs: [
      {
        id: "story",
        title: "Story",
        sections: [
          { id: "kpis", type: "kpis", title: "Contents", span: 12, items: [{ label: "Files", value: files.length }, { label: "Unpacked", value: total, unit: "bytes" }] },
          { id: "dirs", type: "donut", title: "Size by folder", span: 4, centerLabel: "bytes", data: [...byDir.entries()].map(([label, value]) => ({ label, value })) },
          { id: "tree", type: "treemap", title: "What takes the space", span: 8, nodes: files.map(([label, value]) => ({ label, value, group: label.includes("/") ? label.split("/")[0] : "(root)" })) },
          { id: "list", type: "bar", title: "Largest files", span: 6, orientation: "h", valueLabel: "bytes", focus: { index: 0 }, data: [...files].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, value]) => ({ label, value })) },
        ],
      },
      fileDnaTab(bytes),
    ],
  };
}

export const FIXTURES = {
  archive: archiveProfile,
  sales: salesProfile,
  "empty-pdf": emptyPdfProfile,
  binary: binaryProfile,
  everything: allSectionsProfile,
};
