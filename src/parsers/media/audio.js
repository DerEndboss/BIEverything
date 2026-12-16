// Audio story: decoded measurements (waveform, spectrum, loudness, pitch) with header-only and binary fallbacks.
import { section } from "../../core/profile.js";
import { parseWav, wavHeader, decodeFrames } from "./wav.js";
import { audioHeader } from "./audiometa.js";
import { mixMono, levelStats, envelope, silenceRatio, integratedLoudness, spectrumSummary, tonalBalance, bandCaption, spectrumBars, spectrogram, stereoStats, edgeSilence } from "./audiostats.js";
import { tr, trn, msg } from "../../i18n/core.js";
import { analyzeBinary } from "./binary.js";
import { computeDna, dnaParts } from "../dna.js";
import { humanBytes, fmtDuration, fmtSeconds, fmtInt, round, dec, listJoin, withArticle, readSlice, fileInfoOf, defang, donutCentre } from "./util.js";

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

function channelWord(n) {
  if (n === 1) return tr("Mono");
  return n === 2 ? tr("Stereo") : tr("{n} channels", { n });
}
/** Channel count as it reads inside a sentence (languages other than English cannot just lowercase the label). */
function channelInSentence(n) {
  if (n === 1) return tr("mono");
  return n === 2 ? tr("stereo") : channelWord(n);
}
const kHz = (hz) => `${dec(hz / 1000, hz % 1000 === 0 ? 0 : 1)} kHz`;
const dbText = (db) => (db <= SILENT_DB ? "-inf dBFS" : `${dec(db, 1)} dBFS`);
/** A level for a KPI tile: digital silence is "-inf", never a clamp value shown as a measurement. */
const dbValue = (db) => (db <= SILENT_DB ? "-inf" : round(db, 1));

