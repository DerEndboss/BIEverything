// Formatting + escaping helpers shared by the server-side renderer AND the embedded
// client script (src/report/client/runtime.js is prefixed with this file, `export ` stripped).
// Rules for this file: no imports besides i18n/core.js (the client script gets the same helpers from a generated prelude,
// see client/bundle.js), no DOM, no module-level state, pure functions only.
import { fixed, locale, num, tr } from "../i18n/core.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escape any value for HTML text and quoted attribute context. */
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ESC_MAP[c]);
}

export function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

/** Finite number or null (accepts numeric strings). */
export function toNum(v) {
  if (isNum(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Grouped number; a value that rounds to zero never prints a sign ("-0"). */
function group(n, maxDec) {
  const t = num(n, { maximumFractionDigits: maxDec });
  return /^-0([.,]0*)?$/.test(t) ? t.slice(1) : t;
}

/** Number with at most `dec` decimals, grouped, trailing zeros trimmed (for rounded axis and label text). */
export function fmtDec(n, dec) {
  if (!isNum(n)) return "—";
  return group(n, Math.max(0, Math.min(8, dec)));
}

/** Decimals that keep about three significant digits of a step or bin width (10 -> 1, 0.5 -> 2, 48.95 -> 1). */
export function stepDecimals(width) {
  if (!isNum(width) || width <= 0) return 2;
  return Math.max(0, Math.min(8, 2 - Math.floor(Math.log10(width))));
}

/** Exact-ish number for tables and tooltips: grouped, trailing zeros trimmed. */
export function fmtNum(n) {
  if (!isNum(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e15) return n.toExponential(3);
  return group(n, a >= 1000 ? 2 : a >= 1 ? 3 : a === 0 ? 0 : 5);
}

/** Chart label: four significant digits, never fewer than the whole part (109.108 -> 109.1, 37720.7 -> 37,721, 0.08331). */
export function fmtSig(n) {
  if (!isNum(n)) return "—";
  if (n === 0 || Math.abs(n) >= 1e15) return fmtNum(n);
  return group(n, Math.max(0, Math.min(8, 3 - Math.floor(Math.log10(Math.abs(n))))));
}

/** 1.2K / 12.9M style. */
export function fmtCompact(n) {
  if (!isNum(n)) return "—";
  if (Math.abs(n) < 1000) return group(n, 2);
  return num(n, { notation: "compact", maximumFractionDigits: 1 });
}

/** Decimal places a step needs to print exactly (0.025 -> 3, 2.5 -> 1, 25 -> 0). Steps are "nice", so six significant digits are plenty. */
function stepPlaces(step) {
  if (!isNum(step) || step <= 0) return 0;
  const t = Number(step.toPrecision(6)).toFixed(8).replace(/0+$/, "");
  const dot = t.indexOf(".");
  return dot < 0 ? 0 : Math.min(8, t.length - dot - 1);
}

const COMPACT_UNITS = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];

/** 12.5K / 10.25K: compact with the decimals the step needs, so 10,250 never rounds to "10.3K". */
function compactTick(n, step) {
  const a = Math.abs(n);
  const unit = COMPACT_UNITS.find(([size]) => a >= size);
  if (!unit) return group(n, stepPlaces(step));
  if (locale() !== "en-US") return num(n, { notation: "compact", maximumFractionDigits: 3 });
  return `${group(n / unit[0], Math.min(3, stepPlaces(step / unit[0])))}${unit[1]}`;
}

/** Axis tick: full under 10,000, compact above; decimals follow the tick step (2.5 -> 1, 0.025 -> 3). */
export function fmtAxis(n, step) {
  if (!isNum(n)) return "";
  if (Math.abs(n) >= 1e4) return step > 0 ? compactTick(n, step) : fmtCompact(n);
  return group(n, stepPlaces(step));
}

/** Big KPI figure: grouped up to 999,999, compact beyond. */
export function fmtKpi(n) {
  if (!isNum(n)) return "—";
  return Math.abs(n) >= 1e6 ? fmtCompact(n) : fmtNum(n);
}

export function fmtPct(x, dec = 0) {
  if (!isNum(x)) return "—";
  const raw = locale() === "en-US" ? (x * 100).toFixed(dec) : fixed(x * 100, dec);
  const t = raw.replace(/[.,]0+$/, "");
  return tr("{n}%", { n: t === "-0" ? "0" : t });
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

export function fmtBytes(n) {
  if (!isNum(n)) return "—";
  let v = Math.abs(n);
  let i = 0;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i += 1;
  }
  const r = i === 0 ? Math.round(v) : Number(v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2));
  const s = locale() === "en-US" ? String(r) : num(r, { maximumFractionDigits: 2, useGrouping: false });
  return `${n < 0 ? "-" : ""}${s} ${BYTE_UNITS[i]}`;
}

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

/** UTC date from epoch ms (number) or ISO-ish string. Returns null when unparsable. */
export function toDate(v) {
  const t = isNum(v) ? v : typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function fmtDate(v) {
  const d = toDate(v);
  if (!d) return v == null || v === "" ? "—" : String(v);
  const day = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const hasTime = d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds();
  return hasTime ? `${day} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` : day;
}

/** "values" -> "value" for exactly one; only plain lower-case plural words (never "ms", "kWh" or "%"). */
function unitFor(n, unit) {
  return n === 1 && locale() === "en-US" && /^[a-z]{4,}s$/.test(unit) && !/(?:ss|us|is)$/.test(unit) ? unit.slice(0, -1) : unit;
}

/** Value with an optional unit ('bytes' and '%' get proper treatment). */
export function fmtValue(v, unit) {
  const n = toNum(v);
  if (n === null) return v == null ? "—" : String(v);
  if (unit === "bytes" || (unit && unit === tr("bytes"))) return fmtBytes(n);
  if (unit === "%") return tr("{n}%", { n: fmtNum(n) });
  return unit ? `${fmtNum(n)} ${unitFor(n, String(unit))}` : fmtNum(n);
}

/** Table cell text by column type. */
export function fmtCell(type, v) {
  if (v === null || v === undefined || v === "") return "\u2014";
  if (type === "number") return isNum(toNum(v)) ? fmtNum(toNum(v)) : String(v);
  if (type === "date") return fmtDate(v);
  if (type === "bool") return fmtBool(v);
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

function fmtBool(v) {
  if (v === true || v === "true") return "true";
  return v === false || v === "false" ? "false" : String(v);
}

/** A UTC date worded by Intl (month names and their order follow the language). */
function fmtIntlDate(d, options) {
  return new Intl.DateTimeFormat(locale(), { ...options, timeZone: "UTC" }).format(d);
}

function monthTick(d, stepMs) {
  if (locale() !== "en-US") return fmtIntlDate(d, stepMs >= 27 * 864e5 ? { month: "short", year: "numeric" } : { month: "short", day: "numeric" });
  const mo = MONTHS[d.getUTCMonth()];
  return stepMs >= 27 * 864e5 ? `${mo} ${d.getUTCFullYear()}` : `${mo} ${d.getUTCDate()}`;
}

/** Axis label for a time tick, by the step that generated the ticks. */
export function fmtTimeTick(ms, stepMs) {
  const d = new Date(ms);
  if (stepMs >= 365 * 864e5) return String(d.getUTCFullYear());
  if (stepMs >= 864e5) return monthTick(d, stepMs);
  if (stepMs >= 6e4) return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
  return `${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/** Full label for a time value (tooltips). */
export function fmtTimeFull(ms, spanMs) {
  const d = new Date(ms);
  const day = locale() === "en-US" ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}` : fmtIntlDate(d, { month: "short", day: "numeric", year: "numeric" });
  if (spanMs > 3 * 864e5) return day;
  return `${day} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/** Truncate with an ellipsis to a character budget. */
export function clip(s, max) {
  const t = String(s ?? "");
  return t.length > max ? `${t.slice(0, Math.max(1, max - 1))}…` : t;
}

/** Sanitised #rgb/#rrggbb colour or null (safe for style attributes). */
export function safeHex(h) {
  return typeof h === "string" && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(h) ? h : null;
}

/** Readable ink (white or near black) for a hex fill. */
export function inkOn(hex) {
  const h = safeHex(hex);
  if (!h) return "#ffffff";
  const full = h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return lum > 0.38 ? "#0b0b0b" : "#ffffff";
}
