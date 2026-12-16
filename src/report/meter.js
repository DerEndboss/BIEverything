// Compact meter strip for a low-priority gauge: one ratio, one bar, one status. Secondary information
// (data quality, completeness) never needs the semicircle or a place in the first screen.
import { esc, toNum, fmtPct } from "./format.js";
import { statusPill } from "./charts/kpis.js";

const STATUS_VARS = { good: "var(--good)", warning: "var(--warning)", serious: "var(--serious)", critical: "var(--critical)" };

function bandStatus(bands, v) {
  const list = (Array.isArray(bands) ? bands : [])
    .map((b) => ({ to: toNum(b && b.to), status: b && STATUS_VARS[b.status] ? b.status : null }))
    .filter((b) => b.to !== null && b.status)
    .sort((a, b) => a.to - b.to);
  const hit = list.find((b) => v <= b.to + 1e-9) || list[list.length - 1];
  return hit ? hit.status : null;
}

/** @returns {{html:string, bare:true}|null} */
export function meterStrip(sec) {
  const raw = toNum(sec.value);
  if (raw === null) return null;
  const v = Math.max(0, Math.min(1, raw));
  const status = bandStatus(sec.bands, v);
  const label = String(sec.label || sec.title || "");
  const color = status ? STATUS_VARS[status] : "var(--s1)";
  const caption = sec.insight ? `<p class="mt-c">${esc(sec.insight)}</p>` : "";
  const pct = fmtPct(v, 1);
  return {
    bare: true,
    html:
      `<div class="mt"><div class="mt-h"><h3 class="mt-l">${esc(String(sec.title || label))}</h3><b class="mt-v">${esc(pct)}</b>${status ? statusPill(status) : ""}</div>` +
      `<div class="mt-bar" role="img" aria-label="${esc(`${label}: ${pct}`)}"><i style="width:${(v * 100).toFixed(1)}%;background:${color}"></i></div>${caption}</div>`,
  };
}
