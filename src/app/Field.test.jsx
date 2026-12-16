import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const engine = vi.hoisted(() => ({ setMode: vi.fn(), setProgress: vi.fn(), setPalette: vi.fn(), shock: vi.fn(), destroy: vi.fn() }));
const create = vi.hoisted(() => vi.fn());
vi.mock("./field.js", () => ({ DEFAULT_PALETTE: { line: [1, 2, 3], dot: [4, 5, 6], accent: [7, 8, 9] }, createField: create }));

const { default: Field } = await import("./Field.jsx");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Field", () => {
  it("ripples once shortly after first paint, and not after it was unmounted", () => {
    vi.useFakeTimers();
    create.mockReturnValue(engine);
    const first = render(<Field mode="idle" progress={0} theme="dark" />);
    expect(engine.shock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(engine.shock).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(engine.destroy).toHaveBeenCalled();
    render(<Field mode="idle" progress={0} theme="dark" />).unmount();
    vi.advanceTimersByTime(600);
    expect(engine.shock).toHaveBeenCalledTimes(1);
  });

  it("does not ripple under prefers-reduced-motion", () => {
    vi.useFakeTimers();
    create.mockReturnValue(engine);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    render(<Field mode="idle" progress={0} theme="dark" />);
    vi.advanceTimersByTime(1000);
    expect(engine.shock).not.toHaveBeenCalled();
    expect(create.mock.calls[0][1]).toMatchObject({ reducedMotion: true });
  });
});
