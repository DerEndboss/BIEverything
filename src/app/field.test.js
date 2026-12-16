import { describe, expect, it, vi } from "vitest";
import { createField } from "./field.js";

describe("field", () => {
  it("is a harmless no-op without a 2D context", () => {
    const field = createField({ getContext: () => null });
    expect(() => { field.setMode("drag"); field.setProgress(0.5); field.shock(1, 1); field.destroy(); }).not.toThrow();
  });

  it("draws one static frame under reduced motion and never starts the animation loop", () => {
    const calls = [];
    const ctx = new Proxy({}, { get: (_, k) => (...a) => calls.push([k, ...a]), set: () => true });
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const canvas = { getContext: () => ctx, style: {} };
    const field = createField(canvas, { reducedMotion: true });
    expect(calls.some(([k]) => k === "stroke")).toBe(true);
    expect(raf).not.toHaveBeenCalled();
    field.destroy();
    raf.mockRestore();
  });

  it("animates with requestAnimationFrame otherwise and stops on destroy", () => {
    const ctx = new Proxy({}, { get: () => () => {}, set: () => true });
    const raf = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(7);
    const cancel = vi.spyOn(window, "cancelAnimationFrame");
    const field = createField({ getContext: () => ctx, style: {} });
    expect(raf).toHaveBeenCalled();
    field.destroy();
    expect(cancel).toHaveBeenCalledWith(7);
    raf.mockRestore();
    cancel.mockRestore();
  });

  it("idles at a low frame rate and returns to full rate as soon as the pointer moves", () => {
    let clears = 0;
    const ctx = new Proxy({}, { get: (_, k) => (k === "clearRect" ? () => { clears += 1; } : () => {}), set: () => true });
    let pending = null;
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { pending = cb; return 1; });
    const field = createField({ getContext: () => ctx, style: {} });
    const run = (ms) => pending(ms);
    run(1000);
    expect(clears).toBe(1);
    run(1016); // 16 ms later, nothing is happening: skipped
    run(1033); // 33 ms since the last painted frame: drawn
    expect(clears).toBe(2);
    window.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 10, clientY: 10 }));
    run(1049);
    run(1066);
    expect(clears).toBe(4); // pointer in play: every frame
    field.destroy();
    raf.mockRestore();
  });

  it("falls asleep after 20 idle seconds, schedules no more frames, and wakes on the next pointer move", () => {
    let clears = 0;
    const ctx = new Proxy({}, { get: (_, k) => (k === "clearRect" ? () => { clears += 1; } : () => {}), set: () => true });
    let scheduled = 0;
    let pending = null;
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { scheduled += 1; pending = cb; return scheduled; });
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const field = createField({ getContext: () => ctx, style: {} });
    pending(5000);
    const awake = scheduled;
    expect(clears).toBe(1);
    expect(pending(21000)).toBeUndefined(); // 21 s without interaction: this frame goes to sleep
    expect(scheduled).toBe(awake); // no further requestAnimationFrame
    expect(clears).toBe(1); // and nothing was redrawn
    now.mockReturnValue(22000);
    window.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 5, clientY: 5 }));
    expect(scheduled).toBe(awake + 1); // awake again
    pending(22016);
    expect(clears).toBe(2);
    field.destroy();
    raf.mockRestore();
    now.mockRestore();
  });
});
