// The profile contract wants 3-8 insights. Parsers write their own; this tops up with facts that were
// already measured (KPI tiles, file size) so a sparse file never gets padding that was not measured.

import { fmtBytes, fmtInt } from "./util.js";

const MIN = 3;
const MAX = 8;

function kpiFacts(profile) {
  const out = [];
  for (const tab of profile.tabs || []) {
    for (const s of tab.sections) {
      if (s.type !== "kpis") continue;
      for (const item of s.items) out.push(`${item.label}: ${typeof item.value === "number" ? fmtInt(item.value) : item.value}${item.hint ? ` (${item.hint})` : ""}`);
    }
    if (out.length > 0) break;
  }
  return out;
}

export function ensureInsights(profile, file) {
  const list = (profile.insights || []).slice(0, MAX);
  if (list.length >= MIN) return { ...profile, insights: list };
  const have = new Set(list.map((i) => i.text));
  const facts = [...kpiFacts(profile), `File size: ${fmtBytes(file.size)} (${fmtInt(file.size)} bytes).`];
  for (const text of facts) {
    if (list.length >= MIN) break;
    if (!have.has(text)) { list.push({ text, tone: "info" }); have.add(text); }
  }
  return { ...profile, insights: list };
}
