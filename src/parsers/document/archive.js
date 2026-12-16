// ZIP / JAR / APK / OOXML / ODF / EPUB, TAR and GZIP containers -> PartialProfile.

import { strFromU8 } from "fflate";
import { section } from "../../core/profile.js";
import { listZip, listTar, inflateEntry, gzipInfo, gunzipCapped, isZip, isGzip, isTar } from "./archiveList.js";
import { archiveSections, archiveInsights, summarize, NESTED_EXTS } from "./archiveSections.js";
import { detectPackage, extractOffice, officeSections, officeHeadline, skippedPartsNotice, OFFICE_LABEL } from "./office.js";
import { analyzeSpreadsheetPackage } from "./ods.js";
import { fmtInt, fmtBytes, fmtDuration, plural, withArticle, sizeChange, readBytes, kpi, extOf, throwIfAborted, progress, truncate, attempt, MB } from "./util.js";

const NESTED_BUDGET = 64 * MB;
const NESTED_FILE_MAX = 16 * MB;
const MAX_DEPTH = 4;
const GZ_CAP = 192 * MB;

/** `ctx.gzipCap` lowers the inflate cap (tests use it instead of inflating 192 MiB). */
function gzipCapOf(ctx) {
  return ctx && Number.isFinite(ctx.gzipCap) && ctx.gzipCap > 0 ? ctx.gzipCap : GZ_CAP;
}

function corrupt(file, label, err, bytes) {
  const head = Array.from(bytes.subarray(0, 8)).map((b) => b.toString(16).padStart(2, "0")).join(" ");
  return {
    kind: "archive", title: file.name, subtitle: `${label} · unreadable`,
    headline: `This looks like ${withArticle(label, false)}, but its structure is damaged.`,
    insights: [{ text: `Reader said: ${truncate(String(err && err.message ? err.message : err), 140)}`, tone: "warning" }],
    tabs: [{ id: "story", title: "Overview", sections: [
      section("callout", "z-bad", "Cannot open", { span: 12, tone: "warning", headline: `The ${label} directory could not be read.`, body: `It may be truncated, encrypted in an unsupported way, or not really ${withArticle(label, false)}. Nothing was invented: below is only what the bytes show.` }),
      section("kpis", "z-kpis", "What is certain", { span: 12, items: [kpi("Size", fmtBytes(file.size)), kpi("First bytes", head)] }),
    ] }],
    notes: ["Archive could not be parsed; no contents are listed."],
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
    pairs.push({ k: "Java classes", v: fmtInt(classes.length) }, { k: "Packages", v: fmtInt(pkgs.size) });
    return section("keyvalue", "z-jar", "Java archive facts", { span: 6, pairs });
  }
  if (names.has("AndroidManifest.xml")) {
    const abis = new Set(files.filter((e) => e.name.startsWith("lib/")).map((e) => e.name.split("/")[1]));
    const pairs = [
      { k: "DEX files", v: fmtInt(files.filter((e) => /^classes\d*\.dex$/.test(e.name)).length) },
      { k: "Native ABIs", v: [...abis].join(", ") || "none" },
      { k: "Resources table", v: names.has("resources.arsc") ? "present" : "absent" },
      { k: "Signature files", v: fmtInt(files.filter((e) => /^META-INF\/.+\.(RSA|DSA|EC|SF)$/.test(e.name)).length) },
    ];
    return section("keyvalue", "z-apk", "Android package facts", { span: 6, pairs });
  }
  return null;
}

function encryptedSection(sum) {
  const all = sum.files.length > 0 && sum.encrypted === sum.files.length;
  return section("callout", "z-locked", "Password protected", {
    span: 12, tone: "warning",
    headline: all ? "Every file in this archive is password protected." : `${plural(sum.encrypted, "file")} in this archive ${sum.encrypted === 1 ? "is" : "are"} password protected.`,
    body: "The directory is not encrypted, so names, sizes and dates are listed. The contents were not opened and nothing was guessed; archives inside protected files were not searched.",
  });
}

