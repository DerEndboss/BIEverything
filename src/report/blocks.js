// Non-chart section blocks: table shell, key/value, swatches, words, image, tree, callout, text.
import { esc, toNum, fmtValue, fmtCell, fmtPct, fmtNum, safeHex, clip } from "./format.js";
import { r1 } from "./charts/scale.js";
import { safeName } from "./names.js";
import { tipAttrs } from "./charts/kit.js";
import { tr } from "../i18n/core.js";

export const PAGE_SIZE = 25;
const WORD_CAP = 40;

// ---- table ------------------------------------------------------------------------------------
export function prepareColumns(sec) {
  return (Array.isArray(sec.columns) ? sec.columns : [])
    .filter((c) => c && c.key !== undefined)
    .map((c) => {
      const type = ["number", "string", "date", "bool"].includes(c.type) ? c.type : "string";
      return { key: String(c.key), label: String(c.label ?? c.key), type, align: c.align === "left" || c.align === "right" || c.align === "center" ? c.align : type === "number" ? "right" : "left" };
    });
}

function cellHtml(col, v) {
  const text = fmtCell(col.type, v);
  if (v === null || v === undefined || v === "") return `<td class="${col.align} nu">—</td>`;
  if (col.type === "bool") return `<td class="${col.align}"><span class="bl ${text === "true" ? "t" : "f"}">${esc(text)}</span></td>`;
  const shown = safeName(text);
  const title = shown.length > 40 ? ` title="${esc(clip(shown, 300))}"` : "";
  return `<td class="${col.align}${col.type === "number" || col.type === "date" ? " mono" : ""}"${title}>${esc(clip(shown, 400))}</td>`;
}

export function tableBlock(sec, ctx) {
  const cols = prepareColumns(sec);
  const rows = (Array.isArray(sec.rows) ? sec.rows : []).filter((r) => r && typeof r === "object");
  if (!cols.length || !rows.length) return null;
  const total = toNum(sec.totalRows) ?? rows.length;
  const head = cols.map((c) => `<th scope="col" class="${c.align}" aria-sort="none"><button type="button" class="tb-h" data-c="${esc(c.key)}">${esc(c.label)}<i class="so" aria-hidden="true"></i></button></th>`).join("");
  const body = rows.slice(0, PAGE_SIZE).map((r) => `<tr>${cols.map((c) => cellHtml(c, r[c.key])).join("")}</tr>`).join("");
  const shown = Math.min(PAGE_SIZE, rows.length);
  const trunc = total > rows.length ? ` ${tr("Showing {shown} of {total} rows from the file.", { shown: fmtNum(rows.length), total: fmtNum(total) })}` : "";
  return {
    html:
      `<div class="tb" data-sp="${ctx.sp}"><div class="tb-bar"><label class="tb-s"><span class="vh">${esc(tr("Search rows"))}</span><input class="tb-q" type="search" placeholder="${esc(tr("Search rows"))}" autocomplete="off" spellcheck="false"></label>` +
      `<span class="tb-i" aria-live="polite">${esc(tr("Rows {from}–{to} of {n}", { from: 1, to: shown, n: fmtNum(rows.length) }))}</span><button type="button" class="btn tb-csv">${esc(tr("Export CSV"))}</button></div>` +
      `<div class="tb-w" tabindex="0" role="region" aria-label="${esc(sec.title || tr("Table"))}"><table class="tb-t"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>` +
      `<div class="tb-pg"><button type="button" class="btn tb-p" data-d="-1" disabled>${esc(tr("Previous"))}</button><span class="tb-pi">${esc(tr("Page {page} of {pages}", { page: 1, pages: Math.max(1, Math.ceil(rows.length / PAGE_SIZE)) }))}</span><button type="button" class="btn tb-p" data-d="1"${rows.length <= PAGE_SIZE ? " disabled" : ""}>${esc(tr("Next"))}</button></div></div>`,
    note: `${sec.note ? `${sec.note} ` : ""}${trunc}`.trim() || undefined,
  };
}

// ---- key / value ------------------------------------------------------------------------------
const HEX_ROW = /^(?:[0-9a-f]{2} ){4,}/i;
const isHexRow = (p) => typeof p.v === "string" && /^[0-9a-f]{4,8}$/i.test(String(p.k)) && HEX_ROW.test(p.v);

