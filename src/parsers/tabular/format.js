// Number/date text helpers, in the language of the report (see i18n/core.js).
import { tr, trn, msg, num, locale } from "../../i18n/core.js";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MON = MONTHS.map((m) => m.slice(0, 3));

function monthText(i, style, english) {
  if (locale() === "en-US") return english[i];
  return new Intl.DateTimeFormat(locale(), { month: style, timeZone: "UTC" }).format(Date.UTC(2020, i, 1));
}

export const monthName = (i) => monthText(i, "long", MONTHS);
const monthShort = (i) => monthText(i, "short", MON);

/** An already rounded number (a toFixed result, a small float) with the decimal separator of the report language. */
export function dec(value) {
  const separator = num(1.5).charAt(1);
  return String(value).replace(".", separator);
}

/** Items of a list that read as one enumeration. */
export function joinList(items) {
  return items.join(tr(", "));
}

/** Complete sentences one after the other. */
export function joinSentences(sentences) {
  return sentences.reduce((first, second) => tr("{first} {second}", { first, second }));
}

const GRAIN_NOUN = { hour: msg("hour"), day: msg("day"), week: msg("week"), month: msg("month"), quarter: msg("quarter"), year: msg("year") };

export const grainNoun = (grain) => tr(GRAIN_NOUN[grain]);

const TYPE_NAME = {
  integer: msg("integer"), decimal: msg("decimal"), date: msg("date"), boolean: msg("boolean"), categorical: msg("categorical"),
  text: msg("text"), id: msg("id"), constant: msg("constant"), empty: msg("empty"),
};

/** Display name of a column type id. */
export const typeName = (type) => (TYPE_NAME[type] ? tr(TYPE_NAME[type]) : type);

export function fmtInt(n) {
  return num(Math.round(n));
}

function big(x, a) {
  if (a >= 1e9) return tr("{n}B", { n: dec((x / 1e9).toFixed(1).replace(/\.0$/, "")) });
  return tr("{n}M", { n: dec((x / 1e6).toFixed(a >= 1e8 ? 0 : 1).replace(/\.0$/, "")) });
}

function small(x, a) {
  if (a >= 100) return dec(Number(x.toFixed(1)));
  return dec(Number(a >= 1 ? x.toFixed(2) : x.toPrecision(3)));
}

/** Human number: 12,408 | 1.2M | 3.14 | 0.0042 | 1.5e20 */
export function fmt(x) {
  if (typeof x !== "number" || !Number.isFinite(x)) return tr("n/a");
  const a = Math.abs(x);
  if (a === 0) return "0";
  if (a >= 1e15 || a < 1e-4) return dec(x.toExponential(2).replace("e+", "e"));
  if (a >= 1e6) return big(x, a);
  return a >= 1000 ? fmtInt(x) : small(x, a);
}

const percent = (value) => tr("{n}%", { n: dec(value) });

/** Percent text that never rounds a not-quite-complete value up to 100% (or a non-zero one down to 0%). */
export function pct(share, digits = 0) {
  if (!Number.isFinite(share)) return tr("n/a");
  const p = share * 100;
  const step = 10 ** -digits;
  if (p > 0 && p < step) return `<${percent(step)}`;
  if (p < 100 && Number(p.toFixed(digits)) >= 100) return `>${percent((100 - step).toFixed(digits))}`;
  return percent(p.toFixed(digits).replace(/\.0+$/, ""));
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
  if (grain === "quarter") return tr("Q{q} {year}", { q: Math.floor(d.getUTCMonth() / 3) + 1, year: y });
  if (grain === "month") return tr("{month} {year}", { month: monthShort(d.getUTCMonth()), year: y });
  if (grain === "hour") return isoDateTime(ms).slice(0, 16);
  return grain === "week" ? tr("week of {date}", { date: isoDate(ms) }) : isoDate(ms);
}

const DAY_MS = 86400000;

/** Length of a date range in words. Date-only data counts both end days (Jan 1 to Dec 31 is a whole year). */
function daysText(days) {
  if (days < 2) return tr("1 day");
  if (days < 60) return tr("{n} days", { n: Math.round(days) });
  if (days < 730) return tr("{n} months", { n: Math.round(days / 30.44) });
  return tr("{n} years", { n: dec((days / 365.25).toFixed(1).replace(/\.0$/, "")) });
}

export function monthsText(minMs, maxMs) {
  const months = monthsSpanned(minMs, maxMs);
  if (months >= 24 && months % 12 === 0) return tr("{years} years ({months} months)", { years: months / 12, months });
  return trn(months, "{n} month", "{n} months", { n: fmtInt(months) });
}

function hoursText(hours) {
  return hours < 1 ? tr("under an hour") : trn(Math.round(hours), "{n} hour", "{n} hours", { n: Math.round(hours) });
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
  const short = (ms) => tr("{day} {month} {time}", { day: new Date(ms).getUTCDate(), month: monthShort(new Date(ms).getUTCMonth()), time: new Date(ms).toISOString().slice(11, 16) });
  return `${short(minMs)} - ${short(maxMs)}`;
}

