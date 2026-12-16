// Video story: container facts (MP4/MOV/WebM/MKV) plus real frame sampling through a hidden <video> element.
import { section } from "../../core/profile.js";
import { readMp4 } from "./mp4.js";
import { parseEbml } from "./ebml.js";
import { makeCanvas, canvasToDataUrl, canvasAvailable } from "./canvas.js";
import { analyzeBinary } from "./binary.js";
import { analyzeAudio, tagLabel } from "./audio.js";
import { tr, trn, msg } from "../../i18n/core.js";
import { computeDna, dnaParts } from "../dna.js";
import { aspectLabel } from "./color.js";
import { humanBytes, fmtDuration, fmtSeconds, fmtInt, round, dec, listJoin, sentences, withArticle, readSlice, fileInfoOf, throwIfAborted, defang, heroId } from "./util.js";

const FRAME_COUNT = 24;
const THUMB_W = 160;
const FIRST_SEEK_TIMEOUT = 4000;
const SEEK_TIMEOUT = 2500;
const MAX_FAILED_SEEKS = 2; // consecutive: a file cut off by a broken download fails every seek after the cut
const META_TIMEOUT = 8000;
const TOTAL_BUDGET = 20000;

/** Container facts: {durationSec, tracks:[{type,codec,width,height,fps,...}], tags, container} or null. */
export async function videoHeader(file, family) {
  try {
    if (family === "mp4" || family === "mov") {
      const mp4 = await readMp4(file);
      return mp4 ? { ...mp4, container: family === "mov" ? "QuickTime" : "MP4" } : null;
    }
    if (family === "webm" || family === "mkv") {
      const ebml = parseEbml(await readSlice(file, 0, Math.min(file.size, 2 * 1024 * 1024)));
      return ebml ? { ...ebml, container: family === "webm" ? "WebM" : "Matroska" } : null;
    }
  } catch { /* header facts are best effort */ }
  return null;
}

function waitEvent(el, okEvent, ms, signal) {
  return new Promise((resolve) => {
    let timer = null;
    const finish = (value) => { clearTimeout(timer); el.removeEventListener(okEvent, onOk); el.removeEventListener("error", onErr); resolve(value); };
    const onOk = () => finish(true);
    const onErr = () => finish(false);
    el.addEventListener(okEvent, onOk);
    el.addEventListener("error", onErr);
    timer = setTimeout(() => finish(false), ms);
    if (signal) signal.addEventListener("abort", onErr, { once: true });
  });
}

function frameStats(pixels) {
  let r = 0; let g = 0; let b = 0; let luma = 0;
  const n = pixels.length / 4;
  const rgb = new Uint8Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    const y = 0.2126 * pixels[i * 4] + 0.7152 * pixels[i * 4 + 1] + 0.0722 * pixels[i * 4 + 2];
    r += pixels[i * 4]; g += pixels[i * 4 + 1]; b += pixels[i * 4 + 2]; luma += y;
    rgb.set([pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2]], i * 3);
  }
  return { brightness: luma / n / 255, rgb: [r / n, g / n, b / n], pix: rgb };
}

/** Mean absolute difference per colour channel between two sampled frames, 0..1. Sees hue cuts that keep the same brightness. */
export function changeBetween(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length / 255;
}

async function contactSheet(thumbs, cell) {
  const cols = Math.min(6, thumbs.length);
  const rows = Math.ceil(thumbs.length / cols);
  const target = makeCanvas(cols * cell.w, rows * cell.h);
  if (!target) return null;
  thumbs.forEach((t, i) => target.ctx.drawImage(t, (i % cols) * cell.w, Math.floor(i / cols) * cell.h));
  for (const q of [0.8, 0.65, 0.5]) {
    const url = await canvasToDataUrl(target.canvas, "image/jpeg", q);
    if (url.length <= 380000) return url;
  }
  return null;
}

async function seekTo(video, t, signal, timeout) {
  throwIfAborted(signal);
  const done = waitEvent(video, "seeked", timeout, signal);
  video.currentTime = t;
  return done;
}

