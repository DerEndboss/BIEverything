// Audio story: decoded measurements (waveform, spectrum, loudness, pitch) with header-only and binary fallbacks.
import { section } from "../../core/profile.js";
import { parseWav, wavHeader, decodeFrames } from "./wav.js";
import { audioHeader } from "./audiometa.js";
import { mixMono, levelStats, envelope, silenceRatio, integratedLoudness, spectrumSummary, tonalBalance, spectrumBars, spectrogram, stereoStats, edgeSilence } from "./audiostats.js";
import { analyzeBinary } from "./binary.js";
import { computeDna, dnaParts } from "../dna.js";
import { humanBytes, fmtDuration, fmtSeconds, fmtInt, round, readSlice, fileInfoOf, defang, articleCap, donutCentre } from "./util.js";

const WAV_LIMIT = 160 * 1024 * 1024;
const COMPRESSED_LIMIT = 48 * 1024 * 1024;
const MAX_DECODE_SECONDS = 45 * 60;
const SAMPLE_WINDOWS = 48; // a WAV above WAV_LIMIT is measured on this many evenly spread windows (one per spectrogram column)
const SAMPLE_WINDOW_SEC = 1;
const SILENT_DB = -100;

async function decodeWebAudio(bytes, sampleRate) {
  const Ctx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Ctx) return null;
  try {
    const rate = Math.min(96000, Math.max(8000, sampleRate || 44100));
    const buffer = await new Ctx(2, 1, rate).decodeAudioData(bytes.slice().buffer);
    return { channels: Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)), sampleRate: buffer.sampleRate, via: "Web Audio decoder" };
  } catch {
    return null;
  }
}

/** All the numbers of the audio story, from decoded PCM. Pure; exported for tests. */
export function measureAudio(channels, sampleRate) {
  const mono = mixMono(channels);
  const level = levelStats(channels);
  const spec = spectrumSummary(mono, sampleRate);
  return {
    durationSec: mono.length / sampleRate, level, loudness: integratedLoudness(channels, sampleRate), env: envelope(mono, sampleRate, 600),
    silence: silenceRatio(mono, sampleRate), spec, bars: spectrumBars(spec.power, sampleRate, spec.size), tonal: tonalBalance(spec.power, sampleRate, spec.size),
    gram: spectrogram(mono, sampleRate), stereo: channels.length >= 2 ? stereoStats(channels[0], channels[1]) : null, edges: edgeSilence(mono, sampleRate),
  };
}

const channelWord = (n) => (n === 1 ? "Mono" : n === 2 ? "Stereo" : `${n} channels`);
const kHz = (hz) => `${round(hz / 1000, hz % 1000 === 0 ? 0 : 1)} kHz`;
const dbText = (db) => (db <= SILENT_DB ? "-inf dBFS" : `${round(db, 1)} dBFS`);
/** A level for a KPI tile: digital silence is "-inf", never a clamp value shown as a measurement. */
const dbValue = (db) => (db <= SILENT_DB ? "-inf" : round(db, 1));

function toneText(p) {
  return `${round(p.freq, 1)} Hz${p.note ? ` (${p.note.name}${p.note.cents ? `, ${p.note.cents > 0 ? "+" : ""}${p.note.cents} ${Math.abs(p.note.cents) === 1 ? "cent" : "cents"}` : ""})` : ""}`;
}

function pitchText(m) {
  const peaks = m.spec.peaks;
  return peaks && peaks.length ? toneText(peaks[0]) : null;
}

const PURE_TONE_SHARE = 0.99; // "pure" only when less than about 1% of the energy is anywhere else
const DOMINANT_TONE_SHARE = 0.5;
const QUIET_TONE_SHARE = 0.9; // that much "silence" next to a detected tone means quiet, not silent

/** True when one spectral peak (and its leakage bins) carries practically all the energy and no second tone competes. */
function isPureTone(m) {
  return Boolean(m.spec.peaks.length === 1 && m.spec.peakShare >= PURE_TONE_SHARE);
}