/** Prose wraps at word boundaries; only a long token without spaces (a hash, a path) is set in mono and broken anywhere. */
function pairRow(p) {
  const v = p.v === null || p.v === undefined || p.v === "" ? "\u2014" : typeof p.v === "number" ? fmtNum(p.v) : safeName(p.v);
  const token = v.length > 24 && !/\s/.test(v);
  return `<div class="kvr"><dt>${esc(safeName(p.k))}</dt><dd${token ? ' class="tok"' : ""}>${esc(clip(v, 600))}</dd></div>`;
}

/** A hex dump is one monospace block (offset | hex | ASCII), one line per row, never re-wrapped. */
function hexBlock(rows) {
  if (!rows.length) return "";
  const lines = rows.map((p) => `<span class="hx-o">${esc(p.k)}</span>  ${esc(clip(p.v, 200))}`).join("\n");
  return `<div class="hx" tabindex="0" role="region" aria-label="${esc(tr("Hex dump"))}"><pre>${lines}</pre></div>`;
}

export function keyvalueBlock(sec) {
  const pairs = (Array.isArray(sec.pairs) ? sec.pairs : []).filter((p) => p && p.k != null);
  if (!pairs.length) return null;
  const hex = pairs.filter(isHexRow);
  const rest = pairs.filter((p) => !isHexRow(p));
  const dl = rest.length ? `<dl class="kvl">${rest.map(pairRow).join("")}</dl>` : "";
  return { html: `${dl}${hexBlock(hex)}`, table: { head: [tr("Key"), tr("Value")], rows: pairs.map((p) => [String(p.k), String(p.v ?? "\u2014")]) } };
}

// ---- swatches ---------------------------------------------------------------------------------
/** Label colour with the higher WCAG contrast against the fill (the white/black crossover sits at luminance ~0.18). */
function labelInk(hex) {
  const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#0b0b0b" : "#ffffff";
}

const SW_MANY = 12;
// Each swatch is its own size container: its hex and share are printed only when the swatch is wide enough for them
// (the strip stays readable at any card width), the tooltip and the table view always carry both.
const SW_CSS = ".sws .sw>b,.sws .sw>span{display:none}@container sw (min-width:54px){.sws .sw>b,.sws .sw>span{display:block}}";

/**
 * Shares are fractions of ALL pixels/frames. When the shown colours sum to 1 or less they are printed raw, so a clipped
 * palette (top 6 of 8 clusters = 0.76) never inflates a colour beyond what the findings text says. Only data that
 * overshoots 1 (shares given on another scale) is scaled down to fit.
 */
function shareDivisor(sum) {
  return sum <= 1.0001 ? (sum > 0 ? 1 : 0) : sum;
}

function swatchTip(c, share) {
  return tipAttrs(c.name || c.hex, c.hex.toUpperCase(), null, fmtPct(share, share < 0.1 ? 1 : 0));
}

/** A few swatches: widths follow the shares, labels appear where they fit. */
function swatchStrip(colors, total) {
  return colors
    .map((c) => {
      const share = c.share === null ? 1 / colors.length : c.share / total;
      const label = `<b>${esc(c.hex.toUpperCase())}</b><span>${esc(fmtPct(share, share < 0.1 ? 1 : 0))}</span>`;
      return `<div class="sw mk" style="flex:${r1(Math.max(share, 0.04) * 100)} 1 0;container:sw/inline-size;background:${c.hex};color:${labelInk(c.hex)}" ${swatchTip(c, share)} tabindex="0">${label}</div>`;
    })
    .join("");
}

/** Many swatches (one per frame): a continuous strip without padding or labels, so nothing is ever pushed out of the card. */
function swatchTimeline(colors, total) {
  return colors
    .map((c) => {
      const share = c.share === null ? 1 / colors.length : c.share / total;
      return `<div class="sw mk" style="flex:${r1(Math.max(share, 0.005) * 1000)} 1 0;padding:0;background:${c.hex}" ${swatchTip(c, share)} tabindex="0"></div>`;
    })
    .join("");
}

/** One end of a named span. The separator is read from the translated "{from} to {to}", so any language splits. */
function spanEnds(name) {
  const sep = tr("{from} to {to}", { from: "\u0000", to: "\u0000" }).split("\u0000")[1];
  return sep ? name.split(sep) : [name];
}

/** The start and the end of the named span ("0:00 to 0:04" ... "0:56 to 1:00" -> "0:00", "1:00"), or null. */
function timelineEnds(colors) {
  const first = spanEnds(colors[0].name)[0];
  const last = spanEnds(colors[colors.length - 1].name).pop();
  return first && last && first !== last ? [first, last] : null;
}

