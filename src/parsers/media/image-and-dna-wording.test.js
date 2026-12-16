// Wording of image, File DNA and empty-file reports: honest claims, serious tone.
import { describe, it, expect } from "vitest";
import { analyzeMedia } from "../media.js";
import { analyzeImage, topColours } from "./image.js";
import { fileDna, computeDna } from "../dna.js";
import { detectKind } from "../../core/detect.js";
import { summarizeExif } from "./exif.js";
import { article, articleCap, fmtMegapixels, percentSplit, percentSplit1, defang } from "./util.js";
import { blockProfile, expectedRandomEntropy, isDenseBlock } from "./bytes.js";
import { noise, enc, concat, le16, le32, twoColorPng, gifFile } from "./testkit.js";

const file = (bytes, name) => new File([bytes], name);
const detect = (bytes, name) => detectKind(file(bytes, name), bytes.subarray(0, 65536));
const sectionOf = (partial, id) => partial.tabs.flatMap((t) => t.sections).find((s) => s.id === id);
const kpi = (partial, id, label) => sectionOf(partial, id).items.find((i) => i.label === label);


/** A 16-bit stereo 44.1 kHz WAV of any length, produced on demand: a 440 Hz sine in the left channel, a 660 Hz sine in the right. */

describe("image wording", () => {
  it("an animated GIF says its colours come from the first frame", async () => {
    const bytes = gifFile(5, 20);
    const partial = await analyzeMedia(file(bytes, "spin.gif"), {}, detect(bytes, "spin.gif"));
    expect(partial.insights.some((i) => /first frame only/.test(i.text))).toBe(true);
    expect(partial.notes.join(" ")).toMatch(/first frame only/);
  });

  it("picks 'a' or 'an' by sound, with capitals at the start of a sentence", () => {
    expect(articleCap("800 × 600")).toBe("An");
    expect(articleCap("1,500 × 1,000")).toBe("A");
    expect(article("11,000")).toBe("an");
    expect(article("1,100")).toBe("a");
    expect(article("HEIC")).toBe("a");
    expect(article("SVG")).toBe("an");
    expect(article("WebP")).toBe("a");
  });

  it("top colours are merged, sorted by share and free of specks", () => {
    const text = topColours([
      { name: "light grey", share: 0.14 }, { name: "near white", share: 0.14 }, { name: "grey", share: 0.4 }, { name: "grey", share: 0.1 }, { name: "red", share: 0.001 },
    ]);
    expect(text).toBe("grey (50%), light grey (14%), near white (14%)");
  });

  it("megapixels have a consistent precision", () => {
    expect(fmtMegapixels(0.0655)).toBe(0.066);
    expect(fmtMegapixels(0.0031)).toBe(0.003);
    expect(fmtMegapixels(0.0001)).toBe("<0.001");
    expect(fmtMegapixels(12.34)).toBe(12.3);
    expect(fmtMegapixels(0.48)).toBe(0.48);
  });

  it("the BMP depth is bits per pixel and a 1 x 1 image has no bits-per-pixel figure", async () => {
    const bmp = new Uint8Array(54);
    bmp.set(enc("BM")); bmp.set(le32(54), 2); bmp.set(le32(40), 14); bmp.set(le32(30), 18); bmp.set(le32(20), 22); bmp.set(le16(24), 28);
    const partial = await analyzeImage(file(bmp, "pic.bmp"), {}, detect(bmp, "pic.bmp"));
    const pairs = partial.tabs.find((t) => t.id === "metadata").sections[0].pairs;
    expect(pairs.find((p) => p.k === "Bit depth").v).toBe("24 bits per pixel");
    const one = twoColorPng(1, 1);
    const tiny = await analyzeMedia(file(one, "one.png"), {}, detect(one, "one.png"));
    expect(kpi(tiny, "img-kpis", "File size").hint).toBeUndefined();
  });

  it("shares of the tonal range and the block summary add up to 100", () => {
    expect(percentSplit([12.5, 87.5]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(percentSplit([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(percentSplit1([1, 1, 1])).toEqual([33.4, 33.3, 33.3]);
    expect(percentSplit([0, 0])).toEqual([0, 0]);
  });
});

describe("File DNA wording and strings", () => {
  it("random bytes read as dense blocks, with percentages that add up", async () => {
    const f = await computeDna(noise(50000, 7), { name: "garbage.txt" });
    expect(f.composition.dense).toBeGreaterThanOrEqual(f.blocks.length - 1);
    expect(f.composition.structured).toBeLessThanOrEqual(1);
    const blocks = blockProfile(noise(50000, 7), 128);
    expect(blocks.filter(isDenseBlock).length).toBeGreaterThanOrEqual(126);
    expect(expectedRandomEntropy(390)).toBeGreaterThan(7.3);
    expect(expectedRandomEntropy(390)).toBeLessThan(7.6);
    expect(expectedRandomEntropy(100000)).toBeGreaterThan(7.99);
  });

  it("plain ASCII text is called UTF-8, like the text report", async () => {
    const bytes = enc("const a = 1;\nexport default a;\n");
    const sections = await fileDna(bytes, { name: "detect.js", size: bytes.length, mime: "text/javascript" });
    const pairs = sections.find((s) => s.id === "dna-fingerprint").pairs;
    expect(pairs.find((p) => p.k === "Text encoding").v).toMatch(/^UTF-8/);
  });

  it("no exported string contains a literal URL", async () => {
    const bytes = concat(enc("x264 - core 164 - H.264/MPEG-4 AVC codec - http://www.videolan.org/x264.html - options: cabac=1"), noise(300, 4));
    const sections = await fileDna(bytes, { name: "clip.bin", size: bytes.length });
    expect(JSON.stringify(sections)).not.toMatch(/https?:\/\//);
    expect(defang("see http://a.example and https://b.example and www.c.example")).not.toMatch(/https?:\/\/|www\./);
    const exif = summarizeExif({ Software: "Editor from https://example.com/tool", Make: "Sony" });
    expect(JSON.stringify(exif)).not.toMatch(/https?:\/\//);
  });
});

describe("serious reports, humour only for the empty file", () => {
  it("binary and empty reports carry no 'fun' insights, the empty callout keeps its joke", async () => {
    const random = await analyzeMedia(file(noise(4096, 5), "noise.bin"), {}, detect(noise(4096, 5), "noise.bin"));
    expect(random.insights.every((i) => i.tone !== "fun")).toBe(true);
    expect(sectionOf(random, "story-callout").tone).toBe("info");
    const empty = await analyzeMedia(file(new Uint8Array(0), "empty.pdf"), {}, detect(new Uint8Array(0), "empty.pdf"));
    expect(empty.insights.every((i) => i.tone !== "fun")).toBe(true);
    expect(sectionOf(empty, "story-callout").tone).toBe("empty");
    expect(sectionOf(empty, "story-callout").body).toMatch(/file-shaped hole/);
  });
});

describe("the strings insight only appears for data that holds text", () => {
  const hasStringsInsight = (partial) => partial.insights.some((i) => /distinct readable strings/.test(i.text));

  it("random bytes get no strings insight, but keep their numbers and table in the report", async () => {
    const bytes = noise(64 * 1024, 7);
    const partial = await analyzeMedia(file(bytes, "noise.bin"), {}, detect(bytes, "noise.bin"));
    expect(hasStringsInsight(partial)).toBe(false);
    expect(sectionOf(partial, "story-kpis").items.some((i) => i.label === "Readable strings")).toBe(true);
  });

  it("a binary with real paths in it still names its strings", async () => {
    const text = enc("/lib64/ld-linux-x86-64.so.2 and some readable configuration text here\0".repeat(8));
    const bytes = concat(Uint8Array.from([0x7f, 0x45, 0x4c, 0x46]), noise(1200, 3).map((b) => b & 0x7f), text);
    const partial = await analyzeMedia(file(bytes, "tool.bin"), {}, detect(bytes, "tool.bin"));
    expect(hasStringsInsight(partial)).toBe(true);
  });
});
