// Container and metadata reading: OLE2, HEIC/TIFF headers, EXIF, truncated images, MP4 and video facts.
import { describe, it, expect } from "vitest";
import { analyzeMedia } from "../media.js";
import { damageOf } from "./image.js";
import { analyzeBinary } from "./binary.js";
import { detectKind, hasUtf16Name } from "../../core/detect.js";
import { audioHeader } from "./audiometa.js";
import { readMp4, aacConfig } from "./mp4.js";
import { jpegMeta, heifMeta, tiffMeta, estimateJpegQuality, imageMeta } from "./imagemeta.js";
import { readExifState, exifDateText, exifBlock, summarizeExif } from "./exif.js";
import { changeBetween } from "./video.js";
import { noise, enc, concat, le32, mp4File, exifTiff, webpWithExif, pngWithExif, jpegWithTiff, heicFile, tiffFile, oleFile, twoColorPng } from "./testkit.js";

const file = (bytes, name) => new File([bytes], name);
const detect = (bytes, name) => detectKind(file(bytes, name), bytes.subarray(0, 65536));
const sectionOf = (partial, id) => partial.tabs.flatMap((t) => t.sections).find((s) => s.id === id);


/** A 16-bit stereo 44.1 kHz WAV of any length, produced on demand: a 440 Hz sine in the left channel, a 660 Hz sine in the right. */

describe("OLE2 containers", () => {
  it(".xls goes to the spreadsheet path, an encrypted .xlsx is named as password-protected", async () => {
    const xls = detect(oleFile("Workbook"), "orders.xls");
    expect(xls).toMatchObject({ kind: "tabular", family: "xls" });
    const locked = oleFile("EncryptionInfo", "EncryptedPackage");
    const info = detect(locked, "report.xlsx");
    expect(info).toMatchObject({ kind: "binary", family: "ole-encrypted", label: "Password-protected Office file" });
    expect(info.mismatch).toBe(false);
    const partial = await analyzeMedia(file(locked, "report.xlsx"), {}, info);
    expect(partial.headline).toMatch(/password-protected Office file/);
    expect(partial.headline).toMatch(/cannot be read/);
    expect(partial.headline).not.toMatch(/legacy office/i);
  });

  it("names Word, Excel and PowerPoint files from their stream names", async () => {
    for (const [stream, name, expected] of [["WordDocument", "memo.doc", /Word 97-2003/], ["Workbook", "sheet.xlsx", /Excel 97-2003/], ["PowerPoint Document", "deck.ppt", /PowerPoint 97-2003/]]) {
      const bytes = oleFile(stream);
      const partial = await analyzeMedia(file(bytes, name), {}, detect(bytes, name));
      expect(partial.headline).toMatch(expected);
    }
    expect(hasUtf16Name(oleFile("Workbook"), "Workbook")).toBe(true);
    expect(hasUtf16Name(new Uint8Array(100), "Workbook")).toBe(false);
  });
});

describe("HEIC and TIFF are read from their headers instead of being called noise", () => {
  it("reads the picture size from the largest ispe box and applies irot", () => {
    expect(heifMeta(heicFile())).toMatchObject({ width: 1500, height: 1000, colorMode: "HEVC-coded", brand: "heic" });
    expect(heifMeta(heicFile({ rotate: 90 }))).toMatchObject({ width: 1000, height: 1500 });
    expect(heifMeta(new Uint8Array(40))).toBe(null);
  });

  it("an undecodable HEIC says so, keeps its dimensions and never claims noise", async () => {
    const bytes = heicFile();
    const info = detect(bytes, "IMG_0001.HEIC");
    expect(info).toMatchObject({ kind: "image", family: "heic" });
    const partial = await analyzeMedia(file(bytes, "IMG_0001.HEIC"), {}, info);
    expect(partial.kind).toBe("image");
    expect(partial.headline).toMatch(/1,500 × 1,000/);
    expect(partial.headline).toMatch(/HEIC/);
    expect(partial.headline).not.toMatch(/noise|entropy|repetition/);
    expect(partial.headline).toMatch(/not measured/);
    expect(sectionOf(partial, "img-callout").tone).toBe("warning");
    const pairs = partial.tabs.find((t) => t.id === "metadata").sections[0].pairs;
    expect(pairs.find((p) => p.k === "Dimensions").v).toBe("1,500 × 1,000 px");
    expect(pairs.find((p) => p.k === "File brand").v).toBe("heic");
  });

  it("reads TIFF size, compression, colour model and page count", async () => {
    expect(tiffMeta(tiffFile({ pages: 3 }))).toMatchObject({ width: 300, height: 200, frames: 3, bitDepth: 8, compression: "LZW", colorMode: "RGB" });
    const bytes = tiffFile();
    const partial = await analyzeMedia(file(bytes, "pic.tiff"), {}, detect(bytes, "pic.tiff"));
    expect(partial.headline).toMatch(/300 × 200/);
    expect(partial.headline).not.toMatch(/repetition|noise/);
  });

  it("a media file that cannot be parsed at all gets a media headline, not an entropy verdict", async () => {
    const bytes = concat(enc("RIFF"), le32(1000), enc("WAVE"), noise(4000, 5));
    const info = { kind: "audio", family: "wav", label: "WAV audio", mime: "audio/wav", ext: "wav", source: "magic" };
    const partial = await analyzeBinary(file(bytes, "x.wav"), {}, info, { kind: "audio" });
    expect(partial.headline).toMatch(/could not be decoded/);
    expect(partial.headline).not.toMatch(/pure noise|no recoverable structure/);
  });
});