function swatchTicks(colors) {
  const ends = colors.every((c) => c.name) ? timelineEnds(colors) : null;
  if (!ends) return "";
  return `<div class="sw-t" style="display:flex;justify-content:space-between;margin-top:6px;font:500 .72rem/1 'JetBrains Mono',monospace;color:var(--ink2)"><span>${esc(clip(ends[0], 12))}</span><span>${esc(clip(ends[1], 12))}</span></div>`;
}

export function swatchesBlock(sec) {
  const colors = (Array.isArray(sec.colors) ? sec.colors : [])
    .map((c) => ({ hex: safeHex(c && c.hex), share: toNum(c && c.share), name: c && c.name != null ? String(c.name) : "" }))
    .filter((c) => c.hex);
  if (!colors.length) return null;
  const total = shareDivisor(colors.reduce((a, c) => a + (c.share ?? 0), 0)) || colors.length;
  const many = colors.length > SW_MANY;
  const strip = many ? swatchTimeline(colors, total) : swatchStrip(colors, total);
  const style = many ? ' style="gap:1px;height:84px"' : "";
  return {
    html: `<style>${SW_CSS}</style><div class="sws${many ? " sws-many" : ""}"${style} role="img" aria-label="${esc(sec.title || tr("Colour swatches"))}">${strip}</div>${many ? swatchTicks(colors) : ""}`,
    table: { head: [tr("Colour"), tr("Name"), tr("Share")], rows: colors.map((c) => [c.hex.toUpperCase(), c.name || "—", c.share === null ? "—" : fmtPct(c.share / total, 1)]) },
  };
}

// ---- words ------------------------------------------------------------------------------------
export function wordsBlock(sec) {
  const words = (Array.isArray(sec.data) ? sec.data : [])
    .map((w) => ({ word: String((w && w.word) ?? ""), count: toNum(w && w.count) }))
    .filter((w) => w.word && w.count !== null && w.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, WORD_CAP);
  if (!words.length) return null;
  const max = Math.log(words[0].count + 1);
  const min = Math.log(words[words.length - 1].count + 1);
  // largest words in the middle, smaller ones alternating outward
  const placed = [];
  words.forEach((w, i) => (i % 2 ? placed.unshift(w) : placed.push(w)));
  const spans = placed
    .map((w) => {
      const t = max === min ? 0.5 : (Math.log(w.count + 1) - min) / (max - min);
      const rank = words.indexOf(w);
      const cls = rank === 0 ? " top" : rank < 3 ? " hi" : "";
      return `<span class="wd mk${cls}" style="font-size:${r1(0.82 + t * 0.78)}rem;font-weight:${Math.round(400 + t * 300)}" ${tipAttrs(w.word, fmtNum(w.count), null, tr("occurrences"))} tabindex="0">${esc(w.word)}</span>`;
    })
    .join(" ");
  return {
    html: `<div class="wds" role="img" aria-label="${esc(sec.title || tr("Word cloud"))}">${spans}</div>`,
    table: { head: [tr("Word"), tr("Count")], rows: words.map((w) => [w.word, fmtNum(w.count)]) },
  };
}

// ---- image ------------------------------------------------------------------------------------
const PALETTE_CAP = 8;

/** Dominant colours beside the picture: chip, hex and a share bar per colour (colour is never the only carrier: the hex is printed). */
function paletteHtml(raw) {
  const colors = (Array.isArray(raw) ? raw : [])
    .map((c) => ({ hex: safeHex(c && c.hex), share: toNum(c && c.share) }))
    .filter((c) => c.hex)
    .slice(0, PALETTE_CAP);
  if (!colors.length) return "";
  const total = shareDivisor(colors.reduce((a, c) => a + (c.share ?? 0), 0));
  const rows = colors.map((c) => {
    const pct = total > 0 && c.share !== null ? (c.share / total) * 100 : null;
    const bar = pct === null ? "" : `<span class="pl-b"><i style="width:${r1(Math.max(pct, 2))}%;background:${c.hex}"></i></span><span class="pl-s">${esc(fmtPct(pct / 100, pct < 10 ? 1 : 0))}</span>`;
    return `<li><i class="pl-c" style="background:${c.hex}"></i><span class="pl-h">${esc(c.hex.toUpperCase())}</span>${bar}</li>`;
  });
  return `<div class="im-pal"><p class="im-pt">${esc(tr("Dominant colours"))}</p><ul class="pl">${rows.join("")}</ul></div>`;
}

