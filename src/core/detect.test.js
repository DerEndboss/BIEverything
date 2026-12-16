import { describe, it, expect } from "vitest";
import { zipSync, gzipSync, strToU8 } from "fflate";
import { detectKind, sniffDelimiter, decodeText } from "./detect.js";

const enc = (s) => new TextEncoder().encode(s);
const file = (name, size) => ({ name, size, type: "" });
const detect = (name, bytes) => detectKind(file(name, bytes.length), bytes);
const bytes = (...a) => Uint8Array.from(a);
const pad = (head, n = 64) => {
  const out = new Uint8Array(Math.max(n, head.length));
  out.set(head);
  return out;
};

describe("detectKind magic bytes", () => {
  it("0 bytes is empty regardless of name", () => {
    expect(detectKind(file("x.pdf", 0), new Uint8Array(0)).kind).toBe("empty");
    expect(detectKind(file("x.pdf", 0)).kind).toBe("empty");
  });

  const cases = [
    ["a.pdf", enc("%PDF-1.7\n%"), "pdf", "pdf"],
    ["a.png", pad(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), "image", "png"],
    ["a.jpg", pad(bytes(0xff, 0xd8, 0xff, 0xe0)), "image", "jpeg"],
    ["a.gif", pad(enc("GIF89a")), "image", "gif"],
    ["a.webp", pad(enc("RIFF\0\0\0\0WEBPVP8 ")), "image", "webp"],
    ["a.wav", pad(enc("RIFF\0\0\0\0WAVEfmt ")), "audio", "wav"],
    ["a.avi", pad(enc("RIFF\0\0\0\0AVI LIST")), "video", "avi"],
    ["a.mp3", pad(enc("ID3\x04")), "audio", "mp3"],
    ["a.mp3", pad(bytes(0xff, 0xfb, 0x90, 0x00)), "audio", "mp3"],
    ["a.flac", pad(enc("fLaC")), "audio", "flac"],
    ["a.ogg", pad(enc("OggS\0\x02\0\0\0\0\0\0\0\0\x01vorbis")), "audio", "ogg"],
    ["a.m4a", pad(enc("\0\0\0\x20ftypM4A \0\0")), "audio", "m4a"],
    ["a.mp4", pad(enc("\0\0\0\x20ftypisom\0\0")), "video", "mp4"],
    ["a.mov", pad(enc("\0\0\0\x14ftypqt  \0\0")), "video", "mov"],
    ["a.heic", pad(enc("\0\0\0\x18ftypheic\0\0")), "image", "heic"],
    ["a.webm", pad(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...enc("\x42\x82\x84webm")])), "video", "webm"],
    ["a.mkv", pad(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...enc("\x42\x82\x88matroska")])), "video", "mkv"],
    ["a.db", pad(enc("SQLite format 3\0")), "binary", "sqlite"],
    ["a.elf", pad(bytes(0x7f, 0x45, 0x4c, 0x46, 2, 1, 1)), "binary", "elf"],
    ["a.wasm", pad(bytes(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0)), "binary", "wasm"],
    ["a.7z", pad(bytes(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)), "archive", "7z"],
    ["a.rar", pad(enc("Rar!\x1a\x07\0")), "archive", "rar"],
    ["a.woff2", pad(enc("wOF2")), "binary", "font"],
    ["a.ico", pad(bytes(0, 0, 1, 0, 2, 0)), "image", "ico"],
    ["a.tif", pad(bytes(0x49, 0x49, 0x2a, 0)), "image", "tiff"],
  ];
  it.each(cases)("%s -> %s/%s", (name, head, kind, family) => {
    const info = detect(name, head);
    expect(info.kind).toBe(kind);
    expect(info.family).toBe(family);
    expect(info.source).toBe("magic");
  });

  it("detects a PE executable with its PE header", () => {
    const h = new Uint8Array(256);
    h.set(enc("MZ"));
    h[60] = 128;
    h.set(enc("PE\0\0"), 128);
    expect(detect("a.exe", h)).toMatchObject({ kind: "binary", family: "pe", label: "Windows executable (PE)" });
  });

  it("separates JPEG from MP3 frame sync and GZ from text", () => {
    expect(detect("x.bin", pad(bytes(0xff, 0xd8, 0xff))).kind).toBe("image");
    expect(detect("x.gz", gzipSync(enc("hello hello hello"))).family).toBe("gz");
  });

  it("detects tar via ustar at offset 257", () => {
    const h = new Uint8Array(512);
    h.set(enc("ustar"), 257);
    expect(detect("a.tar", h)).toMatchObject({ kind: "archive", family: "tar" });
  });

  it("does not mistake text that starts like a signature for binary", () => {
    expect(detect("notes.txt", enc("true story: it was dark\nand quiet\n")).kind).toBe("text");
    expect(detect("n.txt", enc("OTTO was here")).kind).toBe("text");
  });
});

