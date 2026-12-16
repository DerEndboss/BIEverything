import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STREAM_PALETTE, createStream, edgePoint, laneY, planRibbon } from "./byte-stream.js";
import { BYTE_CLASSES } from "../parsers/media/bytes.js";
import { planWindows } from "./byte-sample.js";

const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

function fakeContext() {
  const rects = [];
  const ctx = new Proxy({}, {
    get: (_, k) => {
      if (k === "createRadialGradient") return () => ({ addColorStop() {} });
      if (k === "fillRect") return (x, y, w, h) => rects.push({ x, y, w, h });
      return () => {};
    },
    set: () => true,
  });
  return { ctx, rects };
}

const sampleOf = (bytes) => ({ bytes: Uint8Array.from(bytes), windows: [{ offset: 0, length: bytes.length, at: 0 }], fileSize: bytes.length, name: "x", shares: [0, 0, 1, 0, 0] });

afterEach(() => vi.restoreAllMocks());

describe("byte colours match the report", () => {
  it("uses exactly the report's byte class colours, in the code default and in both themes' CSS", () => {
    expect(DEFAULT_STREAM_PALETTE.classes.map(hex)).toEqual(BYTE_CLASSES.map((c) => c.color));
    const css = readFileSync(resolve(import.meta.dirname, "app.css"), "utf8");
    DEFAULT_STREAM_PALETTE.classes.forEach((c, k) => expect(css).toContain(`--byte-${k}: ${c.join(" ")};`));
    expect(css.slice(css.indexOf('[data-theme="light"]'), css.indexOf("*,\n*::before"))).not.toContain("--byte-");
  });
});

describe("planRibbon", () => {
  it("puts text-only bytes in the text lane only, one dot per column", () => {
    const lanes = planRibbon(new Uint8Array(500).fill(65), 50);
    expect(lanes.map((l) => l.length)).toEqual([0, 0, 50, 0, 0]);
    expect(lanes[2].every((d) => d.a >= 0.35 && d.a <= 1)).toBe(true);
  });

  it("shows every class that occurs in a slice, brighter when it dominates", () => {
    const bytes = new Uint8Array(200);
    bytes.fill(65, 0, 100); // first half: text
    bytes.fill(0, 100, 200); // second half: zeros
    bytes[10] = 255;
    const lanes = planRibbon(bytes, 2);
    expect(lanes[2].map((d) => d.col)).toEqual([0]);
    expect(lanes[0].map((d) => d.col)).toEqual([1]);
    expect(lanes[4].map((d) => d.col)).toEqual([0]);
    expect(lanes[2][0].a).toBeGreaterThan(lanes[4][0].a);
  });

  it("is empty for no bytes or no columns", () => {
    expect(planRibbon(new Uint8Array(0), 10).flat()).toEqual([]);
    expect(planRibbon(new Uint8Array(5), 0).flat()).toEqual([]);
    expect(planRibbon(null, 4).flat()).toEqual([]);
  });
});

describe("edgePoint", () => {
  it("walks the viewport border just outside the screen", () => {
    const outside = (p) => p.x < 0 || p.y < 0 || p.x > 200 || p.y > 100;
    for (let u = 0; u < 1; u += 0.037) expect(outside(edgePoint(200, 100, u))).toBe(true);
    expect(edgePoint(200, 100, 0)).toMatchObject({ x: 0 });
    expect(laneY(2, 300)).toBe(300);
    expect(laneY(0, 300)).toBeLessThan(laneY(4, 300));
  });
});

describe("createStream", () => {
  it("is a harmless no-op without a 2D context", () => {
    const s = createStream({ getContext: () => null });
    const done = vi.fn();
    expect(() => { s.setSample(null); s.setProgress(0.4); s.setPalette({}); s.condense(); s.fadeOut(done); s.destroy(); }).not.toThrow();
    expect(done).toHaveBeenCalled();
  });

  it("draws one static frame under reduced motion and never starts the loop", () => {
    const { ctx, rects } = fakeContext();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const s = createStream({ getContext: () => ctx, style: {} }, { reducedMotion: true });
    s.setSample(sampleOf(new Array(64).fill(65)));
    s.setProgress(0.5);
    expect(rects.length).toBeGreaterThan(20);
    expect(raf).not.toHaveBeenCalled();
    const done = vi.fn();
    s.fadeOut(done);
    expect(done).toHaveBeenCalledTimes(1);
    s.destroy();
  });

  it("streams real bytes, condenses them into the five-lane ribbon, then fades and reports it is gone", () => {
    const frames = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const { ctx, rects } = fakeContext();
    const s = createStream({ getContext: () => ctx, style: {} });
    s.setSample(sampleOf(Array.from({ length: 4000 }, (_, i) => (i % 5 === 0 ? 10 : 65 + (i % 20)))));
    let now = 0;
    const run = (n) => {
      for (let i = 0; i < n; i += 1) {
        now += 16;
        frames.shift()(now);
        if (!frames.length) break;
      }
    };
    run(30);
    expect(rects.length).toBeGreaterThan(100);

    s.condense();
    run(120);
    rects.length = 0;
    run(1);
    const centre = Math.min(Math.max(window.innerHeight * 0.4, 130), window.innerHeight - 130);
    expect(rects.length).toBeGreaterThan(100);
    expect(rects.every((r) => Math.abs(r.y + r.h / 2 - centre) <= 2 * 11 + 4)).toBe(true); // all of it sits on the ribbon

    const done = vi.fn();
    s.fadeOut(done);
    run(60);
    expect(done).toHaveBeenCalledTimes(1);
    s.destroy();
  });
});

describe("the sample plan feeds the ribbon", () => {
  it("a 12 KB sample of a big file still has bytes in every window", () => {
    expect(planWindows(10_000_000).every((w) => w.length > 0)).toBe(true);
    expect(planWindows(10_000_000).at(-1).offset + planWindows(10_000_000).at(-1).length).toBe(10_000_000);
  });
});