export function imageBlock(sec) {
  const src = typeof sec.dataUrl === "string" ? sec.dataUrl : "";
  const ok = /^data:image\/(png|jpe?g|webp|gif|avif|bmp|svg\+xml)[;,]/i.test(src) || src === "#embedded";
  if (!ok) return null;
  const alt = String(sec.alt ?? sec.title ?? "");
  // a checkerboard only belongs behind real transparency (profile flag), never behind an opaque photo
  const checker = sec.hasAlpha === true ? " alpha" : "";
  const pal = paletteHtml(sec.palette);
  const cap = sec.caption ? `<figcaption>${esc(sec.caption)}</figcaption>` : "";
  return { html: `<figure class="im"><div class="im-f${checker}"><img src="${esc(src)}" alt="${esc(alt)}" decoding="async"></div>${pal}${cap}</figure>` };
}

// ---- tree -------------------------------------------------------------------------------------
const TREE_CAP = 700;

function treeBar(v, parentValue, unit) {
  if (v === null) return `<span class="tr-b"></span><span class="tr-v"></span>`;
  const pct = parentValue > 0 ? Math.min(100, (v / parentValue) * 100) : 0;
  return `<span class="tr-b"><i style="width:${r1(pct)}%"></i></span><span class="tr-v">${esc(fmtValue(v, unit))}</span>`;
}

function treeChildren(kids, v, parentValue, state, depth, unit) {
  const inner = [];
  for (const k of kids) {
    if (state.count >= TREE_CAP) {
      state.cut += 1;
      continue;
    }
    inner.push(treeNode(k, v ?? parentValue, state, depth + 1, unit));
  }
  const more = state.cut > 0 ? `<div class="tr-r leaf more"><span class="tr-n">${esc(tr("\u2026 more items not shown"))}</span></div>` : "";
  return inner.join("") + more;
}

function treeNode(node, parentValue, state, depth, unit) {
  if (!node || typeof node !== "object") return "";
  state.count += 1;
  const name = esc(clip(safeName(node.name ?? "?"), 120));
  const v = toNum(node.value);
  const bar = treeBar(v, parentValue, unit);
  const kids = Array.isArray(node.children) ? node.children : [];
  if (!kids.length || depth > 12) return `<div class="tr-r leaf"><span class="tr-n" title="${name}">${name}</span>${bar}</div>`;
  const inner = treeChildren(kids, v, parentValue, state, depth, unit);
  return `<details class="tr-d"${depth < 2 ? " open" : ""}><summary class="tr-r"><span class="tr-n" title="${name}"><i class="twi" aria-hidden="true"></i>${name} <em>${kids.length}</em></span>${bar}</summary><div class="tr-c">${inner}</div></details>`;
}

export function treeBlock(sec) {
  const root = sec.root;
  if (!root || typeof root !== "object") return null;
  const state = { count: 0, cut: 0 };
  const total = toNum(root.value) ?? 0;
  const html = treeNode(root, total, state, 0, sec.unit);
  return { html: `<div class="tr" role="tree">${html}</div>`, note: state.cut ? tr("Showing the first {cap} nodes; {n} more are not displayed.", { cap: TREE_CAP, n: state.cut }) : undefined };
}

// ---- callout ----------------------------------------------------------------------------------
// A small instrument glyph (not decoration): an open ring for "nothing measured", a spark for the light tone.
const CALLOUT_ICON = {
  empty: '<circle cx="12" cy="12" r="8.5" stroke-dasharray="2.5 3"/><path d="M7.5 16.5l9-9"/>',
  fun: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/>',
};

function calloutIcon(tone) {
  return CALLOUT_ICON[tone] ? `<svg class="co-ic" viewBox="0 0 24 24" aria-hidden="true">${CALLOUT_ICON[tone]}</svg>` : "";
}

export function calloutBlock(sec) {
  const tone = ["info", "warning", "empty", "fun"].includes(sec.tone) ? sec.tone : "info";
  const head = safeName(sec.headline ?? sec.title ?? "");
  if (!head && !sec.body) return null;
  const label = tone === "warning" ? `<span class="co-k">${esc(tr("Heads up"))}</span>` : "";
  return { html: `<aside class="co co-${tone}">${calloutIcon(tone)}<div class="co-t">${label}<h3 class="co-h">${esc(head)}</h3>${sec.body ? `<p class="co-b">${esc(sec.body)}</p>` : ""}</div></aside>`, bare: true };
}

// ---- text -------------------------------------------------------------------------------------
export function textBlock(sec) {
  const paras = (Array.isArray(sec.paragraphs) ? sec.paragraphs : []).map((p) => String(p ?? "")).filter((p) => p.trim());
  if (!paras.length) return null;
  return { html: `<div class="tx">${paras.map((p) => `<p>${esc(clip(p, 4000))}</p>`).join("")}</div>` };
}
