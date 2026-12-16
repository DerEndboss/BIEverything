// The orchestrator: bytes -> detectKind -> parser -> File DNA -> validated Profile.
// Any error thrown by a parser becomes an honest fallback profile, never a stack trace in the UI.
// Only cancellation (AbortError) and an unreadable file escape as exceptions.
import { detectKind } from "./detect.js";
import { msg, tr } from "../i18n/core.js";
import { KINDS, validateProfile } from "./profile.js";
import {
  AnalysisError, abortError, assembleProfile, basicDnaSections, dnaNotes, fallbackPartial, formatBytes, isAbort,
  readHead, routeFor, runDna, runParse, shortMessage, throwIfAborted,
} from "./analyze-steps.js";
import { canUseWorker, createWorkerChannel } from "../app/worker-channel.js";
import { combineProfiles } from "./analyze-combine.js";

export { AnalysisError, isAbort, formatBytes };

/** Stages shown by the analysis theatre, in order. `onProgress(fraction, message, counters, stage)`. */
export const STAGES = [
  { id: "read", label: msg("Reading bytes") },
  { id: "detect", label: msg("Detecting type") },
  { id: "profile", label: msg("Profiling") },
  { id: "dna", label: msg("File DNA") },
  { id: "build", label: msg("Building charts") },
];

const BAND = { read: [0, 0.04], detect: [0.04, 0.08], profile: [0.08, 0.8], dna: [0.8, 0.98] };

/** Where each stage of STAGES starts on the 0..1 progress scale, plus the end. The theatre draws its ticks from this. */
export const STAGE_EDGES = [BAND.read[0], BAND.detect[0], BAND.profile[0], BAND.dna[0], BAND.dna[1], 1];

function bandReporter(onProgress, stage) {
  const [lo, hi] = BAND[stage];
  return (fraction, message, counters) => {
    const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
    if (onProgress) onProgress(lo + f * (hi - lo), message || "", counters || {}, stage);
  };
}

function normalizeInfo(info, file) {
  const base = info && typeof info === "object" ? info : {};
  // the detect stub attaches the head bytes; the info object is posted to a worker, keep it light
  const { head: _head, ...rest } = base;
  const ext = (rest.ext || file.name.split(".").pop() || "").toLowerCase();
  const kind = file.size === 0 ? "empty" : KINDS.includes(rest.kind) ? rest.kind : "binary";
  return { ...rest, kind, ext, mime: rest.mime || file.type || "application/octet-stream", label: rest.label || tr("Unknown file") };
}

async function detectStep(file, head) {
  try {
    return normalizeInfo(await detectKind(file, head), file);
  } catch {
    return normalizeInfo(null, file);
  }
}

/** Cancellation must never be dressed up as a failed-file report. */
function rethrowIfAborted(err, signal) {
  if (isAbort(err)) throw err;
  if (signal && signal.aborted) throw abortError();
}

/** Runs a task in the worker when allowed, and retries on the main thread if the worker itself breaks. */
async function execute(task, session, ctx) {
  const { name, kind, file, info } = task;
  const workerOk = name === "dna" || routeFor(kind).worker;
  if (session.useWorker && canUseWorker() && workerOk) {
    try {
      return await session.channel.call({ task: name, kind, file, info }, ctx);
    } catch (err) {
      if (!err.workerFailure) throw err;
    }
  }
  return name === "dna" ? runDna(file, ctx) : runParse(kind, file, ctx, info);
}

async function profileStep(file, info, session, onProgress, signal) {
  const ctx = { onProgress: bandReporter(onProgress, "profile"), signal };
  ctx.onProgress(0, tr("Reading {label}", { label: info.label }), {});
  try {
    return await execute({ name: "parse", kind: info.kind, file, info }, session, ctx);
  } catch (err) {
    rethrowIfAborted(err, signal);
    return fallbackPartial(file, info, err);
  }
}

async function dnaStep(file, info, session, onProgress, signal) {
  const ctx = { onProgress: bandReporter(onProgress, "dna"), signal };
  ctx.onProgress(0, tr("Fingerprinting bytes"), {});
  try {
    const out = await execute({ name: "dna", file, info }, session, ctx);
    const sections = out.sections.length ? out.sections : basicDnaSections(file, info);
    return { sections, notes: dnaNotes(out.meta) };
  } catch (err) {
    rethrowIfAborted(err, signal);
    return { sections: basicDnaSections(file, info, shortMessage(err)), notes: [] };
  }
}

/** A complete profile for a file whose deep read failed. Also used by the UI when rendering fails. */
export function fallbackProfile(file, err, info) {
  const safeInfo = normalizeInfo(info, file);
  const dna = { sections: basicDnaSections(file, safeInfo), notes: [] };
  return assembleProfile(fallbackPartial(file, safeInfo, err), file, safeInfo, dna);
}

function finalize(partial, file, info, dna) {
  const profile = assembleProfile(partial, file, info, dna);
  const problems = validateProfile(profile);
  if (problems.length === 0) return profile;
  const why = new Error(tr("the result was incomplete ({problem})", { problem: problems[0] }));
  return assembleProfile(fallbackPartial(file, info, why), file, info, dna);
}

async function runPipeline(file, session, onProgress, signal) {
  const read = bandReporter(onProgress, "read");
  throwIfAborted(signal);
  read(0, tr("Reading bytes"), { bytesRead: 0, size: file.size });
  const head = await readHead(file);
  read(1, tr("Reading bytes"), { bytesRead: head.length, size: file.size });
  throwIfAborted(signal);
  const info = await detectStep(file, head);
  bandReporter(onProgress, "detect")(1, tr("Detected {label}", { label: info.label }), { type: info.label });
  throwIfAborted(signal);
  const partial = await profileStep(file, info, session, onProgress, signal);
  throwIfAborted(signal);
  const dna = await dnaStep(file, info, session, onProgress, signal);
  throwIfAborted(signal);
  return finalize(partial, file, info, dna);
}

/**
 * Analyse one file.
 * @param {File} file
 * @param {{onProgress?: (fraction:number, message:string, counters:object, stage:string)=>void, signal?: AbortSignal, useWorker?: boolean}} [opts]
 * @returns {Promise<import('./profile.js').Profile>}
 */
export async function analyzeFile(file, { onProgress, signal, useWorker = true } = {}) {
  const session = { channel: createWorkerChannel(), useWorker };
  try {
    return await runPipeline(file, session, onProgress, signal);
  } finally {
    session.channel.dispose();
  }
}

async function analyzeOne(file, opts, onProgress) {
  try {
    return await analyzeFile(file, { ...opts, onProgress });
  } catch (err) {
    rethrowIfAborted(err, opts.signal);
    return fallbackProfile(file, err);
  }
}

/** Several files -> ONE combined profile (overview tab plus a tab group per file). One file -> plain analyzeFile. */
export async function analyzeFiles(files, opts = {}) {
  if (files.length === 1) return analyzeFile(files[0], opts);
  const profiles = [];
  for (let i = 0; i < files.length; i += 1) {
    const share = (f, message, counters, stage) => {
      if (opts.onProgress) opts.onProgress((i + f) / files.length, `${files[i].name}: ${message}`, { ...counters, file: tr("{i} of {n}", { i: i + 1, n: files.length }) }, stage);
    };
    profiles.push(await analyzeOne(files[i], opts, share));
  }
  return combineProfiles(profiles, { skipped: opts.skipped || 0 });
}