function toneText(p) {
  const freq = dec(p.freq, 1);
  if (!p.note) return `${freq} Hz`;
  const { name, cents } = p.note;
  if (!cents) return `${freq} Hz (${name})`;
  const count = Math.abs(cents);
  return trn(count, "{freq} Hz ({note}, {cents} cent)", "{freq} Hz ({note}, {cents} cents)", { freq, note: name, cents: `${cents > 0 ? "+" : ""}${cents}` });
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

const toneShare = (m) => Math.round(m.spec.peakShare * 100);

/** "800.2 Hz (G5) and 500.0 Hz (B4)" for a short chord or a two-tone signal (at most three peaks). */
function tonesText(m) {
  const [a, b, c] = m.spec.peaks.map(toneText);
  return c ? tr("{a} and {b} and {c}", { a, b, c }) : tr("{a} and {b}", { a, b });
}

/** Puts the tagged title (and artist) in front of a headline. */
function withTitle(header, text) {
  const tags = (header && header.tags) || {};
  if (!tags.Title) return text;
  if (tags.Artist) return tr("\"{title}\" by {artist}: {text}", { title: defang(tags.Title), artist: defang(tags.Artist), text });
  return tr("\"{title}\": {text}", { title: defang(tags.Title), text });
}

function contentWords(m) {
  const peaks = m.spec.peaks;
  if (isPureTone(m)) return tr("a pure tone at {pitch}", { pitch: pitchText(m) });
  if (isDominantTone(m)) return tr("a dominant tone at {pitch}, {share}% of the energy, with other sound around it", { pitch: pitchText(m), share: toneShare(m) });
  if (peaks.length > 1 && m.spec.peakShare > 0.2) return tr("a mix of {n} tones: {tones}", { n: peaks.length, tones: tonesText(m) });
  const peak = dbText(m.level.peakDb);
  return m.loudness !== null ? tr("{lufs} LUFS loudness, peaking at {peak}", { lufs: dec(m.loudness, 1), peak }) : tr("very quiet audio, peaking at {peak}", { peak });
}

function measuredText(m) {
  const chans = channelInSentence(m.channelCount || (m.stereo ? 2 : 1));
  const span = fmtSeconds(m.durationSec);
  if (m.level.peak < 1e-5) return m.sampled ? tr("{span} of pure silence in {chans}. Not a single sample moves in the measured windows.", { span, chans }) : tr("{span} of pure silence in {chans}. Not a single sample moves.", { span, chans });
  const vars = { span, chans, content: contentWords(m) };
  return m.sampled ? tr("{span} of {chans} audio: {content}, measured on {count} windows spread across it.", { ...vars, count: m.sampled.count }) : tr("{span} of {chans} audio: {content}.", vars);
}

function headlineFor(m, header) {
  return withTitle(header, measuredText(m));
}

function peakItem(m) {
  const clipped = m.level.clipped;
  const silent = m.level.peakDb <= SILENT_DB;
  return { label: tr("Peak"), value: dbValue(m.level.peakDb), unit: "dBFS", status: clipped > 0 ? "warning" : undefined, hint: peakHint(clipped, silent, m.sampled) };
}

function peakHint(clipped, silent, sampled) {
  if (clipped > 0) return sampled ? tr("{n} clipped samples in the measured windows", { n: fmtInt(clipped) }) : tr("{n} clipped samples", { n: fmtInt(clipped) });
  if (silent) return tr("digital silence");
  return sampled ? tr("no clipping in the measured windows") : tr("no clipping");
}

function bitrateItem(header, m) {
  if (!header || !header.bitrate || m.truncated) return null;
  return { label: tr("Bitrate"), value: Math.round(header.bitrate / 1000), unit: "kbps", hint: header.vbr ? tr("variable") : tr("average over the whole file") };
}

function kpiItems(m, header, sampleRate) {
  const items = [
    { label: tr("Duration"), value: fmtDuration(m.durationSec), hint: tr("{n} samples per channel", { n: fmtInt(Math.round(m.durationSec * sampleRate)) }) },
    { label: tr("Sample rate"), value: kHz(sampleRate) },
    { label: tr("Channels"), value: channelWord(m.channelCount || (m.stereo ? 2 : 1)) },
    peakItem(m),
    { label: tr("RMS level"), value: dbValue(m.level.rmsDb), unit: "dBFS", hint: tr("average energy") },
    { label: tr("Dynamics"), value: round(m.level.crestDb, 1), unit: "dB", hint: tr("peak minus RMS (crest factor)") },
    { label: tr("Silence"), value: round(m.silence * 100, 1), unit: "%", hint: m.sampled ? tr("of 50 ms steps below -50 dBFS (measured windows)") : tr("of 50 ms windows below -50 dBFS") },
  ];
  if (m.loudness !== null) items.splice(5, 0, { label: tr("Loudness"), value: round(m.loudness, 1), unit: "LUFS", hint: tr("approx., K-weighted and gated") });
  const pitch = pitchText(m);
  if (pitch) items.push({ label: m.spec.peaks.length > 1 ? tr("Strongest frequency") : tr("Dominant frequency"), value: pitch, hint: tr("strongest spectral peak") });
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
  return section("line", "aud-waveform", tr("Waveform envelope"), {
    subtitle: m.sampled ? tr("Peak and RMS amplitude in {count} windows of {sec} s spread across the file", { count: m.sampled.count, sec: m.sampled.windowSec }) : tr("Peak and RMS amplitude over time"),
    span: 12, xType: "linear", xLabel: tr("Time (seconds)"), yLabel: tr("Amplitude (0 to 1)"), area: true,
    series: [{ name: tr("Peak"), points: envelopePoints(m, "peak") }, { name: "RMS", points: envelopePoints(m, "rms") }],
  });
}

function spectrogramSection(m) {
  const cols = m.gram.values[0].length;
  const at = (c) => (m.sampled && m.sampled.starts[c] !== undefined ? m.sampled.starts[c] + m.sampled.windowSec / 2 : ((c + 0.5) / cols) * m.durationSec);
  const step = m.durationSec / cols;
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2; // enough decimals that neighbouring columns never share a label
  return section("heatmap", "aud-spectrogram", tr("Spectrogram"), {
    subtitle: tr("Frequency (rows, high at top) against time (columns); the stronger the colour, the louder"), span: 12, scale: "sequential", valueLabel: tr("relative level (80 dB range)"),
    rows: m.gram.rowLabels, cols: Array.from({ length: cols }, (_, c) => tr("{n} s", { n: dec(at(c), digits) })), values: m.gram.values,
  });
}

function correlationWord(r) {
  if (r > 0.98) return tr("almost mono");
  if (r > 0.6) return tr("narrow stereo");
  if (r > 0.2) return tr("wide stereo");
  return r < 0 ? tr("partly out of phase") : tr("very wide");
}

function stereoPairs(m) {
  if (!m) return [];
  const pairs = [{ k: tr("DC offset"), v: round(m.level.dc, 5) }];
  if (m.stereo) {
    pairs.unshift({ k: tr("Left/right balance"), v: tr("{db} dB (positive: louder left)", { db: dec(m.stereo.balanceDb, 1) }) });
    pairs.unshift({ k: tr("Stereo correlation"), v: tr("{r}, {word}", { r: dec(m.stereo.correlation, 2), word: correlationWord(m.stereo.correlation) }) });
  }
  return pairs;
}

function bandwidthPair(m) {
  const bw = m && m.spec.bandwidth;
  return bw && m.spec.peaks.length !== 1 ? [{ k: tr("Spectral bandwidth"), v: tr("energy up to about {freq}, within 70 dB of the loudest band", { freq: kHz(bw) }) }] : [];
}

/** Display names of the tag keys our header readers produce; the keys themselves drive logic and stay English. */
const TAG_LABELS = {
  Title: msg("Title"), Artist: msg("Artist"), Album: msg("Album"), Year: msg("Year"), Genre: msg("Genre"), Track: msg("Track"), "Album artist": msg("Album artist"),
  Composer: msg("Composer"), Encoder: msg("Encoder"), Comment: msg("Comment"), Date: msg("Date"), Software: msg("Software"), Copyright: msg("Copyright"),
};

export const tagLabel = (key) => (Object.hasOwn(TAG_LABELS, key) ? tr(TAG_LABELS[key]) : key);

function tagPairs(header, sampleRate, m) {
  const pairs = [];
  if (header && header.codec) pairs.push({ k: tr("Codec"), v: header.codec });
  pairs.push({ k: tr("Sample rate"), v: `${fmtInt(sampleRate)} Hz` });
  if (header && header.bitDepth) pairs.push({ k: tr("Bit depth"), v: tr("{n}-bit", { n: header.bitDepth }) });
  for (const [k, v] of Object.entries((header && header.tags) || {})) if (v) pairs.push({ k: tagLabel(k), v: defang(v) });
  return [...pairs, ...stereoPairs(m), ...bandwidthPair(m)];
}

const seconds = (s) => tr("{n} s", { n: dec(s, s < 10 ? 2 : 1) });

function crestText(m) {
  const vars = { db: dec(m.level.crestDb, 1) };
  if (m.spec.noiseLike) return tr("Crest factor {db} dB, which is what noise-like signals produce by nature.", vars);
  if (m.level.crestDb < 8) return tr("Crest factor {db} dB: heavily compressed.", vars);
  return m.level.crestDb > 16 ? tr("Crest factor {db} dB: very dynamic.", vars) : tr("Crest factor {db} dB: typical dynamics.", vars);
}

/** A tone is not silence: when one is detected and (nearly) every window is under the threshold, the file is "very quiet". */
function silenceText(m) {
  if (m.silence >= QUIET_TONE_SHARE && (isPureTone(m) || isDominantTone(m))) return m.sampled ? tr("The measured windows are very quiet (below -50 dBFS), yet a tone is clearly present.") : tr("The whole file is very quiet (below -50 dBFS), yet a tone is clearly present.");
  const vars = { share: dec(m.silence * 100, 1) };
  return m.sampled ? tr("{share}% of the measured windows are silence (below -50 dBFS).", vars) : tr("{share}% of the file is silence (below -50 dBFS).", vars);
}

function loudnessText(loudness) {
  const delta = loudness + 14;
  const vars = { db: dec(Math.abs(delta), 1) };
  return delta >= 0 ? tr("About {db} dB louder than the common -14 LUFS streaming target (approximate measurement).", vars) : tr("About {db} dB quieter than the common -14 LUFS streaming target (approximate measurement).", vars);
}

function levelInsights(m) {
  const out = [];
  if (m.loudness !== null) out.push({ text: loudnessText(m.loudness), tone: "info" });
  if (m.silence > 0.02) out.push({ text: silenceText(m), tone: "info" });
  if (m.level.clipped > 0) out.push({ text: tr("{n} samples hit full scale: the signal clips.", { n: fmtInt(m.level.clipped) }), tone: "warning" });
  if (m.level.crestDb > 0 && !isPureTone(m)) out.push({ text: crestText(m), tone: "info" });
  if (Math.abs(m.level.dc) > 0.01) out.push({ text: tr("DC offset of {dc}: the waveform is not centred on zero.", { dc: dec(m.level.dc, 3) }), tone: "warning" });
  return out;
}

function stereoInsights(m) {
  if (!m.stereo) return [];
  if (m.stereo.identical) return [{ text: tr("Both channels are identical: this is mono stored as stereo."), tone: "info" }];
  if (m.stereo.correlation < 0) return [{ text: tr("The channels are largely out of phase and will partly cancel in mono."), tone: "warning" }];
  return [];
}

function spectrumText(m) {
  const peaks = m.spec.peaks;
  const vars = { centroid: kHz(m.spec.centroid), pitch: pitchText(m) };
  if (isPureTone(m)) return tr("A single tone dominates: {pitch}; spectral centroid {centroid}.", vars);
  if (isDominantTone(m)) return tr("A dominant tone at {pitch} carries {share}% of the energy; the rest is spread over other frequencies; spectral centroid {centroid}.", { ...vars, share: toneShare(m) });
  if (peaks.length > 1) return tr("Strongest frequencies: {tones}; spectral centroid {centroid}.", { ...vars, tones: tonesText(m) });
  if (peaks.length === 1) return tr("Strongest frequency: {pitch}; spectral centroid {centroid}.", vars);
  return m.spec.noiseLike ? tr("No single frequency stands out: noise-like or a dense mix; spectral centroid {centroid}.", vars) : null;
}

function spectrumInsights(m) {
  const text = spectrumText(m);
  return text ? [{ text, tone: "info" }] : [];
}

function edgeText(e) {
  const vars = { lead: seconds(e.lead), trail: seconds(e.trail) };
  if (e.lead >= 0.5 && e.trail >= 0.5) return tr("{lead} of silence at the start and {trail} at the end: it can be trimmed.", vars);
  if (e.lead >= 0.5) return tr("{lead} of silence at the start: it can be trimmed.", vars);
  return e.trail >= 0.5 ? tr("{trail} at the end: it can be trimmed.", vars) : null;
}

function edgeInsights(m) {
  const e = m.edges;
  if (!e || m.sampled || e.all) return [];
  const text = edgeText(e);
  return text ? [{ text, tone: "info" }] : [];
}

function bandwidthInsight(m) {
  const bw = m.spec.bandwidth;
  const nyquist = m.sampleRate / 2;
  if (!bw || m.spec.peaks.length === 1 || bw > nyquist * 0.8) return [];
  return [{ text: tr("No energy above about {freq} although the sample rate allows {nyquist}: typical of lossy encoding or a low-pass filter.", { freq: kHz(bw), nyquist: kHz(nyquist) }), tone: "info" }];
}

function coverageInsights(m, header) {
  const out = [];
  if (m.sampled) out.push({ text: tr("Too large to decode whole: levels, loudness and spectrum come from {count} windows of {sec} s ({share}% of the audio). Duration and bitrate are exact.", { count: m.sampled.count, sec: m.sampled.windowSec, share: dec(m.sampled.share * 100, 1) }), tone: "warning" });
  if (m.truncated) out.push({ text: tr("The file ends before its declared length: the header says {declared}, {decoded} could be decoded.", { declared: fmtSeconds(m.truncated.declared), decoded: fmtSeconds(m.durationSec) }), tone: "warning" });
  const tags = (header && header.tags) || {};
  if (tags.Title) out.push({ text: taggedText(tags), tone: "good" });
  return out;
}

function taggedText(tags) {
  const title = defang(tags.Title);
  return tags.Artist ? tr("Tagged as \"{title}\" by {artist}.", { title, artist: defang(tags.Artist) }) : tr("Tagged as \"{title}\".", { title });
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

function tonalSection(m) {
  const data = m.tonal.filter((d) => d.value > 0);
  return section("donut", "aud-tonal", tr("Tonal balance"), { span: 4, data, subtitle: tr("Share of the signal's energy per band"), ...donutCentre(data, tr("of energy"), bandCaption) });
}

function decodedStory(m, header, sampleRate) {
  return [
    section("kpis", "aud-kpis", tr("At a glance"), { span: 12, items: kpiItems(m, header, sampleRate) }),
    waveformSection(m),
    spectrogramSection(m),
    section("bar", "aud-spectrum", tr("Spectrum"), {
      subtitle: tr("Energy per frequency band (log-spaced bands)"), orientation: "v", span: 8, valueLabel: tr("dB above a floor 60 dB below the loudest band"), data: m.bars, focus: spectrumFocus(m.bars),
    }),
    tonalSection(m),
    section("keyvalue", "aud-format", tr("Format and tags"), { span: 6, pairs: tagPairs(header, sampleRate, m) }),
  ];
}

// ---------------------------------------------------------------- header-only story (no decoded samples)

/** Why no samples were decoded, in words that name the real cause. */
export function reasonText(reason, info) {
  if (reason && reason.kind === "size") return tr("This {label} is larger than the {limit} MB this report decodes in memory, so waveform, loudness and spectrum are left out. Everything below comes from the file header.", { label: tr(info.label), limit: reason.limitMb });
  if (reason && reason.kind === "length") return tr("This audio is longer than {minutes} minutes, which is more than this report decodes in memory, so waveform, loudness and spectrum are left out. Everything below comes from the file header.", { minutes: MAX_DECODE_SECONDS / 60 });
  return tr("The browser's audio decoder could not read this file, so waveform, loudness and spectrum are left out instead of guessed.");
}

async function headerOnlyStory(file, header, info, ctx) {
  const f = await computeDna(file, fileInfoOf(file), { detected: info, onProgress: ctx.onProgress, signal: ctx.signal });
  const items = [{ label: tr("Duration"), value: header.durationSec ? fmtDuration(header.durationSec) : tr("unknown") }, { label: tr("File size"), value: humanBytes(file.size) }];
  if (header.sampleRate) items.push({ label: tr("Sample rate"), value: kHz(header.sampleRate) });
  if (header.channels) items.push({ label: tr("Channels"), value: channelWord(header.channels) });
  if (header.bitrate) items.push({ label: tr("Bitrate"), value: Math.round(header.bitrate / 1000), unit: "kbps", hint: tr("file size over header duration") });
  const entropy = dnaParts.entropyLineSection(f);
  return [
    section("kpis", "aud-kpis", tr("From the file header"), { span: 12, items }),
    section("keyvalue", "aud-format", tr("Format and tags"), { span: 6, pairs: tagPairs(header, header.sampleRate || 0, null) }),
    { ...entropy, id: "aud-entropy", span: 12 },
  ];
}

function headerOnlyHeadline(header, info) {
  const format = tr(info.label);
  const label = withArticle(header.durationSec ? tr("{duration} {label}", { duration: fmtSeconds(header.durationSec), label: format }) : format);
  const parts = [header.codec, header.sampleRate ? kHz(header.sampleRate) : "", header.channels ? channelInSentence(header.channels) : ""].filter(Boolean);
  return parts.length ? tr("{label} ({parts}). Its waveform was not measured, so this report stays with the facts from the header.", { label, parts: listJoin(parts) }) : tr("{label}. Its waveform was not measured, so this report stays with the facts from the header.", { label });
}

function headerOnlyProfile(file, header, info, story, reason) {
  const named = fileInfoOf(file);
  return {
    kind: "audio", title: named.name, subtitle: `${tr(info.label)} · ${header.durationSec ? fmtDuration(header.durationSec) : humanBytes(file.size)}`,
    headline: headerOnlyHeadline(header, info),
    insights: [{ text: reasonText(reason, info), tone: "warning" }],
    heroSection: "aud-entropy", tabs: [{ id: "story", title: tr("Overview"), sections: story }],
    notes: [tr("The numbers above come straight from the container header; nothing was decoded.")],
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
  return analyzeBinary(file, ctx, info, { kind: "audio", notes: [tr("This browser could not decode {label}.", { label: tr(info.label) })] });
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

const VIA_NOTES = {
  "Web Audio decoder": msg("Decoded with the Web Audio decoder."),
  "built-in WAV reader": msg("Decoded with the built-in WAV reader."),
};

function audioNotes(m, decoded) {
  const notes = [tr("Loudness is approximate (ITU-R BS.1770 K-weighting with gating, without true-peak or loudness range).")];
  notes.push(m.spec.peaks.length ? tr("The strongest frequencies are spectral peaks, not a melody detector.") : tr("No pitch is given because no spectral peak stands out clearly from its surroundings."));
  if (m.sampled) notes.push(tr("Only {count} windows of {sec} s were read and measured ({share}% of the audio): peak, loudness, silence share, spectrum and waveform are therefore estimates for the whole file. Duration and bitrate come from the header.", { count: m.sampled.count, sec: m.sampled.windowSec, share: dec(m.sampled.share * 100, 1) }));
  if (m.truncated) notes.push(tr("The header declares {declared} but the file holds {actual} of audio, so it is cut off. The bitrate is left out because it would mix the full length with a partial file.", { declared: fmtSeconds(m.truncated.declared), actual: fmtSeconds(m.durationSec) }));
  return [...notes, tr(VIA_NOTES[decoded.via])];
}

/** @returns {Promise<object>} PartialProfile for an audio file */
export async function analyzeAudio(file, ctx = {}, info = {}) {
  const named = fileInfoOf(file);
  if (ctx.onProgress) ctx.onProgress(0.1, tr("Reading audio"), { bytes: file.size });
  const { whole, bytes } = await readAudioBytes(file, info);
  const header = await audioHeader(file, bytes, info.family);
  if (ctx.onProgress) ctx.onProgress(0.3, tr("Decoding audio"));
  const { decoded, reason } = await decodeAudio(file, bytes, header, info, whole);
  if (!hasSamples(decoded)) return audioFallback(file, header, info, ctx, reason);
  if (ctx.onProgress) ctx.onProgress(0.6, tr("Measuring audio"), { samples: decoded.channels[0].length * decoded.channels.length });
  const m = measureDecoded(decoded);
  m.truncated = decoded.sampled ? null : truncationOf(header, m.durationSec);
  return {
    kind: "audio", title: named.name, subtitle: `${tr(info.label)} · ${fmtDuration(m.durationSec)} · ${kHz(decoded.sampleRate)} · ${channelWord(m.channelCount)}`,
    headline: headlineFor(m, header), insights: insightsFor(m, header), heroSection: "aud-waveform",
    tabs: [{ id: "story", title: tr("Overview"), sections: decodedStory(m, header, decoded.sampleRate) }],
    notes: audioNotes(m, decoded),
  };
}
