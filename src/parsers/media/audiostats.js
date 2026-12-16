// Audio measurements on decoded PCM (Float32Array per channel). Pure functions, no Web Audio needed.
import { fin, round, dec, clamp, percentSplit1 } from "./util.js";
import { tr, msg } from "../../i18n/core.js";
import { averagedSpectrum, powerSpectrum, spectralPeaks, noteOf, logEdges, bandEnergy } from "./fft.js";

export const toDb = (x) => (x > 1e-10 ? 20 * Math.log10(x) : -200);

export function mixMono(channels) {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i += 1) out[i] += ch[i] / channels.length;
  return out;
}

/** Peak, RMS, clipped sample count and DC offset across all channels. */
export function levelStats(channels) {
  let peak = 0; let sumSq = 0; let sum = 0; let clipped = 0; let count = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i += 1) {
      const v = ch[i];
      const a = Math.abs(v);
      if (a > peak) peak = a;
      if (a >= 0.9995) clipped += 1;
      sumSq += v * v; sum += v; count += 1;
    }
  }
  const rms = count ? Math.sqrt(sumSq / count) : 0;
  return { peak, rms, clipped, dc: count ? sum / count : 0, peakDb: toDb(peak), rmsDb: toDb(rms), crestDb: peak > 0 && rms > 0 ? toDb(peak) - toDb(rms) : 0, samples: count };
}

/** Peak and RMS envelope reduced to `points` buckets: [{t, peak, rms}]. */
export function envelope(mono, sampleRate, points = 600) {
  const n = mono.length;
  const count = Math.max(1, Math.min(points, n));
  const out = [];
  for (let p = 0; p < count; p += 1) {
    const a = Math.floor((p * n) / count);
    const b = Math.max(a + 1, Math.floor(((p + 1) * n) / count));
    let peak = 0; let sq = 0;
    for (let i = a; i < b && i < n; i += 1) { const v = Math.abs(mono[i]); if (v > peak) peak = v; sq += v * v; }
    out.push({ t: round(((a + b) / 2) / sampleRate, 3), peak: round(peak, 4), rms: round(Math.sqrt(sq / (b - a)), 4) });
  }
  return out;
}

/** Share of 50 ms windows quieter than the threshold (dBFS RMS). */
export function silenceRatio(mono, sampleRate, thresholdDb = -50, windowSec = 0.05) {
  const win = Math.max(1, Math.round(sampleRate * windowSec));
  let quiet = 0; let total = 0;
  for (let i = 0; i < mono.length; i += win) {
    let sq = 0;
    const end = Math.min(mono.length, i + win);
    for (let j = i; j < end; j += 1) sq += mono[j] * mono[j];
    total += 1;
    if (toDb(Math.sqrt(sq / (end - i))) < thresholdDb) quiet += 1;
  }
  return total ? quiet / total : 1;
}

// ---- BS.1770 style loudness (K-weighting + gating). "LUFS-ish": no true-peak or loudness-range parts.

