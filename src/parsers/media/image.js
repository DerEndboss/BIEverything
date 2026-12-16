// Image story: thumbnail, dimensions, EXIF, dominant colours, RGB/luma histograms, tiled brightness and edge maps.
// When the browser cannot decode the format (HEIC, TIFF, ...) the story stays with what the file's own headers say.
import { section } from "../../core/profile.js";
import { decodeDrawable, readPixels, boundedDataUrl } from "./canvas.js";
import { colorName, dominantColors, channelHistograms, histogramPoints, pixelStats, tileMaps, downscaleRgba, aspectLabel } from "./color.js";
import { imageMeta } from "./imagemeta.js";
import { readExifState, EXIF_FAMILIES } from "./exif.js";
import { decodePng, encodeRgbaPng } from "./png.js";
import { analyzeBinary } from "./binary.js";
import { computeDna, dnaParts } from "../dna.js";
import { tr, msg, num } from "../../i18n/core.js";
import { humanBytes, fmtInt, round, dec, listJoin, withArticle, readSlice, dataUrlFromBytes, fileInfoOf, fmtSeconds, fmtMegapixels, percentSplit1, donutCentre, heroId } from "./util.js";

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

const ORIENTATIONS = {
  square: { word: msg("square"), lead: msg("{size} square {format}, {mp} megapixels"), frame: msg("{ratio} square frame, {mp} megapixels") },
  landscape: { word: msg("landscape"), lead: msg("{size} landscape {format}, {mp} megapixels"), frame: msg("{ratio} landscape frame, {mp} megapixels") },
  portrait: { word: msg("portrait"), lead: msg("{size} portrait {format}, {mp} megapixels"), frame: msg("{ratio} portrait frame, {mp} megapixels") },
};

const orientationOf = (w, h) => ORIENTATIONS[w === h ? "square" : w > h ? "landscape" : "portrait"];

function toneWords(stats) {
  const words = [];
  if (stats.brightness < 0.28) words.push(tr("dark"));
  else if (stats.brightness > 0.68) words.push(tr("bright"));
  if (stats.contrast < 0.12) words.push(tr("low-contrast"));
  else if (stats.contrast > 0.28) words.push(tr("high-contrast"));
  if (stats.saturation < 0.1) words.push(tr("almost monochrome"));
  else if (stats.saturation > 0.5) words.push(tr("vivid"));
  return words.length ? listJoin(words) : tr("balanced");
}

function formatName(info) {
  return tr((info.labelEn || info.label).replace(/ (image|document|vector image)$/i, ""));
}

/** How much of the file could be decoded: null for a healthy file, otherwise what is known about the damage. */
export function damageOf(meta, stats) {
  const truncated = Boolean(meta && meta.truncated);
  const cannotBeSeeThrough = Boolean(meta) && meta.hasAlpha === false;
  const lost = cannotBeSeeThrough && stats && stats.transparentShare > PARTIAL_SHARE ? stats.transparentShare : 0;
  if (!truncated && !lost) return null;
  return { truncated, lostShare: lost || null };
}

function withCamera(lead, exif) {
  if (!exif || !exif.make) return lead;
  return tr("{lead}, shot on {camera}", { lead, camera: [exif.make, exif.model].filter(Boolean).join(" ").slice(0, 48) });
}

const megapixelText = (mp) => {
  const v = fmtMegapixels(mp);
  return typeof v === "number" ? dec(v, 3) : v;
};

function leadSentence(ctx) {
  const { width, height, mp, info, meta } = ctx;
  const vars = { size: withArticle(`${fmtInt(width)} × ${fmtInt(height)}`), format: formatName(info), mp: megapixelText(mp) };
  const lead = meta && meta.animated ? tr("{size} animated {format} ({frames} frames), {mp} megapixels", { ...vars, frames: meta.frames }) : tr(orientationOf(width, height).lead, vars);
  return withCamera(lead, ctx.exif);
}

/** The lead of a headline, with what the measurements are limited to (decoded part, first frame). */
function scopedLead(ctx) {
  let lead = leadSentence(ctx);
  if (ctx.damage) lead = tr("{lead}, from the part of the file that could be decoded", { lead });
  if (ctx.meta && ctx.meta.animated) lead = tr("{lead} (first frame)", { lead });
  return lead;
}

