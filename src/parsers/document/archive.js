// ZIP / JAR / APK / OOXML / ODF / EPUB, TAR and GZIP containers -> PartialProfile.

import { strFromU8 } from "fflate";
import { section } from "../../core/profile.js";
import { tr, trn, msg, getLang } from "../../i18n/core.js";
import { listZip, listTar, inflateEntry, gzipInfo, gunzipCapped, isZip, isGzip, isTar } from "./archiveList.js";
import { archiveSections, archiveInsights, summarize, NESTED_EXTS } from "./archiveSections.js";
import { detectPackage, extractOffice, officeSections, officeHeadline, skippedPartsNotice, OFFICE_LABEL } from "./office.js";
import { analyzeSpreadsheetPackage } from "./ods.js";
import { fmtInt, fmtBytes, fmtDuration, namedLabel, sizeChange, readBytes, kpi, extOf, throwIfAborted, progress, truncate, attempt, MB } from "./util.js";

const NESTED_BUDGET = 64 * MB;
const NESTED_FILE_MAX = 16 * MB;
const MAX_DEPTH = 4;
const GZ_CAP = 192 * MB;

// Labels arrive (also from document.js) and travel in English; they are translated where a text is built.
const LABELS = { tar: msg("TAR archive"), tarGz: msg("TAR archive (gzip compressed)"), gzip: msg("GZIP file"), zip: msg("ZIP archive") };
const PACKAGE_LABEL = {
  docx: msg("Word document package"), pptx: msg("PowerPoint presentation package"), xlsx: msg("Excel workbook package"), odt: msg("OpenDocument text package"),
  ods: msg("OpenDocument spreadsheet package"), odp: msg("OpenDocument presentation package"), epub: msg("EPUB e-book package"),
};

/** `ctx.gzipCap` lowers the inflate cap (tests use it instead of inflating 192 MiB). */
function gzipCapOf(ctx) {
  return ctx && Number.isFinite(ctx.gzipCap) && ctx.gzipCap > 0 ? ctx.gzipCap : GZ_CAP;
}

function corrupt(file, label, err, bytes) {
  const head = Array.from(bytes.subarray(0, 8)).map((b) => b.toString(16).padStart(2, "0")).join(" ");
  return {
    kind: "archive", title: file.name, subtitle: tr("{label} · unreadable", { label: tr(label) }),
    headline: tr("This looks like {label}, but its structure is damaged.", { label: namedLabel(label, false) }),
    insights: [{ text: tr("Reader said: {message}", { message: truncate(String(err && err.message ? err.message : err), 140) }), tone: "warning" }],
    tabs: [{ id: "story", title: tr("Overview"), sections: [
      section("callout", "z-bad", tr("Cannot open"), { span: 12, tone: "warning", headline: tr("The {label} directory could not be read.", { label: tr(label) }), body: tr("It may be truncated, encrypted in an unsupported way, or not really {label}. Nothing was invented: below is only what the bytes show.", { label: namedLabel(label, false) }) }),
      section("kpis", "z-kpis", tr("What is certain"), { span: 12, items: [kpi(tr("Size"), fmtBytes(file.size)), kpi(tr("First bytes"), head)] }),
    ] }],
    notes: [tr("Archive could not be parsed; no contents are listed.")],
  };
}

function openNested(bytes, e, budget) {
  if (e.dir || e.encrypted || !NESTED_EXTS.has(extOf(e.name)) || e.size > NESTED_FILE_MAX || e.size > budget.left) return null;
  const data = attempt(() => inflateEntry(bytes, e), null);
  if (!data || !isZip(data)) return null;
  const inner = attempt(() => listZip(data), null);
  if (!inner) return null;
  budget.left -= e.size;
  return { data, inner };
}

function scanNested(bytes, entries, prefix, depth, budget, out) {
  let reached = depth;
  for (const e of entries) {
    const open = openNested(bytes, e, budget);
    if (!open) continue;
    for (const ie of open.inner) out.push({ ...ie, name: `${prefix}${e.name}/${ie.name}`, nested: depth + 1 });
    reached = Math.max(reached, depth + 1);
    if (depth + 1 < MAX_DEPTH) reached = Math.max(reached, scanNested(open.data, open.inner, `${prefix}${e.name}/`, depth + 1, budget, out));
  }
  return reached;
}

