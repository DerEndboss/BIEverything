// The "emptiness report": a PDF without text (blank, scanned, or image-only) measured honestly.

import { section } from "../../core/profile.js";
import { fmtInt, fmtBytes, kpi, plural } from "./util.js";
import { metaPairs } from "./pdfMeta.js";
import { fmtPaper } from "./pdfSections.js";

/** Images drawn on the pages: pdf.js counts them from the page operators. The Images tile, the verdict and the headline all use it. */
function imageCount(ex, raw, pages) {
  return ex.opPages >= pages ? ex.images : Math.max(ex.images, raw.images);
}

/** `images` is the count shown in the Images tile. A scan is images and no text layer: it needs OCR, never claimed as fact. */
export function emptyHeadline(pages, images = 0) {
  if (pages === 0) return "This PDF has 0 pages. It is a container around nothing.";
  if (images >= pages) return `This looks like a scan: ${plural(pages, "page")}, ${plural(images, "image")}, 0 words of text layer. It needs OCR to be read.`;
  if (images > 0) return `This PDF has ${plural(pages, "page")} and ${plural(images, "image")}, but 0 words of text. Here is the forensic evidence.`;
  return `This PDF has ${plural(pages, "page")} and 0 words. Here is the forensic evidence.`;
}

/** The callout headline says something new instead of repeating the hero. */
function verdictHeadline(pages, images = 0) {
  if (pages === 0) return "Zero pages, zero everything.";
  if (images > 0) return pages === 1 ? "No text. On the only page." : "No text. On every page.";
  return pages === 1 ? "Zero. On the only page." : "Zero. On every page.";
}

function verdict(pages, ex, raw) {
  const images = imageCount(ex, raw, pages);
  if (pages === 0) return { tone: "empty", body: "The document structure is valid but lists no pages, so there is nothing to draw and nothing to read." };
  if (images > 0) {
    return {
      tone: "fun",
      body: `There is no text layer at all, but the file carries ${plural(images, "image")}. That is what a scan looks like: pictures of words instead of words. Reading it would need OCR, which this tool does not do (and will not pretend to).`,
    };
  }
  return { tone: "fun", body: `No text, no images, no annotations: as far as the file structure can tell, ${pages === 1 ? "the page is" : "the pages are"} simply blank.` };
}

function zeroKpis(ex, raw, pages) {
  const images = imageCount(ex, raw, pages);
  return [
    kpi("Pages", pages), kpi("Words", 0), kpi("Characters", 0), kpi("Tables", 0), kpi("Reading time", "0 min"),
    kpi("Images", images), kpi("Links", ex.links), kpi("Fonts used on pages", ex.fonts.size),
    kpi("Annotations", [...ex.annots.values()].reduce((a, b) => a + b, 0)),
  ];
}

/** Share of the file that is stream data, with the same rounding as the "Where the bytes go" chart. */
function streamShare(raw, fileSize) {
  const stream = Math.min(raw.streamBytes, fileSize);
  return percentSplit([stream, Math.max(0, fileSize - stream)])[0];
}

function anatomy(ex, raw, info, pages, fileSize) {
  const first = ex.pages.find((p) => p.size);
  const pairs = [
    { k: "Page size", v: first ? fmtPaper(first.size) : "" },
    { k: "Matches A4", v: first ? (first.size.a4 ? "yes (within 2 mm)" : "no") : "" },
    ...metaPairs(info, raw),
    { k: "Objects in file", v: raw.scanned ? fmtInt(raw.objects) : "" },
    { k: "Bytes per page", v: pages > 0 ? fmtBytes(fileSize / pages) : "" },
    { k: "Stream data", v: raw.scanned ? `${fmtBytes(raw.streamBytes)} (${streamShare(raw, fileSize)}% of the file)` : "" },
    { k: "Compressed streams", v: raw.scanned ? `${fmtInt(raw.flate)} Flate-compressed of ${fmtInt(raw.streams)}` : "" },
    { k: "Object streams", v: raw.scanned && raw.objStreams ? fmtInt(raw.objStreams) : "" },
    { k: "File size", v: fmtBytes(fileSize) },
  ];
  return pairs.filter((p) => p.v !== "");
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
    { label: `Stream data, ${fmtBytes(stream)}`, value: streamPct },
    { label: `Structure, ${fmtBytes(structure)}`, value: structurePct },
  ];
  return section("donut", "e-bytes", "Where the bytes go", {
    span: 12, data, centerLabel: `of the ${fmtBytes(fileSize)} file`,
    subtitle: "Stream data holds the page content, fonts and images; the rest (header, dictionaries, xref table) is the PDF's own bookkeeping. Shares add up to 100%.",
  });
}