describe("zip family", () => {
  const zip = (files, name) => detect(name, zipSync(files));
  it("docx, xlsx, pptx from entry names", () => {
    const base = { "[Content_Types].xml": strToU8("<x/>") };
    expect(zip({ ...base, "word/document.xml": strToU8("<d/>") }, "a.docx")).toMatchObject({ kind: "archive", family: "docx" });
    expect(zip({ ...base, "xl/workbook.xml": strToU8("<d/>") }, "a.xlsx")).toMatchObject({ kind: "tabular", family: "xlsx" });
    expect(zip({ ...base, "ppt/presentation.xml": strToU8("<d/>") }, "a.pptx")).toMatchObject({ kind: "archive", family: "pptx" });
  });
  it("odt/epub by mimetype entry, jar, apk and plain zip", () => {
    const odt = zipSync({ mimetype: [strToU8("application/vnd.oasis.opendocument.text"), { level: 0 }] });
    expect(detect("a.odt", odt).family).toBe("odt");
    const epub = zipSync({ mimetype: [strToU8("application/epub+zip"), { level: 0 }] });
    expect(detect("a.epub", epub).family).toBe("epub");
    expect(zip({ "META-INF/MANIFEST.MF": strToU8("Manifest") }, "a.jar").family).toBe("jar");
    expect(zip({ "AndroidManifest.xml": strToU8("<m/>") }, "a.apk").family).toBe("apk");
    expect(zip({ "readme.txt": strToU8("hi") }, "a.zip")).toMatchObject({ kind: "archive", family: "zip" });
  });
  it("a renamed docx is still found by content", () => {
    const d = zipSync({ "[Content_Types].xml": strToU8("<x/>"), "word/document.xml": strToU8("<d/>") });
    expect(detect("report.dat", d).family).toBe("docx");
  });
});

