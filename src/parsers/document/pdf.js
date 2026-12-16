// PDF -> PartialProfile with pdf.js (loaded lazily) plus facts read straight from the bytes.

import { section } from "../../core/profile.js";
import { tr, trn, getLang } from "../../i18n/core.js";
import { loadPdfjs } from "./pdfjsLoader.js";
import { scanRaw } from "./pdfRaw.js";
import { extractPages, MAX_TEXT_PAGES } from "./pdfPages.js";
import { readMeta } from "./pdfMeta.js";
import { overviewSections, overviewHero, structureSections, textTabSections, linkBreakdown } from "./pdfSections.js";
import { emptyProfile } from "./pdfEmpty.js";
import { languageOf, readingMinutes } from "./textSections.js";
import { scriptMix } from "./scripts.js";
import { readBytes, progress, throwIfAborted, fmtInt, fmtBytes, fmtDuration, fmtPct, kpi, withArticle } from "./util.js";

function failureCopy(err, notAPdf) {
  if (notAPdf) {
    return {
      tag: tr("no PDF header"),
      headline: tr("This file is named like a PDF, but it does not start with a PDF header."),
      body: tr("The first 1,024 bytes contain no %PDF marker. It may be another format with a .pdf name, or it may be cut off at the start."),
    };
  }
  if (err && err.name === "PasswordException") {
    return {
      tag: tr("password protected"), headline: tr("This PDF is password protected, so its text stays locked."),
      body: tr("pdf.js asked for a password. Nothing was decrypted or guessed; everything below was read from the unencrypted file structure."),
    };
  }
  const why = `${err && err.name ? err.name : "Error"}: ${String(err && err.message ? err.message : err).slice(0, 120)}`;
  return { tag: tr("damaged"), headline: tr("This PDF is damaged: it cannot be read to the end."), body: tr("pdf.js could not open it ({why}). Below is only what the raw bytes show.", { why }) };
}

function failureFacts(raw) {
  return [
    kpi(tr("Size"), fmtBytes(raw.size)), kpi(tr("PDF header"), raw.hasHeader ? `%PDF-${raw.version}` : tr("missing")),
    kpi(tr("Cross-reference table"), raw.hasXref ? tr("found") : tr("missing")), kpi(tr("End marker (%%EOF)"), raw.hasEof ? tr("found") : tr("missing")),
    kpi(tr("Objects seen"), raw.objects), kpi(tr("Page objects seen"), raw.pageObjects),
  ];
}

function engineFailure(file, raw, err) {
  const reason = String(err && err.message ? err.message : err).slice(0, 140);
  const p = failureProfile(file, raw, null, false);
  const headline = tr("The PDF reader could not start here, so the text stays unread.");
  const body = tr("The pdf.js engine failed to load ({reason}). The file itself may be fine; below is only what the raw bytes show.", { reason });
  p.subtitle = tr("PDF \u00b7 reader unavailable");
  p.headline = headline;
  p.insights = [{ text: body, tone: "warning" }, ...p.insights.slice(1)];
  p.tabs[0].sections[0] = section("callout", "f-callout", tr("What happened"), { span: 12, tone: "warning", headline, body });
  return p;
}

function failureProfile(file, raw, err, notAPdf) {
  const c = failureCopy(err, notAPdf);
  const insights = [{ text: c.body, tone: "warning" }];
  if (raw.hasHeader && !raw.hasEof) insights.push({ text: tr("The end marker is missing: the download or copy was probably cut short."), tone: "warning" });
  return {
    kind: "pdf", title: file.name, subtitle: `PDF \u00b7 ${c.tag}`, headline: c.headline, insights,
    tabs: [{ id: "story", title: tr("Overview"), sections: [
      section("callout", "f-callout", tr("What happened"), { span: 12, tone: "warning", headline: c.headline, body: c.body }),
      section("kpis", "f-kpis", tr("What the bytes still tell"), { span: 12, items: failureFacts(raw) }),
    ] }],
    notes: [tr("No text statistics are shown because none could be extracted. Nothing was invented.")],
  };
}

/** "A 12-page English PDF". Only English needs the article; the other languages name the PDF without one. */
function pdfName(pageCount, lang) {
  const pages = fmtInt(pageCount);
  const known = lang && !lang.unidentified ? tr(lang.label) : "";
  if (getLang() === "en") return withArticle(`${pages}-page ${known ? `${known} ` : ""}PDF`);
  return known ? tr("{pages}-page PDF ({lang})", { pages, lang: known }) : tr("{pages}-page PDF", { pages });
}