/** One tone that clearly leads (over half of the energy) but is not alone: a tone over other sound. */
function isDominantTone(m) {
  return Boolean(m.spec.peaks.length === 1 && m.spec.peakShare >= DOMINANT_TONE_SHARE && m.spec.peakShare < PURE_TONE_SHARE);
}

const toneShareText = (m) => `${Math.round(m.spec.peakShare * 100)}% of the energy`;

/** "800.2 Hz (G5) and 500.0 Hz (B4)" for a short chord or a two-tone signal. */
function tonesText(m) {
  return m.spec.peaks.map(toneText).join(" and ");
}

function leadLine(header) {
  const tags = (header && header.tags) || {};
  if (!tags.Title) return "";
  return `"${defang(tags.Title)}"${tags.Artist ? ` by ${defang(tags.Artist)}` : ""}: `;
}

function contentWords(m) {
  const peaks = m.spec.peaks;
  if (isPureTone(m)) return `a pure tone at ${pitchText(m)}`;
  if (isDominantTone(m)) return `a dominant tone at ${pitchText(m)}, ${toneShareText(m)}, with other sound around it`;
  if (peaks.length > 1 && m.spec.peakShare > 0.2) return `a mix of ${peaks.length} tones: ${tonesText(m)}`;
  const loud = m.loudness !== null ? `${round(m.loudness, 1)} LUFS loudness` : "very quiet audio";
  return `${loud}, peaking at ${dbText(m.level.peakDb)}`;
}

function headlineFor(m, header) {
  const chans = channelWord(m.channelCount || (m.stereo ? 2 : 1)).toLowerCase();
  const span = fmtSeconds(m.durationSec);
  if (m.level.peak < 1e-5) return `${leadLine(header)}${span} of pure silence in ${chans}. Not a single sample moves${m.sampled ? " in the measured windows" : ""}.`;
  const how = m.sampled ? `, measured on ${m.sampled.count} windows spread across it` : "";
  return `${leadLine(header)}${span} of ${chans} audio: ${contentWords(m)}${how}.`;
}

function peakItem(m) {
  const clipped = m.level.clipped;
  const silent = m.level.peakDb <= SILENT_DB;
  const scope = m.sampled ? " in the measured windows" : "";
  const hint = clipped > 0 ? `${fmtInt(clipped)} clipped samples${scope}` : silent ? "digital silence" : `no clipping${scope}`;
  return { label: "Peak", value: dbValue(m.level.peakDb), unit: "dBFS", status: clipped > 0 ? "warning" : undefined, hint };
}

function bitrateItem(header, m) {
  if (!header || !header.bitrate || m.truncated) return null;
  return { label: "Bitrate", value: Math.round(header.bitrate / 1000), unit: "kbps", hint: header.vbr ? "variable" : "average over the whole file" };
}

function kpiItems(m, header, sampleRate) {
  const items = [
    { label: "Duration", value: fmtDuration(m.durationSec), hint: `${fmtInt(Math.round(m.durationSec * sampleRate))} samples per channel` },
    { label: "Sample rate", value: kHz(sampleRate) },
    { label: "Channels", value: channelWord(m.channelCount || (m.stereo ? 2 : 1)) },
    peakItem(m),
    { label: "RMS level", value: dbValue(m.level.rmsDb), unit: "dBFS", hint: "average energy" },
    { label: "Dynamics", value: round(m.level.crestDb, 1), unit: "dB", hint: "peak minus RMS (crest factor)" },
    { label: "Silence", value: round(m.silence * 100, 1), unit: "%", hint: m.sampled ? "of 50 ms steps below -50 dBFS (measured windows)" : "of 50 ms windows below -50 dBFS" },
  ];
  if (m.loudness !== null) items.splice(5, 0, { label: "Loudness", value: round(m.loudness, 1), unit: "LUFS", hint: "approx., K-weighted and gated" });
  const pitch = pitchText(m);
  if (pitch) items.push({ label: m.spec.peaks.length > 1 ? "Strongest frequency" : "Dominant frequency", value: pitch, hint: "strongest spectral peak" });
  const bitrate = bitrateItem(header, m);
  if (bitrate) items.push(bitrate);
  return items;
}

