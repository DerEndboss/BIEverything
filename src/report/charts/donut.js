// Donut: part-to-whole at a glance, at most six parts plus "Other". Legend lists names + values + shares.
import { esc, toNum, fmtNum, fmtValue, fmtPct, safeHex, clip } from "../format.js";
import { r1 } from "./scale.js";
import { labelColors, tipAttrs } from "./kit.js";
import { tr } from "../../i18n/core.js";

const MAX_PARTS = 6;
const C = 110;
const R = 86;
const T = 22;

export function prepareDonut(sec) {
  const items = (Array.isArray(sec.data) ? sec.data : [])
    .map((d) => ({ label: String((d && d.label) ?? ""), value: toNum(d && d.value), color: safeHex(d && d.color) }))
    .filter((d) => d.value !== null && d.value > 0)
    .sort((a, b) => b.value - a.value);
  if (items.length <= MAX_PARTS + 1) return { parts: items, folded: 0 };
  const head = items.slice(0, MAX_PARTS);
  const tail = items.slice(MAX_PARTS);
  const other = { label: tr("Other ({n})", { n: tail.length }), value: tail.reduce((a, d) => a + d.value, 0), color: null, other: true };
  return { parts: [...head, other], folded: tail.length };
}

function arc(a0, a1) {
  const p = (a) => [r1(C + R * Math.cos(a)), r1(C + R * Math.sin(a))];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  return `M${x0} ${y0}A${R} ${R} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1} ${y1}`;
}

/** {css, key} per part: a custom colour wins, "Other" is neutral, named parts keep their cross-chart colour. */
function partColors(parts) {
  const named = labelColors(parts.map((p) => (p.other ? "Other" : p.label)));
  return parts.map((p, i) => (p.color ? { css: p.color, key: null } : named[i]));
}

/** A share that never rounds to a lie: 99.8 stays "99.8%" (never "100%"), 99.97 is ">99.9%", a sliver is "<0.1%". */
export function shareText(x, digits = x < 0.1 || x >= 0.995 ? 1 : 0) {
  if (x > 0 && x < 0.0005) return "<0.1%";
  if (x < 1 && x >= 0.9995) return ">99.9%";
  return fmtPct(x, digits);
}

function shareOf(p, total) {
  return shareText(p.value / total);
}

function slices(parts, cols, total, unit) {
  const gap = parts.length > 1 ? 2.4 / R : 0;
  let a = -Math.PI / 2;
  return parts
    .map((p, i) => {
      const sweep = (p.value / total) * Math.PI * 2;
      const a0 = a + gap / 2;
      const a1 = a + sweep - gap / 2;
      a += sweep;
      const tip = tipAttrs(p.label, fmtValue(p.value, unit), cols[i].key, shareOf(p, total));
      const shape = parts.length === 1 ? `<circle class="mk dn-s" cx="${C}" cy="${C}" r="${R}" fill="none"` : `<path class="mk dn-s" d="${arc(a0, Math.max(a0 + 0.01, a1))}" fill="none"`;
      return `${shape} stroke-width="${T}" style="stroke:${cols[i].css}" ${tip}/>`;
    })
    .join("");
}

/** Values that already are percentages (they add up to 100): print them once, as percentages. */
function isPercentSplit(total, unit) {
  return !unit && Math.abs(total - 100) < 0.6;
}

function legendList(parts, cols, total, unit) {
  const pct = isPercentSplit(total, unit);
  const rows = parts
    .map(
      (p, i) =>
        `<li><i class="key rect" style="--c:${esc(cols[i].css)}"></i><span class="dn-n" title="${esc(p.label)}">${esc(p.label)}</span><b>${esc(pct ? `${fmtNum(p.value)}%` : fmtValue(p.value, unit))}</b><span class="dn-p">${esc(pct ? "" : shareOf(p, total))}</span></li>`,
    )
    .join("");
  return `<ul class="dn-l">${rows}</ul>`;
}