function manifestPairs(text) {
  const wanted = ["Main-Class", "Implementation-Title", "Implementation-Version", "Created-By", "Build-Jdk", "Automatic-Module-Name", "Bundle-Name", "Bundle-Version"];
  const joined = text.replace(/\r?\n /g, "");
  const pairs = [];
  for (const k of wanted) {
    const m = new RegExp(`^${k}:\\s*(.+)$`, "m").exec(joined);
    if (m) pairs.push({ k, v: m[1].trim() });
  }
  return pairs;
}

function packageFacts(bytes, entries, names) {
  const files = entries.filter((e) => !e.dir && !e.nested);
  if (names.has("META-INF/MANIFEST.MF") && !names.has("AndroidManifest.xml")) {
    const pairs = attempt(() => manifestPairs(strFromU8(inflateEntry(bytes, "META-INF/MANIFEST.MF") || new Uint8Array())), []);
    const classes = files.filter((e) => e.name.endsWith(".class"));
    const pkgs = new Set(classes.map((e) => e.name.slice(0, e.name.lastIndexOf("/"))));
    pairs.push({ k: tr("Java classes"), v: fmtInt(classes.length) }, { k: tr("Packages"), v: fmtInt(pkgs.size) });
    return section("keyvalue", "z-jar", tr("Java archive facts"), { span: 6, pairs });
  }
  if (names.has("AndroidManifest.xml")) {
    const abis = new Set(files.filter((e) => e.name.startsWith("lib/")).map((e) => e.name.split("/")[1]));
    const pairs = [
      { k: tr("DEX files"), v: fmtInt(files.filter((e) => /^classes\d*\.dex$/.test(e.name)).length) },
      { k: tr("Native ABIs"), v: [...abis].join(tr(", ")) || tr("none") },
      { k: tr("Resources table"), v: names.has("resources.arsc") ? tr("present") : tr("absent") },
      { k: tr("Signature files"), v: fmtInt(files.filter((e) => /^META-INF\/.+\.(RSA|DSA|EC|SF)$/.test(e.name)).length) },
    ];
    return section("keyvalue", "z-apk", tr("Android package facts"), { span: 6, pairs });
  }
  return null;
}

function encryptedHeadline(sum) {
  if (sum.files.length > 0 && sum.encrypted === sum.files.length) return tr("Every file in this archive is password protected.");
  return trn(sum.encrypted, "{n} file in this archive is password protected.", "{n} files in this archive are password protected.", { n: fmtInt(sum.encrypted) });
}

function encryptedSection(sum) {
  return section("callout", "z-locked", tr("Password protected"), {
    span: 12, tone: "warning", headline: encryptedHeadline(sum),
    body: tr("The directory is not encrypted, so names, sizes and dates are listed. The contents were not opened and nothing was guessed; archives inside protected files were not searched."),
  });
}

function genericHeadline(label, sum, fileSize) {
  const name = namedLabel(label);
  if (sum.files.length === 0) return tr("{label} with no files inside.", { label: name });
  const change = sizeChange(sum.total, fileSize);
  const n = sum.files.length;
  const vars = { label: name, n: fmtInt(n), total: fmtBytes(sum.total), packed: fmtBytes(fileSize), change };
  if (!change) return trn(n, "{label} holding {n} file: {total} unpacked from {packed}.", "{label} holding {n} files: {total} unpacked from {packed}.", vars);
  return trn(n, "{label} holding {n} file: {total} unpacked from {packed}, {change}.", "{label} holding {n} files: {total} unpacked from {packed}, {change}.", vars);
}

