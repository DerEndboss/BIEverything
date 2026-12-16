// Documents: PDF, text-like files (text, code, JSON, XML, HTML, Markdown, YAML, logs),
// Office/ODF/EPUB packages, ZIP/TAR/GZ archives -> PartialProfile.
//
// Import-safe in a Web Worker and on the main thread: no DOM access at module level. pdf.js is
// loaded lazily, only when a PDF arrives (and needs the main thread or a worker that may spawn workers).

import { analyzeTextBlob } from "./document/textAnalysis.js";
import { analyzeArchive } from "./document/archive.js";
import { isZip, isGzip, isTar } from "./document/archiveList.js";
import { identifyContainer, isContainerExt, analyzeContainer } from "./document/opaque.js";
import { OFFICE_LABEL } from "./document/office.js";
import { readBytes, extOf, sanitize, attemptAsync } from "./document/util.js";
import { ensureInsights } from "./document/insights.js";
import { detectKind } from "../core/detect.js";
import { tr, msg } from "../i18n/core.js";

const ZIP_EXTS = new Set(["zip", "jar", "war", "apk", "aab", "docx", "pptx", "xlsx", "odt", "ods", "odp", "epub", "whl", "xpi", "crx", "ear", "nupkg", "vsix", "ipa", "kmz", "sketch"]);
const GZ_EXTS = new Set(["gz", "tgz", "gzip"]);
const MAX_DEPTH = 2;
const NUL_LIMIT = 0.05;

function hasPdfHeader(head) {
  const text = new TextDecoder("latin1").decode(head.subarray(0, 1024));
  return text.includes("%PDF-");
}

function familyByMagic(head) {
  if (hasPdfHeader(head)) return "pdf";
  if (isZip(head)) return "zip";
  if (isGzip(head)) return "gzip";
  if (isTar(head)) return "tar";
  return identifyContainer(head) ? "container" : "";
}

function familyByExtension(ext, info) {
  if (ext === "pdf" || info.kind === "pdf") return "pdf";
  if (ZIP_EXTS.has(ext)) return "zip";
  if (GZ_EXTS.has(ext)) return "gzip";
  if (ext === "tar") return "tar";
  return isContainerExt(ext) || info.kind === "archive" ? "container" : "";
}

/** Which analysis path will handle this file? Returns "pdf" | "zip" | "tar" | "gzip" | "container" | "text". */
export function sniffDocumentFamily(name, head, info = {}) {
  return familyByMagic(head) || familyByExtension(extOf(name), info) || "text";
}

const FAMILY_LABEL = { zip: msg("ZIP archive"), tar: msg("TAR archive"), gzip: msg("GZIP file") };

/** ZIP-based files carry their real name ("Word document"), not just "ZIP archive". */
function zipLabel(name) {
  return OFFICE_LABEL[extOf(name)] || FAMILY_LABEL.zip;
}

async function analyzeText(file, ctx) {
  const r = await analyzeTextBlob(file, ctx, { name: file.name, lastModified: file.lastModified });
  return { kind: "text", title: file.name, headline: r.headline, subtitle: r.subtitle, insights: r.insights, heroSection: r.heroSection, tabs: r.tabs, notes: r.notes };
}

function nulShare(bytes) {
  let nul = 0;
  const n = Math.min(bytes.length, 65536);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) nul++;
  return n ? nul / n : 0;
}

const MEDIA_KINDS = new Set(["image", "audio", "video", "binary", "empty"]);

/** Which parser should read the content of a gzip file? The same routing as for a file dropped directly. */
async function routeInner(file, head, depth) {
  const info = await attemptAsync(async () => detectKind(file, head), { kind: "binary", label: msg("Binary data") });
  if (info.kind === "tabular") return { run: "tabular", info };
  if (MEDIA_KINDS.has(info.kind)) return { run: "media", info };
  if (info.kind === "text" && nulShare(head) > NUL_LIMIT) return { run: "media", info: { ...info, kind: "binary", label: msg("Binary data") } };
  return depth < MAX_DEPTH || info.kind === "text" ? { run: "document", info } : { run: "none", info };
}

async function analyzeInner(file, ctx, depth) {
  const head = await readBytes(file, 0, Math.min(file.size, 65536));
  const route = await routeInner(file, head, depth);
  if (route.run === "tabular") return (await import("./tabular.js")).analyzeTabular(file, ctx, route.info);
  if (route.run === "media") return (await import("./media.js")).analyzeMedia(file, ctx, route.info);
  if (route.run === "none") return null;
  return analyzeDocument(file, ctx, route.info, depth + 1);
}

async function dispatch(file, ctx, info, depth, family) {
  if (family === "pdf") return (await import("./document/pdf.js")).analyzePdf(file, ctx);
  if (family === "text") return analyzeText(file, ctx);
  if (family === "container") return analyzeContainer(file, ctx, info);
  const label = tr(family === "zip" ? zipLabel(file.name) : FAMILY_LABEL[family]);
  return analyzeArchive(file, ctx, family, label, (f, c) => analyzeInner(f, c, depth));
}

/**
 * @param {File|Blob & {name:string,size:number,lastModified?:number}} file
 * @param {{onProgress?:Function, signal?:AbortSignal}} ctx
 * @param {{kind?:string,label?:string,ext?:string}} info  result of detectKind()
 * @param {number} [depth] internal: recursion guard for gzip contents
 * @returns {Promise<object>} PartialProfile
 */
export async function analyzeDocument(file, ctx = {}, info = {}, depth = 0) {
  const head = await readBytes(file, 0, Math.min(file.size, 1024));
  const family = sniffDocumentFamily(file.name, head, info);
  return sanitize(ensureInsights(await dispatch(file, ctx, info, depth, family), file));
}
