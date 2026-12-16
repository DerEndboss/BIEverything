// Number and sentence wording: rounding of savings, byte labels, tone and pitch claims.
import { describe, it, expect } from "vitest";
import { analyzeMedia } from "../media.js";
import { detectKind } from "../../core/detect.js";
import { BYTE_CLASSES } from "./bytes.js";
import { humanBytes, savedText, savedValue } from "./util.js";
import { sine, noise, wavFile } from "./testkit.js";

const file = (bytes, name) => new File([bytes], name);
const detect = (bytes, name) => detectKind(file(bytes, name), bytes.subarray(0, 65536));
const story = (partial) => partial.tabs[0].sections;
const byId = (sections, id) => sections.find((s) => s.id === id);

describe("wording and rounding", () => {
  it("never rounds a saving up to a claim of 100%", () => {
    expect(savedText(0.9996)).toBe(">99.9%");
    expect(savedValue(0.9996)).toBe(">99.9");
    expect(savedText(0.4231)).toBe("42%");
    expect(savedText(0.9931)).toBe("99.3%");
    expect(savedValue(0.4231)).toBe(42.3);
  });

  it("uses the same KB/MB labels with a 1024 base as the rest of the app", () => {
    expect(humanBytes(142336)).toBe("139 KB");
    expect(humanBytes(5 * 1024 * 1024)).toBe("5.00 MB");
  });

  it("calls only a clean sine a pure tone; a tone over other sound is a dominant tone with its share", async () => {
    const clean = await analyzeMedia(file(wavFile([sine(440, 3)]), "pure.wav"), {}, detect(wavFile([sine(440, 3)]), "pure.wav"));
    expect(clean.headline).toMatch(/pure tone at 4\d\d/);
    const hiss = Float32Array.from(noise(44100 * 3, 5), (v) => (v / 255 - 0.5) * 0.3);
    const mixed = wavFile([Float32Array.from(sine(440, 3), (v, i) => v + hiss[i])]);
    const partial = await analyzeMedia(file(mixed, "mixed.wav"), {}, detect(mixed, "mixed.wav"));
    expect(partial.headline).not.toContain("pure tone");
    expect(partial.headline).toMatch(/dominant tone at 4\d\d.*\d+% of the energy/);
    expect(JSON.stringify(partial.insights)).not.toContain("single tone dominates");
  });

  it("does not describe the spectrogram as 'brighter is louder', which is false in the light theme", async () => {
    const wav = wavFile([sine(440, 2)]);
    const partial = await analyzeMedia(file(wav, "t.wav"), {}, detect(wav, "t.wav"));
    expect(byId(story(partial), "aud-spectrogram").subtitle).not.toMatch(/brighter/);
  });

  it("states the deflate saving of a long run of zeros as more than 99.9%", async () => {
    const partial = await analyzeMedia(file(new Uint8Array(24 * 1024 * 1024), "zeros.bin"), {}, detect(new Uint8Array(8), "zeros.bin"));
    const text = partial.insights.map((i) => i.text).join(" ");
    expect(text).not.toMatch(/by about 100%/);
    expect(byId(story(partial), "story-kpis").items.find((i) => i.label === "Compressibility").value).not.toBe(100);
  });
});