const MONEY = new Set(["EUR", "USD", "GBP", "CHF", "JPY", "AUD", "CAD"]);

/** A value with its unit: 12.5%, 1.2M EUR, 580 s. */
export function fmtUnit(x, unit = "") {
  const text = fmt(x);
  if (!unit || !Number.isFinite(x)) return text;
  return unit === "%" ? tr("{n}%", { n: text }) : `${text} ${unit}`;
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
  if (agg === "count") return tr("Rows");
  const lower = String(name).toLowerCase();
  if (agg === "sum") return lower.startsWith("total") || lower.startsWith("sum") ? tr("Sum of {name}", { name }) : tr("Total {name}", { name });
  return lower.startsWith("average") || lower.startsWith("avg") || lower.startsWith("mean") ? tr("Mean of {name}", { name }) : tr("Average {name}", { name });
}

// Singular and plural per record noun a file name can suggest.
const RECORD_NOUNS = {
  orders: [msg("{n} order"), msg("{n} orders")],
  sales: [msg("{n} sale"), msg("{n} sales")],
  customers: [msg("{n} customer"), msg("{n} customers")],
  users: [msg("{n} user"), msg("{n} users")],
  employees: [msg("{n} employee"), msg("{n} employees")],
  transactions: [msg("{n} transaction"), msg("{n} transactions")],
  invoices: [msg("{n} invoice"), msg("{n} invoices")],
  products: [msg("{n} product"), msg("{n} products")],
  items: [msg("{n} item"), msg("{n} items")],
  patients: [msg("{n} patient"), msg("{n} patients")],
  students: [msg("{n} student"), msg("{n} students")],
  events: [msg("{n} event"), msg("{n} events")],
  visits: [msg("{n} visit"), msg("{n} visits")],
  tickets: [msg("{n} ticket"), msg("{n} tickets")],
  payments: [msg("{n} payment"), msg("{n} payments")],
  clients: [msg("{n} client"), msg("{n} clients")],
  members: [msg("{n} member"), msg("{n} members")],
  accounts: [msg("{n} account"), msg("{n} accounts")],
  bookings: [msg("{n} booking"), msg("{n} bookings")],
  reservations: [msg("{n} reservation"), msg("{n} reservations")],
  shipments: [msg("{n} shipment"), msg("{n} shipments")],
  deliveries: [msg("{n} delivery"), msg("{n} deliveries")],
  claims: [msg("{n} claim"), msg("{n} claims")],
  leads: [msg("{n} lead"), msg("{n} leads")],
  contacts: [msg("{n} contact"), msg("{n} contacts")],
  listings: [msg("{n} listing"), msg("{n} listings")],
  trips: [msg("{n} trip"), msg("{n} trips")],
  rides: [msg("{n} ride"), msg("{n} rides")],
  sessions: [msg("{n} session"), msg("{n} sessions")],
  downloads: [msg("{n} download"), msg("{n} downloads")],
  signups: [msg("{n} signup"), msg("{n} signups")],
  purchases: [msg("{n} purchase"), msg("{n} purchases")],
  responses: [msg("{n} response"), msg("{n} responses")],
  players: [msg("{n} player"), msg("{n} players")],
  matches: [msg("{n} match"), msg("{n} matches")],
  games: [msg("{n} game"), msg("{n} games")],
  songs: [msg("{n} song"), msg("{n} songs")],
  tracks: [msg("{n} track"), msg("{n} tracks")],
  movies: [msg("{n} movie"), msg("{n} movies")],
  books: [msg("{n} book"), msg("{n} books")],
  recipes: [msg("{n} recipe"), msg("{n} recipes")],
  houses: [msg("{n} house"), msg("{n} houses")],
  cars: [msg("{n} car"), msg("{n} cars")],
  flights: [msg("{n} flight"), msg("{n} flights")],
  reviews: [msg("{n} review"), msg("{n} reviews")],
  posts: [msg("{n} post"), msg("{n} posts")],
};
const ROWS_NOUN = [msg("{n} row"), msg("{n} rows")];

/** "orders.csv" -> "orders" when the file name is a known record noun; everything else is simply "rows". */
export function rowNoun(fileName) {
  const stem = String(fileName).replace(/\.[^.]*$/, "").toLowerCase();
  const words = stem.split(/[^a-z]+/).filter(Boolean);
  const word = words.length ? words[words.length - 1] : "";
  return Object.hasOwn(RECORD_NOUNS, word) ? word : "rows";
}

/** The row count with its noun in the report language: "3,001 orders". */
export function rowsText(fileName, n) {
  const forms = RECORD_NOUNS[rowNoun(fileName)] || ROWS_NOUN;
  return tr(forms[n === 1 ? 0 : 1], { n: fmtInt(n) });
}