function emptySections(file, ex, raw, info, pages) {
  const v = verdict(pages, ex, raw);
  const images = imageCount(ex, raw, pages);
  const scan = pages > 0 && images > 0;
  const sections = [
    section("callout", "e-callout", scan ? "No text layer" : "Verdict", { span: 12, tone: v.tone, headline: verdictHeadline(pages, images), body: v.body }),
    section("kpis", "e-kpis", scan ? "Measured: no text" : "Everything measured, everything zero", { span: 12, items: zeroKpis(ex, raw, pages) }),
    section("keyvalue", "e-anatomy", "Page anatomy and file structure", { span: 12, pairs: anatomy(ex, raw, info, pages, file.size) }),
  ];
  const donut = byteSplit(raw, file.size);
  if (donut) sections.push(donut);
  return sections;
}

function emptyInsights(file, ex, raw, pages, scope, hasImages) {
  const read = ex.pages.length;
  const out = [
    { text: `0 words, 0 characters, 0 tables: measured on ${scope}, not guessed.`, tone: "fun" },
    { text: `${fmtBytes(file.size)} on disk for ${plural(pages, "page")}${pages ? ` (${fmtBytes(file.size / pages)} per page)` : ""}.`, tone: "info" },
  ];
  if (ex.truncated) out.push({ text: `The file declares ${fmtInt(pages)} pages; only the first ${fmtInt(read)} were opened, and all of them are empty.`, tone: "warning" });
  if (hasImages) out.push({ text: "Image data without a text layer: this is probably a scan.", tone: "warning" });
  return out;
}

function emptyNotes(ex, pages, scope, hasImages) {
  const read = ex.pages.length;
  const notes = [`Text extraction found nothing on ${scope}.`];
  if (hasImages) notes.push("Image-only pages would need OCR, which is not part of this tool.");
  if (ex.truncated) notes.push(`Only the first ${fmtInt(read)} of ${fmtInt(pages)} pages were read; the page count and the bytes-per-page figure use the real page count.`);
  return notes;
}

/** `ex` = page extraction (all zeros for words), `info` = pdf.js info dict. */
export function emptyProfile(file, ex, raw, info) {
  const pages = ex.totalPages ?? ex.pages.length;
  const sections = emptySections(file, ex, raw, info, pages);
  const scope = ex.truncated ? `the first ${fmtInt(ex.pages.length)} of ${fmtInt(pages)} pages` : "every page";
  const hasImages = Math.max(ex.images, raw.images) > 0; // the hedged "probably a scan" insight also counts image streams that were not drawn
  return {
    kind: "pdf", title: file.name, subtitle: `PDF · ${plural(pages, "page")} · 0 words`,
    headline: emptyHeadline(pages, imageCount(ex, raw, pages)), insights: emptyInsights(file, ex, raw, pages, scope, hasImages),
    heroSection: sections.some((s) => s.id === "e-bytes") ? "e-bytes" : undefined,
    tabs: [{ id: "story", title: "Overview", sections }], notes: emptyNotes(ex, pages, scope, hasImages),
  };
}
