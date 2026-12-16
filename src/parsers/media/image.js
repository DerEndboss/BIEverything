// Image story: thumbnail, dimensions, EXIF, dominant colours, RGB/luma histograms, tiled brightness and edge maps.
// When the browser cannot decode the format (HEIC, TIFF, ...) the story stays with what the file's own headers say.
import { section } from "../../core/profile.js";
import { decodeDrawable, readPixels, boundedDataUrl } from "./canvas.js";
import { dominantColors, channelHistograms, histogramPoints, pixelStats, tileMaps, downscaleRgba, aspectLabel } from "./color.js";
import { imageMeta } from "./imagemeta.js";
import { readExifState, EXIF_FAMILIES } from "./exif.js";
import { decodePng, encodeRgbaPng } from "./png.js";
import { analyzeBinary } from "./binary.js";
import { computeDna, dnaParts } from "../dna.js";
import { humanBytes, fmtInt, round, readSlice, dataUrlFromBytes, fileInfoOf, fmtSeconds, fmtMegapixels, articleCap, percentSplit1, donutCentre, heroId } from "./util.js";

const READ_LIMIT = 64 * 1024 * 1024;
const ANALYSIS_SIDE = 512;
const THUMB_SIDE = 960;
const DOMINANT_SHARE = 0.3; // a colour is called "dominant" from this share of the pixels
const PARTIAL_SHARE = 0.005; // a format without alpha that yields this many see-through pixels was not fully decoded

async function loadBytes(file) {
  return readSlice(file, 0, Math.min(file.size, READ_LIMIT));
}

function decodeHeadText(bytes) {
  try { return new TextDecoder().decode(bytes.subarray(0, 65536)); } catch { return ""; }
}

/** Canvas route: browser decoder -> analysis pixels + bounded thumbnail. */
async function pixelsViaCanvas(file, hasAlpha) {
  const drawable = await decodeDrawable(file);
  if (!drawable) return null;
  try {
    const px = readPixels(drawable, ANALYSIS_SIDE);
    if (!px) return null;
    const side = Math.min(1, THUMB_SIDE / Math.max(drawable.width, drawable.height));
    const thumb = await boundedDataUrl(drawable.source, drawable.width * side, drawable.height * side, { alpha: hasAlpha });
    return { ...px, fullWidth: drawable.width, fullHeight: drawable.height, thumb, via: "browser decoder" };
  } finally {
    drawable.close();
  }
}

/** Pure route: our own PNG decoder, so PNGs analyse even without a canvas (worker, tests, odd browsers). */
function pixelsViaPng(bytes) {
  const decoded = decodePng(bytes);
  if (!decoded) return null;
  const px = downscaleRgba(decoded.rgba, decoded.width, decoded.height, ANALYSIS_SIDE);
  const small = downscaleRgba(decoded.rgba, decoded.width, decoded.height, 256);
  const thumb = dataUrlFromBytes(encodeRgbaPng(small.width, small.height, small.rgba), "image/png");
  return { ...px, fullWidth: decoded.width, fullHeight: decoded.height, thumb: thumb.length < 380000 ? thumb : null, via: "built-in PNG decoder" };
}

async function loadPixels(file, bytes, info, meta) {
  const hasAlpha = Boolean(meta && meta.hasAlpha) || info.family === "png";
  try {
    const viaCanvas = await pixelsViaCanvas(file, hasAlpha);
    if (viaCanvas) return viaCanvas;
  } catch { /* try the built-in decoder next */ }
  return info.family === "png" ? pixelsViaPng(bytes) : null;
}

const orientationWord = (w, h) => (w === h ? "square" : w > h ? "landscape" : "portrait");

function toneWords(stats) {
  const words = [];
  if (stats.brightness < 0.28) words.push("dark");
  else if (stats.brightness > 0.68) words.push("bright");
  if (stats.contrast < 0.12) words.push("low-contrast");
  else if (stats.contrast > 0.28) words.push("high-contrast");
  if (stats.saturation < 0.1) words.push("almost monochrome");
  else if (stats.saturation > 0.5) words.push("vivid");
  return words.length ? words.join(", ") : "balanced";
}