describe("EXIF time and containers", () => {
  it("shows DateTimeOriginal as written, whatever the viewer's time zone is", async () => {
    const env = globalThis.process.env;
    const previous = env.TZ;
    try {
      for (const tz of ["Europe/Berlin", "America/Los_Angeles", "Pacific/Auckland", "UTC"]) {
        env.TZ = tz;
        const jpeg = jpegWithTiff(exifTiff({ taken: "2024:12:31 23:30:00" }));
        const state = await readExifState(new Blob([jpeg]), "jpeg", jpeg);
        expect(state.status).toBe("found");
        expect(state.exif.shot.find((p) => p.k === "Taken").v).toBe("2024-12-31 23:30:00");
        expect(state.exif.takenAt).toBe("2024-12-31");
      }
    } finally {
      if (previous === undefined) delete env.TZ; else env.TZ = previous;
    }
  });

  it("formats EXIF dates by string and rejects empty dates", () => {
    expect(exifDateText("2024:07:14 10:30:00")).toBe("2024-07-14 10:30:00");
    expect(exifDateText("0000:00:00 00:00:00")).toBe(null);
    expect(exifDateText(undefined)).toBe(null);
    expect(summarizeExif({ DateTimeOriginal: "2024:01:01 00:30:00" }).takenAt).toBe("2024-01-01");
  });

  it("reads the EXIF chunk of WebP and the eXIf chunk of PNG", async () => {
    const tiff = exifTiff({ make: "Sony" });
    const webp = webpWithExif(tiff);
    const png = pngWithExif(twoColorPng(8, 8), tiff);
    expect(exifBlock("webp", webp)).not.toBe(null);
    expect(exifBlock("png", png)).not.toBe(null);
    for (const [family, bytes] of [["webp", webp], ["png", png]]) {
      const state = await readExifState(new Blob([bytes]), family, bytes);
      expect(state.status).toBe("found");
      expect(state.exif.make).toBe("Sony");
    }
  });

  it("only a container that was searched can be reported as having no EXIF", async () => {
    const bare = webpWithExif(null);
    expect((await readExifState(new Blob([bare]), "webp", bare)).status).toBe("none");
    const png = pngWithExif(twoColorPng(8, 8), exifTiff());
    const partial = await analyzeMedia(file(png, "tagged.png"), {}, detect(png, "tagged.png"));
    expect(partial.insights.some((i) => /stripped/.test(i.text))).toBe(false);
    expect(partial.insights.some((i) => /Camera: Sony/.test(i.text))).toBe(true);
    const plain = twoColorPng(8, 8);
    const none = await analyzeMedia(file(plain, "plain.png"), {}, detect(plain, "plain.png"));
    expect(none.insights.some((i) => /No EXIF metadata/.test(i.text))).toBe(true);
  });
});

describe("truncated images are not reported as healthy", () => {
  it("detects a missing JPEG end marker and a missing PNG IEND chunk", () => {
    const whole = jpegWithTiff(exifTiff());
    expect(jpegMeta(whole)).toMatchObject({ truncated: false, width: 640, height: 480, subsampling: "4:2:0" });
    expect(jpegMeta(jpegWithTiff(exifTiff(), { complete: false }))).toMatchObject({ truncated: true });
    expect(jpegMeta(whole.subarray(0, whole.length - 100))).toMatchObject({ truncated: true });
    expect(jpegMeta(whole.subarray(0, whole.length - 100), false).truncated).toBe(false); // a head slice proves nothing
    const png = twoColorPng(32, 32);
    expect(imageMeta("png", png).truncated).toBe(false);
    expect(imageMeta("png", png.subarray(0, png.length - 40)).truncated).toBe(true);
  });

  it("a format without alpha that comes back see-through was only partly decoded", () => {
    const meta = { hasAlpha: false, truncated: false };
    expect(damageOf(meta, { opaque: 100, transparentShare: 0.4 })).toEqual({ truncated: false, lostShare: 0.4 });
    expect(damageOf(meta, { opaque: 100, transparentShare: 0 })).toBe(null);
    expect(damageOf({ hasAlpha: true, truncated: false }, { opaque: 100, transparentShare: 0.4 })).toBe(null);
    expect(damageOf({ hasAlpha: true, truncated: true }, { opaque: 100, transparentShare: 0.4 })).toEqual({ truncated: true, lostShare: null });
  });

  it("the report warns about a cut-off file and keeps its dimensions", async () => {
    const png = twoColorPng(64, 64);
    const cut = png.subarray(0, Math.floor(png.length * 0.6));
    const partial = await analyzeMedia(file(cut, "cut.png"), {}, detect(cut, "cut.png"));
    expect(partial.insights[0].tone).toBe("warning");
    expect(partial.insights[0].text).toMatch(/cut off or damaged/);
    expect(sectionOf(partial, "img-kpis").items.some((i) => i.label === "Transparency")).toBe(false);
  });

  it("estimates the JPEG quality only for the standard tables", () => {
    const std = [16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40, 26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51, 56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87, 95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99];
    expect(estimateJpegQuality(std)).toEqual({ quality: 50, exact: true });
    expect(estimateJpegQuality(new Array(64).fill(7)).exact).toBe(false);
    expect(estimateJpegQuality([1, 2, 3])).toBe(null);
  });
});