/** Envelope x positions as real file time when only windows were measured. */
function envelopePoints(m, key) {
  if (!m.sampled) return m.env.map((e) => ({ x: e.t, y: e[key] }));
  const { starts, windowSec } = m.sampled;
  return m.env.map((e) => {
    const w = Math.min(starts.length - 1, Math.floor(e.t / windowSec));
    return { x: round(starts[w] + (e.t - w * windowSec), 2), y: e[key] };
  });
}

function waveformSection(m) {
  return section("line", "aud-waveform", "Waveform envelope", {
    subtitle: m.sampled ? `Peak and RMS amplitude in ${m.sampled.count} windows of ${m.sampled.windowSec} s spread across the file` : "Peak and RMS amplitude over time",
    span: 12, xType: "linear", xLabel: "Time (seconds)", yLabel: "Amplitude (0 to 1)", area: true,
    series: [{ name: "Peak", points: envelopePoints(m, "peak") }, { name: "RMS", points: envelopePoints(m, "rms") }],
  });
}

function spectrogramSection(m) {
  const cols = m.gram.values[0].length;
  const at = (c) => (m.sampled && m.sampled.starts[c] !== undefined ? m.sampled.starts[c] + m.sampled.windowSec / 2 : ((c + 0.5) / cols) * m.durationSec);
  const step = m.durationSec / cols;
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2; // enough decimals that neighbouring columns never share a label
  return section("heatmap", "aud-spectrogram", "Spectrogram", {
    subtitle: "Frequency (rows, high at top) against time (columns); the stronger the colour, the louder", span: 12, scale: "sequential", valueLabel: "relative level (80 dB range)",
    rows: m.gram.rowLabels, cols: Array.from({ length: cols }, (_, c) => `${round(at(c), digits)} s`), values: m.gram.values,
  });
}

function correlationWord(r) {
  if (r > 0.98) return "almost mono";
  if (r > 0.6) return "narrow stereo";
  if (r > 0.2) return "wide stereo";
  return r < 0 ? "partly out of phase" : "very wide";
}

function stereoPairs(m) {
  if (!m) return [];
  const pairs = [{ k: "DC offset", v: round(m.level.dc, 5) }];
  if (m.stereo) {
    pairs.unshift({ k: "Left/right balance", v: `${round(m.stereo.balanceDb, 1)} dB (positive: louder left)` });
    pairs.unshift({ k: "Stereo correlation", v: `${round(m.stereo.correlation, 2)}, ${correlationWord(m.stereo.correlation)}` });
  }
  return pairs;
}

function bandwidthPair(m) {
  const bw = m && m.spec.bandwidth;
  return bw && m.spec.peaks.length !== 1 ? [{ k: "Spectral bandwidth", v: `energy up to about ${kHz(bw)}, within 70 dB of the loudest band` }] : [];
}

function tagPairs(header, sampleRate, m) {
  const pairs = [];
  if (header && header.codec) pairs.push({ k: "Codec", v: header.codec });
  pairs.push({ k: "Sample rate", v: `${fmtInt(sampleRate)} Hz` });
  if (header && header.bitDepth) pairs.push({ k: "Bit depth", v: `${header.bitDepth}-bit` });
  for (const [k, v] of Object.entries((header && header.tags) || {})) if (v) pairs.push({ k, v: defang(v) });
  return [...pairs, ...stereoPairs(m), ...bandwidthPair(m)];
}

const seconds = (s) => `${round(s, s < 10 ? 2 : 1)} s`;

function crestText(m) {
  const c = round(m.level.crestDb, 1);
  if (m.spec.noiseLike) return `Crest factor ${c} dB, which is what noise-like signals produce by nature.`;
  return `Crest factor ${c} dB: ${m.level.crestDb < 8 ? "heavily compressed" : m.level.crestDb > 16 ? "very dynamic" : "typical dynamics"}.`;
}