function formatName(info) {
  return info.label.replace(/ (image|document|vector image)$/i, "");
}

/** How much of the file could be decoded: null for a healthy file, otherwise what is known about the damage. */
export function damageOf(meta, stats) {
  const truncated = Boolean(meta && meta.truncated);
  const cannotBeSeeThrough = Boolean(meta) && meta.hasAlpha === false;
  const lost = cannotBeSeeThrough && stats && stats.transparentShare > PARTIAL_SHARE ? stats.transparentShare : 0;
  if (!truncated && !lost) return null;
  return { truncated, lostShare: lost || null };
}

function cameraText(exif) {
  return exif && exif.make ? `, shot on ${[exif.make, exif.model].filter(Boolean).join(" ").slice(0, 48)}` : "";
}

function leadSentence(ctx) {
  const { width, height, mp, info, meta } = ctx;
  const size = `${fmtInt(width)} × ${fmtInt(height)}`;
  const kind = meta && meta.animated ? `animated ${formatName(info)} (${meta.frames} frames)` : `${orientationWord(width, height)} ${formatName(info)}`;
  return `${articleCap(size)} ${size} ${kind}, ${fmtMegapixels(mp)} megapixels${cameraText(ctx.exif)}`;
}

function headlineFor(ctx) {
  const { stats, swatches, meta } = ctx;
  const lead = leadSentence(ctx);
  if (!stats || !stats.opaque) return `${lead}. No visible pixels to analyse.`;
  const first = swatches[0];
  const top = first && first.share >= DOMINANT_SHARE ? `, dominated by ${first.name.replace(/^vivid /, "")}` : ", with no single dominant colour";
  const scope = meta && meta.animated ? " (first frame)" : "";
  const damage = ctx.damage ? ", from the part of the file that could be decoded" : "";
  return `${lead}${damage}${scope}: ${toneWords(stats)}${top}.`;
}

/** Headline when no pixel was decoded: the format, the size and the honest reason. */
function undecodedHeadline(ctx) {
  const { info, file } = ctx;
  const cant = ctx.canvasSeen ? `This browser cannot decode ${info.label.replace(/ image$/i, "")}` : "No image decoder is available here";
  return `${leadSentence(ctx)} (${humanBytes(file.size)}). ${cant}, so colours and detail were not measured.`;
}

function dimensionKpis(ctx) {
  const { width, height, mp, file, meta } = ctx;
  const bpp = width * height ? (file.size * 8) / (width * height) : 0;
  const out = [
    { label: "Dimensions", value: `${fmtInt(width)} × ${fmtInt(height)}`, hint: `${orientationWord(width, height)}, ${aspectLabel(width, height)}` },
    { label: "Megapixels", value: fmtMegapixels(mp), unit: "MP" },
    { label: "File size", value: humanBytes(file.size), hint: width * height >= 10000 ? `${round(bpp, 2)} bits per pixel` : undefined },
  ];
  if (meta && meta.frames > 1) out.push({ label: "Frames", value: meta.frames, hint: meta.durationMs ? `${fmtSeconds(meta.durationMs / 1000)} long` : "animated" });
  return out;
}

function damageKpi(damage) {
  const share = damage.lostShare;
  return { label: "Decoded", value: share ? round((1 - share) * 100, 1) : "partly", unit: share ? "%" : undefined, hint: "of the picture area", status: "warning" };
}

function transparencyKpi(stats, meta, damage) {
  const canBeClear = !meta || meta.hasAlpha !== false;
  if (!(stats.transparentShare > 0) || !canBeClear || damage) return [];
  return [{ label: "Transparency", value: round(stats.transparentShare * 100, 1), unit: "%", hint: "pixels not fully opaque" }];
}

function toneKpis(stats, meta, damage) {
  if (!stats || !stats.opaque) return [];
  return [
    { label: "Brightness", value: round(stats.brightness * 100, 1), unit: "%", hint: damage ? "mean luma of the decoded part" : "mean luma" },
    { label: "Contrast", value: round(stats.contrast * 100, 1), unit: "%", hint: "spread of luma" },
    { label: "Saturation", value: round(stats.saturation * 100, 1), unit: "%" },
    { label: "Distinct colours", value: stats.distinctColors >= 70000 ? "70,000+" : fmtInt(stats.distinctColors), hint: "at 12-bit precision" },
    ...transparencyKpi(stats, meta, damage),
    ...(damage ? [damageKpi(damage)] : []),
  ];
}