/** Centre text without repeating itself: a caption that starts with the total ("12 columns") keeps only its words. */
export function centreText(sec, total, leader) {
  if (leader && isPercentSplit(total, sec.unit)) return leaderText(leader, total);
  const main = isPercentSplit(total, sec.unit) ? "100%" : fmtValue(total, sec.unit);
  let caption = String(sec.centerLabel || tr("total")).trim();
  // Chinese puts no space between the figure and its noun
  const lead = caption.match(/^([\d.,]+(?:\s?[A-Za-z]{1,3})?)(?:(?:\s+|(?=[\u2e80-\u9fff]))(.*))?$/);
  if (lead && (lead[1] === main || toNum(lead[1].replace(/,/g, "")) === total || lead[1] === fmtNum(total))) caption = lead[2] || tr("total");
  return { main, caption };
}

/** A split that always adds up to 100% says nothing as a total: the centre names the leading part and its share instead. */
function leaderText(lead, total) {
  return { main: shareText(lead.value / total), caption: clip(lead.label, 16) };
}

/** Two parts are a comparison, not a composition: one segmented bar (28 px) beats a ring. */
function pairBar(parts, cols, total, sec) {
  const last = parts.length - 1;
  const segs = parts
    .map((p, i) => {
      const radius = `${i === 0 ? "6px" : "0"} ${i === last ? "6px 6px" : "0 0"} ${i === 0 ? "6px" : "0"}`;
      const tip = tipAttrs(p.label, fmtValue(p.value, sec.unit), cols[i].key, shareOf(p, total));
      return `<i class="mk dn-s" style="display:block;flex:${r1(p.value)} 1 0;min-width:3px;height:100%;background:${cols[i].css};border-radius:${radius}" ${tip}></i>`;
    })
    .join("");
  const { main, caption } = centreText(sec, total);
  const head = `<div style="display:flex;align-items:baseline;gap:10px;margin-bottom:12px"><b style="font:700 30px/1 'Bricolage Grotesque',sans-serif;color:var(--ink)">${esc(main)}</b><span style="font:500 10.5px 'JetBrains Mono',monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--ink2)">${esc(caption)}</span></div>`;
  const bar = `<div role="img" aria-label="${esc(sec.title || tr("Split"))}" style="display:flex;gap:2px;height:28px;margin-bottom:16px">${segs}</div>`;
  return `<div class="dn" style="display:block;justify-items:stretch;width:100%">${head}${bar}${legendList(parts, cols, total, sec.unit)}</div>`;
}

/** @returns {{html:string, table:object, note?:string}|null} */
export function donutChart(sec) {
  const { parts, folded } = prepareDonut(sec);
  if (!parts.length) return null;
  const total = parts.reduce((a, p) => a + p.value, 0);
  const cols = partColors(parts);
  const table = { head: [tr("Part"), tr("Value"), tr("Share")], rows: parts.map((p) => [p.label, fmtValue(p.value, sec.unit), shareText(p.value / total, 1)]) };
  const note = folded ? tr("The {n} smallest parts are combined into one grey \"Other\" slice.", { n: folded }) : undefined;
  if (parts.length === 2) return { html: pairBar(parts, cols, total, sec), table, note };
  const { main, caption } = centreText(sec, total, parts[0]);
  const center = `<text class="dn-t" x="${C}" y="${C - 4}" text-anchor="middle">${esc(main)}</text><text class="dn-c" x="${C}" y="${C + 18}" text-anchor="middle">${esc(caption)}</text>`;
  const svg = `<svg class="dn-svg" viewBox="0 0 220 220" role="img" aria-label="${esc(sec.title || tr("Donut chart"))}" focusable="false"><circle class="dn-bg" cx="${C}" cy="${C}" r="${R}" fill="none" stroke-width="${T}"/>${slices(parts, cols, total, sec.unit)}${center}</svg>`;
  return { html: `<div class="dn">${svg}${legendList(parts, cols, total, sec.unit)}</div>`, table, note };
}
