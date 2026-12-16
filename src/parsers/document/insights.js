// The profile contract wants 3-8 insights. Parsers write their own; this tops up with facts that were
// already measured (KPI tiles, file size) so a sparse file never gets padding that was not measured.

import { tr } from "../../i18n/core.js";
import { fmtBytes, fmtInt } from "./util.js";

const MIN = 3;
const MAX = 8;

function kpiFact(item) {
  const value = typeof item.value === "number" ? fmtInt(item.value) : item.value;
  return item.hint ? tr("{label}: {value} ({hint})", { label: item.label, value, hint: item.hint }) : tr("{label}: {value}", { label: item.label, value });
}

function kpiFacts(profile) {
  const out = [];
  for (const tab of profile.tabs || []) {
    for (const s of tab.sections) {
      if (s.type !== "kpis") continue;
      for (const item of s.items) out.push(kpiFact(item));
    }
    if (out.length > 0) break;
  }
  return out;
}

export function ensureInsights(profile, file) {
  const list = (profile.insights || []).slice(0, MAX);
  if (list.length >= MIN) return { ...profile, insights: list };
  const have = new Set(list.map((i) => i.text));
  const facts = [...kpiFacts(profile), tr("File size: {size} ({bytes} bytes).", { size: fmtBytes(file.size), bytes: fmtInt(file.size) })];
  for (const text of facts) {
    if (list.length >= MIN) break;
    if (!have.has(text)) { list.push({ text, tone: "info" }); have.add(text); }
  }
  return { ...profile, insights: list };
}