describe("text and tabular sniffing", () => {
  it("csv by content without an extension, tsv, semicolon", () => {
    expect(detect("data", enc("a,b,c\n1,2,3\n4,5,6\n")).family).toBe("csv");
    expect(detect("data", enc("a\tb\tc\n1\t2\t3\n4\t5\t6\n")).family).toBe("tsv");
    expect(detect("sales.csv", enc("id;name\n1;x\n2;y\n")).kind).toBe("tabular");
    expect(detect("one.csv", enc("name\nada\nbob\n")).kind).toBe("tabular");
  });
  it("prose with commas is not a table", () => {
    const prose = "Well, this is prose, and it has commas.\nShort line.\nAnother one, with one comma.\nNone here\n";
    expect(detect("story", enc(prose)).kind).toBe("text");
  });
  it("json array of records is tabular, object is text, ndjson is tabular", () => {
    expect(detect("a.json", enc('[{"a":1},{"a":2}]')).kind).toBe("tabular");
    expect(detect("a.json", enc('{"a":1,"b":[1,2]}'))).toMatchObject({ kind: "text", family: "json" });
    expect(detect("a.json", enc("[1,2,3]"))).toMatchObject({ kind: "text", family: "json" });
    expect(detect("a.ndjson", enc('{"a":1}\n{"a":2}\n'))).toMatchObject({ kind: "tabular", family: "ndjson" });
    expect(detect("noext", enc('{"a":1}\n{"a":2}\n')).family).toBe("ndjson");
  });
  it("xml, html, svg, markdown, code, log", () => {
    expect(detect("a.xml", enc('<?xml version="1.0"?><root><a/></root>')).family).toBe("xml");
    expect(detect("a", enc("<!DOCTYPE html><html><body></body></html>")).family).toBe("html");
    expect(detect("a.svg", enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toMatchObject({ kind: "image", family: "svg" });
    expect(detect("README.md", enc("# Title\n\ntext")).family).toBe("markdown");
    expect(detect("app.py", enc("def f():\n  pass\n"))).toMatchObject({ kind: "text", family: "code", lang: "Python" });
    expect(detect("x", enc("#!/usr/bin/env python3\nprint(1)\n")).family).toBe("code");
    const log = "2026-01-01 10:00:01 INFO a\n2026-01-01 10:00:02 WARN b\n2026-01-01 10:00:03 ERROR c\n";
    expect(detect("x", enc(log)).family).toBe("log");
  });
  it("utf-16 and BOM text are text", () => {
    const u16 = Uint8Array.from([0xff, 0xfe, ...Array.from("hello world\n", (c) => [c.charCodeAt(0), 0]).flat()]);
    const info = detect("w.txt", u16);
    expect(info.kind).toBe("text");
    expect(info.encoding).toBe("utf-16le");
    expect(detect("b.txt", Uint8Array.from([0xef, 0xbb, 0xbf, ...enc("hi")])).encoding).toBe("utf-8");
  });
  it("text cut in the middle of a multibyte character stays text", () => {
    const all = enc("héllo wörld ünïcode ".repeat(10));
    const cut = all.subarray(0, all.length - 1);
    expect(detectKind(file("t.txt", all.length), cut).kind).toBe("text");
  });
  it("random bytes and NUL-laden data are binary", () => {
    const noise = new Uint8Array(4096).map((_, i) => (i * 7919 + 13) % 256);
    expect(detect("noise.bin", noise).kind).toBe("binary");
    expect(detect("x.txt", bytes(1, 2, 3, 0, 0, 5, 6, 7)).kind).toBe("binary");
  });
  it("sniffDelimiter and decodeText helpers", () => {
    expect(sniffDelimiter("a,b\n1,2\n3,4\n", false)).toBe(",");
    expect(sniffDelimiter("just one line", false)).toBe(null);
    expect(decodeText(new Uint8Array(0))).toBe(null);
  });
});

describe("robustness and extension fallback", () => {
  it("works with no head (extension only) and with plain objects", () => {
    expect(detectKind({ name: "pic.PNG", size: 10 })).toMatchObject({ kind: "image", source: "extension", ext: "png" });
    expect(detectKind({ name: "weird.zzz", size: 10 }).kind).toBe("binary");
    expect(detectKind({ size: 3 }, enc("hey")).kind).toBe("text");
    expect(() => detectKind(undefined, undefined)).not.toThrow();
  });
  it("flags an extension that lies", () => {
    const info = detect("photo.png", pad(bytes(0xff, 0xd8, 0xff, 0xe0)));
    expect(info.kind).toBe("image");
    expect(info.mismatch).toBe(true);
    expect(detect("photo.jpg", pad(bytes(0xff, 0xd8, 0xff, 0xe0))).mismatch).toBe(false);
  });
  it("result is plain JSON", () => {
    const info = detect("a.pdf", enc("%PDF-1.4"));
    expect(JSON.parse(JSON.stringify(info))).toEqual(info);
  });
});