/** A tone is not silence: when one is detected and (nearly) every window is under the threshold, the file is "very quiet". */
function silenceText(m) {
  const scope = m.sampled ? "measured windows" : "file";
  if (m.silence >= QUIET_TONE_SHARE && (isPureTone(m) || isDominantTone(m))) return `The ${m.sampled ? "measured windows are" : "whole file is"} very quiet (below -50 dBFS), yet a tone is clearly present.`;
  return `${round(m.silence * 100, 1)}% of the ${scope === "file" ? "file is" : "measured windows are"} silence (below -50 dBFS).`;
}

function levelInsights(m) {
  const out = [];
  if (m.loudness !== null) {
    const delta = m.loudness + 14;
    out.push({ text: `About ${round(Math.abs(delta), 1)} dB ${delta >= 0 ? "louder" : "quieter"} than the common -14 LUFS streaming target (approximate measurement).`, tone: "info" });
  }
  if (m.silence > 0.02) out.push({ text: silenceText(m), tone: "info" });
  if (m.level.clipped > 0) out.push({ text: `${fmtInt(m.level.clipped)} samples hit full scale: the signal clips.`, tone: "warning" });
  if (m.level.crestDb > 0 && !isPureTone(m)) out.push({ text: crestText(m), tone: "info" });
  if (Math.abs(m.level.dc) > 0.01) out.push({ text: `DC offset of ${round(m.level.dc, 3)}: the waveform is not centred on zero.`, tone: "warning" });
  return out;
}

function stereoInsights(m) {
  if (!m.stereo) return [];
  if (m.stereo.identical) return [{ text: "Both channels are identical: this is mono stored as stereo.", tone: "info" }];
  if (m.stereo.correlation < 0) return [{ text: "The channels are largely out of phase and will partly cancel in mono.", tone: "warning" }];
  return [];
}

function spectrumInsights(m) {
  const centroid = `spectral centroid ${kHz(m.spec.centroid)}`;
  const peaks = m.spec.peaks;
  if (isPureTone(m)) return [{ text: `A single tone dominates: ${pitchText(m)}; ${centroid}.`, tone: "info" }];
  if (isDominantTone(m)) return [{ text: `A dominant tone at ${pitchText(m)} carries ${toneShareText(m)}; the rest is spread over other frequencies; ${centroid}.`, tone: "info" }];
  if (peaks.length > 1) return [{ text: `Strongest frequencies: ${tonesText(m)}; ${centroid}.`, tone: "info" }];
  if (peaks.length === 1) return [{ text: `Strongest frequency: ${pitchText(m)}; ${centroid}.`, tone: "info" }];
  return m.spec.noiseLike ? [{ text: `No single frequency stands out: noise-like or a dense mix; ${centroid}.`, tone: "info" }] : [];
}

function edgeInsights(m) {
  const e = m.edges;
  if (!e || m.sampled || e.all) return [];
  const parts = [e.lead >= 0.5 ? `${seconds(e.lead)} of silence at the start` : "", e.trail >= 0.5 ? `${seconds(e.trail)} at the end` : ""].filter(Boolean);
  return parts.length ? [{ text: `${parts.join(" and ")}: it can be trimmed.`, tone: "info" }] : [];
}

function bandwidthInsight(m) {
  const bw = m.spec.bandwidth;
  const nyquist = m.sampleRate / 2;
  if (!bw || m.spec.peaks.length === 1 || bw > nyquist * 0.8) return [];
  return [{ text: `No energy above about ${kHz(bw)} although the sample rate allows ${kHz(nyquist)}: typical of lossy encoding or a low-pass filter.`, tone: "info" }];
}

function coverageInsights(m, header) {
  const out = [];
  if (m.sampled) out.push({ text: `Too large to decode whole: levels, loudness and spectrum come from ${m.sampled.count} windows of ${m.sampled.windowSec} s (${round(m.sampled.share * 100, 1)}% of the audio). Duration and bitrate are exact.`, tone: "warning" });
  if (m.truncated) out.push({ text: `The file ends before its declared length: the header says ${fmtSeconds(m.truncated.declared)}, ${fmtSeconds(m.durationSec)} could be decoded.`, tone: "warning" });
  const tags = (header && header.tags) || {};
  if (tags.Title) out.push({ text: `Tagged as "${defang(tags.Title)}"${tags.Artist ? ` by ${defang(tags.Artist)}` : ""}.`, tone: "good" });
  return out;
}