/** Contract addition: the picture's dominant colours as a strip under the thumbnail, [{hex, share}] largest first. */
function paletteOf(swatches) {
  return (swatches || []).map((c) => ({ hex: c.hex, share: c.share }));
}

function thumbnailSection(px, ctx) {
  if (!px || !px.thumb) return null;
  return section("image", "img-thumb", "The image", {
    span: 6, dataUrl: px.thumb, alt: `Thumbnail of ${ctx.file.name}`,
    caption: `${fmtInt(ctx.width)} × ${fmtInt(ctx.height)} pixels, shown as a thumbnail`, palette: paletteOf(ctx.swatches),
  });
}

function histogramSectionFor(rgba) {
  const h = channelHistograms(rgba);
  const mk = (name, hist) => ({ name, points: histogramPoints(hist, h.count, 64) });
  return section("line", "img-histogram", "Colour histogram", {
    subtitle: "Share of pixels at each level, 64 bins", span: 8, xType: "linear", xLabel: "Level (0 dark, 255 bright)", yLabel: "% of pixels",
    series: [mk("Luma", h.l), mk("Red", h.r), mk("Green", h.g), mk("Blue", h.b)],
  });
}

function heatSection(id, title, grid, rows, cols, valueLabel, insight) {
  return section("heatmap", id, title, {
    subtitle: "Rows run top to bottom, columns left to right", span: 6, scale: "sequential", valueLabel, insight,
    rows: Array.from({ length: rows }, (_, i) => String(i + 1)), cols: Array.from({ length: cols }, (_, i) => String(i + 1)), values: grid,
  });
}

function tonalSection(stats) {
  const t = stats.tonal;
  const [shadows, midtones, highlights] = percentSplit1([t.shadows, t.midtones, t.highlights]);
  const data = [{ label: "Shadows", value: shadows }, { label: "Midtones", value: midtones }, { label: "Highlights", value: highlights }];
  return section("donut", "img-tonal", "Tonal range", {
    span: 4, data, subtitle: "Share of pixels by brightness", ...donutCentre(data, "of pixels"),
  });
}

function pixelSections(px, ctx) {
  if (!px || !ctx.stats || !ctx.stats.opaque) return [];
  const tiles = ctx.tiles;
  const brightest = [].concat(...tiles.brightness).reduce((a, b) => Math.max(a, b === null ? 0 : b), 0);
  return [
    section("swatches", "img-swatches", "Dominant colours", { span: 6, colors: ctx.swatches, subtitle: "k-means clusters of the image's pixels" }),
    tonalSection(ctx.stats),
    histogramSectionFor(px.rgba),
    heatSection("img-brightness", "Brightness map", tiles.brightness, tiles.rows, tiles.cols, "% brightness", `Brightest tile reaches ${round(brightest, 0)}% luma.`),
    heatSection("img-edges", "Detail map", tiles.edges, tiles.rows, tiles.cols, "% edge pixels", `${round(tiles.edgeDensity * 100, 1)}% of all pixels sit on a strong edge: ${tiles.edgeDensity > 0.12 ? "a busy, detailed picture" : tiles.edgeDensity < 0.03 ? "smooth gradients and flat areas" : "a moderate amount of detail"}.`),
  ];
}

function frameInsight(width, height, mp, meta) {
  const mode = meta && meta.colorMode ? `, ${meta.colorMode}${meta.bitDepth ? ` at ${meta.bitDepth} bits per ${meta.depthUnit || "channel"}` : ""}` : "";
  return { text: `${aspectLabel(width, height)} ${orientationWord(width, height)} frame, ${fmtMegapixels(mp)} megapixels${mode}.`, tone: "info" };
}