function genericNotes(entries, names, sum, nested, budget) {
  const notes = [];
  if (sum.encrypted > 0) notes.push(tr("Password-protected files were listed but not opened."));
  if (nested.length === 0 && entries.some((e) => NESTED_EXTS.has(extOf(e.name)))) notes.push(tr("Archives inside this archive were not opened (too large or not zip-based)."));
  if (budget.left < NESTED_BUDGET) notes.push(tr("Nested archives were opened up to {size} of data and {depth} levels.", { size: fmtBytes(NESTED_BUDGET), depth: MAX_DEPTH }));
  if (names.has("xl/workbook.xml")) notes.push(tr("Spreadsheet contents are analysed by the table parser; this is the package view."));
  return notes;
}

function genericProfile(file, bytes, entries, names, label) {
  const budget = { left: NESTED_BUDGET };
  const nested = [];
  const depth = scanNested(bytes, entries, "", 0, budget, nested);
  const facts = packageFacts(bytes, entries, names);
  const { sections, sum, hero } = archiveSections([...entries, ...nested], { containerSize: file.size, rootName: file.name, nestedDepth: depth, extra: facts ? [facts] : [] });
  if (sum.encrypted > 0) sections.unshift(encryptedSection(sum));
  return {
    kind: "archive", title: file.name, subtitle: archiveSubtitle(label, sum, fmtBytes(sum.total)),
    headline: genericHeadline(label, sum, file.size), insights: archiveInsights(sum, file.size), heroSection: hero || undefined,
    tabs: [{ id: "story", title: tr("Overview"), sections }], notes: genericNotes(entries, names, sum, nested, budget),
  };
}

function archiveSubtitle(label, sum, size) {
  return trn(sum.files.length, "{label} \u00b7 {n} file \u00b7 {size} unpacked", "{label} \u00b7 {n} files \u00b7 {size} unpacked", { label: tr(label), n: fmtInt(sum.files.length), size });
}

function readingInsight(stats, lang) {
  const time = fmtDuration(stats.words / 230);
  const text = lang ? tr("{time} of reading, reads as {lang}.", { time, lang: tr(lang.label) }) : tr("{time} of reading, language unclear.", { time });
  return { text, tone: "info" };
}

function officeProfile(file, bytes, entries, names, kind, ctx) {
  const ex = extractOffice(bytes, names, kind);
  const { sections, stats, lang, hero } = officeSections(ex, kind);
  const pkg = archiveSections(entries, { containerSize: file.size, rootName: file.name, nestedDepth: 0 });
  const label = OFFICE_LABEL[kind];
  const insights = [...ex.insights];
  const skipped = skippedPartsNotice(ex);
  if (skipped) insights.unshift(skipped.insight);
  if (stats.words > 0) insights.unshift(readingInsight(stats, lang));
  const summary = summarize(entries);
  insights.push(...archiveInsights(summary, file.size).slice(0, 2));
  progress(ctx, 0.95, tr("Building charts"), { words: stats.words });
  return {
    kind: "text", title: ex.props.title || file.name, subtitle: trn(stats.words, "{label} · {n} word", "{label} · {n} words", { label: tr(label), n: fmtInt(stats.words) }),
    headline: officeHeadline(ex, kind, stats), insights, heroSection: hero || undefined,
    tabs: [{ id: "story", title: tr("Document"), sections }, { id: "package", title: tr("Package"), sections: pkg.sections }],
    notes: [tr("Text comes from the document's XML parts: headers, footers, text boxes and fields may be missing from the counts."), ...(skipped ? [skipped.note] : [])],
  };
}

function mimeOf(bytes, names) {
  return names.has("mimetype") ? attempt(() => strFromU8(inflateEntry(bytes, "mimetype") || new Uint8Array()), "") : "";
}

async function zipFamily(file, ctx, label) {
  const bytes = await readBytes(file);
  throwIfAborted(ctx);
  let entries;
  try { entries = listZip(bytes); } catch (err) { return corrupt(file, label, err, bytes); }
  progress(ctx, 0.3, tr("Reading archive directory"), { files: entries.length });
  const names = new Set(entries.map((e) => e.name));
  const locked = entries.some((e) => e.encrypted);
  const kind = detectPackage(names, locked ? "" : mimeOf(bytes, names));
  try {
    if (kind === "ods" && !locked) return await analyzeSpreadsheetPackage(file, bytes, entries, ctx, () => genericProfile(file, bytes, entries, names, OFFICE_LABEL.ods));
    if (kind && kind !== "xlsx" && !locked) return officeProfile(file, bytes, entries, names, kind, ctx);
    return genericProfile(file, bytes, entries, names, kind ? PACKAGE_LABEL[kind] : label);
  } catch (err) {
    return corrupt(file, label, err, bytes);
  }
}

