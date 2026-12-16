// PDF -> PartialProfile with pdf.js (loaded lazily) plus facts read straight from the bytes.

import { section } from "../../core/profile.js";
import { loadPdfjs } from "./pdfjsLoader.js";
import { scanRaw } from "./pdfRaw.js";
import { extractPages, MAX_TEXT_PAGES } from "./pdfPages.js";
import { readMeta } from "./pdfMeta.js";
import { overviewSections, overviewHero, structureSections, textTabSections, linkBreakdown } from "./pdfSections.js";
import { emptyProfile } from "./pdfEmpty.js";
import { languageOf, readingMinutes } from "./textSections.js";
import { scriptMix } from "./scripts.js";
import { readBytes, progress, throwIfAborted, fmtInt, fmtBytes, fmtDuration, fmtPct, kpi, plural, withArticle } from "./util.js";

function failureCopy(err, notAPdf) {
  if (notAPdf) {
    return {
      tag: "no PDF header",
      headline: "This file is named like a PDF, but it does not start with a PDF header.",
      body: "The first 1,024 bytes contain no %PDF marker. It may be another format with a .pdf name, or it may be cut off at the start.",
    };
  }
  if (err && err.name === "PasswordException") {
    return {
      tag: "password protected", headline: "This PDF is password protected, so its text stays locked.",
      body: "pdf.js asked for a password. Nothing was decrypted or guessed; everything below was read from the unencrypted file structure.",
    };
  }
  const why = `${err && err.name ? err.name : "Error"}: ${String(err && err.message ? err.message : err).slice(0, 120)}`;
  return { tag: "damaged", headline: "This PDF is damaged: it cannot be read to the end.", body: `pdf.js could not open it (${why}). Below is only what the raw bytes show.` };
}

function failureFacts(raw) {
  return [
    kpi("Size", fmtBytes(raw.size)), kpi("PDF header", raw.hasHeader ? `%PDF-${raw.version}` : "missing"),
    kpi("Cross-reference table", raw.hasXref ? "found" : "missing"), kpi("End marker (%%EOF)", raw.hasEof ? "found" : "missing"),
    kpi("Objects seen", raw.objects), kpi("Page objects seen", raw.pageObjects),
  ];
}

function engineFailure(file, raw, err) {
  const msg = String(err && err.message ? err.message : err).slice(0, 140);
  const p = failureProfile(file, raw, null, false);
  const headline = "The PDF reader could not start here, so the text stays unread.";
  const body = `The pdf.js engine failed to load (${msg}). The file itself may be fine; below is only what the raw bytes show.`;
  p.subtitle = "PDF \u00b7 reader unavailable";
  p.headline = headline;
  p.insights = [{ text: body, tone: "warning" }, ...p.insights.slice(1)];
  p.tabs[0].sections[0] = section("callout", "f-callout", "What happened", { span: 12, tone: "warning", headline, body });
  return p;
}

function failureProfile(file, raw, err, notAPdf) {
  const c = failureCopy(err, notAPdf);
  const insights = [{ text: c.body, tone: "warning" }];
  if (raw.hasHeader && !raw.hasEof) insights.push({ text: "The end marker is missing: the download or copy was probably cut short.", tone: "warning" });
  return {
    kind: "pdf", title: file.name, subtitle: `PDF \u00b7 ${c.tag}`, headline: c.headline, insights,
    tabs: [{ id: "story", title: "Overview", sections: [
      section("callout", "f-callout", "What happened", { span: 12, tone: "warning", headline: c.headline, body: c.body }),
      section("kpis", "f-kpis", "What the bytes still tell", { span: 12, items: failureFacts(raw) }),
    ] }],
    notes: ["No text statistics are shown because none could be extracted. Nothing was invented."],
  };
}

function storyHeadline(ex, lang) {
  const l = lang && !lang.unidentified ? `${lang.label} ` : "";
  const tables = ex.tables.length ? `, and ${plural(ex.tables.length, "likely table")}` : "";
  const size = pageWords(ex);
  const time = `about ${fmtDuration(readingMinutes(ex.textStats))} of reading`;
  if (ex.truncated) return `${withArticle(`${fmtInt(ex.totalPages)}-page ${l}PDF`)}: its first ${fmtInt(ex.pages.length)} pages hold ${size}, ${time}${tables}.`;
  return `${withArticle(`${fmtInt(ex.pages.length)}-page ${l}PDF`)} with ${size}, ${time}${tables}.`;
}

function pageWords(ex) {
  const parts = [];
  if (ex.words > 0 || ex.cjk === 0) parts.push(plural(ex.words, "word"));
  if (ex.cjk > 0) parts.push(plural(ex.cjk, "CJK character"));
  return parts.join(" and ");
}

function densityInsights(ex) {
  if (ex.pages.length < 2) return [];
  const out = [];
  const size = (p) => p.words + p.cjk;
  const counts = ex.pages.map(size);
  const max = Math.max(...counts);
  const min = Math.min(...counts);
  const unit = ex.cjk > 0 ? "words and characters" : "words";
  const busiest = ex.pages.filter((p) => size(p) === max);
  if (max > min && busiest.length === 1) out.push({ text: `Densest page: ${busiest[0].n} with ${fmtInt(max)} ${unit}.`, tone: "info" });
  if (max > min) out.push({ text: `An average page holds ${fmtInt(Math.round((ex.words + ex.cjk) / ex.pages.length))}; the range is ${fmtInt(min)} to ${fmtInt(max)}.`, tone: "info" });
  if (max === min && max > 0) out.push({ text: `Every page holds ${fmtInt(max)} ${unit}: the text is spread evenly.`, tone: "info" });
  const blank = ex.pages.filter((p) => size(p) === 0 && !p.failed).length;
  if (blank > 0) out.push({ text: `${plural(blank, "page")} without any text (blank or image-only).`, tone: "warning" });
  return out;
}

