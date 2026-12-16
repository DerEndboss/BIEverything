import { describe, it, expect } from "vitest";
import { analyzeMedia } from "../media.js";
import { fileDna } from "../dna.js";
import { detectKind } from "../../core/detect.js";
import { sine, wavFile, noise } from "./testkit.js";

const file = (bytes, name) => new File([bytes], name);
const detect = (bytes, name) => detectKind(file(bytes, name), bytes.subarray(0, 65536));
const insights = (p) => p.insights.map((i) => i.text);

async function tone(amp, freq = 440) {
  const wav = wavFile([sine(freq, 2, 44100, amp)]);
  return analyzeMedia(file(wav, "t.wav"), {}, detect(wav, "t.wav"));
}

describe("audio wording", () => {
  it("a very quiet pure tone is quiet, not 100% silence", async () => {
    const p = await tone(0.002);
    expect(p.headline).toMatch(/pure tone/);
    const all = insights(p).join(" | ");
    expect(all).toMatch(/very quiet \(below -50 dBFS\)/);
    expect(all).not.toMatch(/100% of the file is silence/);
  });
  it("a normal tone has no silence finding and 1 cent is singular", async () => {
    const p = await tone(0.5);
    expect(insights(p).join(" ")).not.toMatch(/silence|very quiet/);
    expect(p.headline).not.toMatch(/\+1 cents|-1 cents/);
  });
});

describe("File DNA layout", () => {
  it("the byte map (8) sits beside the name anatomy (4)", async () => {
    const bytes = noise(4096, 3);
    const sections = await fileDna(bytes, { name: "x.bin", size: bytes.length });
    const ids = sections.map((s) => s.id);
    const map = sections.find((s) => s.id === "dna-bytemap");
    const name = sections.find((s) => s.id === "dna-name");
    expect(map.span + name.span).toBe(12);
    expect(ids.indexOf("dna-name")).toBe(ids.indexOf("dna-bytemap") + 1);
  });
});