describe("video and MP4 facts", () => {
  it("reads the channel count from the AAC config, not from the sample entry", async () => {
    const mono = await readMp4(new Blob([mp4File({ channelConfig: 1 })]));
    const audio = mono.tracks.find((t) => t.type === "audio");
    expect(audio).toMatchObject({ channels: 1, codec: "AAC-LC", sampleRate: 44100 });
    const stereo = await readMp4(new Blob([mp4File({ channelConfig: 2 })]));
    expect(stereo.tracks.find((t) => t.type === "audio").channels).toBe(2);
    const plain = await readMp4(new Blob([mp4File()]));
    expect(plain.tracks.find((t) => t.type === "audio")).toMatchObject({ channels: 2, codec: "AAC" });
    expect(aacConfig(new Uint8Array(20), { start: 0, end: 20 })).toBe(null);
  });

  it("an audio-only MP4 gets the same header facts as an M4A", async () => {
    const bytes = mp4File({ channelConfig: 1 });
    const header = await audioHeader(new Blob([bytes]), bytes, "mp4");
    expect(header).toMatchObject({ channels: 1, codec: "AAC-LC", sampleRate: 44100 });
    expect(header.bitrate).toBeGreaterThan(0);
  });

  it("a video track has no sample rate; ProRes is named; a rotated phone video is reported upright", async () => {
    const info = await readMp4(new Blob([mp4File({ fourcc: "apch", rotate: 90 })]));
    const video = info.tracks.find((t) => t.type === "video");
    expect(video.sampleRate).toBe(0);
    expect(video.codec).toBe("Apple ProRes 422 HQ");
    expect(video).toMatchObject({ rotation: 90, width: 720, height: 1280 });
    const flat = await readMp4(new Blob([mp4File()]));
    expect(flat.tracks.find((t) => t.type === "video")).toMatchObject({ rotation: 0, width: 1280, height: 720 });
  });

  it("flags an mdat that announces more bytes than the file holds", async () => {
    expect((await readMp4(new Blob([mp4File({ cutMdat: true })]))).truncated).toBe(true);
    expect((await readMp4(new Blob([mp4File()]))).truncated).toBe(false);
    const partial = await analyzeMedia(file(mp4File({ cutMdat: true }), "cut.mp4"), {}, detect(mp4File(), "cut.mp4"));
    expect(partial.notes.join(" ")).toMatch(/announces more data than the file holds/);
    expect(partial.tabs[0].sections.find((s) => s.id === "vid-container").pairs.some((p) => /ends early/.test(p.v))).toBe(true);
    const kpis = partial.tabs[0].sections.find((s) => s.id === "vid-kpis").items;
    expect(kpis.find((i) => i.label === "File size").hint).toMatch(/declared by the track tables/);
  });

  it("no track line carries a width as a clock rate", async () => {
    const bytes = mp4File();
    const partial = await analyzeMedia(file(bytes, "v.mp4"), {}, detect(bytes, "v.mp4"));
    const pairs = sectionOf(partial, "vid-container").pairs;
    const videoLine = pairs.find((p) => p.k === "video track").v;
    expect(videoLine).toMatch(/1,280×720/);
    expect(videoLine).not.toMatch(/Hz/);
    expect(pairs.find((p) => p.k === "audio track").v).toMatch(/44,100 Hz/);
  });

  it("scene changes are measured on colour, so a hue cut at equal brightness counts", () => {
    const red = Uint8Array.from([255, 0, 0, 255, 0, 0]);
    const green = Uint8Array.from([0, 255, 0, 0, 255, 0]);
    expect(changeBetween(red, green)).toBeGreaterThan(0.6);
    expect(changeBetween(red, red)).toBe(0);
    expect(changeBetween(null, red)).toBe(0);
    expect(changeBetween(red, Uint8Array.from([1, 2]))).toBe(0);
  });
});