/** Colour names with the shares of their clusters added up, largest first, without the specks under 1%. */
export function topColours(swatches) {
  const shares = new Map();
  for (const s of swatches) shares.set(s.name, (shares.get(s.name) || 0) + s.share);
  const ranked = [...shares].filter(([, share]) => share >= 0.01).sort((a, b) => b[1] - a[1]).slice(0, 3);
  return ranked.map(([name, share]) => `${name} (${Math.round(share * 100)}%)`).join(", ");
}

function statInsights(stats, damage) {
  if (!stats || !stats.opaque) return [];
  const out = [];
  if (stats.clippedHighlights > 0.05) out.push({ text: `${round(stats.clippedHighlights * 100, 1)}% of the pixels are blown out to pure white.`, tone: "warning" });
  if (stats.clippedShadows > 0.05) out.push({ text: `${round(stats.clippedShadows * 100, 1)}% of the pixels are crushed to pure black.`, tone: "warning" });
  if (stats.transparentShare > 0.01 && !damage) out.push({ text: `${round(stats.transparentShare * 100, 1)}% of the pixels are transparent.`, tone: "info" });
  return out;
}

function cameraInsights(exif) {
  const out = [];
  if (!exif.make && !exif.model && !exif.gps) out.push({ text: `${exif.count} metadata tags found, but no camera information.`, tone: "info" });
  if (exif.make || exif.model) out.push({ text: `Camera: ${[exif.make, exif.model].filter(Boolean).join(" ")}${exif.takenAt ? `, taken ${exif.takenAt}` : ""}.`, tone: "good" });
  if (exif.gps) out.push({ text: `GPS location is embedded (${exif.gps.text}, rounded to about 1 km in this report).`, tone: "warning" });
  return out;
}

function exifInsights(ctx) {
  const { exif, exifState } = ctx;
  if (!exifState || exifState.status === "skipped") return [];
  if (exifState.status === "unreadable") return [{ text: "An EXIF block is present but could not be read.", tone: "warning" }];
  return exif ? cameraInsights(exif) : [{ text: "No EXIF metadata: it was stripped, or never there.", tone: "info" }];
}

function damageInsight(damage) {
  if (!damage) return [];
  const where = damage.lostShare ? `about ${round(damage.lostShare * 100, 1)}% of the picture area could not be decoded` : "pixels after the cut are missing";
  return [{ text: `The file is cut off or damaged: ${where}. The colour figures below describe the decoded part only${damage.lostShare ? "" : " and transparency is not reported"}.`, tone: "warning" }];
}

function formatInsights(meta) {
  const out = [];
  if (meta && meta.quality) out.push({ text: `Estimated JPEG quality ${meta.quality.quality}${meta.quality.exact ? " (matches the standard quantisation tables)" : " (non-standard tables: the encoder used its own settings)"}${meta.subsampling ? `, ${meta.subsampling} chroma subsampling` : ""}.`, tone: "info" });
  if (meta && meta.segments && meta.segments.length) out.push({ text: `Embedded metadata: ${meta.segments.join(", ")}.`, tone: "info" });
  return out;
}

function sizeInsights(ctx) {
  const { width, height, mp, file, meta } = ctx;
  const out = [];
  if (meta && meta.animated) out.push({ text: `Animated: ${meta.frames} frames${meta.durationMs ? ` over ${fmtSeconds(meta.durationMs / 1000)}` : ""}${meta.loops === 0 ? ", loops forever" : ""}. Colour statistics use the first frame only.`, tone: "info" });
  const bpp = (file.size * 8) / Math.max(1, width * height);
  if (width * height >= 10000 && ctx.stats) out.push({ text: `${round(bpp, 2)} bits per pixel: ${bpp < 1.5 ? "heavily compressed" : bpp < 6 ? "typical lossy compression" : "light or lossless compression"}.`, tone: "info" });
  if (mp >= 0.3) out.push({ text: `At 300 dpi this prints ${round(width / 300, 1)} × ${round(height / 300, 1)} inches (${round((width / 300) * 2.54, 1)} × ${round((height / 300) * 2.54, 1)} cm).`, tone: "info" });
  return out;
}

