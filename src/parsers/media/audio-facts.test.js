// Audio facts: true durations above the decode limit, honest failure reasons, pitch claims and the headline wording.
import { describe, it, expect } from "vitest";
import { analyzeMedia } from "../media.js";
import { analyzeAudio, reasonText } from "./audio.js";
import { detectKind } from "../../core/detect.js";
import { wavHeader } from "./wav.js";
import { measureAudio } from "./audio.js";
import { spectralPeaks, dominantFrequency } from "./fft.js";
import { round } from "./util.js";
import { sine, noise, enc, virtualFile, wavFile, concat, le32 } from "./testkit.js";

const file = (bytes, name) => new File([bytes], name);
const detect = (bytes, name) => detectKind(file(bytes, name), bytes.subarray(0, 65536));
const sectionOf = (partial, id) => partial.tabs.flatMap((t) => t.sections).find((s) => s.id === id);
const kpi = (partial, id, label) => sectionOf(partial, id).items.find((i) => i.label === label);

function whiteNoise(seconds, rate = 44100) {
  const raw = noise(Math.round(seconds * rate), 11);
  return Float32Array.from(raw, (v) => (v / 255 - 0.5) * 0.8);
}

/** A 16-bit stereo 44.1 kHz WAV of any length, produced on demand: a 440 Hz sine in the left channel, a 660 Hz sine in the right. */
function virtualWav(seconds) {
  const dataSize = seconds * 176400;
  const head = new Uint8Array(44);
  const dv = new DataView(head.buffer);
  head.set(enc("RIFF")); dv.setUint32(4, 36 + dataSize, true); head.set(enc("WAVEfmt "), 8); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 2, true); dv.setUint32(24, 44100, true); dv.setUint32(28, 176400, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  head.set(enc("data"), 36); dv.setUint32(40, dataSize, true);
  const fill = (start, end) => {
    const out = new Uint8Array(end - start);
    const view = new DataView(out.buffer);
    for (let pos = Math.max(start, 44); pos < end - 1; pos += 2) {
      const frame = Math.floor((pos - 44) / 4);
      const left = (pos - 44) % 4 === 0;
      view.setInt16(pos - start, Math.round(Math.sin((2 * Math.PI * (left ? 440 : 660) * frame) / 44100) * 8000), true);
    }
    for (let i = start; i < Math.min(end, 44); i += 1) out[i - start] = head[i];
    return out;
  };
  return virtualFile(44 + dataSize, "long.wav", fill, "audio/wav");
}

describe("a WAV above the decode limit keeps its true duration", () => {
  it("wavHeader takes the duration from the data chunk, not from the slice it was given", () => {
    const head = wavFile([sine(440, 1)]).subarray(0, 44);
    new DataView(head.buffer, head.byteOffset).setUint32(40, 211680000, true);
    expect(wavHeader(head, 211680044).durationSec).toBeCloseTo(2400, 0); // mono 16-bit: 2 bytes per frame
    expect(wavHeader(head, 211680044).declaredDurationSec).toBeCloseTo(2400, 0);
    expect(wavHeader(head).durationSec).toBeLessThan(0.01); // the slice alone proves nothing about the file
  });

  it("a 20 minute stereo WAV reports 20:00 and says how it was measured", async () => {
    const wav = virtualWav(1200);
    expect(wav.size).toBe(211680044);
    const partial = await analyzeAudio(wav, {}, { family: "wav", label: "WAV audio", kind: "audio" });
    expect(kpi(partial, "aud-kpis", "Duration").value).toBe("20:00");
    expect(partial.headline).toMatch(/20:00/);
    expect(partial.headline).toMatch(/48 windows/);
    expect(partial.headline).not.toMatch(/11\.9/);
    expect(partial.insights[0]).toMatchObject({ tone: "warning" });
    expect(partial.insights[0].text).toMatch(/48 windows of 1 s/);
    expect(partial.notes.join(" ")).toMatch(/estimates for the whole file/);
    expect(kpi(partial, "aud-kpis", "Bitrate").value).toBe(1411);
    const wave = sectionOf(partial, "aud-waveform");
    const xs = wave.series[0].points.map((p) => p.x);
    expect(Math.max(...xs)).toBeGreaterThan(1190);
    expect(Math.min(...xs)).toBeLessThan(1);
  }, 30000);
});

