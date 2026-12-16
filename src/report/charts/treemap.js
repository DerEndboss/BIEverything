// Squarified treemap in HTML (fluid text). Colour = group; without groups one hue, area is the encoding.
import { esc, toNum, fmtValue, fmtPct, clip } from "../format.js";
import { r1 } from "./scale.js";
import { tipAttrs } from "./kit.js";
import { tr } from "../../i18n/core.js";

const H = 56;
const MAX_TILES = 60;

function worst(row, side) {
  const s = row.reduce((a, r) => a + r.area, 0);
  const mx = Math.max(...row.map((r) => r.area));
  const mn = Math.min(...row.map((r) => r.area));
  return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
}

function placeRow(row, box) {
  const sum = row.reduce((a, r) => a + r.area, 0);
  const out = [];
  if (box.w >= box.h) {
    const cw = sum / box.h;
    let y = box.y;
    for (const r of row) {
      out.push({ ...r, x: box.x, y, w: cw, h: r.area / cw });
      y += r.area / cw;
    }
    return { rects: out, box: { x: box.x + cw, y: box.y, w: box.w - cw, h: box.h } };
  }
  const rh = sum / box.w;
  let x = box.x;
  for (const r of row) {
    out.push({ ...r, x, y: box.y, w: r.area / rh, h: rh });
    x += r.area / rh;
  }
  return { rects: out, box: { x: box.x, y: box.y + rh, w: box.w, h: box.h - rh } };
}

/** items: [{area, ...}] sorted desc, areas sum to w*h. Returns rects with x,y,w,h. */
export function squarify(items, box) {
  const rects = [];
  let rest = items.slice();
  let b = box;
  while (rest.length) {
    const side = Math.min(b.w, b.h);
    let row = [];
    let score = Infinity;
    for (const it of rest) {
      const next = [...row, it];
      const w2 = worst(next, side);
      if (row.length && w2 > score) break;
      row = next;
      score = w2;
    }
    const placed = placeRow(row, b);
    rects.push(...placed.rects);
    b = placed.box;
    rest = rest.slice(row.length);
  }
  return rects;
}

function prepareNodes(sec) {
  const all = (Array.isArray(sec.nodes) ? sec.nodes : [])
    .map((n) => ({ label: String((n && n.label) ?? ""), value: toNum(n && n.value), group: n && n.group != null ? String(n.group) : "" }))
    .filter((n) => n.value !== null && n.value > 0)
    .sort((a, b) => b.value - a.value);
  if (all.length <= MAX_TILES) return { nodes: all, folded: 0 };
  const tail = all.slice(MAX_TILES - 1);
  const other = { label: tr("{n} smaller items", { n: tail.length }), value: tail.reduce((a, n) => a + n.value, 0), group: "", other: true };
  return { nodes: [...all.slice(0, MAX_TILES - 1), other], folded: tail.length };
}

const isNeutral = (group) => /^other$/i.test(group) || group === tr("Other");

/** Longest shared leading path (whole segments, ending in "/") that leaves every named tile something to say. */
export function commonPrefix(labels) {
  if (labels.length < 2) return "";
  const parts = labels.map((l) => l.split("/"));
  const first = parts[0];
  let n = 0;
  while (parts.every((p) => p[n] === first[n] && p.slice(n + 1).join("/") !== "")) n += 1;
  return n ? `${first.slice(0, n).join("/")}/` : "";
}

/** Adds `shown` (the label without the shared path prefix) to every node; returns the prefix that was cut. */
function shortenLabels(nodes) {
  const named = nodes.filter((n) => !n.other && !isNeutral(n.group));
  const prefix = commonPrefix(named.map((n) => n.label));
  for (const n of nodes) n.shown = prefix && n.label.startsWith(prefix) ? n.label.slice(prefix.length) : n.label;
  return prefix;
}

function groupSlots(nodes) {
  const totals = new Map();
  for (const n of nodes) if (n.group && !isNeutral(n.group)) totals.set(n.group, (totals.get(n.group) || 0) + n.value);
  const ranked = [...totals.keys()].sort((a, b) => totals.get(b) - totals.get(a));
  return new Map(ranked.map((g, i) => [g, i]));
}

/** Slot 8 is the neutral "Other" colour: the folded tail and any group called "Other". */
function tileSlot(r, ctx) {
  if (r.other || isNeutral(r.group)) return 8;
  return ctx.slots.size ? (ctx.slots.get(r.group) ?? 8) : 0;
}

/** Container widths (px) at which a tile's label may appear; a tile joins the first one that gives its text room. */
const LABEL_BREAKS = [240, 260, 280, 300, 320, 340, 360, 380, 400, 420, 440, 460, 480, 560, 680, 800, 960, 1120, 1280, 1440];
const NARROW = 480; // below this container width the labels use tighter padding and a smaller face (see labelRules)
const WIDE_TEXT = { char: 7.2, pad: 18 };
const NARROW_TEXT = { char: 6.5, pad: 8 };