function insightsFor(m, header) {
  const out = [...coverageInsights(m, header), ...levelInsights(m), ...stereoInsights(m), ...spectrumInsights(m), ...edgeInsights(m), ...bandwidthInsight(m)];
  return out.slice(0, 8);
}

const SPECTRUM_PEAK_DB = 10; // a band is "the" peak when it stands this far above its neighbouring bands

/**
 * The spectrum band that carries the finding: the loudest one, when it clearly sticks out of its neighbours (a tone does,
 * white noise or a broad mix does not: log-spaced bands simply collect more energy towards the top). Undefined otherwise.
 */
export function spectrumFocus(bars) {
  if (bars.length < 4) return undefined;
  const index = bars.reduce((best, b, i) => (b.value > bars[best].value ? i : best), 0);
  const around = [bars[index - 1], bars[index + 1]].filter(Boolean).map((b) => b.value);
  const neighbours = around.reduce((a, v) => a + v, 0) / around.length;
  return bars[index].value - neighbours >= SPECTRUM_PEAK_DB ? { index, label: bars[index].label } : undefined;
}

/** "Low mids (250-500 Hz)" -> "in 250-500 Hz": the centre of the tonal-balance donut names the band, not the share of everything. */
function bandCaption(d) {
  const range = /\(([^)]*)\)/.exec(d.label);
  if (!range) return d.label.toLowerCase();
  return range[1].startsWith("below") ? range[1] : `in ${range[1]}`;
}

function tonalSection(m) {
  const data = m.tonal.filter((d) => d.value > 0);
  return section("donut", "aud-tonal", "Tonal balance", { span: 4, data, subtitle: "Share of the signal's energy per band", ...donutCentre(data, "of energy", bandCaption) });
}

function decodedStory(m, header, sampleRate) {
  return [
    section("kpis", "aud-kpis", "At a glance", { span: 12, items: kpiItems(m, header, sampleRate) }),
    waveformSection(m),
    spectrogramSection(m),
    section("bar", "aud-spectrum", "Spectrum", {
      subtitle: "Energy per frequency band (log-spaced bands)", orientation: "v", span: 8, valueLabel: "dB above a floor 60 dB below the loudest band", data: m.bars, focus: spectrumFocus(m.bars),
    }),
    tonalSection(m),
    section("keyvalue", "aud-format", "Format and tags", { span: 6, pairs: tagPairs(header, sampleRate, m) }),
  ];
}

// ---------------------------------------------------------------- header-only story (no decoded samples)

/** Why no samples were decoded, in words that name the real cause. */
export function reasonText(reason, info) {
  const left = "so waveform, loudness and spectrum are left out. Everything below comes from the file header.";
  if (reason && reason.kind === "size") return `This ${info.label} is larger than the ${reason.limitMb} MB this report decodes in memory, ${left}`;
  if (reason && reason.kind === "length") return `This audio is longer than ${MAX_DECODE_SECONDS / 60} minutes, which is more than this report decodes in memory, ${left}`;
  return "The browser's audio decoder could not read this file, so waveform, loudness and spectrum are left out instead of guessed.";
}

async function headerOnlyStory(file, header, info, ctx) {
  const f = await computeDna(file, fileInfoOf(file), { detected: info, onProgress: ctx.onProgress, signal: ctx.signal });
  const items = [{ label: "Duration", value: header.durationSec ? fmtDuration(header.durationSec) : "unknown" }, { label: "File size", value: humanBytes(file.size) }];
  if (header.sampleRate) items.push({ label: "Sample rate", value: kHz(header.sampleRate) });
  if (header.channels) items.push({ label: "Channels", value: channelWord(header.channels) });
  if (header.bitrate) items.push({ label: "Bitrate", value: Math.round(header.bitrate / 1000), unit: "kbps", hint: "file size over header duration" });
  const entropy = dnaParts.entropyLineSection(f);
  return [
    section("kpis", "aud-kpis", "From the file header", { span: 12, items }),
    section("keyvalue", "aud-format", "Format and tags", { span: 6, pairs: tagPairs(header, header.sampleRate || 0, null) }),
    { ...entropy, id: "aud-entropy", span: 12 },
  ];
}

