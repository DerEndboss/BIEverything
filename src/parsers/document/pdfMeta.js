// PDF metadata: info dictionary, dates, outline, attachments.

import { tr } from "../../i18n/core.js";
import { truncate, attemptAsync } from "./util.js";

function zoneText(tz) {
  if (!tz) return "";
  if (/^[Zz]$/.test(tz)) return " UTC";
  return ` ${tz.slice(0, 3)}:${(tz.slice(3).replace(/'/g, "") || "00").padEnd(2, "0")}`;
}

/** "D:20240131093045+01'00'" -> "2024-01-31 09:30:45 +01:00" (kept as text, never invented). */
export function parsePdfDate(s) {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz]|[+-]\d{2}'?(?:\d{2}'?)?)?/.exec(String(s || ""));
  if (!m) return s ? String(s) : "";
  const [, y, mo = "01", d = "01", h = "00", mi = "00", se = "00", tz] = m;
  return `${y}-${mo}-${d} ${h}:${mi}:${se}${zoneText(tz)}`;
}

export async function readMeta(doc) {
  const info = await attemptAsync(async () => (await doc.getMetadata()).info || {}, {});
  const attachments = await attemptAsync(async () => Object.keys((await doc.getAttachments()) || {}).length, 0);
  const outline = await attemptAsync(() => doc.getOutline(), null);
  return { info, attachments, outline };
}

function yesNo(flag) {
  return flag ? tr("yes") : tr("no");
}

function encryptedValue(info, raw) {
  if (info.EncryptFilterName) return tr("yes ({filter})", { filter: info.EncryptFilterName });
  return yesNo(raw.encrypted);
}

export function metaPairs(info, raw) {
  const pairs = [
    { k: tr("Title"), v: info.Title }, { k: tr("Author"), v: info.Author }, { k: tr("Subject"), v: info.Subject }, { k: tr("Keywords"), v: info.Keywords },
    { k: tr("Creator (authoring app)"), v: info.Creator }, { k: tr("Producer (PDF writer)"), v: info.Producer },
    { k: tr("Created"), v: parsePdfDate(info.CreationDate) }, { k: tr("Modified"), v: parsePdfDate(info.ModDate) },
    { k: tr("PDF version"), v: info.PDFFormatVersion || raw.version }, { k: tr("Linearized (fast web view)"), v: yesNo(info.IsLinearized || raw.linearized) },
    { k: tr("Encrypted"), v: encryptedValue(info, raw) },
    { k: tr("Form fields (AcroForm)"), v: yesNo(info.IsAcroFormPresent) }, { k: tr("Signed"), v: yesNo(info.IsSignaturesPresent) },
  ];
  return pairs.filter((p) => p.v !== undefined && p.v !== null && p.v !== "").map((p) => ({ k: p.k, v: truncate(String(p.v), 200) }));
}

const OUTLINE_BUDGET = 220;

function countItems(items) {
  return items.reduce((a, it) => a + 1 + (it.items ? countItems(it.items) : 0), 0);
}

/** Bookmark tree: titles only (no value bars, every entry would be 1). Entries past the budget are summed in a "+N more" node. */
export function outlineTree(items) {
  let budget = OUTLINE_BUDGET;
  function conv(it, d) {
    budget--;
    const node = { name: truncate(it.title || tr("(untitled)"), 80), value: null };
    if (it.items && it.items.length && d < 6) {
      const kids = [];
      for (const k of it.items) { if (budget <= 0) break; kids.push(conv(k, d + 1)); }
      if (kids.length) node.children = kids;
    }
    return node;
  }
  const kids = [];
  for (const it of items) { if (budget <= 0) break; kids.push(conv(it, 1)); }
  const total = countItems(items);
  const shown = OUTLINE_BUDGET - budget;
  if (shown < total) kids.push({ name: tr("+{n} more bookmarks not listed", { n: total - shown }), value: null });
  return { name: tr("Bookmarks"), value: total, children: kids, total, shown };
}
