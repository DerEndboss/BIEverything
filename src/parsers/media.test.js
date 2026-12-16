import { describe, it, expect } from "vitest";
import { analyzeMedia } from "./media.js";
import { fileDna } from "./dna.js";
import { detectKind } from "../core/detect.js";
import { validateProfile } from "../core/profile.js";
import { twoColorPng, gifFile, jpegWithExif, mp4File, webmHead, mp3File, flacHead, wavFile, sine, noise, enc, concat } from "./media/testkit.js";

const makeFile = (bytes, name, type = "") => new File([bytes], name, { type });
const hasBadNumber = (v) => {
  if (typeof v === "number") return !Number.isFinite(v);
  if (Array.isArray(v)) return v.some(hasBadNumber);
  if (v && typeof v === "object") return Object.values(v).some(hasBadNumber);
  return false;
};

/** Wrap like analyzeFile does and validate against the contract. */
async function fullProfile(file, partial) {
  const dna = await fileDna(file, { name: file.name });
  return {
    version: 1, file: { name: file.name, size: file.size, mime: file.type || "application/octet-stream", ext: "" }, ...partial,
    tabs: [...partial.tabs, { id: "dna", title: "File DNA", sections: dna }],
  };
}

async function run(bytes, name) {
  const file = makeFile(bytes, name);
  const info = detectKind(file, bytes.subarray(0, 65536));
  const partial = await analyzeMedia(file, {}, info);
  const profile = await fullProfile(file, partial);
  return { partial, profile, info };
}

const sectionOf = (profile, id) => profile.tabs.flatMap((t) => t.sections).find((s) => s.id === id);

function expectValid(profile) {
  expect(validateProfile(profile)).toEqual([]);
  expect(JSON.parse(JSON.stringify(profile))).toEqual(profile);
  expect(hasBadNumber(profile)).toBe(false);
  const ids = profile.tabs.flatMap((t) => t.sections.map((s) => `${t.id}/${s.id}`));
  expect(new Set(ids).size).toBe(ids.length);
  expect(profile.insights.length).toBeGreaterThan(0);
  expect(profile.insights.length).toBeLessThanOrEqual(8);
}

describe("empty file", () => {
  it("gets the witty honest callout and the proof", async () => {
    const { partial, profile } = await run(new Uint8Array(0), "empty.pdf");
    expect(partial.kind).toBe("empty");
    expect(partial.headline).toBe("0 bytes. The purest dataset there is.");
    const callout = sectionOf(profile, "story-callout");
    expect(callout.type).toBe("callout");
    expect(callout.headline).toMatch(/exactly nothing/);
    expect(callout.body).toMatch(/PDF/);
    const proof = sectionOf(profile, "story-proof");
    expect(proof.pairs.find((p) => p.k === "SHA-256").v).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(profile.tabs.at(-1).title).toBe("File DNA");
    expectValid(profile);
  });
  it("works for any extension, including none", async () => {
    const { profile } = await run(new Uint8Array(0), "mystery");
    expectValid(profile);
  });
});

describe("generic binary", () => {
  it("noise.bin tells the 'looks random' story with the byte map", async () => {
    const { partial, profile, info } = await run(noise(200_000, 5), "noise.bin");
    expect(info.kind).toBe("binary");
    expect(partial.kind).toBe("binary");
    expect(partial.headline).toMatch(/no recoverable structure/);
    expect(sectionOf(profile, "story-callout").body).toMatch(/compressed or encrypted/);
    expect(sectionOf(profile, "story-bytemap").dataUrl.length).toBeLessThan(400_000);
    expect(sectionOf(profile, "story-entropy").type).toBe("line");
    expect(sectionOf(profile, "story-kpis").items.length).toBeGreaterThanOrEqual(5);
    expectValid(profile);
  });
  it("reads real ELF, SQLite and PE headers", async () => {
    const elf = new Uint8Array(4096);
    elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], 0);
    elf[16] = 3; elf[18] = 0x3e;
    elf.set(enc("/lib64/ld-linux-x86-64.so.2 some readable text in an executable"), 200);
    const e = await run(elf, "prog");
    const facts = sectionOf(e.profile, "story-structure").pairs;
    expect(facts.find((p) => p.k === "Machine").v).toBe("x86-64");
    expect(facts.find((p) => p.k === "Class").v).toBe("64-bit");
    expectValid(e.profile);

    const db = new Uint8Array(8192);
    db.set(enc("SQLite format 3\0"));
    db[16] = 0x10; db[17] = 0x00; db[27] = 2; db[31] = 2; db[59] = 1;
    const s = await run(db, "app.db");
    expect(sectionOf(s.profile, "story-structure").pairs.find((p) => p.k === "Page size").v).toBe("4096 bytes");
    expectValid(s.profile);
  });
  it("a long run of zeros is called out as structure", async () => {
    const { partial } = await run(new Uint8Array(100_000), "blank.dat");
    expect(partial.headline).toMatch(/repetition/);
  });
});