function shelfCoefficients(fs) {
  const f0 = 1681.974450955533; const G = 3.999843853973347; const Q = 0.7071752369554196;
  const K = Math.tan((Math.PI * f0) / fs);
  const Vh = 10 ** (G / 20);
  const Vb = Vh ** 0.4996667741545416;
  const a0 = 1 + K / Q + K * K;
  return { b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
}

function highPassCoefficients(fs) {
  const f0 = 38.13547087602444; const Q = 0.5003270373238773;
  const K = Math.tan((Math.PI * f0) / fs);
  const a0 = 1 + K / Q + K * K;
  return { b: [1, -2, 1], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
}

/** Mean-square per 100 ms hop for one channel after K-weighting (both filters run in one pass, no big temporary arrays). */
function hopEnergies(ch, fs) {
  const s = shelfCoefficients(fs);
  const h = highPassCoefficients(fs);
  const hop = Math.max(1, Math.round(fs * 0.1));
  const out = [];
  let ax1 = 0; let ax2 = 0; let ay1 = 0; let ay2 = 0; let bx1 = 0; let bx2 = 0; let by1 = 0; let by2 = 0;
  let acc = 0; let n = 0;
  for (let i = 0; i < ch.length; i += 1) {
    const x = ch[i];
    const y = s.b[0] * x + s.b[1] * ax1 + s.b[2] * ax2 - s.a[0] * ay1 - s.a[1] * ay2;
    ax2 = ax1; ax1 = x; ay2 = ay1; ay1 = y;
    const z = h.b[0] * y + h.b[1] * bx1 + h.b[2] * bx2 - h.a[0] * by1 - h.a[1] * by2;
    bx2 = bx1; bx1 = y; by2 = by1; by1 = z;
    acc += z * z;
    n += 1;
    if (n === hop) { out.push(acc / hop); acc = 0; n = 0; }
  }
  return out;
}

const lufs = (z) => -0.691 + 10 * Math.log10(z);

/** Integrated loudness in LUFS (approximate), or null when the audio is too short or silent. */
export function integratedLoudness(channels, fs) {
  const perChannel = channels.slice(0, 6).map((c, i) => ({ hops: hopEnergies(c, fs), g: i < 2 ? 1 : 1.41 }));
  const hops = Math.min(...perChannel.map((p) => p.hops.length));
  if (!hops) return null;
  const sum = (idx) => perChannel.reduce((s, p) => s + p.g * p.hops[idx], 0);
  const blocks = [];
  for (let i = 0; i + 4 <= hops; i += 1) blocks.push((sum(i) + sum(i + 1) + sum(i + 2) + sum(i + 3)) / 4);
  if (blocks.length === 0) blocks.push(Array.from({ length: hops }, (_, i) => sum(i)).reduce((a, b) => a + b, 0) / hops);
  const loud = blocks.filter((z) => z > 0 && lufs(z) > -70);
  if (!loud.length) return null;
  const gate = lufs(loud.reduce((a, b) => a + b, 0) / loud.length) - 10;
  const kept = loud.filter((z) => lufs(z) > gate);
  return fin(kept.length ? lufs(kept.reduce((a, b) => a + b, 0) / kept.length) : null, null);
}

/** A spectral peak must stand this far above its surroundings before the report names a pitch. */
const PEAK_PROMINENCE_DB = 8;
/** A second peak with at least this share of the strongest one's power means "not a single tone". */
const SECOND_TONE_SHARE = 0.1;

const withNote = (p) => ({ freq: p.freq, power: p.power, prominenceDb: p.prominenceDb, note: noteOf(p.freq) });

/**
 * Highest frequency that still carries energy: the top edge of the last of 48 log-spaced bands within 70 dB of the loudest band.
 * Returns null when the spectrum is silent.
 */
export function effectiveBandwidth(power, sampleRate, size) {
  const edges = logEdges(40, sampleRate / 2, 48);
  const energy = bandEnergy(power, sampleRate, size, edges);
  const top = Math.max(...energy);
  if (!(top > 0)) return null;
  let last = -1;
  energy.forEach((e, i) => { if (10 * Math.log10(e / top + 1e-30) > -70) last = i; });
  return last < 0 ? null : edges[last + 1];
}

/** Prominent tones among the spectral peaks (strongest first); [] when nothing stands out from its surroundings. */
function prominentTones(found) {
  const strongest = found[0];
  if (!strongest || strongest.prominenceDb < PEAK_PROMINENCE_DB) return [];
  const keep = (p) => p.prominenceDb >= PEAK_PROMINENCE_DB && p.power >= strongest.power * SECOND_TONE_SHARE;
  return found.filter(keep).slice(0, 3).map(withNote);
}

/** Share of the total energy within three bins of a frequency. */
function energyShareAround(power, freq, binHz, total) {
  if (!(total > 0)) return 0;
  const centre = Math.round(freq / binHz);
  let share = 0;
  for (let k = Math.max(1, centre - 3); k <= Math.min(power.length - 1, centre + 3); k += 1) share += power[k] / total;
  return share;
}

/**
 * Pitch and spectral summaries from the averaged spectrum.
 * `peaks` are the prominent tones (strongest first); empty means noise-like or a dense mix with no clear pitch.
 */
export function spectrumSummary(mono, sampleRate, size = 4096) {
  const power = averagedSpectrum(mono, size);
  const found = spectralPeaks(power, sampleRate, size, { count: 4 });
  const peaks = prominentTones(found);
  let total = 0; let weighted = 0;
  const binHz = sampleRate / size;
  for (let k = 1; k < power.length; k += 1) { total += power[k]; weighted += power[k] * k * binHz; }
  return {
    power, size, peaks, dominant: peaks[0] ? { freq: peaks[0].freq, note: peaks[0].note } : null, noiseLike: found.length > 0 && peaks.length === 0,
    centroid: total > 0 ? weighted / total : 0, peakShare: peaks[0] ? energyShareAround(power, peaks[0].freq, binHz, total) : 0, bandwidth: effectiveBandwidth(power, sampleRate, size),
  };
}

/** Seconds of silence (below `thresholdDb`) at the very start and very end of the file, in 50 ms steps. */
export function edgeSilence(mono, sampleRate, thresholdDb = -50, windowSec = 0.05) {
  const win = Math.max(1, Math.round(sampleRate * windowSec));
  const quiet = (from) => {
    let sq = 0;
    const end = Math.min(mono.length, from + win);
    for (let j = from; j < end; j += 1) sq += mono[j] * mono[j];
    return end > from && toDb(Math.sqrt(sq / (end - from))) < thresholdDb;
  };
  let lead = 0;
  while (lead * win < mono.length && quiet(lead * win)) lead += 1;
  if (lead * win >= mono.length) return { lead: mono.length / sampleRate, trail: 0, all: true };
  let trail = 0;
  while (trail * win < mono.length && quiet(Math.max(0, mono.length - (trail + 1) * win))) trail += 1;
  return { lead: (lead * win) / sampleRate, trail: (trail * win) / sampleRate, all: false };
}

// [label, caption for the centre of the donut, from Hz, to Hz]
const BALANCE_BANDS = [
  [msg("Sub-bass (below 60 Hz)"), msg("below 60 Hz"), 20, 60],
  [msg("Bass (60-250 Hz)"), msg("in 60-250 Hz"), 60, 250],
  [msg("Low mids (250-500 Hz)"), msg("in 250-500 Hz"), 250, 500],
  [msg("Mids (0.5-2 kHz)"), msg("in 0.5-2 kHz"), 500, 2000],
  [msg("Upper mids (2-4 kHz)"), msg("in 2-4 kHz"), 2000, 4000],
  [msg("Highs (4-20 kHz)"), msg("in 4-20 kHz"), 4000, 20000],
];

/** Caption for the band that carries this (displayed) label. */
export function bandCaption(d) {
  const band = BALANCE_BANDS.find(([label]) => tr(label) === d.label);
  return band ? tr(band[1]) : d.label;
}

/** Energy share per broad tonal band in % of the total (one decimal, adding up to exactly 100 unless the file is silent). */
export function tonalBalance(power, sampleRate, size) {
  const nyq = sampleRate / 2;
  const energies = BALANCE_BANDS.map(([, , lo, hi]) => bandEnergy(power, sampleRate, size, [Math.min(lo, nyq), Math.min(hi, nyq)])[0]);
  const shares = percentSplit1(energies);
  return BALANCE_BANDS.map(([label], i) => ({ label: tr(label), value: shares[i] }));
}

function bandLabel(hz) {
  return hz >= 1000 ? `${dec(hz / 1000, hz >= 10000 ? 0 : 1)} kHz` : `${Math.round(hz)} Hz`;
}

/** Log-spaced spectrum bars: [{label, value}] in dB above a floor 60 dB below the loudest band. */
export function spectrumBars(power, sampleRate, size, bands = 32) {
  const hi = Math.min(20000, sampleRate / 2);
  const edges = logEdges(20, hi, bands);
  const energy = bandEnergy(power, sampleRate, size, edges);
  const db = Array.from(energy, (e) => 10 * Math.log10(e + 1e-20));
  const top = Math.max(...db);
  return db.map((d, i) => ({ label: `${bandLabel(edges[i])}`, value: round(clamp(d - (top - 60), 0, 60), 1) }));
}

/** Spectrogram heatmap rows (high to low frequency) x time columns, values 0-100 scaled to an 80 dB range. */
export function spectrogram(mono, sampleRate, cols = 48, rows = 24, size = 2048) {
  const hi = Math.min(20000, sampleRate / 2);
  const edges = logEdges(40, hi, rows);
  const frames = [];
  let top = -Infinity;
  for (let c = 0; c < cols; c += 1) {
    const start = Math.max(0, Math.floor(((c + 0.5) * mono.length) / cols) - size / 2);
    const p = powerSpectrum(mono, start, size);
    const e = Array.from(bandEnergy(p, sampleRate, size, edges), (v) => 10 * Math.log10(v + 1e-20));
    top = Math.max(top, ...e);
    frames.push(e);
  }
  const values = [];
  for (let r = rows - 1; r >= 0; r -= 1) values.push(frames.map((f) => round(clamp(((f[r] - (top - 80)) / 80) * 100, 0, 100), 0)));
  return { values, rowLabels: Array.from({ length: rows }, (_, i) => bandLabel(Math.sqrt(edges[rows - 1 - i] * edges[rows - i]))), edges };
}

/** Correlation (-1..1) between left and right plus the level balance in dB (positive = louder left). */
export function stereoStats(left, right) {
  let sl = 0; let sr = 0; let slr = 0;
  const n = Math.min(left.length, right.length);
  for (let i = 0; i < n; i += 1) { sl += left[i] * left[i]; sr += right[i] * right[i]; slr += left[i] * right[i]; }
  const denom = Math.sqrt(sl * sr);
  return { correlation: denom > 0 ? slr / denom : 0, balanceDb: sl > 0 && sr > 0 ? 10 * Math.log10(sl / sr) : 0, identical: denom > 0 && slr / denom > 0.9999 && Math.abs(sl - sr) < 1e-9 * (sl + sr) };
}
