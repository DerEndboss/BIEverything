// The "emptiness report": a PDF without text (blank, scanned, or image-only) measured honestly.

import { section } from "../../core/profile.js";
import { tr, trn, num } from "../../i18n/core.js";
import { fmtInt, fmtBytes, fmtDuration, kpi } from "./util.js";
import { metaPairs } from "./pdfMeta.js";
import { fmtPaper } from "./pdfSections.js";

/** Images drawn on the pages: pdf.js counts them from the page operators. The Images tile, the verdict and the headline all use it. */
function imageCount(ex, raw, pages) {
  return ex.opPages >= pages ? ex.images : Math.max(ex.images, raw.images);
}

const pagesText = (n) => trn(n, "{n} page", "{n} pages", { n: fmtInt(n) });
const imagesText = (n) => trn(n, "{n} image", "{n} images", { n: fmtInt(n) });

/** `images` is the count shown in the Images tile. A scan is images and no text layer: it needs OCR, never claimed as fact. */
export function emptyHeadline(pages, images = 0) {
  if (pages === 0) return tr("This PDF has 0 pages. It is a container around nothing.");
  const vars = { pages: pagesText(pages), images: imagesText(images) };
  if (images >= pages) return tr("This looks like a scan: {pages}, {images}, 0 words of text layer. It needs OCR to be read.", vars);
  if (images > 0) return tr("This PDF has {pages} and {images}, but 0 words of text. Here is the forensic evidence.", vars);
  return tr("This PDF has {pages} and 0 words. Here is the forensic evidence.", vars);
}

/** The callout headline says something new instead of repeating the hero. */
function verdictHeadline(pages, images = 0) {
  if (pages === 0) return tr("Zero pages, zero everything.");
  if (images > 0) return pages === 1 ? tr("No text. On the only page.") : tr("No text. On every page.");
  return pages === 1 ? tr("Zero. On the only page.") : tr("Zero. On every page.");
}

function verdict(pages, ex, raw) {
  const images = imageCount(ex, raw, pages);
  if (pages === 0) return { tone: "empty", body: tr("The document structure is valid but lists no pages, so there is nothing to draw and nothing to read.") };
  if (images > 0) {
    return {
      tone: "fun",
      body: trn(images, "There is no text layer at all, but the file carries {n} image. That is what a scan looks like: pictures of words instead of words. Reading it would need OCR, which this tool does not do (and will not pretend to).", "There is no text layer at all, but the file carries {n} images. That is what a scan looks like: pictures of words instead of words. Reading it would need OCR, which this tool does not do (and will not pretend to).", { n: fmtInt(images) }),
    };
  }
  const body = pages === 1 ? tr("No text, no images, no annotations: as far as the file structure can tell, the page is simply blank.") : tr("No text, no images, no annotations: as far as the file structure can tell, the pages are simply blank.");
  return { tone: "fun", body };
}

function zeroKpis(ex, raw, pages) {
  const images = imageCount(ex, raw, pages);
  return [
    kpi(tr("Pages"), pages), kpi(tr("Words"), 0), kpi(tr("Characters"), 0), kpi(tr("Tables"), 0), kpi(tr("Reading time"), fmtDuration(0)),
    kpi(tr("Images"), images), kpi(tr("Links"), ex.links), kpi(tr("Fonts used on pages"), ex.fonts.size),
    kpi(tr("Annotations"), [...ex.annots.values()].reduce((a, b) => a + b, 0)),
  ];
}

/** Share of the file that is stream data, with the same rounding as the "Where the bytes go" chart. */
function streamShare(raw, fileSize) {
  const stream = Math.min(raw.streamBytes, fileSize);
  return percentSplit([stream, Math.max(0, fileSize - stream)])[0];
}

function pagePairs(ex) {
  const first = ex.pages.find((p) => p.size);
  if (!first) return [];
  return [{ k: tr("Page size"), v: fmtPaper(first.size) }, { k: tr("Matches A4"), v: first.size.a4 ? tr("yes (within 2 mm)") : tr("no") }];
}

function rawPairs(raw, fileSize) {
  if (!raw.scanned) return { objects: [], streams: [] };
  const share = num(streamShare(raw, fileSize), { maximumFractionDigits: 3 });
  const streams = [
    { k: tr("Stream data"), v: tr("{size} ({share}% of the file)", { size: fmtBytes(raw.streamBytes), share }) },
    { k: tr("Compressed streams"), v: tr("{flate} Flate-compressed of {streams}", { flate: fmtInt(raw.flate), streams: fmtInt(raw.streams) }) },
  ];
  if (raw.objStreams) streams.push({ k: tr("Object streams"), v: fmtInt(raw.objStreams) });
  return { objects: [{ k: tr("Objects in file"), v: fmtInt(raw.objects) }], streams };
}

function anatomy(ex, raw, info, pages, fileSize) {
  const facts = rawPairs(raw, fileSize);
  return [
    ...pagePairs(ex),
    ...metaPairs(info, raw),
    ...facts.objects,
    ...(pages > 0 ? [{ k: tr("Bytes per page"), v: fmtBytes(fileSize / pages) }] : []),
    ...facts.streams,
    { k: tr("File size"), v: fmtBytes(fileSize) },
  ];
}

