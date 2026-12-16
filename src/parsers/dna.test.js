import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { fileDna } from "./dna.js";
import { validateProfile } from "../core/profile.js";
import { createSha256, sha256Hex, SHA256_EMPTY } from "./media/sha256.js";
import { entropyOf, histogramOf, chiSquareOfHistogram, extractStrings, blockProfile, byteMapPng, hexDumpRows } from "./media/bytes.js";
import { decodePng, encodeRgbaPng, readPngChunks } from "./media/png.js";
import { compressibility } from "./media/dnacore.js";

const enc = (s) => new TextEncoder().encode(s);
const noise = (n, seed = 1) => {
  let x = seed >>> 0;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
};
const byId = (sections, id) => sections.find((s) => s.id === id);
const hasBadNumber = (v) => {
  if (typeof v === "number") return !Number.isFinite(v);
  if (Array.isArray(v)) return v.some(hasBadNumber);
  if (v && typeof v === "object") return Object.values(v).some(hasBadNumber);
  return false;
};
const wrap = (sections) => ({
  version: 1, file: { name: "x", size: 1, mime: "x", ext: "x" }, kind: "binary", title: "t", headline: "h", insights: [],
  tabs: [{ id: "dna", title: "File DNA", sections }],
});

describe("sha256", () => {
  it("matches the standard test vectors", async () => {
    expect(await sha256Hex(new Uint8Array(0))).toBe(SHA256_EMPTY);
    expect(await sha256Hex(enc("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const h = createSha256();
    const chunk = enc("a".repeat(1000));
    for (let i = 0; i < 1000; i += 1) h.update(chunk);
    expect(h.hex()).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });
  it("streaming in odd pieces equals one shot (padding edge cases)", () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      const data = noise(n, n + 3);
      const h = createSha256();
      for (let i = 0; i < n; i += 7) h.update(data.subarray(i, Math.min(n, i + 7)));
      expect(h.hex()).toBe(createHash("sha256").update(data).digest("hex"));
    }
  });
});

describe("byte statistics", () => {
  it("entropy of constant, text and random data", () => {
    expect(entropyOf(new Uint8Array(0))).toBe(0);
    expect(entropyOf(new Uint8Array(1000))).toBe(0);
    expect(entropyOf(Uint8Array.from({ length: 256 }, (_, i) => i))).toBeCloseTo(8, 6);
    expect(entropyOf(noise(200000))).toBeGreaterThan(7.99);
    const e = entropyOf(enc("the quick brown fox jumps over the lazy dog. ".repeat(50)));
    expect(e).toBeGreaterThan(3.5);
    expect(e).toBeLessThan(5);
  });
  it("chi-square of random data is near 255", () => {
    const d = noise(300000, 9);
    const chi = chiSquareOfHistogram(histogramOf(d), d.length);
    expect(chi).toBeGreaterThan(190);
    expect(chi).toBeLessThan(330);
  });
  it("block profile splits and finds structure", () => {
    const data = new Uint8Array(4096);
    data.set(noise(2048, 5), 2048);
    const blocks = blockProfile(data, 8);
    expect(blocks).toHaveLength(8);
    expect(blocks[0].zero).toBe(1);
    expect(blocks[7].entropy).toBeGreaterThan(7);
    expect(blockProfile(new Uint8Array(0))).toEqual([]);
  });
  it("extracts the longest strings first", () => {
    const data = Uint8Array.from([0, ...enc("short"), 0, ...enc("a much longer printable string"), 1, ...enc("medium string"), 2]);
    const r = extractStrings(data, { minLength: 6, top: 2 });
    expect(r.strings.map((s) => s.text)).toEqual(["a much longer printable string", "medium string"]);
    expect(r.total).toBe(2);
  });
  it("hex dump rows", () => {
    expect(hexDumpRows(enc("ABCDEFGHIJKLMNOPQR"), 2)).toEqual([
      { offset: "0000", hex: "41 42 43 44 45 46 47 48 49 4a 4b 4c 4d 4e 4f 50", ascii: "ABCDEFGHIJKLMNOP" },
      { offset: "0010", hex: "51 52", ascii: "QR" },
    ]);
  });
  it("compressibility: zeros compress, noise does not", () => {
    expect(compressibility(new Uint8Array(100000)).saved).toBeGreaterThan(0.99);
    expect(compressibility(noise(100000)).saved).toBeLessThan(0.01);
    expect(compressibility(new Uint8Array(0)).saved).toBe(0);
  });
});

describe("png codec and byte map", () => {
  it("round-trips RGBA", () => {
    const rgba = Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 10, 20, 30, 255]);
    const d = decodePng(encodeRgbaPng(2, 2, rgba));
    expect(d.width).toBe(2);
    expect(Array.from(d.rgba)).toEqual(Array.from(rgba));
    expect(d.hasAlpha).toBe(true);
  });
  it("byte map is an indexed PNG under 400 KB, even for noise, and decodes", () => {
    const { png, side } = byteMapPng(noise(2_000_000, 4));
    expect(side).toBe(256);
    expect(png.length).toBeLessThan(300_000);
    const decoded = decodePng(png);
    expect(decoded.width).toBe(512);
    expect(readPngChunks(png).header.colorType).toBe(3);
  });
  it("tiny files get a small grid, empty bytes still produce no crash", () => {
    expect(byteMapPng(enc("hello")).side).toBe(8);
    expect(() => byteMapPng(new Uint8Array(0))).not.toThrow();
  });
});

