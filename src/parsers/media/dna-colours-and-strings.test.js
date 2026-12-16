// File DNA: the byte map and byte-class donut share one colour table; the strings table drops noise.
import { describe, it, expect } from "vitest";
import { analyzeMedia } from "../media.js";
import { fileDna } from "../dna.js";
import { detectKind } from "../../core/detect.js";
import { BYTE_CLASSES, byteMapKey, byteMapPalette, extractStrings, isPlausibleString } from "./bytes.js";
import { stringOptions } from "./dnacore.js";
import { noise, enc, concat, twoColorPng } from "./testkit.js";

const file = (bytes, name) => new File([bytes], name);
const detect = (bytes, name) => detectKind(file(bytes, name), bytes.subarray(0, 65536));
const story = (partial) => partial.tabs[0].sections;
const byId = (sections, id) => sections.find((s) => s.id === id);

describe("byte map and byte-class donut share one colour table", () => {
  it("gives the donut the exact colour of its class on the map, and builds the caption from the same table", async () => {
    const dna = await fileDna(concat(noise(4000, 3), enc("hello world, plain text. ".repeat(40)), new Uint8Array(500)), { name: "mix.bin" });
    const donut = byId(dna, "dna-classes");
    const map = byId(dna, "dna-bytemap");
    for (const part of donut.data) expect(BYTE_CLASSES.find((c) => c.label === part.label).color).toBe(part.color);
    expect(donut.data.length).toBeGreaterThan(2);
    for (const c of BYTE_CLASSES) expect(map.caption).toContain(`${c.word} = ${c.short}`);
    expect(map.caption).toContain(byteMapKey());
    expect(map.alt).toContain("blue printable text");
  });

  it("paints each class on the map with the class colour at its brightest level", () => {
    const pal = byteMapPalette();
    BYTE_CLASSES.forEach((c, i) => {
      const top = pal[1 + i * 8 + 7];
      expect(top).toEqual([1, 3, 5].map((o) => parseInt(c.color.slice(o, o + 2), 16)));
    });
  });
});

describe("the strings table", () => {
  it("drops printable bytes that only look like strings but keeps real paths and names", () => {
    expect(isPlausibleString("s'2frY'I'8L")).toBe(false);
    expect(isPlausibleString("/lib64/ld-linux-x86-64.so.2")).toBe(true);
    expect(isPlausibleString("GLIBC_2.2.5")).toBe(true);
    expect(isPlausibleString("Content-Type: text/plain")).toBe(true);
    expect(isPlausibleString("%$#@!~^&*()_+")).toBe(false);
  });

  it("counts only the plausible runs, and every run in a text file", () => {
    const bytes = concat(enc("\0/lib64/ld-linux-x86-64.so.2\0"), enc("s'2frY'I'8L\0\0"), enc("GLIBC_2.2.5\0"));
    const all = extractStrings(bytes);
    const kept = extractStrings(bytes, { plausible: true });
    expect(all.unique).toBe(3);
    expect(kept.unique).toBe(2);
    expect(kept.strings.map((s) => s.text)).not.toContain("s'2frY'I'8L");
  });

  it("finds hardly any strings in random bytes, and none of them garbage", async () => {
    const bytes = noise(64 * 1024, 7);
    const dna = await fileDna(bytes, { name: "noise.bin" });
    const table = byId(dna, "dna-strings");
    expect(table ? table.rows.length : 0).toBeLessThanOrEqual(2);
    const partial = await analyzeMedia(file(bytes, "noise.bin"), {}, detect(bytes, "noise.bin"));
    expect(byId(story(partial), "story-kpis").items.find((i) => i.label === "Readable strings").value).toBeLessThanOrEqual(2);
  });

  it("applies no filter to text-like data and a stricter one to random-looking data", () => {
    const text = new Float64Array(256);
    text[97] = 100;
    expect(stringOptions(text, 4.2, 100)).toEqual({});
    const binary = new Float64Array(256);
    binary.fill(10);
    expect(stringOptions(binary, 7.2, 2560)).toEqual({ plausible: true });
    expect(stringOptions(binary, 7.95, 2560)).toEqual({ plausible: true, minLength: 8 });
  });

  it("hides the garbage strings of a PNG", async () => {
    const png = twoColorPng();
    const dna = await fileDna(png, { name: "x.png" });
    const table = byId(dna, "dna-strings");
    for (const row of table ? table.rows : []) expect(isPlausibleString(row.text)).toBe(true);
  });
});