/**
 * Shares in percent that add up to exactly 100 (largest remainder): one decimal, or more when a part would
 * otherwise round to 0. The chart legend, its centre and its table then print the same numbers.
 */
export function percentSplit(values) {
  const total = values.reduce((a, v) => a + v, 0);
  if (!(total > 0)) return values.map(() => 0);
  for (let digits = 1; digits <= 3; digits++) {
    const scale = 10 ** digits;
    const raw = values.map((v) => (v / total) * 100 * scale);
    const floors = raw.map(Math.floor);
    if (digits < 3 && raw.some((r, i) => r > 0 && floors[i] < 1)) continue;
    let left = 100 * scale - floors.reduce((a, f) => a + f, 0);
    const order = raw.map((r, i) => i).sort((i, j) => raw[j] - floors[j] - (raw[i] - floors[i]));
    for (const i of order) { if (left <= 0) break; floors[i]++; left--; }
    return floors.map((f) => f / scale);
  }
  return values;
}

function byteSplit(raw, fileSize) {
  if (!raw.scanned || raw.streamBytes <= 0) return null;
  const stream = Math.min(raw.streamBytes, fileSize);
  const structure = Math.max(0, fileSize - stream);
  const [streamPct, structurePct] = percentSplit([stream, structure]);
  const data = [
    { label: tr("Stream data, {size}", { size: fmtBytes(stream) }), value: streamPct },
    { label: tr("Structure, {size}", { size: fmtBytes(structure) }), value: structurePct },
  ];
  return section("donut", "e-bytes", tr("Where the bytes go"), {
    span: 12, data, centerLabel: tr("of the {size} file", { size: fmtBytes(fileSize) }),
    subtitle: tr("Stream data holds the page content, fonts and images; the rest (header, dictionaries, xref table) is the PDF's own bookkeeping. Shares add up to 100%."),
  });
}

function emptySections(file, ex, raw, info, pages) {
  const v = verdict(pages, ex, raw);
  const images = imageCount(ex, raw, pages);
  const scan = pages > 0 && images > 0;
  const sections = [
    section("callout", "e-callout", scan ? tr("No text layer") : tr("Verdict"), { span: 12, tone: v.tone, headline: verdictHeadline(pages, images), body: v.body }),
    section("kpis", "e-kpis", scan ? tr("Measured: no text") : tr("Everything measured, everything zero"), { span: 12, items: zeroKpis(ex, raw, pages) }),
    section("keyvalue", "e-anatomy", tr("Page anatomy and file structure"), { span: 12, pairs: anatomy(ex, raw, info, pages, file.size) }),
  ];
  const donut = byteSplit(raw, file.size);
  if (donut) sections.push(donut);
  return sections;
}

function onDiskText(file, pages) {
  const size = fmtBytes(file.size);
  if (!pages) return tr("{size} on disk for 0 pages.", { size });
  return trn(pages, "{size} on disk for {n} page ({per} per page).", "{size} on disk for {n} pages ({per} per page).", { size, n: fmtInt(pages), per: fmtBytes(file.size / pages) });
}

function emptyInsights(file, ex, raw, pages, hasImages) {
  const scope = { read: fmtInt(ex.pages.length), total: fmtInt(pages) };
  const measured = ex.truncated ? tr("0 words, 0 characters, 0 tables: measured on the first {read} of {total} pages, not guessed.", scope) : tr("0 words, 0 characters, 0 tables: measured on every page, not guessed.");
  const out = [{ text: measured, tone: "fun" }, { text: onDiskText(file, pages), tone: "info" }];
  if (ex.truncated) out.push({ text: tr("The file declares {total} pages; only the first {read} were opened, and all of them are empty.", scope), tone: "warning" });
  if (hasImages) out.push({ text: tr("Image data without a text layer: this is probably a scan."), tone: "warning" });
  return out;
}

function emptyNotes(ex, pages, hasImages) {
  const scope = { read: fmtInt(ex.pages.length), total: fmtInt(pages) };
  const notes = [ex.truncated ? tr("Text extraction found nothing on the first {read} of {total} pages.", scope) : tr("Text extraction found nothing on every page.")];
  if (hasImages) notes.push(tr("Image-only pages would need OCR, which is not part of this tool."));
  if (ex.truncated) notes.push(tr("Only the first {read} of {total} pages were read; the page count and the bytes-per-page figure use the real page count.", scope));
  return notes;
}

/** `ex` = page extraction (all zeros for words), `info` = pdf.js info dict. */
export function emptyProfile(file, ex, raw, info) {
  const pages = ex.totalPages ?? ex.pages.length;
  const sections = emptySections(file, ex, raw, info, pages);
  const hasImages = Math.max(ex.images, raw.images) > 0; // the hedged "probably a scan" insight also counts image streams that were not drawn
  return {
    kind: "pdf", title: file.name, subtitle: tr("PDF · {pages} · 0 words", { pages: pagesText(pages) }),
    headline: emptyHeadline(pages, imageCount(ex, raw, pages)), insights: emptyInsights(file, ex, raw, pages, hasImages),
    heroSection: sections.some((s) => s.id === "e-bytes") ? "e-bytes" : undefined,
    tabs: [{ id: "story", title: tr("Overview"), sections }], notes: emptyNotes(ex, pages, hasImages),
  };
}