function headerOnlyProfile(file, header, info, story, reason) {
  const named = fileInfoOf(file);
  const parts = [header.codec, header.sampleRate ? kHz(header.sampleRate) : "", header.channels ? channelWord(header.channels).toLowerCase() : ""].filter(Boolean);
  const label = `${header.durationSec ? `${fmtSeconds(header.durationSec)} ` : ""}${info.label}`;
  return {
    kind: "audio", title: named.name, subtitle: `${info.label} · ${header.durationSec ? fmtDuration(header.durationSec) : humanBytes(file.size)}`,
    headline: `${articleCap(label)} ${label}${parts.length ? ` (${parts.join(", ")})` : ""}. Its waveform was not measured, so this report stays with the facts from the header.`,
    insights: [{ text: reasonText(reason, info), tone: "warning" }],
    heroSection: "aud-entropy", tabs: [{ id: "story", title: "Overview", sections: story }],
    notes: ["The numbers above come straight from the container header; nothing was decoded."],
  };
}

// ---------------------------------------------------------------- decoding

const tooLarge = (limit) => ({ kind: "size", limitMb: Math.round(limit / (1024 * 1024)) });

function concatWindows(parts) {
  return Array.from({ length: parts[0].length }, (_, c) => {
    const out = new Float32Array(parts.reduce((n, p) => n + p[c].length, 0));
    let at = 0;
    for (const p of parts) { out.set(p[c], at); at += p[c].length; }
    return out;
  });
}

/** Evenly spread 1 s windows of a big PCM WAV, read straight from the file (the samples never have to fit in memory). */
export async function decodeWavWindows(file, headBytes) {
  const h = wavHeader(headBytes, file.size);
  if (!h || !h.channels || !h.sampleRate) return null;
  const windowFrames = Math.round(h.sampleRate * SAMPLE_WINDOW_SEC);
  if (h.frames < windowFrames * SAMPLE_WINDOWS * 2) return null;
  const frameBytes = h.channels * (h.bitsPerSample / 8);
  const parts = [];
  const starts = [];
  for (let i = 0; i < SAMPLE_WINDOWS; i += 1) {
    const frame = Math.floor((i * (h.frames - windowFrames)) / (SAMPLE_WINDOWS - 1));
    const from = h.dataStart + frame * frameBytes;
    const slice = await readSlice(file, from, from + windowFrames * frameBytes);
    const decoded = decodeFrames(slice, h, 0, Math.floor(slice.length / frameBytes));
    if (!decoded) return null;
    parts.push(decoded);
    starts.push(frame / h.sampleRate);
  }
  const share = (windowFrames * SAMPLE_WINDOWS) / h.frames;
  return { channels: concatWindows(parts), sampleRate: h.sampleRate, via: "built-in WAV reader", sampled: { count: SAMPLE_WINDOWS, windowSec: SAMPLE_WINDOW_SEC, starts, share }, durationSec: h.durationSec };
}

async function decodeCompressed(bytes, header) {
  if (header && header.durationSec > MAX_DECODE_SECONDS) return { reason: { kind: "length" } };
  const decoded = await decodeWebAudio(bytes, header && header.sampleRate);
  return decoded ? { decoded } : { reason: { kind: "decoder" } };
}

async function decodeWav(file, bytes, whole, header) {
  if (!whole) {
    const windows = await decodeWavWindows(file, bytes);
    return windows ? { decoded: windows } : { reason: tooLarge(WAV_LIMIT) };
  }
  const wav = parseWav(bytes);
  if (wav) return { decoded: { channels: wav.channels, sampleRate: wav.sampleRate, via: "built-in WAV reader" } };
  return decodeCompressed(bytes, header);
}