function captureFrame(video, w, h) {
  const target = makeCanvas(w, h);
  if (!target) return null;
  target.ctx.drawImage(video, 0, 0, w, h);
  const copy = makeCanvas(w, h);
  copy.ctx.drawImage(target.canvas, 0, 0);
  return { canvas: copy.canvas, ...frameStats(target.ctx.getImageData(0, 0, w, h).data) };
}

function frameRecord(t, frame, previous) {
  return { t, brightness: frame.brightness, rgb: frame.rgb, change: changeBetween(previous ? previous.pix : null, frame.pix), pix: frame.pix };
}

/** One frame at time `t` (no seek when `t` is null, for a clip of unknown length); null when the seek or the capture fails. */
async function grabFrame(video, t, cell, ctx, first) {
  const reached = t === null || (await seekTo(video, t, ctx.signal, first ? FIRST_SEEK_TIMEOUT : SEEK_TIMEOUT));
  return reached ? captureFrame(video, cell.w, cell.h) : null;
}

/** Seek through the video and keep every frame that decodes; give up after a few consecutive failures. */
async function collectFrames(video, duration, cell, ctx) {
  const started = Date.now();
  const frames = [];
  const thumbs = [];
  const count = duration > 0 ? FRAME_COUNT : 1;
  let failed = 0;
  let attempts = 0;
  const keepGoing = () => Date.now() - started < TOTAL_BUDGET && failed < MAX_FAILED_SEEKS;
  for (let i = 0; i < count && keepGoing(); i += 1) {
    const t = duration > 0 ? (duration * (i + 0.5)) / count : 0;
    attempts += 1;
    const frame = await grabFrame(video, duration > 0 ? t : null, cell, ctx, frames.length === 0);
    failed = frame ? 0 : failed + 1;
    if (!frame) continue;
    frames.push(frameRecord(t, frame, frames[frames.length - 1]));
    thumbs.push(frame.canvas);
    if (ctx.onProgress) ctx.onProgress(0.3 + (0.5 * (i + 1)) / count, tr("Sampling frames"), { frames: frames.length });
  }
  return { frames, thumbs, complete: frames.length === count && attempts === count };
}

function videoSupported() {
  return canvasAvailable() && typeof document !== "undefined" && typeof URL !== "undefined" && Boolean(URL.createObjectURL);
}

function newVideoElement() {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  return video;
}

/** MediaRecorder WebM files report Infinity: seeking far past the end makes Chrome compute the real duration. */
async function resolveDuration(video, knownDuration, signal) {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  if (knownDuration > 0) return knownDuration;
  const settled = waitEvent(video, "durationchange", 3000, signal);
  video.currentTime = 1e7;
  await settled;
  const found = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  video.currentTime = 0;
  return found;
}

async function sampleLoaded(video, ctx, knownDuration) {
  const duration = await resolveDuration(video, knownDuration, ctx.signal);
  const cell = { w: THUMB_W, h: Math.max(16, Math.round((THUMB_W * video.videoHeight) / video.videoWidth)) };
  const { frames, thumbs, complete } = await collectFrames(video, duration, cell, ctx);
  if (!frames.length) return null;
  return { width: video.videoWidth, height: video.videoHeight, duration, frames, complete, sheet: await contactSheet(thumbs, cell) };
}