function tarHeadline(label, sum, total, containerSize, lowerBound) {
  const n = sum.files.length;
  const size = lowerBound ? tr("at least {size}", { size: fmtBytes(total) }) : fmtBytes(total);
  const vars = { label: namedLabel(label), n: fmtInt(n), total: size, stored: fmtBytes(containerSize) };
  if (containerSize !== total && containerSize > 0 && total > 0) return trn(n, "{label} with {n} file totalling {total}, stored in {stored}.", "{label} with {n} files totalling {total}, stored in {stored}.", vars);
  return trn(n, "{label} with {n} file totalling {total}.", "{label} with {n} files totalling {total}.", vars);
}

/** `opts`: {compressed, truncated, links, unpackedHint}. A plain TAR is not compressed, so it shows no compression figures. */
function tarProfile(file, entries, label, containerSize, opts) {
  const lowerBound = Boolean(opts.truncated);
  const { sections, sum, hero } = archiveSections(entries, { containerSize, rootName: file.name, nestedDepth: 0, compressed: opts.compressed, lowerBound });
  const total = sum.total || opts.unpackedHint || 0;
  const notes = [];
  if (opts.truncated) notes.push(tr("The archive was cut off (or only partly unpacked): the listing covers what could be read, and sizes count only the bytes that exist."));
  if (opts.links > 0) notes.push(trn(opts.links, "{n} link or device entry (symbolic links, hard links, devices) were left out of the file counts.", "{n} link or device entries (symbolic links, hard links, devices) were left out of the file counts.", { n: fmtInt(opts.links) }));
  notes.push(tr("Nested archives inside TAR files are not opened."));
  const insights = archiveInsights(sum, containerSize, opts.compressed);
  if (!opts.compressed) insights.push({ text: tr("A plain TAR only bundles files: its size is the file contents plus 512-byte headers and padding, not a compression result."), tone: "info" });
  return {
    kind: "archive", title: file.name, subtitle: archiveSubtitle(label, sum, `${lowerBound ? "\u2265 " : ""}${fmtBytes(total)}`),
    headline: tarHeadline(label, sum, total, containerSize, lowerBound), insights, heroSection: hero || undefined, tabs: [{ id: "story", title: tr("Overview"), sections }], notes,
  };
}

async function tarFamily(file) {
  const bytes = await readBytes(file);
  const { entries, truncated, links } = listTar(bytes);
  if (entries.length === 0) return corrupt(file, LABELS.tar, new Error(tr("no valid tar headers found")), bytes);
  return tarProfile(file, entries, LABELS.tar, file.size, { compressed: false, truncated, links, unpackedHint: 0 });
}

const U32 = 2 ** 32;
const MAX_DEFLATE_RATIO = 1032; // deflate cannot shrink data more than about 1032:1

/**
 * What the gzip stream itself says. A clean read is exact. For a capped read the 4-byte trailer holds the real size, but only
 * modulo 4 GiB (and only of the last member), so it is trusted only when the packed size rules out a wrap-around.
 */
function gzipFacts(file, info, res) {
  const read = res.data.length;
  const partial = res.truncated || res.broken;
  if (!partial) return { unpacked: read, exact: true, read, partial, fromTrailer: false };
  const trailer = res.truncated && !res.broken && info.isize >= read && file.size * MAX_DEFLATE_RATIO < U32;
  return { unpacked: trailer ? info.isize : read, exact: trailer, read, partial, fromTrailer: trailer };
}

function unpackedHint(f) {
  if (f.fromTrailer) return tr("from the gzip trailer");
  return f.partial ? tr("only what could be inflated") : tr("fully inflated");
}

