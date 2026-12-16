// Log-file analysis: timestamps, levels, events over time, repeated messages, HTTP status classes.

import { section } from "../../core/profile.js";
import { fmtInt, fmtPct, kpi, truncate, safeDiv } from "./util.js";
import { redactSecrets } from "./redact.js";
import { peakFocus, leadCentre } from "./signature.js";

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const ISO = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,6}))?\s*(Z|[+-]\d{2}:?\d{2})?/;
const APACHE = /\[(\d{1,2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})\]/;
const SYSLOG = /^([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\b/;
const LEVEL = /\b(FATAL|CRITICAL|SEVERE|ERROR|ERR|WARN(?:ING)?|NOTICE|INFO|DEBUG|TRACE|VERBOSE)\b/i;
const HTTP = /"\s*(GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH)\s+([^"\s]*)[^"]*"\s+(\d{3})\s/;

export const LEVEL_ORDER = ["ERROR", "WARN", "INFO", "DEBUG"];

export function normalizeLevel(raw) {
  const u = raw.toUpperCase();
  if (/^(FATAL|CRITICAL|SEVERE|ERR|ERROR)$/.test(u)) return "ERROR";
  if (u.startsWith("WARN")) return "WARN";
  if (u === "INFO" || u === "NOTICE") return "INFO";
  return "DEBUG";
}

function tzOffsetMs(tz) {
  if (!tz || tz === "Z") return 0;
  const m = /([+-])(\d{2}):?(\d{2})/.exec(tz);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000;
}

/** Parses the first recognisable timestamp in a line (epoch ms or null). */
export function parseTimestamp(line, fallbackYear) {
  const head = line.length > 300 ? line.slice(0, 300) : line;
  let m = ISO.exec(head);
  if (m) {
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? Number((m[7] + "00").slice(0, 3)) : 0);
    return ms - tzOffsetMs(m[8]);
  }
  m = APACHE.exec(head);
  if (m && m[2].toLowerCase() in MONTHS) {
    return Date.UTC(+m[3], MONTHS[m[2].toLowerCase()], +m[1], +m[4], +m[5], +m[6]) - tzOffsetMs(m[7]);
  }
  m = SYSLOG.exec(head);
  if (m && fallbackYear && m[1].toLowerCase() in MONTHS) {
    return Date.UTC(fallbackYear, MONTHS[m[1].toLowerCase()], +m[2], +m[3], +m[4], +m[5]);
  }
  return null;
}

/** Quick check on the first lines: do enough of them start with a timestamp? */
export function looksLikeLog(lines, fallbackYear) {
  const sample = lines.filter((l) => l.trim() !== "").slice(0, 60);
  if (sample.length < 3) return false;
  const hits = sample.filter((l) => parseTimestamp(l, fallbackYear) !== null).length;
  return hits / sample.length >= 0.4;
}

/** Failing-request key that keeps the status and the method: "502 GET /api/orders/#". */
function httpKey(h) {
  const path = h[2].split("?")[0].replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, "#").replace(/\d+/g, "#").slice(0, 100);
  return `${h[3]} ${h[1]} ${path}`;
}

/** Without a severity word, a request counts by its status: 5xx as an error, 4xx as a warning. */
function levelFromStatus(status) {
  if (status[0] === "5") return "ERROR";
  return status[0] === "4" ? "WARN" : "INFO";
}

function messageKey(line) {
  return line
    .replace(ISO, "").replace(APACHE, "").replace(SYSLOG, "")
    .replace(/\b0x[0-9a-f]+\b/gi, "#").replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, "#")
    .replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 140);
}

const MAX_EVENTS = 2000000;
const MAX_PATTERNS = 20000;
// patterns for an access log: the key is "status METHOD path", not a free-text message


export function createLogHook(fallbackYear) {
  const ts = [];
  const lvl = [];
  const st = { lines: 0, timed: 0, continuation: 0, levels: { ERROR: 0, WARN: 0, INFO: 0, DEBUG: 0 }, http: new Map(), patterns: new Map(), errorPatterns: new Map(), capped: false, first: null, last: null, httpTotal: 0, statusLevelled: 0 };

  function notePattern(map, key) {
    if (!map.has(key) && map.size >= MAX_PATTERNS) return;
    map.set(key, (map.get(key) || 0) + 1);
  }

  function levelOf(raw) {
    const lm = LEVEL.exec(raw.length > 400 ? raw.slice(0, 400) : raw);
    return lm ? normalizeLevel(lm[1]) : "";
  }

  function noteHttp(h) {
    st.httpTotal++;
    const k = `${h[3][0]}xx`;
    st.http.set(k, (st.http.get(k) || 0) + 1);
  }

  function noteTime(t, level) {
    st.first = st.first === null ? t : Math.min(st.first, t);
    st.last = st.last === null ? t : Math.max(st.last, t);
    if (ts.length >= MAX_EVENTS) { st.capped = true; return; }
    ts.push(t);
    lvl.push(level ? LEVEL_ORDER.indexOf(level) : -1);
  }

  function noteEvent(raw, t) {
    st.timed++;
    const h = HTTP.exec(raw.length > 2000 ? raw.slice(0, 2000) : raw);
    if (h) noteHttp(h);
    let level = levelOf(raw);
    if (!level && h) { level = levelFromStatus(h[3]); st.statusLevelled++; }
    if (level) st.levels[level]++;
    const key = h ? httpKey(h) : messageKey(raw);
    notePattern(st.patterns, key);
    if (level === "ERROR" || level === "WARN") notePattern(st.errorPatterns, key);
    noteTime(t, level);
  }

  return {
    line(raw) {
      if (raw.trim() === "") return;
      st.lines++;
      const t = parseTimestamp(raw, fallbackYear);
      if (t === null) st.continuation++;
      else noteEvent(raw, t);
    },
    result() { return { ...st, ts, lvl }; },
  };
}