describe("fileDna", () => {
  it("0-byte file: honest, finite, valid", async () => {
    const sections = await fileDna(new Uint8Array(0), { name: "empty.pdf", mime: "application/pdf" });
    const kpis = byId(sections, "dna-kpis");
    expect(kpis.items.find((i) => i.label === "Entropy").value).toBe(0);
    expect(kpis.items.find((i) => i.label === "Size").value).toBe("0 B");
    expect(byId(sections, "dna-fingerprint").pairs[0].v).toBe(SHA256_EMPTY);
    expect(byId(sections, "dna-name").pairs.find((p) => p.k === "Verdict").v).toMatch(/no content/);
    expect(hasBadNumber(sections)).toBe(false);
    expect(validateProfile(wrap(sections))).toEqual([]);
  });

  it("random noise: high entropy, valid profile, byte map within the image limit", async () => {
    const data = noise(500_000, 11);
    const sections = await fileDna(data, { name: "noise.bin" });
    const kpis = byId(sections, "dna-kpis");
    expect(kpis.items.find((i) => i.label === "Entropy").value).toBeGreaterThan(7.99);
    expect(byId(sections, "dna-fingerprint").pairs[0].v).toBe(createHash("sha256").update(data).digest("hex"));
    const img = byId(sections, "dna-bytemap");
    expect(img.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(img.dataUrl.length).toBeLessThan(400_000);
    expect(byId(sections, "dna-histogram").data).toHaveLength(32);
    expect(byId(sections, "dna-histogram").data.reduce((n, d) => n + d.value, 0)).toBe(data.length);
    expect(byId(sections, "dna-entropy-gauge").insight).toMatch(/compressed or encrypted/);
    const problems = validateProfile(wrap(sections));
    expect(problems).toEqual([]);
    expect(JSON.parse(JSON.stringify(sections))).toEqual(sections);
    expect(hasBadNumber(sections)).toBe(false);
  });

  it("text file: strings table, text-like entropy, extension mismatch verdict", async () => {
    const data = enc("Hello BI Everything, this is a perfectly readable sentence.\n".repeat(20));
    const sections = await fileDna(data, { name: "notes.png", lastModified: Date.UTC(2026, 11, 14, 9, 30) });
    expect(byId(sections, "dna-strings").rows[0].text).toMatch(/Hello BI Everything/);
    expect(byId(sections, "dna-name").pairs.find((p) => p.k === "Last modified").v).toBe("Mon 2026-12-14 09:30 UTC");
    expect(byId(sections, "dna-name").pairs.find((p) => p.k === "Extension says").v).toBe("PNG image");
  });

  it("accepts a Blob and reuses the measurement for the same object", async () => {
    const blob = new Blob([enc("abc")], { type: "text/plain" });
    const [a, b] = [await fileDna(blob, { name: "a.txt" }), await fileDna(blob, { name: "a.txt" })];
    expect(byId(a, "dna-fingerprint").pairs[0].v).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(b).toEqual(a);
  });

  it("shell calling convention: fileDna(sampleBytes, file, {sampled, size}) hashes the whole File and scales offsets", async () => {
    const whole = noise(3 * 1024 * 1024, 21);
    const file = new File([whole], "huge.bin", { type: "application/octet-stream", lastModified: Date.UTC(2026, 0, 2) });
    const sample = whole.subarray(0, 1024 * 1024);
    const sections = await fileDna(sample, file, { sampled: true, size: whole.length, sampleBytes: sample.length, slices: 1 });
    const fp = byId(sections, "dna-fingerprint").pairs;
    expect(fp[0].v).toBe(createHash("sha256").update(whole).digest("hex"));
    expect(fp.find((p) => p.k === "Size").v).toMatch(/3,145,728 bytes/);
    expect(byId(sections, "dna-kpis").items[0].hint).toBe("3,145,728 bytes exactly");
    const xs = byId(sections, "dna-entropy").series[0].points.map((p) => p.x);
    expect(xs.at(-1)).toBeGreaterThan(2.9 * 1024 * 1024);
    expect(byId(sections, "dna-name").pairs.find((p) => p.k === "Last modified").v).toMatch(/2026-01-02/);
    expect(validateProfile(wrap(sections))).toEqual([]);
  });

  it("without the file the hash of a sample is never passed off as the file hash", async () => {
    const sections = await fileDna(noise(1000), { name: "x.bin" }, { sampled: true, size: 5_000_000 });
    const fp = byId(sections, "dna-fingerprint").pairs;
    expect(fp[0].v).toBe("not computed");
    expect(fp.some((p) => /only a sample/.test(p.v))).toBe(true);
  });

  it("samples files over 64 MB but hashes the whole file", async () => {
    const size = 66 * 1024 * 1024;
    const data = new Uint8Array(size);
    data.set(noise(1024 * 1024, 3), 30 * 1024 * 1024);
    const blob = new Blob([data]);
    const sections = await fileDna(blob, { name: "big.bin" });
    expect(byId(sections, "dna-fingerprint").pairs[0].v).toBe(createHash("sha256").update(data).digest("hex"));
    expect(byId(sections, "dna-fingerprint").pairs.some((p) => p.k === "Sampling")).toBe(true);
    expect(byId(sections, "dna-kpis").subtitle).toMatch(/sample/);
  }, 60000);
});
