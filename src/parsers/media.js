// analyzeMedia(file, ctx, info) -> PartialProfile for image, audio, video, generic binary and the 0-byte file.
// Never throws (except for an abort): any failure degrades to the byte-level story with an honest note.
//   ctx  = { onProgress(fraction, message, counters?), signal }
//   info = detectKind() result (detected from the file when omitted)
// Image, audio and video use DOM APIs when present (canvas, Web Audio, <video>) and run on the main thread;
// without them they fall back to header parsing and the pure-JS WAV/PNG decoders.
import { section } from "../core/profile.js";
import { detectKind } from "../core/detect.js";
import { analyzeImage } from "./media/image.js";
import { analyzeAudio } from "./media/audio.js";
import { analyzeVideo } from "./media/video.js";
import { analyzeBinary, analyzeEmpty } from "./media/binary.js";
import { readSlice, fileInfoOf, humanBytes } from "./media/util.js";
import { tr, msg } from "../i18n/core.js";

const HANDLERS = { image: analyzeImage, audio: analyzeAudio, video: analyzeVideo };

/** Kinds that need the DOM (canvas, AudioContext, video element) and therefore the main thread. */
export const MAIN_THREAD_KINDS = ["image", "audio", "video"];

async function detectIfMissing(file, info) {
  if (info && info.kind) return info;
  const head = file.size > 0 ? await readSlice(file, 0, Math.min(file.size, 65536)) : new Uint8Array(0);
  return detectKind(file, head);
}

function lastResort(file, error) {
  const named = fileInfoOf(file);
  const reason = error && error.message ? error.message : tr("unknown error");
  return {
    kind: file.size === 0 ? "empty" : "binary", title: named.name, subtitle: humanBytes(file.size), headline: tr("This file could not be analysed in depth."),
    insights: [{ text: tr("The analysis stopped early: {reason}.", { reason }), tone: "warning" }],
    tabs: [{ id: "story", title: tr("Overview"), sections: [section("callout", "story-callout", tr("What happened"), { tone: "warning", headline: tr("Analysis incomplete"), body: tr("Nothing was invented: {reason}. The File DNA tab still shows the measured bytes.", { reason }) })] }],
    notes: [tr("Analysis error: {reason}", { reason })],
  };
}

const FAILED = {
  image: msg("The image analysis failed ({error}); showing the byte-level view instead."),
  audio: msg("The audio analysis failed ({error}); showing the byte-level view instead."),
  video: msg("The video analysis failed ({error}); showing the byte-level view instead."),
  binary: msg("The binary analysis failed ({error}); showing the byte-level view instead."),
  empty: msg("The empty analysis failed ({error}); showing the byte-level view instead."),
};

async function fallback(file, ctx, info, error) {
  try {
    const note = tr(FAILED[info.kind] || FAILED.binary, { error: error.message });
    const profile = await analyzeBinary(file, ctx, info, { kind: HANDLERS[info.kind] ? info.kind : "binary", notes: [note] });
    return profile;
  } catch (second) {
    return lastResort(file, second);
  }
}

/** @returns {Promise<import('../core/profile.js').PartialProfile>} */
export async function analyzeMedia(file, ctx = {}, info) {
  const detected = await detectIfMissing(file, info);
  try {
    if (detected.kind === "empty" || file.size === 0) return await analyzeEmpty(file, ctx, detected);
    const handler = HANDLERS[detected.kind] || analyzeBinary;
    return await handler(file, ctx, detected);
  } catch (error) {
    if (error && error.name === "AbortError") throw error;
    return fallback(file, ctx, detected, error);
  }
}