function bucketSeries(r, bins = 60) {
  const span = Math.max(1, r.last - r.first);
  const width = Math.max(1000, Math.ceil(span / bins));
  const n = Math.min(bins, Math.floor(span / width) + 1);
  const total = new Array(n).fill(0);
  const per = LEVEL_ORDER.map(() => new Array(n).fill(0));
  for (let i = 0; i < r.ts.length; i++) {
    const b = Math.min(n - 1, Math.floor((r.ts[i] - r.first) / width));
    total[b]++;
    if (r.lvl[i] >= 0) per[r.lvl[i]][b]++;
  }
  const pts = (arr) => arr.map((y, i) => ({ x: r.first + i * width, y }));
  return { width, total: pts(total), per: per.map(pts) };
}

function fmtSpan(ms) {
  const s = ms / 1000;
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} days`;
}

function patternRows(map, n) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([message, count]) => ({ count, message: truncate(redactSecrets(message).text, 160) }));
}

/** Centre caption of the severity donut: the share of errors when there are any, else the leading level. */
function levelCentre(r, levelData) {
  const total = levelData.reduce((a, d) => a + d.value, 0);
  if (r.levels.ERROR > 0) return `${fmtPct(safeDiv(r.levels.ERROR, total), r.levels.ERROR / total < 0.1 ? 1 : 0)} errors`;
  return leadCentre(levelData, `${fmtInt(total)} levelled`);
}

/** Status classes of the requests; the focus is the worst class present (server errors, else client errors). */
function httpSection(r) {
  const data = [...r.http.entries()].sort().map(([label, value]) => ({ label, value }));
  const worst = data.findIndex((d) => d.label === "5xx") >= 0 ? "5xx" : "4xx";
  const index = data.findIndex((d) => d.label === worst);
  const note = worst === "5xx" ? "server errors" : "client errors";
  return section("bar", "l-http", "HTTP status classes", {
    span: 6, orientation: "v", data, valueLabel: "requests", focus: index >= 0 && data.length > 1 ? { index, label: note } : undefined,
  });
}

function logKpis(r) {
  return section("kpis", "l-kpis", "Log at a glance", {
    span: 12,
    items: [
      kpi("Timestamped events", r.timed), kpi("Time span", fmtSpan(r.last - r.first)),
      kpi("Errors", r.levels.ERROR, { status: r.levels.ERROR ? "critical" : "good" }),
      kpi("Warnings", r.levels.WARN, { status: r.levels.WARN ? "warning" : "good" }),
      kpi("Continuation lines", r.continuation, { hint: "lines without a timestamp, e.g. stack traces" }),
    ],
  });
}

function timeSection(r) {
  const series = bucketSeries(r);
  const lines = [{ name: "All events", points: series.total }];
  LEVEL_ORDER.forEach((name, i) => { if (r.levels[name] > 0) lines.push({ name, points: series.per[i] }); });
  return section("line", "l-time", "Events over time", {
    span: 12, series: lines, xType: "time", yLabel: "events per bucket", area: true, focus: peakFocus(series.total, "busiest stretch"),
    subtitle: `${fmtInt(series.total.length)} equal time buckets${r.capped ? "; first 2,000,000 events only" : ""}`,
  });
}

export function logSections(r) {
  if (r.timed === 0) return [];
  const levelData = LEVEL_ORDER.filter((l) => r.levels[l] > 0).map((l) => ({ label: l, value: r.levels[l] }));
  const out = [logKpis(r), timeSection(r)];
  if (levelData.length) out.push(section("donut", "l-levels", "Severity", { span: r.http.size ? 6 : 4, data: levelData, centerLabel: levelCentre(r, levelData) }));
  if (r.http.size) out.push(httpSection(r));
  const rows = patternRows(r.patterns, 12);
  out.push(section("table", "l-patterns", "Most repeated messages", {
    span: r.http.size || levelData.length === 0 ? 12 : 8, columns: [{ key: "count", label: "Times", type: "number", align: "right" }, { key: "message", label: "Message (numbers masked as #)", type: "string" }],
    rows, totalRows: r.patterns.size, note: "Timestamps, numbers and ids are masked so repeats group together.",
  }));
  const errRows = patternRows(r.errorPatterns, 10);
  if (errRows.length) {
    out.push(section("table", "l-errors", "Top problems (errors, warnings, HTTP 4xx/5xx)", {
      span: 12, columns: [{ key: "count", label: "Times", type: "number", align: "right" }, { key: "message", label: "Message", type: "string" }],
      rows: errRows, totalRows: r.errorPatterns.size,
    }));
  }
  return out;
}

export function logInsight(r) {
  if (r.timed === 0) return null;
  const err = r.levels.ERROR;
  const share = safeDiv(err, r.timed);
  return { errors: err, share, span: r.last - r.first };
}
