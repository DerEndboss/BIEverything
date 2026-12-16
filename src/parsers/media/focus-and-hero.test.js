// Hero sections, focus marks, donut centres and swatch strips of the media reports.
import { describe, it, expect } from "vitest";
import { analyzeMedia } from "../media.js";
import { fileDna } from "../dna.js";
import { detectKind } from "../../core/detect.js";
import { BYTE_CLASSES } from "./bytes.js";
import { measureAudio, spectrumFocus } from "./audio.js";
import { frameSwatches } from "./video.js";
import { peakGroup } from "../dna.js";
import { shareText, donutCentre, heroId } from "./util.js";
import { sine, noise, enc, concat, mp4File, twoColorPng, wavFile, mp3File } from "./testkit.js";

const file = (bytes, name) => new File([bytes], name);
const detect = (bytes, name) => detectKind(file(bytes, name), bytes.subarray(0, 65536));
const story = (partial) => partial.tabs[0].sections;
const byId = (sections, id) => sections.find((s) => s.id === id);

describe("hero sections resolve to a section of the first tab", () => {
  const kinds = [
    ["decoded wav", () => wavFile([sine(440, 2)]), "t.wav", "aud-waveform"],
    ["decoded png", () => twoColorPng(), "p.png", "img-thumb"],
    ["binary", () => noise(5000, 2), "n.bin", "story-entropy"],
    ["audio that cannot be decoded", () => concat(enc("fLaC"), noise(3000, 4)), "x.flac", null],
    ["image that cannot be decoded", () => concat(enc("8BPS"), noise(3000, 4)), "x.psd", null],
    ["video without a decoder", () => mp4File(), "v.mp4", null],
    ["mp3 without a decoder", () => mp3File(), "s.mp3", null],
  ];
  for (const [name, make, fileName, expected] of kinds) {
    it(`${name}`, async () => {
      const bytes = make();
      const partial = await analyzeMedia(file(bytes, fileName), {}, detect(bytes, fileName));
      expect(typeof partial.heroSection).toBe("string");
      expect(story(partial).some((s) => s.id === partial.heroSection)).toBe(true);
      if (expected) expect(partial.heroSection).toBe(expected);
    });
  }

  it("an empty file has no hero (the callout is its story)", async () => {
    const partial = await analyzeMedia(file(new Uint8Array(0), "e.pdf"), {});
    expect(partial.heroSection).toBeUndefined();
  });

  it("heroId takes the first id that exists and ignores gaps", () => {
    expect(heroId([null, { id: "b" }, { id: "c" }], ["a", "c", "b"])).toBe("c");
    expect(heroId([{ id: "x" }], ["a"])).toBeUndefined();
  });
});

describe("focus marks only where a finding exists", () => {
  it("marks the byte-value group that clearly leads, never a flat distribution", async () => {
    const flat = Array.from({ length: 32 }, (_, i) => ({ label: `g${i}`, value: 100 }));
    expect(peakGroup(flat)).toBeUndefined();
    const dna = await fileDna(new Uint8Array(4096), { name: "zeros.bin" });
    expect(byId(dna, "dna-histogram").focus).toMatchObject({ index: 0 });
    const noisy = await fileDna(noise(65536, 9), { name: "noise.bin" });
    expect(byId(noisy, "dna-histogram").focus).toBeUndefined();
  });

  it("marks the spectrum band of a tone and nothing for a noise-like spectrum", async () => {
    const tone = measureAudio([sine(440, 2)], 44100);
    const focus = spectrumFocus(tone.bars);
    expect(focus.index).toBeGreaterThan(5);
    expect(tone.bars[focus.index].value).toBe(Math.max(...tone.bars.map((b) => b.value)));
    const hiss = Float32Array.from(noise(44100 * 2, 8), (v) => (v / 255 - 0.5) * 0.5);
    expect(spectrumFocus(measureAudio([hiss], 44100).bars)).toBeUndefined();
  });
});

describe("donut centres name the finding", () => {
  it("shows the leading share and its name", () => {
    const c = donutCentre([{ label: "Shadows", value: 30 }, { label: "Midtones", value: 48 }, { label: "Highlights", value: 22 }], "of pixels");
    expect(c).toEqual({ centerLabel: "of pixels", centerValue: "48%", centerCaption: "midtones" });
    expect(shareText(6.44, 100)).toBe("6.4%");
    expect(shareText(0, 0)).toBe("0%");
    expect(donutCentre([], "of pixels")).toEqual({ centerLabel: "of pixels" });
  });

  it("is set on the tonal range, tonal balance, byte classes and block donuts", async () => {
    const png = twoColorPng();
    const image = await analyzeMedia(file(png, "p.png"), {}, detect(png, "p.png"));
    expect(byId(story(image), "img-tonal")).toMatchObject({ centerLabel: "of pixels" });
    expect(byId(story(image), "img-tonal").centerValue).toMatch(/^\d+(\.\d)?%$/);
    const wav = wavFile([sine(440, 2)]);
    const audio = await analyzeMedia(file(wav, "t.wav"), {}, detect(wav, "t.wav"));
    expect(byId(story(audio), "aud-tonal")).toMatchObject({ centerCaption: "in 250-500 Hz" });
    expect(parseInt(byId(story(audio), "aud-tonal").centerValue, 10)).toBeGreaterThan(90);
    const dna = await fileDna(enc("plain readable text ".repeat(100)), { name: "t.txt" });
    expect(byId(dna, "dna-classes")).toMatchObject({ centerCaption: "printable" });
    expect(byId(dna, "dna-composition").centerCaption).toBeTruthy();
  });
});

describe("swatch strips stay within twelve colours", () => {
  const frames = (n) => Array.from({ length: n }, (_, i) => ({ t: i * 2.5, rgb: [i * 10, 100, 200 - i] }));
  it("averages 24 frames into 12 swatches whose shares add up to 1, named by the time they cover", () => {
    const sw = frameSwatches(frames(24));
    expect(sw).toHaveLength(12);
    expect(sw.reduce((a, s) => a + s.share, 0)).toBeCloseTo(1, 3);
    expect(sw[0].name).toContain(" to ");
    expect(sw[0].hex).toBe("#0564c8");
  });

  it("keeps one swatch per frame up to twelve, and handles an uneven count", () => {
    expect(frameSwatches(frames(5))).toHaveLength(5);
    expect(frameSwatches(frames(5))[0].name).not.toContain(" to ");
    const odd = frameSwatches(frames(19));
    expect(odd).toHaveLength(12);
    expect(odd.reduce((a, s) => a + s.share, 0)).toBeCloseTo(1, 3);
  });
});
