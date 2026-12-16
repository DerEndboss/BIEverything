// Radix-2 FFT and spectrum helpers, no dependencies.

/** In-place complex FFT; re/im are Float64Array of a power-of-two length. */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k += 1) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

const hannCache = new Map();
function hann(n) {
  if (!hannCache.has(n)) hannCache.set(n, Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))));
  return hannCache.get(n);
}

/** Power spectrum (size/2+1 bins, amplitude^2 scaled so a full-scale sine peaks near 0.25*size^2... relative use only). */
export function powerSpectrum(samples, start, size, re = new Float64Array(size), im = new Float64Array(size)) {
  const w = hann(size);
  for (let i = 0; i < size; i += 1) {
    const s = start + i < samples.length ? samples[start + i] : 0;
    re[i] = s * w[i];
    im[i] = 0;
  }
  fft(re, im);
  const out = new Float64Array(size / 2 + 1);
  for (let k = 0; k <= size / 2; k += 1) out[k] = (re[k] * re[k] + im[k] * im[k]) / (size * size);
  return out;
}

/** Mean power spectrum over up to `maxFrames` evenly spread windows. */
export function averagedSpectrum(samples, size = 4096, maxFrames = 160) {
  const avg = new Float64Array(size / 2 + 1);
  const available = Math.max(1, samples.length - size);
  const frames = Math.max(1, Math.min(maxFrames, Math.floor(available / (size / 2)) + 1));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let f = 0; f < frames; f += 1) {
    const start = frames === 1 ? 0 : Math.floor((f * available) / (frames - 1));
    const p = powerSpectrum(samples, start, size, re, im);
    for (let k = 0; k < p.length; k += 1) avg[k] += p[k] / frames;
  }
  return avg;
}

function interpolate(power, k, binHz) {
  const a = Math.log(power[k - 1] + 1e-30);
  const b = Math.log(power[k] + 1e-30);
  const c = Math.log(power[k + 1] + 1e-30);
  const denom = a - 2 * b + c;
  const shift = denom === 0 ? 0 : (0.5 * (a - c)) / denom;
  return (k + Math.max(-0.5, Math.min(0.5, shift))) * binHz;
}

/** How far a bin stands above its surroundings, in dB. Noise sits near 0-4 dB, a tone far above 20 dB. */
function prominenceDb(power, k) {
  const reach = Math.max(8, Math.round(k * 0.6));
  const around = [];
  for (let i = Math.max(1, k - reach); i <= Math.min(power.length - 1, k + reach); i += 1) if (Math.abs(i - k) > 3) around.push(power[i]);
  if (around.length < 4) return Infinity;
  around.sort((x, y) => x - y);
  return 10 * Math.log10((power[k] + 1e-30) / (around[Math.floor(around.length / 2)] + 1e-30));
}

function localMaxima(power, from, to) {
  const maxima = [];
  for (let k = from; k <= to; k += 1) if (power[k] > 1e-14 && power[k] >= power[k - 1] && power[k] > power[k + 1]) maxima.push(k);
  return maxima.sort((x, y) => power[y] - power[x]);
}

/**
 * Strongest spectral peaks in [lo, hi] Hz, strongest first: [{freq, power, prominenceDb}].
 * Peaks closer than `gap` bins to a stronger one are leakage and skipped. Silence returns [].
 */
export function spectralPeaks(power, sampleRate, size, { lo = 30, hi = 5000, count = 3, gap = 8 } = {}) {
  const binHz = sampleRate / size;
  const from = Math.max(1, Math.ceil(lo / binHz));
  const to = Math.min(power.length - 2, Math.floor(Math.min(hi, sampleRate / 2) / binHz));
  const bins = [];
  for (const k of localMaxima(power, from, to)) {
    if (bins.length >= count) break;
    if (bins.every((other) => Math.abs(other - k) > gap)) bins.push(k);
  }
  return bins.map((k) => ({ freq: interpolate(power, k, binHz), power: power[k], prominenceDb: prominenceDb(power, k) }));
}

/** Peak frequency in [lo, hi] Hz with parabolic interpolation. Returns {freq, power} or null for silence. */
export function dominantFrequency(power, sampleRate, size, lo = 30, hi = 5000) {
  const top = spectralPeaks(power, sampleRate, size, { lo, hi, count: 1 })[0];
  return top ? { freq: top.freq, power: top.power } : null;
}

const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
/** 440 -> {name:"A4", cents:0} */
export function noteOf(freq) {
  if (!(freq > 0)) return null;
  const midi = 69 + 12 * Math.log2(freq / 440);
  const nearest = Math.round(midi);
  return { name: `${NOTES[((nearest % 12) + 12) % 12]}${Math.floor(nearest / 12) - 1}`, cents: Math.round((midi - nearest) * 100) };
}

/** Log-spaced band edges between lo and hi (count+1 edges). */
export function logEdges(lo, hi, count) {
  return Array.from({ length: count + 1 }, (_, i) => lo * (hi / lo) ** (i / count));
}

/** Sum power into bands given by edges (Hz): a bin belongs to the band that holds its centre frequency, so wide bands never share a bin. */
export function bandEnergy(power, sampleRate, size, edges) {
  const binHz = sampleRate / size;
  const out = new Float64Array(edges.length - 1);
  for (let b = 0; b < out.length; b += 1) {
    const from = Math.max(1, Math.ceil(edges[b] / binHz));
    const to = Math.min(power.length - 1, Math.max(from, Math.ceil(edges[b + 1] / binHz) - 1));
    for (let k = from; k <= to; k += 1) out[b] += power[k];
  }
  return out;
}