function fullHeadline(tables, vars) {
  if (!tables) return tr("{doc} with {size}, about {time} of reading.", vars);
  return trn(tables, "{doc} with {size}, about {time} of reading, and {n} likely table.", "{doc} with {size}, about {time} of reading, and {n} likely tables.", { ...vars, n: fmtInt(tables) });
}

function truncatedHeadline(tables, vars) {
  if (!tables) return tr("{doc}: its first {read} pages hold {size}, about {time} of reading.", vars);
  return trn(tables, "{doc}: its first {read} pages hold {size}, about {time} of reading, and {n} likely table.", "{doc}: its first {read} pages hold {size}, about {time} of reading, and {n} likely tables.", { ...vars, n: fmtInt(tables) });
}

function storyHeadline(ex, lang) {
  const vars = {
    doc: pdfName(ex.truncated ? ex.totalPages : ex.pages.length, lang), read: fmtInt(ex.pages.length),
    size: pageWords(ex), time: fmtDuration(readingMinutes(ex.textStats)),
  };
  return ex.truncated ? truncatedHeadline(ex.tables.length, vars) : fullHeadline(ex.tables.length, vars);
}

function pageWords(ex) {
  const words = trn(ex.words, "{n} word", "{n} words", { n: fmtInt(ex.words) });
  if (ex.cjk === 0) return words;
  const cjk = trn(ex.cjk, "{n} CJK character", "{n} CJK characters", { n: fmtInt(ex.cjk) });
  return ex.words > 0 ? tr("{words} and {cjk}", { words, cjk }) : cjk;
}

function densestText(ex, page, max) {
  const vars = { page: page.n, n: fmtInt(max) };
  return ex.cjk > 0 ? tr("Densest page: {page} with {n} words and characters.", vars) : tr("Densest page: {page} with {n} words.", vars);
}

function evenText(ex, max) {
  const vars = { n: fmtInt(max) };
  return ex.cjk > 0 ? tr("Every page holds {n} words and characters: the text is spread evenly.", vars) : tr("Every page holds {n} words: the text is spread evenly.", vars);
}

function spreadInsights(ex, counts) {
  const out = [];
  const max = Math.max(...counts);
  const min = Math.min(...counts);
  if (max === min) return max > 0 ? [{ text: evenText(ex, max), tone: "info" }] : [];
  const busiest = ex.pages.filter((p) => p.words + p.cjk === max);
  if (busiest.length === 1) out.push({ text: densestText(ex, busiest[0], max), tone: "info" });
  out.push({ text: tr("An average page holds {avg}; the range is {min} to {max}.", { avg: fmtInt(Math.round((ex.words + ex.cjk) / ex.pages.length)), min: fmtInt(min), max: fmtInt(max) }), tone: "info" });
  return out;
}

function densityInsights(ex) {
  if (ex.pages.length < 2) return [];
  const size = (p) => p.words + p.cjk;
  const out = spreadInsights(ex, ex.pages.map(size));
  const blank = ex.pages.filter((p) => size(p) === 0 && !p.failed).length;
  if (blank > 0) out.push({ text: trn(blank, "{n} page without any text (blank or image-only).", "{n} pages without any text (blank or image-only).", { n: fmtInt(blank) }), tone: "warning" });
  return out;
}

function scriptsText(mix) {
  const vars = { n: mix.length, list: mix.slice(0, 4).map((m) => tr(m.label)).join(tr(", ")) };
  return mix.length > 4 ? tr("{n} writing systems in the text: {list} and more.", vars) : tr("{n} writing systems in the text: {list}.", vars);
}

function languageInsights(ex, lang) {
  const mix = scriptMix(ex.textStats.scripts, ex.textStats.letters);
  const out = [];
  if (mix.length > 1) out.push({ text: scriptsText(mix), tone: "info" });
  if (lang && !lang.script) out.push({ text: tr("Reads as {lang} ({share} stop-word share).", { lang: tr(lang.label), share: fmtPct(lang.share) }), tone: "info" });
  if (ex.cjk > 0) out.push({ text: tr("Chinese, Japanese and Korean text has no spaces between words, so it is counted per character, not per word."), tone: "info" });
  return out;
}

function linkInsight(ex) {
  if (ex.links === 0) return [];
  const detail = linkBreakdown(ex);
  const vars = { n: fmtInt(ex.links), detail };
  const text = detail ? trn(ex.links, "{n} link: {detail}.", "{n} links: {detail}.", vars) : trn(ex.links, "{n} link.", "{n} links.", vars);
  return [{ text, tone: "info" }];
}