function insightsFor(ctx) {
  const { width, height, mp, stats, swatches, meta, damage } = ctx;
  const colours = swatches.length ? [{ text: `Top colours: ${topColours(swatches)}.`, tone: "info" }] : [];
  const out = [...damageInsight(damage), frameInsight(width, height, mp, meta), ...exifInsights(ctx), ...colours, ...statInsights(stats, damage), ...formatInsights(meta), ...sizeInsights(ctx)];
  return out.slice(0, 8);
}

const BIT_DEPTH_UNITS = { pixel: "bits per pixel" };

const META_ROWS = [
  ["colorMode", "Colour mode", (v) => v],
  ["bitDepth", "Bit depth", (v, m) => `${v} ${BIT_DEPTH_UNITS[m.depthUnit] || "bits per channel"}`],
  ["compression", "Compression", (v) => v],
  ["progressive", "Progressive", (v) => (v ? "yes" : "no")],
  ["subsampling", "Chroma subsampling", (v) => v],
  ["quality", "Estimated quality", (v) => `${v.quality} of 100${v.exact ? " (standard tables)" : ", non-standard tables"}`],
  ["interlaced", "Interlaced", (v) => (v ? "yes (Adam7)" : "no")],
  ["dpi", "Declared resolution", (v) => (v > 0 ? `${fmtInt(v)} dpi` : null)],
  ["frames", "Frames", (v) => (v > 1 ? String(v) : null)],
  ["loops", "Loop count", (v) => (v === 0 ? "forever" : v === null ? null : String(v))],
  ["brand", "File brand", (v) => v || null],
  ["segments", "Embedded metadata", (v) => (v.length ? v.join(", ") : "none")],
  ["truncated", "Completeness", (v) => (v ? "ends early or damaged" : "complete")],
];

function containerPairs(ctx, meta) {
  const pairs = [{ k: "Format", v: ctx.info.label }, { k: "Dimensions", v: `${fmtInt(ctx.width)} × ${fmtInt(ctx.height)} px` }];
  for (const [key, label, fmt] of META_ROWS) {
    const v = meta && meta[key] !== undefined && meta[key] !== null ? fmt(meta[key], meta) : null;
    if (v) pairs.push({ k: label, v });
  }
  return pairs;
}

function exifSections(exif) {
  if (!exif) return [];
  const out = [];
  if (exif.camera.length) out.push(section("keyvalue", "img-camera", "Camera", { span: 6, pairs: exif.camera }));
  if (exif.shot.length) out.push(section("keyvalue", "img-shot", "Exposure and time", { span: 6, subtitle: "Times are shown as written in the file (local time of the camera, no time zone)", pairs: exif.shot }));
  if (exif.gps) out.push(section("keyvalue", "img-gps", "Location", { span: 6, subtitle: "Rounded to two decimals (about 1 km) because reports get shared", pairs: [{ k: "Coordinates", v: exif.gps.text }] }));
  if (exif.rows.length) {
    out.push(section("table", "img-exif", "All EXIF tags", {
      span: 12, rows: exif.rows, totalRows: exif.count,
      columns: [{ key: "tag", label: "Tag", type: "string" }, { key: "value", label: "Value", type: "string" }],
      note: "GPS tags are left out here; see the rounded location above.",
    }));
  }
  return out;
}

function metadataTab(ctx, meta, exif) {
  const sections = [section("keyvalue", "img-container", "Image container", { span: 6, pairs: containerPairs(ctx, meta) }), ...exifSections(exif)];
  return { id: "metadata", title: "Metadata", sections };
}

function buildNotes(ctx, px) {
  const { file, width, height, meta, damage } = ctx;
  const notes = [];
  if (!px) notes.push("Pixel statistics (colours, histograms, maps) need an image decoder; this browser cannot read this format, so those parts are left out instead of guessed. Everything shown comes from the file's headers and bytes.");
  if (px && Math.max(px.fullWidth, px.fullHeight) > ANALYSIS_SIDE) notes.push(`Colour statistics are computed on a ${px.width} × ${px.height} downscaled copy of the ${fmtInt(width)} × ${fmtInt(height)} image.`);
  if (file.size > READ_LIMIT) notes.push("The file is over 64 MB: only its first 64 MB were read for header facts.");
  if (meta && meta.animated) notes.push("This is an animated image: colours, brightness and detail describe the first frame only.");
  if (damage) notes.push("The file ends early or could not be decoded in full. Statistics cover the decoded part; the undecoded area is not counted as transparent or black.");
  return notes;
}