function languageInsights(ex, lang) {
  const mix = scriptMix(ex.textStats.scripts, ex.textStats.letters);
  const out = [];
  if (mix.length > 1) out.push({ text: `${mix.length} writing systems in the text: ${mix.slice(0, 4).map((m) => m.label).join(", ")}${mix.length > 4 ? " and more" : ""}.`, tone: "info" });
  if (lang && !lang.script) out.push({ text: `Reads as ${lang.label} (${fmtPct(lang.share)} stop-word share).`, tone: "info" });
  if (ex.cjk > 0) out.push({ text: "Chinese, Japanese and Korean text has no spaces between words, so it is counted per character, not per word.", tone: "info" });
  return out;
}

function linkInsight(ex) {
  if (ex.links === 0) return [];
  const detail = linkBreakdown(ex);
  return [{ text: `${plural(ex.links, "link")}${detail ? `: ${detail}` : ""}.`, tone: "info" }];
}

function originInsight(info) {
  const app = info && (info.Creator || info.Producer);
  if (!app) return [];
  const both = info.Creator && info.Producer && info.Creator !== info.Producer ? `${info.Creator}, written by ${info.Producer}` : app;
  return [{ text: `Made with ${String(both).slice(0, 80)}.`, tone: "info" }];
}

function storyInsights(ex, raw, lang, info) {
  const out = [];
  if (ex.truncated) out.push({ text: `Only the first ${fmtInt(ex.pages.length)} of ${fmtInt(ex.totalPages)} pages were read; words, density, tables and fonts describe those pages.`, tone: "warning" });
  out.push(...densityInsights(ex), ...languageInsights(ex, lang));
  if (ex.tables.length) out.push({ text: `${plural(ex.tables.length, "likely table")} found by column alignment.`, tone: "good" });
  out.push(...linkInsight(ex));
  if (ex.imagePages > 0) out.push({ text: `${plural(ex.imagePages, "page")} ${ex.imagePages === 1 ? "carries" : "carry"} images (${fmtInt(ex.images)} drawn in total${ex.opPages < ex.pages.length ? `, first ${ex.opPages} pages` : ""}).`, tone: "info" });
  out.push(...originInsight(info));
  if (raw.encrypted) out.push({ text: "The file is flagged as encrypted.", tone: "warning" });
  return out;
}

function storyNotes(ex, raw) {
  const notes = [];
  if (ex.truncated) notes.push(`Only the first ${fmtInt(MAX_TEXT_PAGES)} of ${fmtInt(ex.totalPages)} pages were read; the page count is the real one, everything else covers the pages read.`);
  const failed = ex.pages.filter((p) => p.failed).length;
  if (failed) notes.push(`${plural(failed, "page")} could not be parsed and count as empty.`);
  if (ex.opPages < ex.pages.length) notes.push(`Fonts and images are measured on the first ${ex.opPages} pages.`);
  if (raw.objStreams > 0) notes.push("Some objects live in compressed object streams, so raw-structure counts (objects, fonts by name) can be lower than the truth.");
  notes.push("Tables are detected from text positions (column alignment plus numeric cells), not from PDF tags.");
  return notes;
}

async function openDocument(lib, bytes) {
  const task = lib.getDocument({ data: bytes.slice(), verbosity: 0, isEvalSupported: false, useSystemFonts: false, disableFontFace: true, fontExtraProperties: true, stopAtErrors: false });
  return task.promise;
}

export async function analyzePdf(file, ctx) {
  const bytes = await readBytes(file);
  throwIfAborted(ctx);
  progress(ctx, 0.05, "Reading PDF structure", { bytes: bytes.length });
  const raw = scanRaw(bytes);
  if (!raw.hasHeader) return failureProfile(file, raw, null, true);
  let lib;
  try { lib = await loadPdfjs(); } catch (err) { return engineFailure(file, raw, err); }
  let doc;
  try {
    doc = await openDocument(lib, bytes);
    return await profileFromDocument(file, lib, doc, raw, ctx);
  } catch (err) {
    if (err && err.name === "AbortError") throw err;
    return failureProfile(file, raw, err, false);
  } finally {
    if (doc) { try { await doc.destroy(); } catch { /* already gone */ } }
  }
}

async function profileFromDocument(file, lib, doc, raw, ctx) {
  const meta = await readMeta(doc);
  progress(ctx, 0.12, "Reading pages", { pages: doc.numPages });
  const ex = await extractPages(lib, doc, ctx);
  if (ex.words + ex.cjk === 0) return emptyProfile(file, ex, raw, meta.info);
  const lang = languageOf(ex.textStats);
  const text = textTabSections(ex);
  progress(ctx, 0.92, "Building charts", { words: ex.words + ex.cjk });
  const tabs = [
    { id: "story", title: "Overview", sections: overviewSections(ex, raw, lang) },
    { id: "structure", title: "Structure", sections: structureSections(ex, raw, meta.info, meta) },
    { id: "text", title: "Text", sections: text.sections },
  ];
  return {
    kind: "pdf", title: file.name,
    subtitle: `PDF · ${plural(ex.totalPages, "page")} · ${pageWords(ex)}`,
    headline: storyHeadline(ex, lang), insights: storyInsights(ex, raw, lang, meta.info), heroSection: overviewHero(ex) || undefined, tabs, notes: storyNotes(ex, raw),
  };
}