describe("honest reasons, no invented lengths", () => {
  it("names the real reason when decoding was skipped", () => {
    const info = { label: "MP3 audio" };
    expect(reasonText({ kind: "size", limitMb: 48 }, info)).toMatch(/larger than the 48 MB this report decodes/);
    expect(reasonText({ kind: "length" }, info)).toMatch(/longer than 45 minutes/);
    expect(reasonText({ kind: "decoder" }, info)).toMatch(/decoder could not read/);
    expect(reasonText({ kind: "size", limitMb: 48 }, info)).not.toMatch(/not possible in this browser/);
  });

  it("a WAV that ends before its declared length is flagged and drops the bitrate", async () => {
    const full = wavFile([sine(440, 2)]);
    const cut = full.subarray(0, 44 + 44100 * 2 * 0.5);
    const partial = await analyzeMedia(file(cut, "cut.wav"), {}, detect(cut, "cut.wav"));
    expect(partial.insights.some((i) => /ends before its declared length/.test(i.text) && /2\.00 s/.test(i.text))).toBe(true);
    expect(partial.notes.join(" ")).toMatch(/cut off/);
    expect(sectionOf(partial, "aud-kpis").items.some((i) => i.label === "Bitrate")).toBe(false);
  });

  it("digital silence is -inf, never -120 dBFS, and no value is negative zero", async () => {
    const silent = wavFile([new Float32Array(44100 * 2)]);
    const partial = await analyzeMedia(file(silent, "silent.wav"), {}, detect(silent, "silent.wav"));
    expect(kpi(partial, "aud-kpis", "Peak").value).toBe("-inf");
    expect(kpi(partial, "aud-kpis", "RMS level").value).toBe("-inf");
    const dc = sectionOf(partial, "aud-format").pairs.find((p) => p.k === "DC offset").v;
    expect(Object.is(dc, -0)).toBe(false);
    expect(Object.is(round(-0.0004, 2), 0)).toBe(true);
  });

  it("the tonal balance adds up to exactly 100 and carries a unit", async () => {
    const wav = wavFile([sine(500, 1), sine(800, 1)].map((s) => s.map((v) => v * 0.5)));
    const partial = await analyzeMedia(file(wav, "tones.wav"), {}, detect(wav, "tones.wav"));
    const donut = sectionOf(partial, "aud-tonal");
    expect(Math.round(donut.data.reduce((n, d) => n + d.value, 0) * 10) / 10).toBe(100);
    expect(donut.centerLabel).toBe("of energy");
    const corr = sectionOf(partial, "aud-format").pairs.find((p) => p.k === "Stereo correlation").v;
    expect(corr).not.toMatch(/1 = mono/);
  });
});

describe("pitch claims need a prominent peak", () => {
  it("white noise has no pitch and no 'heavily compressed' verdict", () => {
    const m = measureAudio([whiteNoise(5)], 44100);
    expect(m.spec.peaks).toEqual([]);
    expect(m.spec.noiseLike).toBe(true);
  });

  it("two equal tones are reported as two tones, one tone as a pure tone", async () => {
    const two = new Float32Array(44100 * 4);
    two.set(sine(500, 2).subarray(0, 44100 * 2), 0);
    two.set(sine(800, 2).subarray(0, 44100 * 2), 44100 * 2);
    const bytes = wavFile([two]);
    const partial = await analyzeMedia(file(bytes, "two.wav"), {}, detect(bytes, "two.wav"));
    expect(partial.headline).toMatch(/mix of 2 tones/);
    expect(partial.headline).not.toMatch(/pure tone/);
    expect(partial.insights.some((i) => /Strongest frequencies/.test(i.text) && /500/.test(i.text) && /800/.test(i.text))).toBe(true);
    const one = wavFile([sine(440, 3)]);
    const single = await analyzeMedia(file(one, "one.wav"), {}, detect(one, "one.wav"));
    expect(single.headline).toMatch(/pure tone at (439|440)/);
  });

  it("a band-edge bin is counted once", () => {
    const peaks = spectralPeaks(Float64Array.from({ length: 2049 }, (_, k) => (k === 100 ? 1 : 1e-6)), 44100, 4096);
    expect(peaks[0].prominenceDb).toBeGreaterThan(40);
    expect(dominantFrequency(new Float64Array(2049), 44100, 4096)).toBe(null);
  });
});

describe("the headline names tags as title and artist", () => {
  const tagChunk = (id, text) => {
    const payload = enc(text.length % 2 ? `${text}\0` : text);
    return concat(enc(id), le32(text.length + (text.length % 2)), payload);
  };
  const tagged = (tags) => {
    const body = concat(enc("INFO"), ...tags.map(([id, text]) => tagChunk(id, text)));
    return concat(wavFile([sine(440, 3)]), enc("LIST"), le32(body.length), body);
  };

  it("reads as a title by an artist, then the measurements", async () => {
    const bytes = tagged([["INAM", "Test Tone"], ["IART", "Reviewer"]]);
    const partial = await analyzeMedia(file(bytes, "tone.wav"), {}, detect(bytes, "tone.wav"));
    expect(partial.headline).toMatch(/^"Test Tone" by Reviewer: 3\.00 s of mono audio/);
    expect(partial.headline).not.toMatch(/^Reviewer:/);
  });

  it("without an artist the title stands alone, without a title there is no label", async () => {
    const titled = tagged([["INAM", "Test Tone"]]);
    const one = await analyzeMedia(file(titled, "a.wav"), {}, detect(titled, "a.wav"));
    expect(one.headline).toMatch(/^"Test Tone": 3\.00 s of mono audio/);
    const artistOnly = tagged([["IART", "Reviewer"]]);
    const two = await analyzeMedia(file(artistOnly, "b.wav"), {}, detect(artistOnly, "b.wav"));
    expect(two.headline).toMatch(/^3\.00 s of mono audio/);
  });
});