async function decodeAudio(file, bytes, header, info, whole) {
  if (info.family === "wav") return decodeWav(file, bytes, whole, header);
  if (!whole) return { reason: tooLarge(COMPRESSED_LIMIT) };
  return decodeCompressed(bytes, header);
}

async function readAudioBytes(file, info) {
  const limit = info.family === "wav" ? WAV_LIMIT : COMPRESSED_LIMIT;
  const whole = file.size <= limit;
  const bytes = await readSlice(file, 0, whole ? file.size : Math.min(file.size, 2 * 1024 * 1024));
  return { whole, bytes };
}

function hasSamples(decoded) {
  return Boolean(decoded && decoded.channels.length && decoded.channels[0].length);
}

async function audioFallback(file, header, info, ctx, reason) {
  if (header && (header.sampleRate || header.durationSec)) return headerOnlyProfile(file, header, info, await headerOnlyStory(file, header, info, ctx), reason);
  return analyzeBinary(file, ctx, info, { kind: "audio", notes: [`This browser could not decode ${info.label}.`] });
}

/** The header declares a longer file than what could be decoded: it was cut off. Only trusted when the header length is exact. */
function truncationOf(header, durationSec) {
  const declared = header && header.durationExact ? header.declaredDurationSec || header.durationSec : 0;
  return declared > 0 && declared - durationSec > Math.max(0.25, declared * 0.03) ? { declared } : null;
}

function measureDecoded(decoded) {
  const m = measureAudio(decoded.channels, decoded.sampleRate);
  m.sampleRate = decoded.sampleRate;
  m.channelCount = decoded.channels.length;
  if (decoded.sampled) {
    m.sampled = decoded.sampled;
    m.durationSec = decoded.durationSec;
  }
  return m;
}

function audioNotes(m, decoded) {
  const notes = ["Loudness is approximate (ITU-R BS.1770 K-weighting with gating, without true-peak or loudness range)."];
  notes.push(m.spec.peaks.length ? "The strongest frequencies are spectral peaks, not a melody detector." : "No pitch is given because no spectral peak stands out clearly from its surroundings.");
  if (m.sampled) notes.push(`Only ${m.sampled.count} windows of ${m.sampled.windowSec} s were read and measured (${round(m.sampled.share * 100, 1)}% of the audio): peak, loudness, silence share, spectrum and waveform are therefore estimates for the whole file. Duration and bitrate come from the header.`);
  if (m.truncated) notes.push(`The header declares ${fmtSeconds(m.truncated.declared)} but the file holds ${fmtSeconds(m.durationSec)} of audio, so it is cut off. The bitrate is left out because it would mix the full length with a partial file.`);
  return [...notes, `Decoded with the ${decoded.via}.`];
}

/** @returns {Promise<object>} PartialProfile for an audio file */
export async function analyzeAudio(file, ctx = {}, info = {}) {
  const named = fileInfoOf(file);
  if (ctx.onProgress) ctx.onProgress(0.1, "Reading audio", { bytes: file.size });
  const { whole, bytes } = await readAudioBytes(file, info);
  const header = await audioHeader(file, bytes, info.family);
  if (ctx.onProgress) ctx.onProgress(0.3, "Decoding audio");
  const { decoded, reason } = await decodeAudio(file, bytes, header, info, whole);
  if (!hasSamples(decoded)) return audioFallback(file, header, info, ctx, reason);
  if (ctx.onProgress) ctx.onProgress(0.6, "Measuring audio", { samples: decoded.channels[0].length * decoded.channels.length });
  const m = measureDecoded(decoded);
  m.truncated = decoded.sampled ? null : truncationOf(header, m.durationSec);
  return {
    kind: "audio", title: named.name, subtitle: `${info.label} · ${fmtDuration(m.durationSec)} · ${kHz(decoded.sampleRate)} · ${channelWord(m.channelCount)}`,
    headline: headlineFor(m, header), insights: insightsFor(m, header), heroSection: "aud-waveform",
    tabs: [{ id: "story", title: "Overview", sections: decodedStory(m, header, decoded.sampleRate) }],
    notes: audioNotes(m, decoded),
  };
}