/** Sample frames through a <video> element. Returns null when the browser cannot decode the file. */
export async function sampleVideo(file, ctx = {}, knownDuration = 0) {
  if (!videoSupported()) return null;
  const video = newVideoElement();
  const url = URL.createObjectURL(file);
  try {
    const ready = waitEvent(video, "loadeddata", META_TIMEOUT, ctx.signal);
    video.src = url;
    const loaded = (await ready) && video.videoWidth > 0;
    return loaded ? await sampleLoaded(video, ctx, knownDuration) : null;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------- sections

const MAX_SWATCHES = 12; // the swatch strip stays readable at phone width; more frames are averaged in groups

const hex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

function trackOf(header, type) {
  return header && header.tracks ? header.tracks.find((t) => t.type === type) : null;
}

function describeAudio(a) {
  if (!a) return null;
  const parts = [a.codec, a.channels ? tr("{n} ch", { n: a.channels }) : "", a.sampleRate ? `${dec(a.sampleRate / 1000, 1)} kHz` : ""].filter(Boolean);
  return parts.length ? listJoin(parts) : tr("present");
}

function pickFacts(header, sample) {
  const v = trackOf(header, "video") || {};
  return {
    v,
    width: sample ? sample.width : v.width || 0,
    height: sample ? sample.height : v.height || 0,
    duration: (sample && sample.duration) || (header && header.durationSec) || 0,
  };
}

/** Overall bitrate. A cut-off file would mix its partial size with the full duration, so the track tables answer instead. */
function bitrateHint(file, header, duration) {
  if (!duration) return undefined;
  if (header && header.truncated) {
    const declared = (header.tracks || []).reduce((n, t) => n + (t.bitrate || 0), 0);
    return declared ? tr("{n} kbps declared by the track tables", { n: fmtInt(Math.round(declared / 1000)) }) : undefined;
  }
  return tr("{n} kbps overall", { n: fmtInt(Math.round((file.size * 8) / duration / 1000)) });
}

function videoKpis(file, header, sample) {
  const { v, width, height, duration } = pickFacts(header, sample);
  const items = [{ label: tr("Duration"), value: duration ? fmtDuration(duration) : tr("unknown"), hint: duration ? undefined : tr("the container does not say") }];
  if (width && height) items.push({ label: tr("Resolution"), value: `${fmtInt(width)} × ${fmtInt(height)}`, hint: aspectLabel(width, height) });
  if (v.fps) items.push({ label: tr("Frame rate"), value: round(v.fps, 2), unit: "fps", hint: v.frames ? tr("{n} frames", { n: fmtInt(v.frames) }) : undefined });
  if (v.codec) items.push({ label: tr("Video codec"), value: v.codec });
  items.push({ label: tr("Audio"), value: describeAudio(trackOf(header, "audio")) || tr("none found") });
  items.push({ label: tr("File size"), value: humanBytes(file.size), hint: bitrateHint(file, header, duration) });
  return { items, width, height, duration };
}

const clock = (t) => fmtDuration(t).replace(/[.,]\d+$/, "");

/** Where the decoded frames lie: how many, from which time to which, of how long a video. */
function coverageVars(sample) {
  const n = sample.frames.length;
  return { n, first: clock(sample.frames[0].t), last: clock(sample.frames[n - 1].t), total: clock(sample.duration) };
}

function sheetCaption(sample) {
  if (sample.complete) return tr("{n} frames sampled evenly across {duration}; left to right, top to bottom.", { n: sample.frames.length, duration: fmtDuration(sample.duration) });
  const vars = coverageVars(sample);
  return trn(vars.n, "{n} frame spanning {first} to {last} of {total}, left to right, top to bottom. Later parts of the file could not be decoded.", "{n} frames spanning {first} to {last} of {total}, left to right, top to bottom. Later parts of the file could not be decoded.", vars);
}

/** At most MAX_SWATCHES colour swatches: consecutive frames are averaged in even groups, each named by the time it covers. */
export function frameSwatches(frames, nameOf = clock) {
  const n = frames.length;
  const groups = Math.min(n, MAX_SWATCHES);
  return Array.from({ length: groups }, (_, g) => {
    const part = frames.slice(Math.floor((g * n) / groups), Math.floor(((g + 1) * n) / groups));
    const mean = [0, 1, 2].map((c) => part.reduce((a, f) => a + f.rgb[c], 0) / part.length);
    const first = nameOf(part[0].t);
    const last = nameOf(part[part.length - 1].t);
    return { hex: hex(mean), share: round(part.length / n, 4), name: first === last ? first : tr("{first} to {last}", { first, last }) };
  });
}

const CUT_CHANGE = 0.25; // a sampled step that changes this share of the pixels counts as a cut

/** The one sampled moment that carries the finding on the time line: the sharpest cut. Undefined when nothing jumps. */
function sharpestCut(frames) {
  const best = frames.reduce((a, f, i) => (i > 0 && f.change > a.change ? f : a), { change: 0 });
  return best.change > CUT_CHANGE ? { x: round(best.t, 2), label: tr("sharpest cut") } : undefined;
}

function swatchSubtitle(frames) {
  return frames.length > MAX_SWATCHES ? tr("In playing order; each swatch averages the frames of its time span ({frames} frames in {swatches} swatches)", { frames: frames.length, swatches: MAX_SWATCHES }) : tr("In playing order");
}

function frameSections(sample) {
  const { frames } = sample;
  const sheet = sample.sheet ? [section("image", "vid-sheet", tr("Contact sheet"), {
    span: 12, dataUrl: sample.sheet, alt: tr("{n} decoded video frames in playing order", { n: frames.length }), caption: sheetCaption(sample),
  })] : [];
  const x = (f) => round(f.t, 2);
  return [
    ...sheet,
    section("line", "vid-brightness", tr("Brightness and change over time"), {
      subtitle: tr("Mean brightness of each sampled frame, and how much its pixels differ from the previous sample"), span: 8, xType: "linear", xLabel: tr("Time (seconds)"), yLabel: tr("% of full scale"), area: false,
      series: [{ name: tr("Brightness"), points: frames.map((f) => ({ x: x(f), y: round(f.brightness * 100, 1) })) }, { name: tr("Change"), points: frames.map((f) => ({ x: x(f), y: round(f.change * 100, 1) })) }],
      focus: sharpestCut(frames),
    }),
    section("swatches", "vid-colors", tr("Average colour per frame"), { span: 4, subtitle: swatchSubtitle(frames), colors: frameSwatches(frames, sample.duration < 60 ? fmtDuration : clock) }),
  ];
}

function trackText(t) {
  const dims = t.width && t.height ? `${fmtInt(t.width)}×${fmtInt(t.height)}` : "";
  const fps = t.fps ? `${dec(t.fps, 2)} fps` : "";
  const rate = t.type === "audio" && t.sampleRate ? `${fmtInt(t.sampleRate)} Hz` : "";
  const ch = t.channels ? tr("{n} ch", { n: t.channels }) : "";
  const kbps = t.bitrate ? `${fmtInt(Math.round(t.bitrate / 1000))} kbps` : "";
  const turn = t.rotation ? tr("rotated {deg}°", { deg: t.rotation }) : "";
  const parts = [t.codec, dims, fps, rate, ch, kbps, turn].filter(Boolean);
  return parts.length ? listJoin(parts) : tr("no details");
}

const TRACK_LABELS = { video: msg("video track"), audio: msg("audio track"), subtitle: msg("subtitle track") };

const trackLabel = (type) => (Object.hasOwn(TRACK_LABELS, type) ? tr(TRACK_LABELS[type]) : tr("{type} track", { type }));

function containerPairs(header, info) {
  const h = header || {};
  const named = [[tr("Major brand"), h.brand && h.brand.trim()], [tr("Muxed by"), h.muxingApp], [tr("Written by"), h.writingApp]].filter(([, v]) => v).map(([k, v]) => ({ k, v: defang(v) }));
  const tracks = (h.tracks || []).map((t) => ({ k: trackLabel(t.type), v: trackText(t) }));
  const tags = Object.entries(h.tags || {}).map(([k, v]) => ({ k: tagLabel(k), v: defang(v) }));
  const early = h.truncated ? [{ k: tr("Completeness"), v: tr("ends early: a box announces more data than the file holds") }] : [];
  return [{ k: tr("Format"), v: h.container || tr(info.label) }, ...named, ...tracks, ...tags, ...early];
}

function cutInsight(frames) {
  const cuts = frames.filter((f, i) => i > 0 && f.change > CUT_CHANGE);
  if (!cuts.length) return { text: tr("No abrupt jumps between sampled frames: a continuous shot or slow content."), tone: "info" };
  const times = cuts.slice(0, 5).map((f) => clock(f.t));
  const when = listJoin(cuts.length > 5 ? [...times, "..."] : times);
  const count = cuts.length;
  return { text: trn(count, "{n} sampled moment jumps sharply from the previous frame (around {when}): likely cuts or big movement.", "{n} sampled moments jump sharply from the previous frame (around {when}): likely cuts or big movement.", { n: count, when }), tone: "info" };
}

function motionText(moving) {
  const vars = { share: dec(moving * 100, 1) };
  if (moving < 0.03) return tr("Frames differ by {share}% on average from one sample to the next: mostly static content.", vars);
  return moving < 0.12 ? tr("Frames differ by {share}% on average from one sample to the next: moderate movement.", vars) : tr("Frames differ by {share}% on average from one sample to the next: a lot of change or movement.", vars);
}

function motionInsight(frames) {
  if (frames.length < 4) return null;
  const moving = frames.slice(1).reduce((n, f) => n + f.change, 0) / (frames.length - 1);
  return { text: motionText(moving), tone: "info" };
}

function coverageInsight(sample, header) {
  const vars = coverageVars(sample);
  if (header && header.truncated) return { text: trn(vars.n, "The file ends early: its container announces more data than it holds, so only {n} frame spanning {first} to {last} of {total} could be decoded.", "The file ends early: its container announces more data than it holds, so only {n} frames spanning {first} to {last} of {total} could be decoded.", vars), tone: "warning" };
  if (!sample.complete) return { text: trn(vars.n, "Only {n} frame spanning {first} to {last} of {total} could be decoded; the browser could not seek to the remaining sample points.", "Only {n} frames spanning {first} to {last} of {total} could be decoded; the browser could not seek to the remaining sample points.", vars), tone: "warning" };
  return null;
}

function brightnessText(mean) {
  const vars = { share: dec(mean * 100, 0) };
  if (mean < 0.25) return tr("Average frame brightness {share}%: a dark video.", vars);
  return mean > 0.65 ? tr("Average frame brightness {share}%: a bright video.", vars) : tr("Average frame brightness {share}%: balanced exposure.", vars);
}

function formatInsights(k, header) {
  const out = [];
  const v = trackOf(header, "video");
  if (v && v.fps) out.push({ text: tr("{fps} frames per second from the container's frame table.", { fps: dec(v.fps, 2) }), tone: "good" });
  if (v && v.rotation) out.push({ text: tr("Stored rotated by {deg} degrees; players turn it upright, so the dimensions shown are the upright ones.", { deg: v.rotation }), tone: "info" });
  if (k.width >= 3840) out.push({ text: tr("4K or higher resolution."), tone: "good" });
  else if (k.height >= 720) out.push({ text: tr("{height}p: HD resolution.", { height: k.height }), tone: "info" });
  return out;
}

function insightsFor(sample, k, header) {
  const out = [];
  if (sample) {
    const warn = coverageInsight(sample, header);
    if (warn) out.push(warn);
    const mean = sample.frames.reduce((a, f) => a + f.brightness, 0) / sample.frames.length;
    out.push({ text: brightnessText(mean), tone: "info" });
    out.push(cutInsight(sample.frames));
    out.push(motionInsight(sample.frames));
  }
  out.push(...formatInsights(k, header));
  if (!sample) out.push({ text: tr("This browser could not decode the video, so frame analysis is skipped; container facts are real."), tone: "warning" });
  return out.filter(Boolean).slice(0, 8);
}

function sampleTail(sample, header) {
  if (!sample) return tr("Frames could not be decoded here.");
  const n = sample.frames.length;
  if (sample.complete) return trn(n, "{n} frame sampled across it.", "{n} frames sampled across it.", { n });
  return header && header.truncated ? trn(n, "The file ends early: {n} frame could be decoded.", "The file ends early: {n} frames could be decoded.", { n }) : trn(n, "{n} frame could be decoded.", "{n} frames could be decoded.", { n });
}

function videoLead(k) {
  const size = k.width && k.height ? `${fmtInt(k.width)} × ${fmtInt(k.height)}` : "";
  const duration = k.duration ? fmtSeconds(k.duration) : "";
  if (duration) return size ? tr("{duration} {size} video", { duration, size }) : tr("{duration} video", { duration });
  return size ? tr("{size} video", { size }) : tr("video");
}

function codecText(header, info) {
  const v = trackOf(header, "video");
  const codec = v && v.codec ? v.codec : tr(info.label);
  return v && v.fps ? tr("{codec} at {fps} fps", { codec, fps: dec(v.fps, 1) }) : codec;
}

function headlineFor(sample, k, header, info) {
  const first = tr("{lead}: {codec}.", { lead: withArticle(videoLead(k)), codec: codecText(header, info) });
  return sentences(first, sampleTail(sample, header));
}

async function headerOnlySections(file, info, ctx) {
  const f = await computeDna(file, fileInfoOf(file), { detected: info, onProgress: ctx.onProgress, signal: ctx.signal });
  return [{ ...dnaParts.entropyLineSection(f), id: "vid-entropy", span: 12 }];
}

/** A WebM/MKV/MP4 container with sound but no picture is an audio file. */
function isAudioOnly(header) {
  return Boolean(header && header.tracks.length && header.tracks.some((t) => t.type === "audio") && !header.tracks.some((t) => t.type === "video"));
}

function cutNotes(sample, header) {
  const cut = Boolean(header && header.truncated);
  const out = [];
  if (cut) out.push(tr("The container announces more data than the file holds (an interrupted download or a cut file). Facts from its tables describe the intended video; frames beyond the cut cannot be read."));
  if (sample && !sample.complete && !cut) out.push(tr("Some sample points could not be reached, so the frame statistics cover only part of the video."));
  return out;
}

function videoNotes(sample, header) {
  const notes = cutNotes(sample, header);
  if (!sample) notes.push(tr("Frame sampling needs a browser that can decode this codec; only header facts and byte statistics are shown."));
  const v = trackOf(header, "video");
  if (sample && !(v && v.fps)) notes.push(tr("The frame rate is not shown because this container does not state it. It is never guessed."));
  return notes;
}

/** @returns {Promise<object>} PartialProfile for a video file */
/** An audio-only file in a video container is described as audio; the English label is the key for tr. */
function audioLabel(info) {
  return { label: (info.labelEn || info.label).replace(/video/i, "audio"), labelEn: undefined };
}

export async function analyzeVideo(file, ctx = {}, info = {}) {
  const named = fileInfoOf(file);
  if (ctx.onProgress) ctx.onProgress(0.1, tr("Reading container"), { bytes: file.size });
  const header = await videoHeader(file, info.family);
  if (isAudioOnly(header)) return analyzeAudio(file, ctx, { ...info, kind: "audio", ...audioLabel(info) });
  const sample = await sampleVideo(file, ctx, header ? header.durationSec : 0);
  if (!sample && !header) return analyzeBinary(file, ctx, info, { kind: "video", notes: [tr("This browser could not decode {label}, and its container could not be read.", { label: tr(info.label) })] });
  const k = videoKpis(file, header, sample);
  const sections = [
    section("kpis", "vid-kpis", tr("At a glance"), { span: 12, items: k.items }),
    ...(sample ? frameSections(sample) : await headerOnlySections(file, info, ctx)),
    section("keyvalue", "vid-container", tr("Container and tracks"), { span: 6, pairs: containerPairs(header, info) }),
  ];
  return {
    kind: "video", heroSection: heroId(sections, ["vid-sheet", "vid-brightness", "vid-entropy"]), title: named.name, subtitle: `${tr(info.label)} · ${k.duration ? fmtDuration(k.duration) : tr("duration unknown")} · ${humanBytes(file.size)}`,
    headline: headlineFor(sample, k, header, info), insights: insightsFor(sample, k, header), tabs: [{ id: "story", title: tr("Overview"), sections }], notes: videoNotes(sample, header),
  };
}