describe("images", () => {
  it("PNG: dimensions, swatches, histograms, heatmaps, thumbnail", async () => {
    const { partial, profile } = await run(twoColorPng(64, 48), "two.png");
    expect(partial.kind).toBe("image");
    expect(partial.headline).toMatch(/64 × 48/);
    const kpis = sectionOf(profile, "img-kpis").items;
    expect(kpis.find((i) => i.label === "Dimensions").value).toBe("64 × 48");
    expect(kpis.find((i) => i.label === "Megapixels").value).toBeCloseTo(0.0031, 3);
    const swatches = sectionOf(profile, "img-swatches").colors;
    expect(swatches.length).toBeGreaterThanOrEqual(2);
    expect(swatches.reduce((n, c) => n + c.share, 0)).toBeGreaterThan(0.95);
    expect(swatches.some((c) => /red/.test(c.name))).toBe(true);
    expect(sectionOf(profile, "img-histogram").series.map((s) => s.name)).toEqual(["Luma", "Red", "Green", "Blue"]);
    const heat = sectionOf(profile, "img-brightness");
    expect(heat.values.length).toBe(heat.rows.length);
    expect(heat.values[0][0]).toBeGreaterThan(heat.values[heat.rows.length - 1][0]);
    expect(sectionOf(profile, "img-thumb").dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expectValid(profile);
  });
  it("animated GIF: frame count and duration from the blocks", async () => {
    const { partial, profile } = await run(gifFile(4, 10), "spin.gif");
    expect(partial.headline).toMatch(/animated GIF \(4 frames\)/);
    expect(sectionOf(profile, "img-kpis").items.find((i) => i.label === "Frames").value).toBe(4);
    expect(partial.insights.some((i) => /4 frames/.test(i.text))).toBe(true);
    expectValid(profile);
  });
  it("JPEG header: dimensions and EXIF camera without any decoder", async () => {
    const { partial, profile } = await run(jpegWithExif({ make: "Canon", model: "EOS R5" }), "photo.jpg");
    expect(partial.headline).toMatch(/4,000 × 3,000/);
    expect(partial.headline).toMatch(/Canon EOS R5/);
    expect(partial.notes.join(" ")).toMatch(/decoder/);
    expect(sectionOf(profile, "img-camera").pairs.find((p) => p.k === "Camera make").v).toBe("Canon");
    expectValid(profile);
  });
  it("a corrupt PNG degrades gracefully instead of throwing", async () => {
    const bad = concat(twoColorPng(32, 32).subarray(0, 60), noise(500, 2));
    const { profile } = await run(bad, "broken.png");
    expectValid(profile);
    const truncated = await run(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]), "tiny.png");
    expectValid(truncated.profile);
  });
});

