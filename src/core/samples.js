// Sample files generated in code (no binary assets). Deterministic: the same bytes on every call.
import { msg } from "../i18n/core.js";

const SAMPLE_DATE = Date.UTC(2026, 0, 15, 9, 0, 0);

/** mulberry32: tiny seeded PRNG, returns floats in [0, 1). */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REGIONS = [["North", 22], ["South", 18], ["East", 26], ["West", 20], ["Central", 14]];
const PRODUCTS = [
  ["Trail Backpack 30L", "Outdoor", 89], ["Merino Base Layer", "Apparel", 64], ["Insulated Bottle", "Outdoor", 28],
  ["Headlamp Pro", "Gear", 47], ["Rain Shell", "Apparel", 139], ["Camp Stove", "Gear", 72],
  ["Trekking Poles", "Outdoor", 58], ["Wool Socks 3-pack", "Apparel", 24],
];
const SEGMENTS = [["Consumer", 62], ["Business", 26], ["Education", 12]];
const CHANNELS = [["Online", 55], ["Store", 33], ["Partner", 12]];
const DISCOUNTS = [0, 0, 0, 0, 0.05, 0.1, 0.15];
const ROWS = 600;
const YEAR_START = Date.UTC(2025, 0, 1);
const YEAR_DAYS = 365;

function weighted(rand, table) {
  const total = table.reduce((s, t) => s + t[1], 0);
  let r = rand() * total;
  for (const t of table) {
    r -= t[1];
    if (r < 0) return t;
  }
  return table[0];
}

/** Later in the year sells more, weekends sell a little more, November/December spike. */
function pickDay(rand) {
  for (;;) {
    const day = Math.floor(rand() * YEAR_DAYS);
    const month = new Date(YEAR_START + day * 86400000).getUTCMonth();
    const weight = 0.45 + (day / YEAR_DAYS) * 0.45 + (month >= 10 ? 0.35 : 0);
    if (rand() < weight) return day;
  }
}

function isoDay(day) {
  return new Date(YEAR_START + day * 86400000).toISOString().slice(0, 10);
}

function csvCell(v) {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function makeRow(rand, day) {
  const region = weighted(rand, REGIONS)[0];
  const [product, category, price] = PRODUCTS[Math.floor(rand() * PRODUCTS.length)];
  const units = 1 + Math.floor(rand() * rand() * 11);
  const discount = DISCOUNTS[Math.floor(rand() * DISCOUNTS.length)];
  const rating = Math.min(5, Math.max(1, Math.round(3.6 + (rand() - 0.5) * 3 - discount * 4)));
  return { day, region, product, category, units, price, discount, rating, segment: weighted(rand, SEGMENTS)[0], channel: weighted(rand, CHANNELS)[0] };
}

function revenueOf(r) {
  return Math.round(r.units * r.price * (1 - r.discount) * 100) / 100;
}

/** Realistic holes and one bulk order that is a real outlier. Positions are fixed, so the file is stable. */
function applyQuirks(r, i) {
  const out = { ...r, revenue: revenueOf(r) };
  if (i === 311) {
    out.units = 480;
    out.revenue = revenueOf({ ...r, units: 480, discount: 0.15 });
    out.discount = 0.15;
    out.segment = "Business";
  }
  return out;
}

export function salesCsvText() {
  const rand = seededRandom(20260115);
  const days = Array.from({ length: ROWS }, () => pickDay(rand)).sort((a, b) => a - b);
  const header = ["order_id", "date", "region", "product", "category", "units", "unit_price", "discount", "revenue", "segment", "channel", "rating"];
  const lines = [header.join(",")];
  days.forEach((day, i) => {
    const r = applyQuirks(makeRow(rand, day), i);
    const blank = (every, offset) => i % every === offset;
    lines.push([
      `SO-${String(10001 + i)}`, isoDay(r.day), blank(149, 7) ? "" : r.region, r.product, r.category, r.units, r.price.toFixed(2),
      blank(47, 3) ? "" : r.discount.toFixed(2), r.revenue.toFixed(2), r.segment, r.channel, blank(23, 11) ? "" : r.rating,
    ].map(csvCell).join(","));
  });
  return `${lines.join("\n")}\n`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Measured figures of the sales sample for the landing's preview plate: revenue per month and the channel mix,
 * summed from the very rows of sales.csv, so the plate shows what the dashboard will show and nothing invented.
 */
export function salesPlateData() {
  const [head, ...rows] = salesCsvText().trim().split("\n").map((l) => l.split(","));
  const col = (name) => head.indexOf(name);
  const [iDate, iRev, iChan] = [col("date"), col("revenue"), col("channel")];
  const months = MONTHS.map((label) => ({ label, revenue: 0, orders: 0 }));
  const channels = {};
  let revenue = 0;
  for (const r of rows) {
    const m = months[Number(r[iDate].slice(5, 7)) - 1];
    const v = Number(r[iRev]);
    m.revenue += v;
    m.orders += 1;
    revenue += v;
    channels[r[iChan]] = (channels[r[iChan]] || 0) + 1;
  }
  const [topChannel, topCount] = Object.entries(channels).sort((a, b) => b[1] - a[1])[0];
  const peak = months.reduce((best, m, i) => (m.revenue > months[best].revenue ? i : best), 0);
  return { months, orders: rows.length, revenue, peak, topChannel, topShare: topCount / rows.length, year: 2025 };
}

/** Latin-1 string -> bytes (every char code < 256). */
function ascii(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

/** A valid one-page PDF with no text and an empty content stream. Offsets in the xref are computed, not typed. */
export function emptyPdfBytes() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << >> /Contents 4 0 R >>",
    "<< /Length 0 >>\nstream\n\nendstream",
    "<< /Title (empty) /Producer (BI Everything sample) /CreationDate (D:20260115090000Z) >>",
  ];
  let body = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefAt = body.length;
  const pad = (n) => String(n).padStart(10, "0");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => { body += `${pad(o)} 00000 n \n`; });
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return ascii(body);
}

/** 64 KB of seeded pseudo-random bytes: should read as pure noise (entropy close to 8 bits per byte). */
export function noiseBytes(size = 65536) {
  const rand = seededRandom(0xb1e5);
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i += 4) {
    const v = Math.floor(rand() * 4294967296);
    out[i] = v & 255;
    if (i + 1 < size) out[i + 1] = (v >>> 8) & 255;
    if (i + 2 < size) out[i + 2] = (v >>> 16) & 255;
    if (i + 3 < size) out[i + 3] = (v >>> 24) & 255;
  }
  return out;
}

export const SAMPLES = [
  { id: "sales", name: "sales.csv", type: "text/csv", hint: msg("600 shop orders"), bytes: () => new TextEncoder().encode(salesCsvText()) },
  { id: "empty-pdf", name: "empty.pdf", type: "application/pdf", hint: msg("a PDF with nothing in it"), bytes: emptyPdfBytes },
  { id: "noise", name: "noise.bin", type: "application/octet-stream", hint: msg("64 KB of noise"), bytes: () => noiseBytes() },
];

export function makeSample(id) {
  const s = SAMPLES.find((x) => x.id === id) || SAMPLES[0];
  return new File([s.bytes()], s.name, { type: s.type, lastModified: SAMPLE_DATE });
}
