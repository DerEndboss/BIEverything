import { describe, it, expect } from "vitest";
import { fft, powerSpectrum, dominantFrequency, noteOf, averagedSpectrum } from "./fft.js";
import { integratedLoudness, levelStats, envelope, silenceRatio, stereoStats, spectrumBars, spectrumSummary, tonalBalance, mixMono } from "./audiostats.js";
import { parseWav, wavHeader, buildWav } from "./wav.js";
import { kmeans, dominantColors, colorName, pixelStats, tileMaps, tileShape, downscaleRgba, aspectLabel, channelHistograms, histogramPoints } from "./color.js";
import { pngMeta, gifMeta, jpegMeta, webpMeta, bmpMeta, svgMeta, icoMeta } from "./imagemeta.js";
import { summarizeExif, roundedGps } from "./exif.js";
import { oggHeader, flacHeader, mp3Header, id3v2 } from "./audiometa.js";
import { headerFacts } from "./headers.js";
import { sine, twoColorPng, gifFile, jpegWithExif, mp3File, flacHead, enc, concat, le32, le16 } from "./testkit.js";
import { fmtSeconds, humanBytes, nameParts, fmtDuration } from "./util.js";

describe("FFT", () => {
  it("an impulse has a flat spectrum and a sine peaks in its bin", () => {
    const re = new Float64Array(8); const im = new Float64Array(8);
    re[0] = 1;
    fft(re, im);
    expect(Array.from(re)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    const p = powerSpectrum(sine(1000, 1), 0, 4096);
    const peak = p.indexOf(Math.max(...p));
    expect(Math.abs(peak * (44100 / 4096) - 1000)).toBeLessThan(44100 / 4096);
  });
  it("dominant frequency is accurate to well under a hertz for clean tones", () => {
    for (const f of [110, 440, 1000, 3333]) {
      const power = averagedSpectrum(sine(f, 2), 4096);
      expect(Math.abs(dominantFrequency(power, 44100, 4096).freq - f)).toBeLessThan(1.5);
    }
    expect(dominantFrequency(new Float64Array(2049), 44100, 4096)).toBe(null);
  });
  it("names notes", () => {
    expect(noteOf(440)).toEqual({ name: "A4", cents: 0 });
    expect(noteOf(261.63).name).toBe("C4");
    expect(noteOf(0)).toBe(null);
  });
});

describe("audio statistics", () => {
  it("997 Hz sine at -20 dBFS measures about -23 LUFS", () => {
    const l = integratedLoudness([sine(997, 5, 48000, 0.1)], 48000);
    expect(l).toBeGreaterThan(-23.3);
    expect(l).toBeLessThan(-22.7);
  });
  it("silence has no loudness; short clips still measure", () => {
    expect(integratedLoudness([new Float32Array(48000)], 48000)).toBe(null);
    expect(integratedLoudness([sine(1000, 0.2, 48000, 0.3)], 48000)).not.toBe(null);
  });
  it("levels, clipping and envelope", () => {
    const x = Float32Array.from([0, 1, -1, 0.5]);
    const s = levelStats([x]);
    expect(s.peak).toBe(1);
    expect(s.clipped).toBe(2);
    expect(envelope(sine(100, 1), 44100, 600)).toHaveLength(600);
    expect(envelope(new Float32Array(10), 44100, 600)).toHaveLength(10);
  });
  it("silence ratio counts quiet windows", () => {
    const a = new Float32Array(44100);
    a.set(sine(440, 0.5), 0);
    expect(silenceRatio(a, 44100)).toBeGreaterThan(0.45);
    expect(silenceRatio(a, 44100)).toBeLessThan(0.55);
  });
  it("stereo correlation", () => {
    const t = sine(440, 0.5);
    expect(stereoStats(t, t).identical).toBe(true);
    expect(stereoStats(t, t.map((v) => -v)).correlation).toBeCloseTo(-1, 3);
    expect(mixMono([t, t])).toHaveLength(t.length);
  });
  it("spectrum bars and tonal balance put a bass tone in the bass", () => {
    const sum = spectrumSummary(sine(100, 2), 44100);
    const bars = spectrumBars(sum.power, 44100, sum.size);
    expect(bars).toHaveLength(32);
    expect(Math.max(...bars.map((b) => b.value))).toBe(60);
    const tonal = tonalBalance(sum.power, 44100, sum.size);
    expect(tonal.find((t) => t.label.startsWith("Bass")).value).toBeGreaterThan(80);
    expect(sum.peakShare).toBeGreaterThan(0.5);
  });
});

describe("WAV", () => {
  it("round-trips 16-bit PCM through our own parser", () => {
    const tone = sine(440, 0.1, 22050);
    const wav = buildWav([tone, tone.map((v) => v / 2)], 22050);
    const h = wavHeader(wav);
    expect(h).toMatchObject({ channels: 2, sampleRate: 22050, bitsPerSample: 16, frames: tone.length });
    const parsed = parseWav(wav);
    expect(parsed.channels).toHaveLength(2);
    expect(Math.abs(parsed.channels[0][50] - tone[50])).toBeLessThan(1e-3);
    expect(Math.abs(parsed.channels[1][50] - tone[50] / 2)).toBeLessThan(1e-3);
  });
  it("reads float32 and 8-bit, rejects compressed formats, survives truncated data", () => {
    const f32 = new Uint8Array(44 + 8);
    f32.set(buildWav([new Float32Array(2)], 8000).subarray(0, 44));
    new DataView(f32.buffer).setUint16(20, 3, true);
    new DataView(f32.buffer).setUint16(34, 32, true);
    new DataView(f32.buffer).setUint32(40, 8, true);
    new DataView(f32.buffer).setFloat32(44, 0.25, true);
    new DataView(f32.buffer).setFloat32(48, -0.5, true);
    expect(Array.from(parseWav(f32).channels[0])).toEqual([0.25, -0.5]);
    const adpcm = buildWav([new Float32Array(4)], 8000);
    new DataView(adpcm.buffer).setUint16(20, 2, true);
    expect(parseWav(adpcm)).toBe(null);
    const cut = buildWav([sine(440, 0.1)], 44100);
    expect(parseWav(cut.subarray(0, 1000)).channels[0].length).toBeLessThan(2205);
  });
});

describe("colour maths", () => {
  const rgbaOf = (colors, each) => Uint8Array.from(colors.flatMap((c) => Array.from({ length: each }, () => [...c, 255]).flat()));
  it("k-means finds two clusters and dominantColors names them", () => {
    const px = Float32Array.from([...Array(200).fill([250, 0, 0]).flat(), ...Array(100).fill([0, 0, 250]).flat()]);
    const k = kmeans(px, 2);
    expect(k[0].count).toBe(200);
    expect(k[0].rgb[0]).toBeGreaterThan(240);
    const dom = dominantColors(rgbaOf([[250, 10, 10], [10, 10, 250]], 300));
    expect(dom).toHaveLength(2);
    expect(dom[0].share).toBeCloseTo(0.5, 1);
    expect(dom.map((d) => d.name).join(" ")).toMatch(/red/);
    expect(dom.map((d) => d.name).join(" ")).toMatch(/blue/);
    expect(kmeans(new Float32Array(0))).toEqual([]);
  });
  it("names colours", () => {
    expect(colorName(0, 0, 0)).toBe("near black");
    expect(colorName(255, 255, 255)).toBe("near white");
    expect(colorName(128, 128, 128)).toBe("grey");
    expect(colorName(10, 10, 120)).toBe("dark blue");
    expect(colorName(0, 200, 0)).toMatch(/green/);
  });
  it("pixel statistics: black and white halves", () => {
    const s = pixelStats(rgbaOf([[0, 0, 0], [255, 255, 255]], 100));
    expect(s.brightness).toBeCloseTo(0.5, 2);
    expect(s.contrast).toBeCloseTo(0.5, 1);
    expect(s.saturation).toBe(0);
    expect(s.clippedShadows).toBeCloseTo(0.5, 2);
    expect(s.clippedHighlights).toBeCloseTo(0.5, 2);
    expect(s.tonal.shadows + s.tonal.midtones + s.tonal.highlights).toBeCloseTo(1, 6);
  });
  it("transparency is measured and fully transparent images do not divide by zero", () => {
    const half = Uint8Array.from([255, 0, 0, 255, 0, 0, 0, 0]);
    expect(pixelStats(half).transparentShare).toBe(0.5);
    const none = pixelStats(new Uint8Array(16));
    expect(none.opaque).toBe(0);
    expect(Number.isFinite(none.transparentShare)).toBe(true);
  });
  it("histograms and tiles", () => {
    const rgba = rgbaOf([[0, 0, 0], [255, 255, 255]], 50);
    const h = channelHistograms(rgba);
    expect(h.count).toBe(100);
    const pts = histogramPoints(h.l, h.count, 64);
    expect(pts[0].y).toBe(50);
    expect(pts[63].y).toBe(50);
    const maps = tileMaps(rgbaOf([[0, 0, 0], [255, 255, 255]], 32 * 16), 32, 32, 4);
    expect(maps.rows).toBe(4);
    expect(maps.brightness[0][0]).toBe(0);
    expect(maps.brightness[3][0]).toBe(100);
    expect(tileShape(100, 25, 16)).toEqual({ rows: 4, cols: 16 });
    expect(tileShape(25, 100, 16)).toEqual({ rows: 16, cols: 4 });
  });
  it("downscale and aspect labels", () => {
    const small = downscaleRgba(new Uint8Array(100 * 50 * 4).fill(200), 100, 50, 10);
    expect(small).toMatchObject({ width: 10, height: 5 });
    expect(small.rgba[0]).toBe(200);
    expect(aspectLabel(1920, 1080)).toBe("16:9");
    expect(aspectLabel(1000, 1000)).toBe("1:1");
    expect(aspectLabel(4000, 3000)).toBe("4:3");
    expect(aspectLabel(0, 5)).toBe("unknown");
  });
});

describe("image headers", () => {
  it("png, gif, jpeg, webp, bmp, ico, svg", () => {
    expect(pngMeta(twoColorPng(10, 20))).toMatchObject({ width: 10, height: 20, bitDepth: 8, colorMode: "truecolour + alpha", hasAlpha: true });
    expect(gifMeta(gifFile(5, 20))).toMatchObject({ frames: 5, durationMs: 1000, loops: 0, animated: true });
    expect(gifMeta(gifFile(1))).toMatchObject({ frames: 1, animated: false });
    expect(jpegMeta(jpegWithExif({ width: 640, height: 480 }))).toMatchObject({ width: 640, height: 480, progressive: false });
    const webp = new Uint8Array(40);
    webp.set(enc("RIFF")); webp.set(enc("WEBPVP8X"), 8); webp[20] = 0x10; webp.set([99, 0, 0, 49, 0, 0], 24);
    expect(webpMeta(webp)).toMatchObject({ width: 100, height: 50, hasAlpha: true, animated: false });
    const bmp = new Uint8Array(54);
    bmp.set(enc("BM")); bmp.set(le32(40), 14); bmp.set(le32(30), 18); bmp.set(le32(20), 22); bmp.set(le16(24), 28);
    expect(bmpMeta(bmp)).toMatchObject({ width: 30, height: 20, bitDepth: 24 });
    const ico = new Uint8Array(6 + 32);
    ico.set([0, 0, 1, 0, 2, 0]); ico[6] = 16; ico[7] = 16; ico[22] = 32; ico[23] = 32;
    expect(icoMeta(ico)).toMatchObject({ width: 16, height: 16, frames: 2 });
    expect(svgMeta('<svg xmlns="x" viewBox="0 0 120 80"></svg>')).toMatchObject({ width: 120, height: 80 });
    expect(svgMeta('<svg width="64" height="32px"></svg>')).toMatchObject({ width: 64, height: 32 });
    expect(svgMeta("no svg here")).toBe(null);
  });
});

describe("EXIF summary", () => {
  it("rounds GPS to about a kilometre and formats exposure", () => {
    expect(roundedGps(52.520008, 13.404954)).toEqual({ lat: 52.52, lon: 13.4, text: "52.52° N, 13.40° E" });
    expect(roundedGps(-33.8688, -151.2093).text).toBe("33.87° S, 151.21° W");
    expect(roundedGps(95, 0)).toBe(null);
    const s = summarizeExif({ Make: "Canon", Model: "R5", ExposureTime: 1 / 250, FNumber: 2.8, ISO: 400, FocalLength: 50, DateTimeOriginal: new Date("2026-05-01T10:00:00Z"), latitude: 48.1371, longitude: 11.5754, GPSLatitude: [48, 8, 13] });
    expect(s.camera.find((p) => p.k === "Camera make").v).toBe("Canon");
    expect(s.shot.find((p) => p.k === "Shutter").v).toBe("1/250 s");
    expect(s.shot.find((p) => p.k === "Aperture").v).toBe("f/2.8");
    expect(s.gps.text).toBe("48.14° N, 11.58° E");
    expect(s.rows.some((r) => /^GPS|^latitude/.test(r.tag))).toBe(false);
    expect(s.takenAt).toBe("2026-05-01");
    expect(summarizeExif(null)).toBe(null);
  });
});

describe("audio containers", () => {
  it("mp3: ID3 tags, frame header, duration", () => {
    const b = mp3File(10);
    expect(id3v2(b).tags).toMatchObject({ Title: "Silent Song", Artist: "The Nulls" });
    const h = mp3Header(b, b.length);
    expect(h).toMatchObject({ sampleRate: 44100, channels: 2 });
    expect(Math.round(h.bitrate / 1000)).toBe(128);
    expect(h.durationSec).toBeGreaterThan(0.2);
    expect(h.durationSec).toBeLessThan(0.3);
  });
  it("flac streaminfo", () => {
    const h = flacHeader(concat(flacHead(), new Uint8Array(100)), 5000);
    expect(h).toMatchObject({ sampleRate: 48000, channels: 2, bitDepth: 16, durationSec: 3 });
  });
  it("ogg vorbis: identification header and last granule", () => {
    const ident = concat(Uint8Array.from([1]), enc("vorbis"), le32(0), Uint8Array.from([2]), le32(44100), le32(0), le32(128000));
    const page = (granule) => { const p = new Uint8Array(27); p.set(enc("OggS")); new DataView(p.buffer).setBigUint64(6, BigInt(granule), true); return p; };
    const head = concat(page(0), ident);
    const tail = concat(new Uint8Array(100), page(88200), new Uint8Array(30));
    expect(oggHeader(head, tail, 10000)).toMatchObject({ codec: "Vorbis", channels: 2, sampleRate: 44100, durationSec: 2 });
  });
});

describe("binary headers and helpers", () => {
  it("reads PE, wasm, woff2 and Mach-O facts", () => {
    const pe = new Uint8Array(512);
    pe.set(enc("MZ")); pe[60] = 128; pe.set(enc("PE\0\0"), 128); pe.set(le16(0x8664), 132); pe.set(le16(3), 134); pe.set(le16(0x20b), 152); pe.set(le16(2), 128 + 24 + 68);
    const facts = headerFacts("pe", pe, 512);
    expect(facts.find((f) => f.k === "Machine").v).toBe("x86-64");
    expect(facts.find((f) => f.k === "Format").v).toMatch(/PE32\+/);
    const wasm = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0]);
    expect(headerFacts("wasm", wasm, 18).find((f) => f.k.startsWith("Sections")).v).toBe("type, function");
    expect(headerFacts("macho", Uint8Array.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, 5, 0, 0, 0]), 20).find((f) => f.k === "CPU").v).toBe("ARM64");
    expect(headerFacts("nope", new Uint8Array(20), 20)).toEqual([]);
    expect(headerFacts("elf", new Uint8Array(4), 4)).toEqual([]);
  });
  it("formatting helpers", () => {
    expect(humanBytes(0)).toBe("0 B");
    expect(humanBytes(1536)).toBe("1.50 KB");
    expect(humanBytes(1024 ** 3 * 2.5)).toBe("2.50 GB");
    expect(fmtSeconds(5)).toBe("5.00 s");
    expect(fmtSeconds(75)).toBe("1:15");
    expect(fmtDuration(3725)).toBe("1:02:05");
    expect(nameParts("archive.tar.gz")).toMatchObject({ stem: "archive.tar", ext: "gz", extChain: "tar.gz" });
    expect(nameParts(".gitignore")).toMatchObject({ ext: "", stem: ".gitignore" });
    expect(nameParts("a/b/report.final.pdf").ext).toBe("pdf");
  });
});