/** Name of a swatch without the "vivid", for the headline. */
function plainName(swatch) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(swatch.hex.slice(i, i + 2), 16));
  return colorName(r, g, b, { vivid: false });
}

function headlineFor(ctx) {
  const { stats, swatches } = ctx;
  if (!stats || !stats.opaque) return tr("{lead}. No visible pixels to analyse.", { lead: leadSentence(ctx) });
  const vars = { lead: scopedLead(ctx), tone: toneWords(stats) };
  const first = swatches[0];
  return first && first.share >= DOMINANT_SHARE ? tr("{lead}: {tone}, dominated by {colour}.", { ...vars, colour: plainName(first) }) : tr("{lead}: {tone}, with no single dominant colour.", vars);
}

/** Headline when no pixel was decoded: the format, the size and the honest reason. */
function undecodedHeadline(ctx) {
  const { info, file } = ctx;
  const vars = { lead: leadSentence(ctx), size: humanBytes(file.size), format: tr((info.labelEn || info.label).replace(/ image$/i, "")) };
  return ctx.canvasSeen ? tr("{lead} ({size}). This browser cannot decode {format}, so colours and detail were not measured.", vars) : tr("{lead} ({size}). No image decoder is available here, so colours and detail were not measured.", vars);
}

function dimensionKpis(ctx) {
  const { width, height, mp, file, meta } = ctx;
  const bpp = width * height ? (file.size * 8) / (width * height) : 0;
  const out = [
    { label: tr("Dimensions"), value: `${fmtInt(width)} × ${fmtInt(height)}`, hint: tr("{orientation}, {ratio}", { orientation: tr(orientationOf(width, height).word), ratio: aspectLabel(width, height) }) },
    { label: tr("Megapixels"), value: fmtMegapixels(mp), unit: "MP" },
    { label: tr("File size"), value: humanBytes(file.size), hint: width * height >= 10000 ? tr("{bpp} bits per pixel", { bpp: dec(bpp, 2) }) : undefined },
  ];
  if (meta && meta.frames > 1) out.push({ label: tr("Frames"), value: meta.frames, hint: meta.durationMs ? tr("{duration} long", { duration: fmtSeconds(meta.durationMs / 1000) }) : tr("animated") });
  return out;
}

function damageKpi(damage) {
  const share = damage.lostShare;
  return { label: tr("Decoded"), value: share ? round((1 - share) * 100, 1) : tr("partly"), unit: share ? "%" : undefined, hint: tr("of the picture area"), status: "warning" };
}

function transparencyKpi(stats, meta, damage) {
  const canBeClear = !meta || meta.hasAlpha !== false;
  if (!(stats.transparentShare > 0) || !canBeClear || damage) return [];
  return [{ label: tr("Transparency"), value: round(stats.transparentShare * 100, 1), unit: "%", hint: tr("pixels not fully opaque") }];
}