function originInsight(info) {
  const app = info && (info.Creator || info.Producer);
  if (!app) return [];
  const both = info.Creator && info.Producer && info.Creator !== info.Producer ? tr("{creator}, written by {producer}", { creator: info.Creator, producer: info.Producer }) : app;
  return [{ text: tr("Made with {app}.", { app: String(both).slice(0, 80) }), tone: "info" }];
}

function imagesText(ex) {
  const vars = { n: fmtInt(ex.imagePages), images: fmtInt(ex.images), first: ex.opPages };
  if (ex.opPages < ex.pages.length) return trn(ex.imagePages, "{n} page carries images ({images} drawn in total, first {first} pages).", "{n} pages carry images ({images} drawn in total, first {first} pages).", vars);
  return trn(ex.imagePages, "{n} page carries images ({images} drawn in total).", "{n} pages carry images ({images} drawn in total).", vars);
}

function storyInsights(ex, raw, lang, info) {
  const out = [];
  if (ex.truncated) out.push({ text: tr("Only the first {read} of {total} pages were read; words, density, tables and fonts describe those pages.", { read: fmtInt(ex.pages.length), total: fmtInt(ex.totalPages) }), tone: "warning" });
  out.push(...densityInsights(ex), ...languageInsights(ex, lang));
  if (ex.tables.length) out.push({ text: trn(ex.tables.length, "{n} likely table found by column alignment.", "{n} likely tables found by column alignment.", { n: fmtInt(ex.tables.length) }), tone: "good" });
  out.push(...linkInsight(ex));
  if (ex.imagePages > 0) out.push({ text: imagesText(ex), tone: "info" });
  out.push(...originInsight(info));
  if (raw.encrypted) out.push({ text: tr("The file is flagged as encrypted."), tone: "warning" });
  return out;
}

function storyNotes(ex, raw) {
  const notes = [];
  if (ex.truncated) notes.push(tr("Only the first {read} of {total} pages were read; the page count is the real one, everything else covers the pages read.", { read: fmtInt(MAX_TEXT_PAGES), total: fmtInt(ex.totalPages) }));
  const failed = ex.pages.filter((p) => p.failed).length;
  if (failed) notes.push(trn(failed, "{n} page could not be parsed and count as empty.", "{n} pages could not be parsed and count as empty.", { n: fmtInt(failed) }));
  if (ex.opPages < ex.pages.length) notes.push(tr("Fonts and images are measured on the first {n} pages.", { n: ex.opPages }));
  if (raw.objStreams > 0) notes.push(tr("Some objects live in compressed object streams, so raw-structure counts (objects, fonts by name) can be lower than the truth."));
  notes.push(tr("Tables are detected from text positions (column alignment plus numeric cells), not from PDF tags."));
  return notes;
}

async function openDocument(lib, bytes) {
  const task = lib.getDocument({ data: bytes.slice(), verbosity: 0, isEvalSupported: false, useSystemFonts: false, disableFontFace: true, fontExtraProperties: true, stopAtErrors: false });
  return task.promise;
}

export async function analyzePdf(file, ctx) {
  const bytes = await readBytes(file);
  throwIfAborted(ctx);
  progress(ctx, 0.05, tr("Reading PDF structure"), { bytes: bytes.length });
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
  progress(ctx, 0.12, tr("Reading pages"), { pages: doc.numPages });
  const ex = await extractPages(lib, doc, ctx);
  if (ex.words + ex.cjk === 0) return emptyProfile(file, ex, raw, meta.info);
  const lang = languageOf(ex.textStats);
  const text = textTabSections(ex);
  progress(ctx, 0.92, tr("Building charts"), { words: ex.words + ex.cjk });
  const tabs = [
    { id: "story", title: tr("Overview"), sections: overviewSections(ex, raw, lang) },
    { id: "structure", title: tr("Structure"), sections: structureSections(ex, raw, meta.info, meta) },
    { id: "text", title: tr("Text"), sections: text.sections },
  ];
  return {
    kind: "pdf", title: file.name,
    subtitle: tr("PDF · {pages} · {size}", { pages: trn(ex.totalPages, "{n} page", "{n} pages", { n: fmtInt(ex.totalPages) }), size: pageWords(ex) }),
    headline: storyHeadline(ex, lang), insights: storyInsights(ex, raw, lang, meta.info), heroSection: overviewHero(ex) || undefined, tabs, notes: storyNotes(ex, raw),
  };
}