function compressionSection(file, info, res, innerName) {
  const f = gzipFacts(file, info, res);
  const bound = f.exact ? "" : "\u2265 ";
  const change = sizeChange(f.unpacked, file.size);
  const items = [
    kpi(tr("Compressed"), fmtBytes(file.size)), kpi(tr("Unpacked (gzip stream)"), `${bound}${fmtBytes(f.unpacked)}`, { hint: unpackedHint(f) }),
    kpi(tr("Gzip ratio"), `${bound}${change}`.trim() || tr("n/a")), kpi(tr("Inside"), truncate(innerName, 40)),
  ];
  if (f.partial && f.read < f.unpacked) items.push(kpi(tr("Analysed"), fmtBytes(f.read), { hint: tr("the rest was not inflated") }));
  if (info.mtime) items.push(kpi(tr("Stored date"), new Date(info.mtime).toISOString().slice(0, 10)));
  return section("kpis", "g-kpis", tr("Gzip stream"), { span: 12, priority: "low", items });
}

function innerFileFor(data, name, lastModified) {
  if (typeof File !== "undefined") return new File([data], name, { lastModified });
  const blob = new Blob([data]);
  return Object.assign(blob, { name, lastModified });
}

function tarInsideGzip(file, info, res, innerName) {
  if (!isTar(res.data) && !/\.tgz$/i.test(file.name)) return null;
  const t = listTar(res.data);
  if (t.entries.length === 0) return null;
  const p = tarProfile(file, t.entries, LABELS.tarGz, file.size, { compressed: true, truncated: t.truncated || res.truncated || res.broken, links: t.links, unpackedHint: info.isize });
  p.tabs[0].sections.unshift(compressionSection(file, info, res, innerName));
  if (res.broken) p.notes.unshift(tr("The gzip stream breaks before its end (a cut-off download?). The listing covers what could be inflated."));
  return p;
}

/** Lowercases a leading article only, so "JavaScript source" and "PDF" keep their capitals. */
function lowerFirst(text) {
  return text.replace(/^(An?|The|This) /, (m) => m.toLowerCase());
}

function sliceVars(f) {
  return { read: fmtBytes(f.read), total: fmtBytes(f.unpacked) };
}

/** Subtitle naming the slice the inner analysis saw: "Covers the first 192 MB of 2.00 GB unpacked". */
function coversText(f, res) {
  if (res.broken) return tr("Covers the {read} that could be inflated", sliceVars(f));
  return f.exact ? tr("Covers the first {read} of {total} unpacked", sliceVars(f)) : tr("Covers the first {read} of the unpacked data", sliceVars(f));
}

function inSliceText(f, res, headline) {
  const vars = { ...sliceVars(f), headline };
  if (res.broken) return tr("In the {read} that could be inflated: {headline}", vars);
  return f.exact ? tr("In the first {read} of {total} unpacked: {headline}", vars) : tr("In the first {read} of the unpacked data: {headline}", vars);
}

/** English only: "A 3 MB file of ..." becomes "The first 1 MB of 3 MB unpacked are ...". */
function englishSliceNoun(f, res, noun) {
  const { read, total } = sliceVars(f);
  let slice = `The first ${read} of the unpacked data`;
  if (f.exact) slice = `The first ${read} of ${total} unpacked`;
  if (res.broken) slice = `The ${read} that could be inflated`;
  return `${slice} are ${noun.replace(/^of /, "")}`;
}

/** Headline for a capped or broken stream: it must not present the analysed slice as the whole content. */
function partialHeadline(inner, f, res) {
  const headline = inner.headline || tr("nothing readable.");
  if (getLang() !== "en") return inSliceText(f, res, headline);
  const noun = /^An? [\d.,]+ ?(?:[KMGT]i?B|B|bytes?) (.+)$/.exec(headline);
  return noun ? englishSliceNoun(f, res, noun[1]) : inSliceText(f, res, lowerFirst(headline));
}

function scopeNote(f, res) {
  if (res.broken) return tr("Only {read} could be inflated: the gzip stream breaks before its end.", sliceVars(f));
  return f.exact ? tr("Only the first {read} of the {total} unpacked data were analysed; the rest was not inflated.", sliceVars(f)) : tr("Only the first {read} of the unpacked data were analysed; the rest was not inflated.", sliceVars(f));
}