function measurePixels(px) {
  const stats = px ? pixelStats(px.rgba) : null;
  const ok = Boolean(px && stats && stats.opaque);
  return { stats, swatches: ok ? dominantColors(px.rgba) : [], tiles: ok ? tileMaps(px.rgba, px.width, px.height) : null };
}

function pickSize(px, meta) {
  if (meta && meta.vector && meta.width && meta.height) return [meta.width, meta.height];
  if (px) return [px.fullWidth, px.fullHeight];
  return meta ? [meta.width, meta.height] : [0, 0];
}

async function decodeStage(file, info, onProgress) {
  if (onProgress) onProgress(0.1, "Reading image", { bytes: file.size });
  const bytes = await loadBytes(file);
  const meta = imageMeta(info.family, bytes, info.family === "svg" ? decodeHeadText(bytes) : "", bytes.length >= file.size);
  if (onProgress) onProgress(0.3, "Decoding pixels");
  const px = await loadPixels(file, bytes, info, meta);
  const size = pickSize(px, meta);
  return { meta, px, bytes, width: size[0] || 0, height: size[1] || 0 };
}

async function undecodedStory(file, info, ctx, kpis, exif) {
  const f = await computeDna(file, fileInfoOf(file), { detected: info, onProgress: ctx.onProgress, signal: ctx.signal });
  return [
    section("callout", "img-callout", "Pixels not decoded", {
      span: 12, tone: "warning", headline: `${info.label}: not decoded here`,
      body: "Colours, histograms and detail maps need decoded pixels. The dimensions, format facts and metadata below were read from the file itself, and the entropy chart measures its bytes.",
    }),
    kpis,
    ...exifSections(exif).filter((s) => s.id !== "img-exif"),
    { ...dnaParts.entropyLineSection(f), id: "img-entropy", span: 12 },
  ];
}

function profileHead(named, info, width, height, file) {
  return { kind: "image", title: named.name, subtitle: `${info.label} · ${fmtInt(width)} × ${fmtInt(height)} · ${humanBytes(file.size)}` };
}

/** @returns {Promise<object>} PartialProfile for an image file */
export async function analyzeImage(file, ctx = {}, info = {}) {
  const named = fileInfoOf(file);
  const { meta, px, bytes, width, height } = await decodeStage(file, info, ctx.onProgress);
  if (!width || !height) {
    return analyzeBinary(file, ctx, info, { kind: "image", notes: [`This browser could not decode ${info.label}, so there are no pixels to analyse. The byte-level view below is still real.`] });
  }
  if (ctx.onProgress) ctx.onProgress(0.6, "Measuring colours");
  const exifState = EXIF_FAMILIES.has(info.family) ? await readExifState(file, info.family, bytes) : { status: "skipped" };
  const exif = exifState.status === "found" ? exifState.exif : null;
  const measured = measurePixels(px);
  const damage = damageOf(meta, measured.stats);
  const c = { file: { name: named.name, size: file.size }, info, meta, exif, exifState, ...measured, damage, width, height, mp: (width * height) / 1e6, canvasSeen: typeof createImageBitmap === "function" };
  const kpis = section("kpis", "img-kpis", "At a glance", { span: 12, items: [...dimensionKpis(c), ...toneKpis(c.stats, meta, damage)] });
  const story = px ? [thumbnailSection(px, c), kpis, ...pixelSections(px, c)] : await undecodedStory(file, info, ctx, kpis, exif);
  const sections = story.filter(Boolean);
  return {
    ...profileHead(named, info, width, height, file), heroSection: heroId(sections, ["img-thumb", "img-swatches", "img-entropy"]),
    headline: px ? headlineFor(c) : undecodedHeadline(c), insights: insightsFor(c),
    tabs: [{ id: "story", title: "Overview", sections }, metadataTab(c, meta, exif)],
    notes: buildNotes(c, px),
  };
}
