// Cell-level parsing for the tabular parser: null tokens, numbers (US/EU), dates, booleans.
// Pure functions, no DOM access, safe in a Web Worker and on the main thread.

export const SHAPE = { NULL: 0, INT: 1, DEC: 2, BOOL: 3, DATE: 4, TEXT: 5 };

const NULL_TOKENS = new Set(["", "na", "n/a", "null", "nan", "none", "nil", "#n/a", "-", "--", "?", "undefined", "#null!", "n.a.", "k.a."]);
const BOOL_TOKENS = new Set(["true", "false", "yes", "no", "y", "n", "t", "f", "ja", "nein"]);
const TRUE_TOKENS = new Set(["true", "yes", "y", "t", "ja"]);

const PLAIN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const PLAIN_FAST = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const US_GROUPED = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/;
const EU_GROUPED = /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/;
const EU_PLAIN = /^[+-]?\d+,\d+$/;
const SPACE_GROUPED = /^[+-]?\d{1,3}(?:[\u00a0\u202f\u2009 '\u2019]\d{3})+(?:[.,]\d+)?$/;
const GROUP_SEPARATORS = /[\u00a0\u202f\u2009 '\u2019]/g;
const LEADING_ZERO = /^[+-]?0\d/;
const ZERO_LEAD_INT = /^0\d+$/;
const CURRENCY_CODE = "EUR|USD|GBP|CHF|JPY|AUD|CAD";
const CURRENCY_LEAD = new RegExp(`^([+-]?)(?:[$€£¥]|(?:${CURRENCY_CODE})(?![A-Za-z]))\\s?`, "i");
const CURRENCY_TAIL = new RegExp(`\\s?(?:[€%$£¥]|(?:${CURRENCY_CODE}))$`, "i");
const CODE_LEAD = new RegExp(`^(?:${CURRENCY_CODE})\\s?[+\\d(-]`, "i");
const DURATION = /^(\d{1,4}):([0-5]\d):([0-5]\d)$/;
const UNIT_OF = { "€": "EUR", $: "USD", "£": "GBP", "¥": "JPY", "%": "%" };

const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;
const YEAR_MONTH = /^(\d{4})-(\d{2})$/;
const YMD_SLASH = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const DMY_DOT = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const SLASH = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i;
const DAY_MONTH_TEXT = /^(\d{1,2})[ .-]+([A-Za-zÄäÖöÜü]{3,9})\.?,?[ -]+(\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const MONTH_DAY_TEXT = /^([A-Za-zÄäÖöÜü]{3,9})\.? (\d{1,2}),? (\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

const MONTHS = {
  jan: 1, feb: 2, mar: 3, "mär": 3, mrz: 3, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8,
  sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dez: 12,
};

/** Scratch register written by classify(): avoids allocating an object per cell. */
export const reg = { num: 0, text: "", dmy: false, mdy: false, ambiguous: false, unit: "", zeroLead: false, dc: false };

export function isNullToken(s) {
  return s.length <= 9 && NULL_TOKENS.has(s.toLowerCase());
}

function unitOf(token) {
  const t = token.trim();
  return UNIT_OF[t] || t.toUpperCase();
}

/** Strip a currency symbol/code and a percent sign; the unit is left in reg.unit. */
function stripDecor(t) {
  let s = t;
  const lead = CURRENCY_LEAD.exec(s);
  if (lead) {
    reg.unit = unitOf(lead[0].replace(lead[1], ""));
    s = lead[1] + s.slice(lead[0].length);
  }
  const tail = CURRENCY_TAIL.exec(s);
  if (tail) {
    reg.unit = unitOf(tail[0]);
    s = s.slice(0, tail.index);
  }
  return s;
}

/** Accounting negatives "(12.5)", a Unicode minus and a trailing minus become a plain leading "-". */
function normalizeSign(t) {
  let s = t;
  let neg = false;
  if (s.charCodeAt(0) === 40 && s.charCodeAt(s.length - 1) === 41) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  if (s.indexOf("\u2212") >= 0) s = s.replace(/\u2212/g, "-");
  if (s.length > 1 && s.charCodeAt(s.length - 1) === 45) {
    neg = !neg;
    s = s.slice(0, -1).trim();
  }
  return neg && s[0] !== "-" ? `-${s}` : s;
}

/** "1 234,50", "1'234.50" and no-break/narrow spaces as group separators. */
function unspace(s) {
  if (!SPACE_GROUPED.test(s)) return s;
  const flat = s.replace(GROUP_SEPARATORS, "");
  return flat.includes(",") && !flat.includes(".") ? flat.replace(",", ".") : flat;
}

function groupedNumber(s, decimalComma) {
  if (EU_GROUPED.test(s)) return Number(s.replace(/\./g, "").replace(",", "."));
  if (US_GROUPED.test(s)) {
    if (decimalComma && !s.includes(".") && s.split(",").length === 2) return Number(s.replace(",", "."));
    return Number(s.replace(/,/g, ""));
  }
  return EU_PLAIN.test(s) ? Number(s.replace(",", ".")) : NaN;
}

/**
 * Only the genuinely ambiguous shapes depend on `decimalComma`: "1,234" (decimal or thousands?) and "1.234".
 * Everything else is read by its shape: "0,233" and "12,5" are decimals, "1.234.567" and "1,234.56" are grouped.
 */
function numberFromPlain(s, decimalComma) {
  if (PLAIN.test(s)) return decimalComma && EU_GROUPED.test(s) ? Number(s.replace(/\./g, "")) : Number(s);
  return groupedNumber(s, decimalComma);
}

/** "00:09:40" or "26:03:10": a duration (or time of day) in seconds. */
function parseDuration(t) {
  const m = DURATION.exec(t);
  if (!m) return NaN;
  reg.unit = "s";
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function safeNumber(s, decimalComma) {
  if (s === "" || (LEADING_ZERO.test(s) && !/[.,eE]/.test(s))) return NaN;
  const n = numberFromPlain(s, decimalComma);
  if (!Number.isFinite(n)) return NaN;
  return Number.isInteger(n) && !Number.isSafeInteger(n) && !/[.,eE]/.test(s) ? NaN : n;
}

function parseDecorated(trimmed, decimalComma) {
  if (trimmed.length <= 10 && trimmed.includes(":")) {
    const d = parseDuration(trimmed);
    if (d === d) return d;
  }
  return safeNumber(unspace(normalizeSign(stripDecor(normalizeSign(trimmed)).trim())), decimalComma);
}

/** The number text of a cell with currency/percent decoration, signs and group spaces normalised away; null when it cannot be a number. */
export function cleanNumberText(str) {
  const t = String(str).trim();
  if (t === "" || !(isDigitCode(t.charCodeAt(0)) || NUM_START.has(t.charCodeAt(0)) || CODE_LEAD.test(t))) return null;
  const s = unspace(normalizeSign(stripDecor(normalizeSign(t)).trim()));
  return /^[+-]?[\d.,]+$/.test(s) ? s : null;
}

/**
 * Parse a number from text. Handles 1,234.56, 1.234,56, 1 234,50, 1'234.50, currency symbols/codes, percent,
 * accounting negatives and a Unicode minus; NaN when it is not a (safe) number. A currency or percent unit lands in reg.unit.
 */
export function parseNumber(str, decimalComma = false) {
  const t = String(str).trim();
  if (PLAIN_FAST.test(t) && !(decimalComma && t.includes("."))) {
    const n = Number(t);
    return Number.isSafeInteger(n) || !Number.isInteger(n) || t.includes(".") ? n : NaN;
  }
  return parseDecorated(t, decimalComma);
}

function monthIndex(name) {
  return MONTHS[name.slice(0, 3).toLowerCase()] || 0;
}

function toTwoDigitYear(y) {
  if (y.length === 4) return Number(y);
  const n = Number(y);
  return n < 70 ? 2000 + n : 1900 + n;
}

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysInMonth(y, m) {
  if (m === 2) return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28;
  return DAYS[m - 1];
}

function validParts(y, m, d, hh, mi, ss) {
  if (hh > 23 || mi > 59 || ss > 59) return false;
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

function partsToMs(y, m, d, hh = 0, mi = 0, ss = 0, ms = 0) {
  if (!validParts(y, m, d, hh, mi, ss)) return NaN;
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  dt.setUTCHours(hh, mi, ss, ms);
  return dt.getTime();
}

function offsetMinutes(z) {
  if (!z || z.toUpperCase() === "Z") return 0;
  const sign = z[0] === "-" ? -1 : 1;
  const digits = z.slice(1).replace(":", "");
  return sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
}

function parseIso(m) {
  const frac = m[7] ? Number((m[7] + "00").slice(0, 3)) : 0;
  const ms = partsToMs(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0), frac);
  return ms - offsetMinutes(m[8]) * 60000;
}

function hour12(h, ampm) {
  if (!ampm) return h;
  const pm = ampm.toUpperCase() === "PM";
  return (h % 12) + (pm ? 12 : 0);
}

function parseSlash(m, order) {
  const a = Number(m[1]);
  const b = Number(m[2]);
  const [d, mo] = order === "dmy" ? [a, b] : [b, a];
  const hh = hour12(Number(m[4] || 0), m[7]);
  return partsToMs(toTwoDigitYear(m[3]), mo, d, hh, Number(m[5] || 0), Number(m[6] || 0));
}

function parseTextMonth(m, dayFirst) {
  const dayStr = dayFirst ? m[1] : m[2];
  const monthStr = dayFirst ? m[2] : m[1];
  const mo = monthIndex(monthStr);
  if (!mo) return NaN;
  return partsToMs(Number(m[3]), mo, Number(dayStr), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
}

const DATE_RULES = [
  [ISO, (m) => parseIso(m)],
  [YMD_SLASH, (m) => partsToMs(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0))],
  [DMY_DOT, (m) => parseSlash(m, "dmy")],
  [SLASH, (m, order) => parseSlash(m, order)],
  [DAY_MONTH_TEXT, (m) => parseTextMonth(m, true)],
  [MONTH_DAY_TEXT, (m) => parseTextMonth(m, false)],
  [YEAR_MONTH, (m) => partsToMs(Number(m[1]), Number(m[2]), 1)],
];

/**
 * Parse a date/datetime string to epoch ms (UTC) or NaN. Ambiguous dd/mm vs mm/dd follow `order` ("mdy" default).
 * Does not use `new Date(str)`, so results do not depend on the host locale.
 */
export function parseDate(str, order = "mdy") {
  const t = String(str).trim();
  for (const [re, fn] of DATE_RULES) {
    const m = re.exec(t);
    if (m) return fn(m, order);
  }
  return NaN;
}

function slashShape(m) {
  const a = Number(m[1]);
  const b = Number(m[2]);
  reg.dmy = a > 12 && b <= 12;
  reg.mdy = b > 12 && a <= 12;
  const ms = parseSlash(m, reg.dmy ? "dmy" : "mdy");
  if (!Number.isFinite(ms)) return 0;
  reg.num = ms;
  return reg.dmy || reg.mdy ? 1 : 2;
}

/** 0 = not a date, 1 = unambiguous date, 2 = slash date that could be dd/mm or mm/dd. Sets reg.dmy / reg.mdy evidence. */
export function dateShape(t) {
  reg.dmy = false;
  reg.mdy = false;
  const m = SLASH.exec(t);
  if (m) return slashShape(m);
  const ms = parseDate(t);
  if (!Number.isFinite(ms)) return 0;
  reg.num = ms;
  return 1;
}

/** Excel serial day number (1900 system) to epoch ms. */
export function serialToMs(n) {
  return Math.round((n - 25569) * 86400000);
}

export function parseBool(str) {
  return TRUE_TOKENS.has(String(str).trim().toLowerCase());
}

function isDateObject(v) {
  return Object.prototype.toString.call(v) === "[object Date]";
}

function classifyNumber(v) {
  if (!Number.isFinite(v)) return SHAPE.NULL;
  reg.num = v;
  reg.text = String(v);
  return Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER ? SHAPE.INT : SHAPE.DEC;
}

function classifyObject(v) {
  if (isDateObject(v)) {
    const ms = v.getTime();
    if (!Number.isFinite(ms)) return SHAPE.NULL;
    reg.num = ms;
    reg.text = new Date(ms).toISOString();
    return SHAPE.DATE;
  }
  try { reg.text = JSON.stringify(v); } catch { reg.text = String(v); }
  return SHAPE.TEXT;
}

function classifyNumericLooking(t, decimalComma) {
  const n = parseNumber(t, decimalComma);
  if (Number.isNaN(n)) return -1;
  reg.num = n;
  return Number.isSafeInteger(n) && !/[eE]/.test(t) ? SHAPE.INT : SHAPE.DEC;
}

const NUM_START = new Set([40, 43, 45, 46, 36, 8364, 163, 165, 8722]);

function isDigitCode(c) {
  return c >= 48 && c <= 57;
}

function classifyNumericStart(t, decimalComma) {
  const k = classifyNumericLooking(t, decimalComma);
  if (k > 0) return k;
  if (ZERO_LEAD_INT.test(t)) reg.zeroLead = true;
  if (!isDigitCode(t.charCodeAt(0))) return SHAPE.TEXT;
  return t.length >= 6 ? datePath(t) : SHAPE.TEXT;
}

function classifyWordStart(t) {
  if (t.length <= 5 && BOOL_TOKENS.has(t.toLowerCase())) {
    reg.num = TRUE_TOKENS.has(t.toLowerCase()) ? 1 : 0;
    return SHAPE.BOOL;
  }
  if (t.length >= 4 && t.length <= 24 && CODE_LEAD.test(t)) return classifyNumericStart(t, reg.dc);
  return t.length >= 8 && t.length <= 30 && /\d/.test(t) ? datePath(t) : SHAPE.TEXT;
}

function classifyString(s, decimalComma) {
  const t = s.trim();
  reg.text = t;
  const c = t.charCodeAt(0);
  if (isDigitCode(c)) return classifyNumericStart(t, decimalComma);
  if (t.length === 0 || isNullToken(t)) return SHAPE.NULL;
  if (NUM_START.has(c)) return classifyNumericStart(t, decimalComma);
  return classifyWordStart(t);
}

function datePath(t) {
  const ds = dateShape(t);
  reg.ambiguous = ds === 2;
  return ds > 0 ? SHAPE.DATE : SHAPE.TEXT;
}

/** Classify one raw cell (string | number | boolean | Date | object | null). Result details land in `reg`. */
export function classify(v, decimalComma = false) {
  reg.dmy = false;
  reg.mdy = false;
  reg.ambiguous = false;
  reg.unit = "";
  reg.zeroLead = false;
  reg.dc = decimalComma;
  if (v === null || v === undefined) return SHAPE.NULL;
  const kind = typeof v;
  if (kind === "string") return classifyString(v, decimalComma);
  if (kind === "number") return classifyNumber(v);
  if (kind === "boolean") {
    reg.num = v ? 1 : 0;
    reg.text = v ? "true" : "false";
    return SHAPE.BOOL;
  }
  return classifyObject(v);
}
