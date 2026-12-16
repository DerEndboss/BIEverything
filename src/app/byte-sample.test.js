import { describe, expect, it } from "vitest";
import { byteClass, classShares, filePosition, planWindows, readSample, SAMPLE_BUDGET } from "./byte-sample.js";
import { classCounts } from "../parsers/media/bytes.js";

describe("byteClass", () => {
  it("uses the report's byte-map classes at every boundary", () => {
    const cases = [[0, 0], [1, 1], [31, 1], [32, 2], [126, 2], [127, 3], [254, 3], [255, 4]];
    for (const [byte, cls] of cases) expect(byteClass(byte), `byte ${byte}`).toBe(cls);
  });

  it("agrees with the report's own class counts for every byte value", () => {
    const hist = new Array(256).fill(1);
    const c = classCounts(hist);
    const mine = [0, 0, 0, 0, 0];
    for (let b = 0; b < 256; b += 1) mine[byteClass(b)] += 1;
    expect(mine).toEqual([c.nul, c.control, c.text, c.high, c.ff]);
  });
});

describe("planWindows", () => {
  it("reads a small file completely, and nothing for an empty one", () => {
    expect(planWindows(100)).toEqual([{ offset: 0, length: 100 }]);
    expect(planWindows(SAMPLE_BUDGET)).toEqual([{ offset: 0, length: SAMPLE_BUDGET }]);
    expect(planWindows(0)).toEqual([]);
  });

  it("reads the head plus spread windows of a big file, inside the file, in order, within the budget", () => {
    for (const size of [SAMPLE_BUDGET + 1, 50_000, 3_000_000_000]) {
      const plan = planWindows(size);
      expect(plan[0]).toEqual({ offset: 0, length: 4096 });
      expect(plan.length).toBe(9);
      expect(plan.reduce((s, w) => s + w.length, 0)).toBeLessThanOrEqual(SAMPLE_BUDGET);
      plan.forEach((w, i) => {
        expect(w.offset + w.length).toBeLessThanOrEqual(size);
        if (i > 0) expect(w.offset).toBeGreaterThanOrEqual(plan[i - 1].offset + plan[i - 1].length);
      });
    }
  });
});

describe("readSample", () => {
  it("returns the real bytes of the file at the planned places", async () => {
    const data = new Uint8Array(40_000).map((_, i) => (i * 7) % 251);
    const sample = await readSample([new File([data], "x.bin")]);
    expect(sample.fileSize).toBe(40_000);
    expect(sample.bytes.length).toBeLessThanOrEqual(SAMPLE_BUDGET);
    for (const w of sample.windows) {
      expect(Array.from(sample.bytes.subarray(w.at, w.at + w.length))).toEqual(Array.from(data.subarray(w.offset, w.offset + w.length)));
    }
  });

  it("skips empty files, and gives null when there is nothing to read", async () => {
    const sample = await readSample([new File([], "empty.bin"), new File(["abc"], "a.txt")]);
    expect(sample.name).toBe("a.txt");
    expect(Array.from(sample.bytes)).toEqual([97, 98, 99]);
    expect(await readSample([new File([], "e")])).toBeNull();
    expect(await readSample([])).toBeNull();
    expect(await readSample(null)).toBeNull();
  });

  it("never throws for a file that cannot be read", async () => {
    const broken = { size: 10, name: "b", slice() { throw new Error("denied"); } };
    expect(await readSample([broken])).toBeNull();
  });
});

describe("classShares and filePosition", () => {
  it("measures the class mix", () => {
    expect(classShares(new Uint8Array([0, 0, 10, 65]))).toEqual([0.5, 0.25, 0.25, 0, 0]);
    expect(classShares(new Uint8Array(0))).toEqual([0, 0, 0, 0, 0]);
  });

  it("maps a sample byte back to its place in the file", () => {
    const sample = { fileSize: 1000, windows: [{ offset: 0, length: 10, at: 0 }, { offset: 500, length: 10, at: 10 }] };
    expect(filePosition(sample, 0)).toBe(0);
    expect(filePosition(sample, 5)).toBeCloseTo(0.005);
    expect(filePosition(sample, 10)).toBeCloseTo(0.5);
    expect(filePosition(sample, 15)).toBeCloseTo(0.505);
  });
});
