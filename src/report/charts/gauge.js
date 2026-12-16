// Gauge: one ratio against its limit. Semicircle track, optional status bands, needle dot.
import { esc, toNum, fmtPct } from "../format.js";
import { r1, clamp } from "./scale.js";
import { statusPill } from "./kpis.js";
import { tr } from "../../i18n/core.js";

const CX = 120;
const CY = 118;
const R = 92;
const STATUS_VARS = { good: "var(--good)", warning: "var(--warning)", serious: "var(--serious)", critical: "var(--critical)" };

function pt(f, r = R) {
  const a = Math.PI * (1 - f);
  return [r1(CX + r * Math.cos(a)), r1(CY - r * Math.sin(a))];
}

function arcPath(f0, f1) {
  const [x0, y0] = pt(f0);
  const [x1, y1] = pt(f1);
  return `M${x0} ${y0}A${R} ${R} 0 0 1 ${x1} ${y1}`;
}

export function prepareBands(bands) {
  const list = (Array.isArray(bands) ? bands : [])
    .map((b) => ({ to: toNum(b && b.to), status: b && STATUS_VARS[b.status] ? b.status : null }))
    .filter((b) => b.to !== null && b.status)
    .sort((a, b) => a.to - b.to);
  let prev = 0;
  return list.map((b) => {
    const seg = { from: prev, to: clamp(b.to, 0, 1), status: b.status };
    prev = seg.to;
    return seg;
  });
}

function bandStatus(bands, v) {
  const hit = bands.find((b) => v <= b.to + 1e-9);
  return (hit || bands[bands.length - 1] || {}).status || null;
}

function trackSvg(bands) {
  if (!bands.length) return `<path class="g-track" d="${arcPath(0, 1)}"/>`;
  return bands.filter((b) => b.to > b.from).map((b) => `<path class="g-band" d="${arcPath(b.from, b.to)}" style="stroke:${STATUS_VARS[b.status]}"/>`).join("");
}

function needleSvg(v) {
  const [nx, ny] = pt(v);
  const [ix, iy] = pt(v, R - 22);
  return `<line class="g-needle" x1="${ix}" y1="${iy}" x2="${nx}" y2="${ny}"/><circle class="g-dot" cx="${nx}" cy="${ny}" r="6"/>`;
}

function valueText(raw) {
  const dec = Math.abs(raw * 100 - Math.round(raw * 100)) > 0.05 ? 1 : 0;
  return `<text class="g-v" x="${CX}" y="${CY - 8}" text-anchor="middle">${esc(fmtPct(raw, dec))}</text>`;
}

/** @returns {{html:string, table:object}|null} */
export function gaugeChart(sec) {
  const raw = toNum(sec.value);
  if (raw === null) return null;
  const v = clamp(raw, 0, 1);
  const bands = prepareBands(sec.bands);
  const status = bands.length ? bandStatus(bands, v) : null;
  const fill = bands.length || v <= 0 ? "" : `<path class="g-fill" pathLength="1" d="${arcPath(0, v)}"/>`;
  const ends = `<text class="g-0" x="${pt(0)[0]}" y="${CY + 18}" text-anchor="middle">0</text><text class="g-0" x="${pt(1)[0]}" y="${CY + 18}" text-anchor="middle">100%</text>`;
  const label = `${sec.label || tr("Gauge")}: ${fmtPct(raw, 1)}`;
  const svg = `<svg class="gg" viewBox="0 0 240 150" role="img" aria-label="${esc(label)}" focusable="false">${trackSvg(bands)}${fill}${needleSvg(v)}${valueText(raw)}${ends}</svg>`;
  const pill = status ? `<div class="g-s">${statusPill(status)}</div>` : "";
  return {
    html: `<div class="gw" data-t="${esc(sec.label || tr("Value"))}" data-v="${esc(fmtPct(raw, 1))}">${svg}<div class="g-l">${esc(sec.label || "")}</div>${pill}</div>`,
    table: { head: [tr("Measure"), tr("Value")], rows: [[String(sec.label || tr("Value")), fmtPct(raw, 1)]] },
  };
}
