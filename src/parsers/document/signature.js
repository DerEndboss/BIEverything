// Helpers for the "signature chart" contract: Section.focus (the ONE mark that carries a finding)
// and donut centres that say something. Only ever points at a mark when the data shows a clear leader.

import { tr, getLang } from "../../i18n/core.js";
import { fmtPct } from "./util.js";

const LEAD = 1.15; // the leader must beat the runner-up by 15%

function values(list) {
  return list.map((v) => (Number.isFinite(v) ? v : 0));
}

/** Index of the single largest value, or -1 when it ties or does not clearly lead. */
export function leaderIndex(list, lead = LEAD) {
  const v = values(list);
  if (v.length < 2) return -1;
  let best = 0;
  for (let i = 1; i < v.length; i++) if (v[i] > v[best]) best = i;
  if (!(v[best] > 0)) return -1;
  const second = Math.max(...v.filter((_, i) => i !== best));
  return v[best] >= second * lead && v[best] > second ? best : -1;
}

/** Focus for a bar section's data array ({label,value}); undefined without a leader (15% ahead by default) or with fewer than 3 bars. */
export function barFocus(data, note, lead = LEAD) {
  if (!Array.isArray(data) || data.length < 3) return undefined;
  const index = leaderIndex(data.map((d) => d.value), lead);
  if (index < 0) return undefined;
  return note ? { index, label: note } : { index };
}

/** Focus for a line's points ({x,y}): the unique peak, when the series has enough points and the peak is 10% above their mean. */
export function peakFocus(points, note) {
  if (!Array.isArray(points) || points.length < 5) return undefined;
  const ys = values(points.map((p) => p.y));
  const index = leaderIndex(ys, 1);
  const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
  if (index < 0 || ys[index] < mean * 1.1) return undefined;
  const focus = { x: points[index].x };
  if (note) focus.label = note;
  return focus;
}

/**
 * Focus for a line-length histogram: the long-line tail when there is one (the last bin holds lines past the cap),
 * else the most common non-empty length. The empty-line bin never carries a finding.
 */
export function lengthFocus(bins, hasTail) {
  if (!Array.isArray(bins) || bins.length < 4) return undefined;
  if (hasTail) return { index: bins.length - 1, x: bins[bins.length - 1].x0 };
  const counts = bins.map((b, i) => (i === 0 && b.x0 === 0 ? 0 : b.count));
  const index = leaderIndex(counts);
  return index < 0 ? undefined : { index, x: bins[index].x0 };
}

// Only English and Spanish write a label in lower case inside a caption (German nouns keep their capital).
const LOWERABLE = { en: /^[A-Z][a-z &]*$/, es: /^\p{Lu}[\p{Ll} &]*$/u };

function lowerLabel(label) {
  const s = String(label);
  const re = LOWERABLE[getLang()];
  return re && re.test(s) ? s.toLowerCase() : s;
}

/** Donut centre caption naming the leading part: "62% letters". Empty string when there is nothing to lead. */
export function leadCentre(data, fallback = "") {
  const parts = (data || []).filter((d) => d && d.value > 0);
  const total = parts.reduce((a, d) => a + d.value, 0);
  if (parts.length < 2 || total <= 0) return fallback;
  const top = parts.reduce((a, d) => (d.value > a.value ? d : a));
  const share = top.value / total;
  const pct = share >= 0.995 && share < 1 ? ">99%" : fmtPct(share, share < 0.1 ? 1 : 0); // never round a part up to "100%"
  return tr("{pct} {label}", { pct, label: lowerLabel(top.label) });
}