/** Smallest container width (a break) at which `chars` characters fit into the tile, or null when they never do. */
function breakFor(r, chars) {
  const widthFor = (t) => ((t.pad + chars * t.char) * 100) / r.w;
  const tight = LABEL_BREAKS.find((b) => b >= widthFor(NARROW_TEXT));
  if (tight !== undefined && tight < NARROW) return tight;
  return LABEL_BREAKS.find((b) => b >= widthFor(WIDE_TEXT)) ?? null;
}

/** The name needs the whole label or at least six characters; the value (monospace) must fit whole or it goes. */
function tileLabel(r, ctx, hp) {
  const name = breakFor(r, Math.max(1, Math.min(r.shown.length, 6)));
  if (name === null || hp < 13) return { html: "", name: null, val: null };
  const value = fmtValue(r.value, ctx.unit);
  const val = hp >= 24 ? breakFor(r, Math.ceil(value.length * 0.95)) : null;
  const tm = val === null ? "" : `<span class="tm-v"${val > name ? ` data-lv="${val}"` : ""}>${esc(value)}</span>`;
  return { html: `<span class="tm-n">${esc(r.shown)}</span>${tm}`, name, val: val !== null && val > name ? val : null };
}

/** Labels follow the real width of the treemap (container queries), not the width the renderer assumed. */
function labelRules(names, vals) {
  const rule = (b, sel) => `@container tm (max-width:${b - 1}px){${sel}}`;
  const rules = [...names].sort((a, b) => a - b).map((b) => rule(b, `.tm-t[data-lm="${b}"] span{display:none}`));
  for (const b of [...vals].sort((a, c) => a - c)) rules.push(rule(b, `.tm-v[data-lv="${b}"]{display:none}`));
  if (!rules.length) return "";
  rules.push(`@container tm (max-width:${NARROW - 1}px){.tm-t span{padding-left:4px;padding-right:4px}.tm-n{font-size:.74rem}}`);
  return `<style>${rules.join("")}</style>`;
}

function tileHtml(r, ctx) {
  const slot = tileSlot(r, ctx);
  const share = fmtPct(r.value / ctx.total, r.value / ctx.total < 0.1 ? 1 : 0);
  const wp = r.w;
  const hp = (r.h / H) * 100;
  const label = tileLabel(r, ctx, hp);
  if (label.name !== null) ctx.names.add(label.name);
  if (label.val !== null) ctx.vals.add(label.val);
  const tip = tipAttrs(r.label, fmtValue(r.value, ctx.unit), slot >= 8 ? null : `s${slot + 1}`, [r.group, share].filter(Boolean).join(" \u00b7 "));
  const fill = slot >= 8 ? "var(--other)" : `var(--s${slot + 1})`;
  const pos = `left:${r1(r.x)}%;top:${r1((r.y / H) * 100)}%;width:${r1(wp)}%;height:${r1(hp)}%`;
  return `<div class="tm-t mk${slot === 3 ? " ti-d" : ""}" style="${pos}"${label.name === null ? "" : ` data-lm="${label.name}"`} ${tip} tabindex="0"><i style="background:${fill}"></i>${label.html}</div>`;
}

function treemapNote(prefix, folded) {
  const parts = [];
  if (prefix) parts.push(tr("Labels leave out the shared path \"{path}\"; the table view lists the full names.", { path: clip(prefix, 60) }));
  if (folded) parts.push(tr("The {n} smallest items are combined into the grey \"{n} smaller items\" block; the table view lists every item.", { n: folded }));
  return parts.length ? parts.join(" ") : undefined;
}

/** @returns {{html:string, table:object, note?:string}|null} */
export function treemapChart(sec) {
  const { nodes, folded } = prepareNodes(sec);
  if (!nodes.length) return null;
  const total = nodes.reduce((a, n) => a + n.value, 0);
  const prefix = shortenLabels(nodes);
  const areas = nodes.map((n) => ({ ...n, area: (n.value / total) * 100 * H }));
  const rects = squarify(areas, { x: 0, y: 0, w: 100, h: H });
  const ctx = { total, unit: sec.unit, slots: groupSlots(nodes), names: new Set(), vals: new Set() };
  const hasNeutral = nodes.some((n) => isNeutral(n.group));
  const named = [...ctx.slots.keys()].slice(0, 8).map((g, i) => `<li><i class="key rect" style="--c:var(--s${i + 1})"></i>${esc(g)}</li>`);
  if (hasNeutral) named.push(`<li><i class="key rect" style="--c:var(--other)"></i>${esc(tr("Other"))}</li>`);
  const items = ctx.slots.size ? named.join("") : "";
  const html = rects.map((r) => tileHtml(r, ctx)).join("");
  return {
    html: `<div class="tm" style="container:tm/inline-size" role="img" aria-label="${esc(sec.title || tr("Treemap"))}">${labelRules(ctx.names, ctx.vals)}${html}</div>${items ? `<ul class="lg">${items}</ul>` : ""}`,
    table: { head: [tr("Item"), tr("Value"), tr("Share"), ...(ctx.slots.size ? [tr("Group")] : [])], rows: nodes.map((n) => [n.label, fmtValue(n.value, sec.unit), fmtPct(n.value / total, 1), ...(ctx.slots.size ? [n.group || "—"] : [])]) },
    note: treemapNote(prefix, folded),
  };
}