function genericHeadline(label, sum, fileSize) {
  if (sum.files.length === 0) return `${withArticle(label)} with no files inside.`;
  const change = sizeChange(sum.total, fileSize);
  return `${withArticle(label)} holding ${plural(sum.files.length, "file")}: ${fmtBytes(sum.total)} unpacked from ${fmtBytes(fileSize)}${change ? `, ${change}` : ""}.`;
}

function genericNotes(entries, names, sum, nested, budget) {
  const notes = [];
  if (sum.encrypted > 0) notes.push("Password-protected files were listed but not opened.");
  if (nested.length === 0 && entries.some((e) => NESTED_EXTS.has(extOf(e.name)))) notes.push("Archives inside this archive were not opened (too large or not zip-based).");
  if (budget.left < NESTED_BUDGET) notes.push(`Nested archives were opened up to ${fmtBytes(NESTED_BUDGET)} of data and ${MAX_DEPTH} levels.`);
  if (names.has("xl/workbook.xml")) notes.push("Spreadsheet contents are analysed by the table parser; this is the package view.");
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
    kind: "archive", title: file.name, subtitle: `${label} · ${plural(sum.files.length, "file")} · ${fmtBytes(sum.total)} unpacked`,
    headline: genericHeadline(label, sum, file.size), insights: archiveInsights(sum, file.size), heroSection: hero || undefined,
    tabs: [{ id: "story", title: "Overview", sections }], notes: genericNotes(entries, names, sum, nested, budget),
  };
}