function gzipLead(f, name, change) {
  if (!change) return tr("Gzip of {name}.", { name });
  return f.exact ? tr("Gzip of {name}, {change}.", { name, change }) : tr("Gzip of {name}, at least {change}.", { name, change });
}

function wrapInner(file, inner, sec, res, info, innerName, cap) {
  const f = gzipFacts(file, info, res);
  const lead = gzipLead(f, innerName, sizeChange(f.unpacked, file.size));
  const tab = inner.tabs[0];
  if (f.partial) {
    const subtitle = coversText(f, res);
    tab.sections = tab.sections.map((x) => (x.type === "kpis" && !x.subtitle ? { ...x, subtitle } : x));
    inner.insights = [{ text: scopeNote(f, res), tone: "warning" }, ...(inner.insights || [])];
  }
  tab.sections.unshift(sec);
  inner.title = file.name;
  inner.subtitle = `GZIP \u2192 ${inner.subtitle || innerName}`;
  inner.headline = tr("{lead} {rest}", { lead, rest: f.partial ? partialHeadline(inner, f, res) : inner.headline });
  const notes = [...(inner.notes || [])];
  if (res.truncated) notes.push(tr("Only the first {size} of the unpacked data were analysed.", { size: fmtBytes(cap) }));
  if (res.broken) notes.push(tr("The gzip stream breaks before its end (a cut-off download?). The analysis covers what could be inflated."));
  inner.notes = notes;
  return inner;
}

async function gzipFamily(file, ctx, analyzeInner) {
  const bytes = await readBytes(file);
  const cap = gzipCapOf(ctx);
  const parsed = attempt(() => { const info = gzipInfo(bytes); return { info, res: gunzipCapped(bytes, cap) }; }, null);
  if (!parsed) return corrupt(file, LABELS.gzip, new Error(tr("the gzip stream could not be decompressed")), bytes);
  const { info, res } = parsed;
  const innerName = info.name || file.name.replace(/\.(gz|tgz)$/i, "") || "content";
  progress(ctx, 0.45, tr("Unpacking gzip"), { bytes: res.data.length });
  const asTar = tarInsideGzip(file, info, res, innerName);
  if (asTar) return asTar;
  if (res.data.length === 0) return { ...corrupt(file, LABELS.gzip, new Error(tr("the stream decompresses to nothing")), bytes), subtitle: tr("GZIP \u00b7 empty") };
  const inner = await analyzeInner(innerFileFor(res.data, innerName, info.mtime || undefined), ctx);
  const sec = compressionSection(file, info, res, innerName);
  return inner ? wrapInner(file, inner, sec, res, info, innerName, cap) : gzipOnly(file, sec, innerName, res, info);
}

function gzipOnly(file, sec, innerName, res, info) {
  const f = gzipFacts(file, info, res);
  const size = f.partial && !f.exact ? tr("at least {size}", { size: fmtBytes(f.unpacked) }) : fmtBytes(f.unpacked);
  return {
    kind: "archive", title: file.name, subtitle: tr("GZIP \u00b7 binary content"),
    headline: tr("A gzip stream holding {size} of data that is not a document or archive.", { size }),
    insights: [{ text: tr("The packed file is {size}; inside it is \"{name}\".", { size: fmtBytes(file.size), name: innerName }), tone: "info" }, ...(f.partial ? [{ text: scopeNote(f, res), tone: "warning" }] : [])],
    tabs: [{ id: "story", title: tr("Overview"), sections: [sec] }],
    notes: [tr("The content type could not be read as text, PDF or archive; see the File DNA tab for byte statistics of the outer file.")],
  };
}

/** `family` is one of zip|tar|gzip. analyzeInner re-enters the dispatcher for gzip contents. */
export async function analyzeArchive(file, ctx, family, label, analyzeInner) {
  if (family === "zip") return zipFamily(file, ctx, label);
  if (family === "tar") return tarFamily(file);
  return gzipFamily(file, ctx, analyzeInner);
}

export { isZip, isGzip, isTar };