function toneKpis(stats, meta, damage) {
  if (!stats || !stats.opaque) return [];
  return [
    { label: tr("Brightness"), value: round(stats.brightness * 100, 1), unit: "%", hint: damage ? tr("mean luma of the decoded part") : tr("mean luma") },
    { label: tr("Contrast"), value: round(stats.contrast * 100, 1), unit: "%", hint: tr("spread of luma") },
    { label: tr("Saturation"), value: round(stats.saturation * 100, 1), unit: "%" },
    { label: tr("Distinct colours"), value: stats.distinctColors >= 70000 ? `${num(70000)}+` : fmtInt(stats.distinctColors), hint: tr("at 12-bit precision") },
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
  return section("image", "img-thumb", tr("The image"), {
    span: 6, dataUrl: px.thumb, alt: tr("Thumbnail of {name}", { name: ctx.file.name }),
    caption: tr("{width} × {height} pixels, shown as a thumbnail", { width: fmtInt(ctx.width), height: fmtInt(ctx.height) }), palette: paletteOf(ctx.swatches),
  });
}

function histogramSectionFor(rgba) {
  const h = channelHistograms(rgba);
  const mk = (name, hist) => ({ name, points: histogramPoints(hist, h.count, 64) });
  return section("line", "img-histogram", tr("Colour histogram"), {
    subtitle: tr("Share of pixels at each level, 64 bins"), span: 8, xType: "linear", xLabel: tr("Level (0 dark, 255 bright)"), yLabel: tr("% of pixels"),
    series: [mk(tr("Luma"), h.l), mk(tr("Red"), h.r), mk(tr("Green"), h.g), mk(tr("Blue"), h.b)],
  });
}

function heatSection(id, title, grid, rows, cols, valueLabel, insight) {
  return section("heatmap", id, title, {
    subtitle: tr("Rows run top to bottom, columns left to right"), span: 6, scale: "sequential", valueLabel, insight,
    rows: Array.from({ length: rows }, (_, i) => String(i + 1)), cols: Array.from({ length: cols }, (_, i) => String(i + 1)), values: grid,
  });
}

function tonalSection(stats) {
  const t = stats.tonal;
  const [shadows, midtones, highlights] = percentSplit1([t.shadows, t.midtones, t.highlights]);
  // The empty placeholder keeps this key apart from "Highlights" in the sense of key findings, which another area owns.
  const highlightsLabel = tr("Highlights{tonal}", { tonal: "" });
  const captions = new Map([[tr("Shadows"), tr("shadows")], [tr("Midtones"), tr("midtones")], [highlightsLabel, tr("highlights")]]);
  const data = [{ label: tr("Shadows"), value: shadows }, { label: tr("Midtones"), value: midtones }, { label: highlightsLabel, value: highlights }];
  return section("donut", "img-tonal", tr("Tonal range"), {
    span: 4, data, subtitle: tr("Share of pixels by brightness"), ...donutCentre(data, tr("of pixels"), (d) => captions.get(d.label)),
  });
}

function edgeText(density) {
  const vars = { share: dec(density * 100, 1) };
  if (density > 0.12) return tr("{share}% of all pixels sit on a strong edge: a busy, detailed picture.", vars);
  return density < 0.03 ? tr("{share}% of all pixels sit on a strong edge: smooth gradients and flat areas.", vars) : tr("{share}% of all pixels sit on a strong edge: a moderate amount of detail.", vars);
}

function pixelSections(px, ctx) {
  if (!px || !ctx.stats || !ctx.stats.opaque) return [];
  const tiles = ctx.tiles;
  const brightest = [].concat(...tiles.brightness).reduce((a, b) => Math.max(a, b === null ? 0 : b), 0);
  return [
    section("swatches", "img-swatches", tr("Dominant colours"), { span: 6, colors: ctx.swatches, subtitle: tr("k-means clusters of the image's pixels") }),
    tonalSection(ctx.stats),
    histogramSectionFor(px.rgba),
    heatSection("img-brightness", tr("Brightness map"), tiles.brightness, tiles.rows, tiles.cols, tr("% brightness"), tr("Brightest tile reaches {share}% luma.", { share: dec(brightest, 0) })),
    heatSection("img-edges", tr("Detail map"), tiles.edges, tiles.rows, tiles.cols, tr("% edge pixels"), edgeText(tiles.edgeDensity)),
  ];
}

function frameText(frame, meta) {
  if (!meta || !meta.colorMode) return tr("{frame}.", { frame });
  const vars = { frame, mode: meta.colorMode, bits: meta.bitDepth };
  if (!meta.bitDepth) return tr("{frame}, {mode}.", vars);
  return meta.depthUnit === "pixel" ? tr("{frame}, {mode} at {bits} bits per pixel.", vars) : tr("{frame}, {mode} at {bits} bits per channel.", vars);
}

function frameInsight(width, height, mp, meta) {
  const frame = tr(orientationOf(width, height).frame, { ratio: aspectLabel(width, height), mp: megapixelText(mp) });
  return { text: frameText(frame, meta), tone: "info" };
}

/** Colour names with the shares of their clusters added up, largest first, without the specks under 1%. */
export function topColours(swatches) {
  const shares = new Map();
  for (const s of swatches) shares.set(s.name, (shares.get(s.name) || 0) + s.share);
  const ranked = [...shares].filter(([, share]) => share >= 0.01).sort((a, b) => b[1] - a[1]).slice(0, 3);
  return listJoin(ranked.map(([name, share]) => `${name} (${Math.round(share * 100)}%)`));
}

function statInsights(stats, damage) {
  if (!stats || !stats.opaque) return [];
  const out = [];
  if (stats.clippedHighlights > 0.05) out.push({ text: tr("{share}% of the pixels are blown out to pure white.", { share: dec(stats.clippedHighlights * 100, 1) }), tone: "warning" });
  if (stats.clippedShadows > 0.05) out.push({ text: tr("{share}% of the pixels are crushed to pure black.", { share: dec(stats.clippedShadows * 100, 1) }), tone: "warning" });
  if (stats.transparentShare > 0.01 && !damage) out.push({ text: tr("{share}% of the pixels are transparent.", { share: dec(stats.transparentShare * 100, 1) }), tone: "info" });
  return out;
}

function cameraText(exif) {
  const vars = { camera: [exif.make, exif.model].filter(Boolean).join(" "), date: exif.takenAt };
  return exif.takenAt ? tr("Camera: {camera}, taken {date}.", vars) : tr("Camera: {camera}.", vars);
}

function cameraInsights(exif) {
  const out = [];
  if (!exif.make && !exif.model && !exif.gps) out.push({ text: tr("{n} metadata tags found, but no camera information.", { n: exif.count }), tone: "info" });
  if (exif.make || exif.model) out.push({ text: cameraText(exif), tone: "good" });
  if (exif.gps) out.push({ text: tr("GPS location is embedded ({coords}, rounded to about 1 km in this report).", { coords: exif.gps.text }), tone: "warning" });
  return out;
}

function exifInsights(ctx) {
  const { exif, exifState } = ctx;
  if (!exifState || exifState.status === "skipped") return [];
  if (exifState.status === "unreadable") return [{ text: tr("An EXIF block is present but could not be read."), tone: "warning" }];
  return exif ? cameraInsights(exif) : [{ text: tr("No EXIF metadata: it was stripped, or never there."), tone: "info" }];
}

function damageInsight(damage) {
  if (!damage) return [];
  const text = damage.lostShare
    ? tr("The file is cut off or damaged: about {share}% of the picture area could not be decoded. The colour figures below describe the decoded part only.", { share: dec(damage.lostShare * 100, 1) })
    : tr("The file is cut off or damaged: pixels after the cut are missing. The colour figures below describe the decoded part only and transparency is not reported.");
  return [{ text, tone: "warning" }];
}

function qualityText(quality, subsampling) {
  const vars = { quality: quality.quality, subsampling };
  if (quality.exact) return subsampling ? tr("Estimated JPEG quality {quality} (matches the standard quantisation tables), {subsampling} chroma subsampling.", vars) : tr("Estimated JPEG quality {quality} (matches the standard quantisation tables).", vars);
  return subsampling ? tr("Estimated JPEG quality {quality} (non-standard tables: the encoder used its own settings), {subsampling} chroma subsampling.", vars) : tr("Estimated JPEG quality {quality} (non-standard tables: the encoder used its own settings).", vars);
}

function formatInsights(meta) {
  const out = [];
  if (meta && meta.quality) out.push({ text: qualityText(meta.quality, meta.subsampling), tone: "info" });
  if (meta && meta.segments && meta.segments.length) out.push({ text: tr("Embedded metadata: {items}.", { items: listJoin(meta.segments) }), tone: "info" });
  return out;
}

function animationText(meta) {
  const forever = meta.loops === 0;
  const vars = { frames: meta.frames };
  if (!meta.durationMs) return forever ? tr("Animated: {frames} frames, loops forever. Colour statistics use the first frame only.", vars) : tr("Animated: {frames} frames. Colour statistics use the first frame only.", vars);
  vars.duration = fmtSeconds(meta.durationMs / 1000);
  return forever ? tr("Animated: {frames} frames over {duration}, loops forever. Colour statistics use the first frame only.", vars) : tr("Animated: {frames} frames over {duration}. Colour statistics use the first frame only.", vars);
}

function bppText(bpp) {
  const vars = { bpp: dec(bpp, 2) };
  if (bpp < 1.5) return tr("{bpp} bits per pixel: heavily compressed.", vars);
  return bpp < 6 ? tr("{bpp} bits per pixel: typical lossy compression.", vars) : tr("{bpp} bits per pixel: light or lossless compression.", vars);
}

function printText(width, height) {
  const inch = (px) => dec(px / 300, 1);
  const cm = (px) => dec((px / 300) * 2.54, 1);
  return tr("At 300 dpi this prints {wIn} × {hIn} inches ({wCm} × {hCm} cm).", { wIn: inch(width), hIn: inch(height), wCm: cm(width), hCm: cm(height) });
}

function sizeInsights(ctx) {
  const { width, height, mp, file, meta } = ctx;
  const out = [];
  if (meta && meta.animated) out.push({ text: animationText(meta), tone: "info" });
  const bpp = (file.size * 8) / Math.max(1, width * height);
  if (width * height >= 10000 && ctx.stats) out.push({ text: bppText(bpp), tone: "info" });
  if (mp >= 0.3) out.push({ text: printText(width, height), tone: "info" });
  return out;
}

function insightsFor(ctx) {
  const { width, height, mp, stats, swatches, meta, damage } = ctx;
  const colours = swatches.length ? [{ text: tr("Top colours: {colours}.", { colours: topColours(swatches) }), tone: "info" }] : [];
  const out = [...damageInsight(damage), frameInsight(width, height, mp, meta), ...exifInsights(ctx), ...colours, ...statInsights(stats, damage), ...formatInsights(meta), ...sizeInsights(ctx)];
  return out.slice(0, 8);
}

function loopText(v) {
  if (v === 0) return tr("forever");
  return v === null ? null : String(v);
}

const META_ROWS = [
  ["colorMode", msg("Colour mode"), (v) => v],
  ["bitDepth", msg("Bit depth"), (v, m) => (m.depthUnit === "pixel" ? tr("{n} bits per pixel", { n: v }) : tr("{n} bits per channel", { n: v }))],
  ["compression", msg("Compression"), (v) => v],
  ["progressive", msg("Progressive"), (v) => (v ? tr("yes") : tr("no"))],
  ["subsampling", msg("Chroma subsampling"), (v) => v],
  ["quality", msg("Estimated quality"), (v) => (v.exact ? tr("{quality} of 100 (standard tables)", v) : tr("{quality} of 100, non-standard tables", v))],
  ["interlaced", msg("Interlaced"), (v) => (v ? tr("yes (Adam7)") : tr("no"))],
  ["dpi", msg("Declared resolution"), (v) => (v > 0 ? `${fmtInt(v)} dpi` : null)],
  ["frames", msg("Frames"), (v) => (v > 1 ? String(v) : null)],
  ["loops", msg("Loop count"), loopText],
  ["brand", msg("File brand"), (v) => v || null],
  ["segments", msg("Embedded metadata"), (v) => (v.length ? listJoin(v) : tr("none"))],
  ["truncated", msg("Completeness"), (v) => (v ? tr("ends early or damaged") : tr("complete"))],
];

function containerPairs(ctx, meta) {
  const pairs = [{ k: tr("Format"), v: tr(ctx.info.label) }, { k: tr("Dimensions"), v: `${fmtInt(ctx.width)} × ${fmtInt(ctx.height)} px` }];
  for (const [key, label, fmt] of META_ROWS) {
    const v = meta && meta[key] !== undefined && meta[key] !== null ? fmt(meta[key], meta) : null;
    if (v) pairs.push({ k: tr(label), v });
  }
  return pairs;
}

function exifSections(exif) {
  if (!exif) return [];
  const out = [];
  if (exif.camera.length) out.push(section("keyvalue", "img-camera", tr("Camera"), { span: 6, pairs: exif.camera }));
  if (exif.shot.length) out.push(section("keyvalue", "img-shot", tr("Exposure and time"), { span: 6, subtitle: tr("Times are shown as written in the file (local time of the camera, no time zone)"), pairs: exif.shot }));
  if (exif.gps) out.push(section("keyvalue", "img-gps", tr("Location"), { span: 6, subtitle: tr("Rounded to two decimals (about 1 km) because reports get shared"), pairs: [{ k: tr("Coordinates"), v: exif.gps.text }] }));
  if (exif.rows.length) {
    out.push(section("table", "img-exif", tr("All EXIF tags"), {
      span: 12, rows: exif.rows, totalRows: exif.count,
      columns: [{ key: "tag", label: tr("Tag"), type: "string" }, { key: "value", label: tr("Value"), type: "string" }],
      note: tr("GPS tags are left out here; see the rounded location above."),
    }));
  }
  return out;
}

function metadataTab(ctx, meta, exif) {
  const sections = [section("keyvalue", "img-container", tr("Image container"), { span: 6, pairs: containerPairs(ctx, meta) }), ...exifSections(exif)];
  return { id: "metadata", title: tr("Metadata"), sections };
}

function buildNotes(ctx, px) {
  const { file, width, height, meta, damage } = ctx;
  const notes = [];
  if (!px) notes.push(tr("Pixel statistics (colours, histograms, maps) need an image decoder; this browser cannot read this format, so those parts are left out instead of guessed. Everything shown comes from the file's headers and bytes."));
  if (px && Math.max(px.fullWidth, px.fullHeight) > ANALYSIS_SIDE) notes.push(tr("Colour statistics are computed on a {smallW} × {smallH} downscaled copy of the {width} × {height} image.", { smallW: px.width, smallH: px.height, width: fmtInt(width), height: fmtInt(height) }));
  if (file.size > READ_LIMIT) notes.push(tr("The file is over 64 MB: only its first 64 MB were read for header facts."));
  if (meta && meta.animated) notes.push(tr("This is an animated image: colours, brightness and detail describe the first frame only."));
  if (damage) notes.push(tr("The file ends early or could not be decoded in full. Statistics cover the decoded part; the undecoded area is not counted as transparent or black."));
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
  if (onProgress) onProgress(0.1, tr("Reading image"), { bytes: file.size });
  const bytes = await loadBytes(file);
  const meta = imageMeta(info.family, bytes, info.family === "svg" ? decodeHeadText(bytes) : "", bytes.length >= file.size);
  if (onProgress) onProgress(0.3, tr("Decoding pixels"));
  const px = await loadPixels(file, bytes, info, meta);
  const size = pickSize(px, meta);
  return { meta, px, bytes, width: size[0] || 0, height: size[1] || 0 };
}

async function undecodedStory(file, info, ctx, kpis, exif) {
  const f = await computeDna(file, fileInfoOf(file), { detected: info, onProgress: ctx.onProgress, signal: ctx.signal });
  return [
    section("callout", "img-callout", tr("Pixels not decoded"), {
      span: 12, tone: "warning", headline: tr("{label}: not decoded here", { label: tr(info.label) }),
      body: tr("Colours, histograms and detail maps need decoded pixels. The dimensions, format facts and metadata below were read from the file itself, and the entropy chart measures its bytes."),
    }),
    kpis,
    ...exifSections(exif).filter((s) => s.id !== "img-exif"),
    { ...dnaParts.entropyLineSection(f), id: "img-entropy", span: 12 },
  ];
}

function profileHead(named, info, width, height, file) {
  return { kind: "image", title: named.name, subtitle: `${tr(info.label)} · ${fmtInt(width)} × ${fmtInt(height)} · ${humanBytes(file.size)}` };
}

/** @returns {Promise<object>} PartialProfile for an image file */
export async function analyzeImage(file, ctx = {}, info = {}) {
  const named = fileInfoOf(file);
  const { meta, px, bytes, width, height } = await decodeStage(file, info, ctx.onProgress);
  if (!width || !height) {
    return analyzeBinary(file, ctx, info, { kind: "image", notes: [tr("This browser could not decode {label}, so there are no pixels to analyse. The byte-level view below is still real.", { label: tr(info.label) })] });
  }
  if (ctx.onProgress) ctx.onProgress(0.6, tr("Measuring colours"));
  const exifState = EXIF_FAMILIES.has(info.family) ? await readExifState(file, info.family, bytes) : { status: "skipped" };
  const exif = exifState.status === "found" ? exifState.exif : null;
  const measured = measurePixels(px);
  const damage = damageOf(meta, measured.stats);
  const c = { file: { name: named.name, size: file.size }, info, meta, exif, exifState, ...measured, damage, width, height, mp: (width * height) / 1e6, canvasSeen: typeof createImageBitmap === "function" };
  const kpis = section("kpis", "img-kpis", tr("At a glance"), { span: 12, items: [...dimensionKpis(c), ...toneKpis(c.stats, meta, damage)] });
  const story = px ? [thumbnailSection(px, c), kpis, ...pixelSections(px, c)] : await undecodedStory(file, info, ctx, kpis, exif);
  const sections = story.filter(Boolean);
  return {
    ...profileHead(named, info, width, height, file), heroSection: heroId(sections, ["img-thumb", "img-swatches", "img-entropy"]),
    headline: px ? headlineFor(c) : undecodedHeadline(c), insights: insightsFor(c),
    tabs: [{ id: "story", title: tr("Overview"), sections }, metadataTab(c, meta, exif)],
    notes: buildNotes(c, px),
  };
}