function officeProfile(file, bytes, entries, names, kind, ctx) {
  const ex = extractOffice(bytes, names, kind);
  const { sections, stats, lang, hero } = officeSections(ex, kind);
  const pkg = archiveSections(entries, { containerSize: file.size, rootName: file.name, nestedDepth: 0 });
  const label = OFFICE_LABEL[kind];
  const insights = [...ex.insights];
  const skipped = skippedPartsNotice(ex);
  if (skipped) insights.unshift(skipped.insight);
  if (stats.words > 0) insights.unshift({ text: `${fmtDuration(stats.words / 230)} of reading, ${lang ? `reads as ${lang.label}` : "language unclear"}.`, tone: "info" });
  const summary = summarize(entries);
  insights.push(...archiveInsights(summary, file.size).slice(0, 2));
  progress(ctx, 0.95, "Building charts", { words: stats.words });
  return {
    kind: "text", title: ex.props.title || file.name, subtitle: `${label} · ${plural(stats.words, "word")}`,
    headline: officeHeadline(ex, kind, stats), insights, heroSection: hero || undefined,
    tabs: [{ id: "story", title: "Document", sections }, { id: "package", title: "Package", sections: pkg.sections }],
    notes: ["Text comes from the document's XML parts: headers, footers, text boxes and fields may be missing from the counts.", ...(skipped ? [skipped.note] : [])],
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
  progress(ctx, 0.3, "Reading archive directory", { files: entries.length });
  const names = new Set(entries.map((e) => e.name));
  const locked = entries.some((e) => e.encrypted);
  const kind = detectPackage(names, locked ? "" : mimeOf(bytes, names));
  try {
    if (kind === "ods" && !locked) return await analyzeSpreadsheetPackage(file, bytes, entries, ctx, () => genericProfile(file, bytes, entries, names, OFFICE_LABEL.ods));
    if (kind && kind !== "xlsx" && !locked) return officeProfile(file, bytes, entries, names, kind, ctx);
    return genericProfile(file, bytes, entries, names, kind ? `${OFFICE_LABEL[kind]} package` : label);
  } catch (err) {
    return corrupt(file, label, err, bytes);
  }
}

function tarHeadline(label, sum, total, containerSize, lowerBound) {
  const stored = containerSize !== total && containerSize > 0 && total > 0 ? `, stored in ${fmtBytes(containerSize)}` : "";
  return `${withArticle(label)} with ${plural(sum.files.length, "file")} totalling ${lowerBound ? "at least " : ""}${fmtBytes(total)}${stored}.`;
}

/** `opts`: {compressed, truncated, links, unpackedHint}. A plain TAR is not compressed, so it shows no compression figures. */
function tarProfile(file, entries, label, containerSize, opts) {
  const lowerBound = Boolean(opts.truncated);
  const { sections, sum, hero } = archiveSections(entries, { containerSize, rootName: file.name, nestedDepth: 0, compressed: opts.compressed, lowerBound });
  const total = sum.total || opts.unpackedHint || 0;
  const notes = [];
  if (opts.truncated) notes.push("The archive was cut off (or only partly unpacked): the listing covers what could be read, and sizes count only the bytes that exist.");
  if (opts.links > 0) notes.push(`${plural(opts.links, "link or device entry", "link or device entries")} (symbolic links, hard links, devices) were left out of the file counts.`);
  notes.push("Nested archives inside TAR files are not opened.");
  const insights = archiveInsights(sum, containerSize, opts.compressed);
  if (!opts.compressed) insights.push({ text: "A plain TAR only bundles files: its size is the file contents plus 512-byte headers and padding, not a compression result.", tone: "info" });
  return {
    kind: "archive", title: file.name, subtitle: `${label} \u00b7 ${plural(sum.files.length, "file")} \u00b7 ${lowerBound ? "\u2265 " : ""}${fmtBytes(total)} unpacked`,
    headline: tarHeadline(label, sum, total, containerSize, lowerBound), insights, heroSection: hero || undefined, tabs: [{ id: "story", title: "Overview", sections }], notes,
  };
}

async function tarFamily(file) {
  const bytes = await readBytes(file);
  const { entries, truncated, links } = listTar(bytes);
  if (entries.length === 0) return corrupt(file, "TAR archive", new Error("no valid tar headers found"), bytes);
  return tarProfile(file, entries, "TAR archive", file.size, { compressed: false, truncated, links, unpackedHint: 0 });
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
  if (f.fromTrailer) return "from the gzip trailer";
  return f.partial ? "only what could be inflated" : "fully inflated";
}

function compressionSection(file, info, res, innerName) {
  const f = gzipFacts(file, info, res);
  const bound = f.exact ? "" : "\u2265 ";
  const change = sizeChange(f.unpacked, file.size);
  const items = [
    kpi("Compressed", fmtBytes(file.size)), kpi("Unpacked (gzip stream)", `${bound}${fmtBytes(f.unpacked)}`, { hint: unpackedHint(f) }),
    kpi("Gzip ratio", `${bound}${change}`.trim() || "n/a"), kpi("Inside", truncate(innerName, 40)),
  ];
  if (f.partial && f.read < f.unpacked) items.push(kpi("Analysed", fmtBytes(f.read), { hint: "the rest was not inflated" }));
  if (info.mtime) items.push(kpi("Stored date", new Date(info.mtime).toISOString().slice(0, 10)));
  return section("kpis", "g-kpis", "Gzip stream", { span: 12, priority: "low", items });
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
  const p = tarProfile(file, t.entries, "TAR archive (gzip compressed)", file.size, { compressed: true, truncated: t.truncated || res.truncated || res.broken, links: t.links, unpackedHint: info.isize });
  p.tabs[0].sections.unshift(compressionSection(file, info, res, innerName));
  if (res.broken) p.notes.unshift("The gzip stream breaks before its end (a cut-off download?). The listing covers what could be inflated.");
  return p;
}

/** Lowercases a leading article only, so "JavaScript source" and "PDF" keep their capitals. */
function lowerFirst(text) {
  return text.replace(/^(An?|The|This) /, (m) => m.toLowerCase());
}

/** The slice the inner analysis saw, in words: "the first 192 MB of 2.00 GB unpacked". */
function sliceText(f, res) {
  if (res.broken) return `the ${fmtBytes(f.read)} that could be inflated`;
  return f.exact ? `the first ${fmtBytes(f.read)} of ${fmtBytes(f.unpacked)} unpacked` : `the first ${fmtBytes(f.read)} of the unpacked data`;
}

/** Headline for a capped or broken stream: it must not present the analysed slice as the whole content. */
function partialHeadline(inner, f, res) {
  const slice = sliceText(f, res);
  const noun = /^An? [\d.,]+ ?(?:[KMGT]i?B|B|bytes?) (.+)$/.exec(inner.headline || "");
  if (noun) return `${slice.charAt(0).toUpperCase()}${slice.slice(1)} are ${noun[1].replace(/^of /, "")}`;
  return `In ${slice}: ${lowerFirst(inner.headline || "nothing readable.")}`;
}

function scopeNote(f, res) {
  if (res.broken) return `Only ${fmtBytes(f.read)} could be inflated: the gzip stream breaks before its end.`;
  return `Only the first ${fmtBytes(f.read)} of the ${f.exact ? `${fmtBytes(f.unpacked)} ` : ""}unpacked data were analysed; the rest was not inflated.`;
}

function wrapInner(file, inner, sec, res, info, innerName, cap) {
  const f = gzipFacts(file, info, res);
  const change = sizeChange(f.unpacked, file.size);
  const lead = `Gzip of ${innerName}${change ? `, ${f.exact ? "" : "at least "}${change}` : ""}.`;
  const tab = inner.tabs[0];
  if (f.partial) {
    const subtitle = `Covers ${sliceText(f, res)}`;
    tab.sections = tab.sections.map((x) => (x.type === "kpis" && !x.subtitle ? { ...x, subtitle } : x));
    inner.insights = [{ text: scopeNote(f, res), tone: "warning" }, ...(inner.insights || [])];
  }
  tab.sections.unshift(sec);
  inner.title = file.name;
  inner.subtitle = `GZIP \u2192 ${inner.subtitle || innerName}`;
  inner.headline = `${lead} ${f.partial ? partialHeadline(inner, f, res) : inner.headline}`;
  const notes = [...(inner.notes || [])];
  if (res.truncated) notes.push(`Only the first ${fmtBytes(cap)} of the unpacked data were analysed.`);
  if (res.broken) notes.push("The gzip stream breaks before its end (a cut-off download?). The analysis covers what could be inflated.");
  inner.notes = notes;
  return inner;
}

async function gzipFamily(file, ctx, analyzeInner) {
  const bytes = await readBytes(file);
  const cap = gzipCapOf(ctx);
  const parsed = attempt(() => { const info = gzipInfo(bytes); return { info, res: gunzipCapped(bytes, cap) }; }, null);
  if (!parsed) return corrupt(file, "GZIP file", new Error("the gzip stream could not be decompressed"), bytes);
  const { info, res } = parsed;
  const innerName = info.name || file.name.replace(/\.(gz|tgz)$/i, "") || "content";
  progress(ctx, 0.45, "Unpacking gzip", { bytes: res.data.length });
  const asTar = tarInsideGzip(file, info, res, innerName);
  if (asTar) return asTar;
  if (res.data.length === 0) return { ...corrupt(file, "GZIP file", new Error("the stream decompresses to nothing"), bytes), subtitle: "GZIP \u00b7 empty" };
  const inner = await analyzeInner(innerFileFor(res.data, innerName, info.mtime || undefined), ctx);
  const sec = compressionSection(file, info, res, innerName);
  return inner ? wrapInner(file, inner, sec, res, info, innerName, cap) : gzipOnly(file, sec, innerName, res, info);
}

function gzipOnly(file, sec, innerName, res, info) {
  const f = gzipFacts(file, info, res);
  const size = f.partial ? `${f.exact ? fmtBytes(f.unpacked) : `at least ${fmtBytes(f.unpacked)}`}` : fmtBytes(f.unpacked);
  return {
    kind: "archive", title: file.name, subtitle: "GZIP \u00b7 binary content",
    headline: `A gzip stream holding ${size} of data that is not a document or archive.`,
    insights: [{ text: `The packed file is ${fmtBytes(file.size)}; inside it is "${innerName}".`, tone: "info" }, ...(f.partial ? [{ text: scopeNote(f, res), tone: "warning" }] : [])],
    tabs: [{ id: "story", title: "Overview", sections: [sec] }],
    notes: ["The content type could not be read as text, PDF or archive; see the File DNA tab for byte statistics of the outer file."],
  };
}

/** `family` is one of zip|tar|gzip. analyzeInner re-enters the dispatcher for gzip contents. */
export async function analyzeArchive(file, ctx, family, label, analyzeInner) {
  if (family === "zip") return zipFamily(file, ctx, label);
  if (family === "tar") return tarFamily(file);
  return gzipFamily(file, ctx, analyzeInner);
}

export { isZip, isGzip, isTar };
