// Number/date text helpers. Always en-US so reports read the same everywhere.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MON = MONTHS.map((m) => m.slice(0, 3));

export const monthName = (i) => MONTHS[i];

export function fmtInt(n) {
  return Math.round(n).toLocaleString("en-US");
}

function big(x, a) {
  if (a >= 1e9) return `${(x / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  return `${(x / 1e6).toFixed(a >= 1e8 ? 0 : 1).replace(/\.0$/, "")}M`;
}

function small(x, a) {
  if (a >= 100) return String(Number(x.toFixed(1)));
  return String(Number(a >= 1 ? x.toFixed(2) : x.toPrecision(3)));
}

/** Human number: 12,408 | 1.2M | 3.14 | 0.0042 | 1.5e20 */
export function fmt(x) {
  if (typeof x !== "number" || !Number.isFinite(x)) return "n/a";
  const a = Math.abs(x);
  if (a === 0) return "0";
  if (a >= 1e15 || a < 1e-4) return x.toExponential(2).replace("e+", "e");
  if (a >= 1e6) return big(x, a);
  return a >= 1000 ? Math.round(x).toLocaleString("en-US") : small(x, a);
}

/** Percent text that never rounds a not-quite-complete value up to 100% (or a non-zero one down to 0%). */
export function pct(share, digits = 0) {
  if (!Number.isFinite(share)) return "n/a";
  const p = share * 100;
  const step = 10 ** -digits;
  if (p > 0 && p < step) return `<${step}%`;
  if (p < 100 && Number(p.toFixed(digits)) >= 100) return `>${(100 - step).toFixed(digits)}%`;
  return `${p.toFixed(digits).replace(/\.0+$/, "")}%`;
}

export function plural(n, one, many = `${one}s`) {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

export function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function isoDateTime(ms) {
  const iso = new Date(ms).toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}

/** Label of a time bucket for the given grain. */
export function bucketLabel(ms, grain) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  if (grain === "year") return String(y);
  if (grain === "quarter") return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${y}`;
  if (grain === "month") return `${MON[d.getUTCMonth()]} ${y}`;
  if (grain === "hour") return isoDateTime(ms).slice(0, 16);
  return grain === "week" ? `week of ${isoDate(ms)}` : isoDate(ms);
}

const DAY_MS = 86400000;

/** Length of a date range in words. Date-only data counts both end days (Jan 1 to Dec 31 is a whole year). */
function daysText(days) {
  if (days < 2) return "1 day";
  if (days < 60) return `${Math.round(days)} days`;
  if (days < 730) return `${Math.round(days / 30.44)} months`;
  return `${(days / 365.25).toFixed(1).replace(/\.0$/, "")} years`;
}

function monthsText(minMs, maxMs) {
  const months = monthsSpanned(minMs, maxMs);
  return months >= 24 && months % 12 === 0 ? `${months / 12} years (${months} months)` : plural(months, "month");
}

function hoursText(hours) {
  return hours < 1 ? "under an hour" : `${Math.round(hours)} hours`;
}

export function spanText(minMs, maxMs, { dateOnly = false, monthly = false } = {}) {
  if (monthly) return monthsText(minMs, maxMs);
  const raw = maxMs - minMs;
  return !dateOnly && raw < 48 * 3600000 ? hoursText(raw / 3600000) : daysText((raw + (dateOnly ? DAY_MS : 0)) / DAY_MS);
}

/** Months between two first-of-month dates, both ends counted: Jan 2021 to Dec 2024 is 48 months. */
export function monthsSpanned(minMs, maxMs) {
  const a = new Date(minMs);
  const b = new Date(maxMs);
  return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() + 1;
}

/** Period label that fits the span: months for long ranges, days or minutes for short ones. */
export function periodLabel(minMs, maxMs) {
  const days = (maxMs - minMs) / DAY_MS;
  if (days >= 60) return `${bucketLabel(minMs, "month")} - ${bucketLabel(maxMs, "month")}`;
  if (days >= 2) return `${isoDate(minMs)} - ${isoDate(maxMs)}`;
  const short = (ms) => `${new Date(ms).getUTCDate()} ${MON[new Date(ms).getUTCMonth()]} ${new Date(ms).toISOString().slice(11, 16)}`;
  return `${short(minMs)} - ${short(maxMs)}`;
}

const MONEY = new Set(["EUR", "USD", "GBP", "CHF", "JPY", "AUD", "CAD"]);

/** A value with its unit: 12.5%, 1.2M EUR, 580 s. */
export function fmtUnit(x, unit = "") {
  const text = fmt(x);
  if (!unit || text === "n/a") return text;
  return unit === "%" ? `${text}%` : `${text} ${unit}`;
}

/** The unit hinted by a column name when the values carry none ("conversion_pct", "growth_rate_pct"). */
export function unitFromName(name) {
  return /(^|[^a-z])(pct|percent|percentage)([^a-z]|$)|(_pct|pct)$/i.test(String(name)) ? "%" : "";
}

export function isMoneyUnit(unit) {
  return MONEY.has(unit);
}

/** "Sum of X" / "Average of X" without stuttering when the name already starts with the operation ("Total"). */
export function measureLabel(agg, name) {
  if (agg === "count") return "Rows";
  const lower = String(name).toLowerCase();
  if (agg === "sum") return lower.startsWith("total") || lower.startsWith("sum") ? `Sum of ${name}` : `Total ${name}`;
  return lower.startsWith("average") || lower.startsWith("avg") || lower.startsWith("mean") ? `Mean of ${name}` : `Average ${name}`;
}

const RECORD_NOUNS = new Set([
  "orders", "sales", "customers", "users", "employees", "transactions", "invoices", "products", "items", "patients", "students",
  "events", "visits", "tickets", "payments", "clients", "members", "accounts", "bookings", "reservations", "shipments", "deliveries",
  "claims", "leads", "contacts", "listings", "trips", "rides", "sessions", "downloads", "signups", "purchases", "responses",
  "players", "matches", "games", "songs", "tracks", "movies", "books", "recipes", "houses", "cars", "flights", "reviews", "posts",
]);

/** "orders.csv" -> "orders" when the file name is a known record noun; everything else is simply "rows". */
export function rowNoun(fileName) {
  const stem = String(fileName).replace(/\.[^.]*$/, "").toLowerCase();
  const words = stem.split(/[^a-z]+/).filter(Boolean);
  const word = words.length ? words[words.length - 1] : "";
  return RECORD_NOUNS.has(word) ? word : "rows";
}