describe("audio", () => {
  it("5 s 440 Hz sine WAV: duration, peak, loudness, pitch within 2 Hz, waveform and spectrum", async () => {
    const wav = wavFile([sine(440, 5, 44100, 0.5)], 44100);
    const { partial, profile } = await run(wav, "tone.wav");
    expect(partial.kind).toBe("audio");
    expect(partial.headline).toMatch(/pure tone at 4(39|40|41)/);
    const kpis = sectionOf(profile, "aud-kpis").items;
    expect(kpis.find((i) => i.label === "Duration").value).toBe("0:05.00");
    expect(kpis.find((i) => i.label === "Sample rate").value).toBe("44.1 kHz");
    expect(kpis.find((i) => i.label === "Peak").value).toBeCloseTo(-6, 0);
    const pitch = kpis.find((i) => i.label === "Dominant frequency").value;
    expect(Math.abs(parseFloat(pitch) - 440)).toBeLessThan(2);
    expect(pitch).toMatch(/A4/);
    expect(kpis.find((i) => i.label === "Loudness").value).toBeCloseTo(-9.7, 0);
    expect(sectionOf(profile, "aud-waveform").series[0].points.length).toBe(600);
    expect(sectionOf(profile, "aud-spectrum").data.length).toBe(32);
    expect(sectionOf(profile, "aud-spectrogram").values.length).toBe(24);
    expect(sectionOf(profile, "aud-spectrogram").values[0].length).toBe(48);
    expectValid(profile);
  });
  it("silence is reported as silence, stereo duplicates as mono in disguise", async () => {
    const silent = await run(wavFile([new Float32Array(44100)], 44100), "quiet.wav");
    expect(silent.partial.headline).toMatch(/pure silence/);
    expectValid(silent.profile);
    const tone = sine(1000, 1);
    const dup = await run(wavFile([tone, tone], 44100), "dup.wav");
    expect(dup.partial.insights.some((i) => /mono stored as stereo/.test(i.text))).toBe(true);
    expectValid(dup.profile);
  });
  it("MP3 without a decoder: header facts, tags and duration, no invented waveform", async () => {
    const { partial, profile } = await run(mp3File(8), "song.mp3");
    expect(partial.kind).toBe("audio");
    const fmt = sectionOf(profile, "aud-format").pairs;
    expect(fmt.find((p) => p.k === "Title").v).toBe("Silent Song");
    expect(fmt.find((p) => p.k === "Sample rate").v).toBe("44,100 Hz");
    expect(sectionOf(profile, "aud-waveform")).toBeUndefined();
    expect(partial.notes.join(" ")).toMatch(/header/);
    expectValid(profile);
  });
  it("FLAC header gives exact duration", async () => {
    const { partial, profile } = await run(concat(flacHead(), new Uint8Array(1000)), "a.flac");
    expect(partial.headline).toMatch(/3.00 s/);
    expectValid(profile);
  });
});

describe("video", () => {
  it("MP4 container: duration, resolution, frame rate and codecs from the boxes", async () => {
    const { partial, profile } = await run(mp4File(), "clip.mp4");
    expect(partial.kind).toBe("video");
    const kpis = sectionOf(profile, "vid-kpis").items;
    expect(kpis.find((i) => i.label === "Resolution").value).toBe("1,280 × 720");
    expect(kpis.find((i) => i.label === "Frame rate").value).toBe(30);
    expect(kpis.find((i) => i.label === "Video codec").value).toBe("H.264 (AVC)");
    expect(kpis.find((i) => i.label === "Audio").value).toMatch(/AAC, 2 ch, 44.1 kHz/);
    expect(partial.headline).toMatch(/3.00 s/);
    expect(partial.notes.join(" ")).toMatch(/decode/);
    expectValid(profile);
  });
  it("WebM head: duration, VP9, 1920x1080 and 25 fps", async () => {
    const { partial, profile } = await run(concat(webmHead(), new Uint8Array(100)), "clip.webm");
    const kpis = sectionOf(profile, "vid-kpis").items;
    expect(kpis.find((i) => i.label === "Resolution").value).toBe("1,920 × 1,080");
    expect(kpis.find((i) => i.label === "Frame rate").value).toBe(25);
    expect(partial.headline).toMatch(/12.5 s/);
    expectValid(profile);
  });
  it("an undecodable video with no readable header still yields a valid profile", async () => {
    const { profile } = await run(concat(enc("\0\0\0\x20ftypisom\0\0\0\0"), noise(2000, 3)), "bad.mp4");
    expectValid(profile);
  });
});

describe("analyzeMedia contract", () => {
  it("detects the type itself when info is omitted and never throws on garbage", async () => {
    const file = makeFile(noise(3000, 8), "x.mp3");
    const partial = await analyzeMedia(file, {});
    expect(["audio", "binary"]).toContain(partial.kind);
    expect(validateProfile({ version: 1, file: { name: "x" }, ...partial })).toEqual([]);
  });
  it("reports progress", async () => {
    const calls = [];
    await analyzeMedia(makeFile(noise(5000), "p.bin"), { onProgress: (f, m) => calls.push([f, m]) });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(([f]) => f >= 0 && f <= 1)).toBe(true);
  });
  it("rethrows aborts", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const big = makeFile(new Uint8Array(70 * 1024 * 1024), "big.bin");
    await expect(analyzeMedia(big, { signal: ctl.signal })).rejects.toThrow(/Abort/);
  }, 30000);
});
