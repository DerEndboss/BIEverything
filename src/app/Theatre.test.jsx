import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import Theatre from "./Theatre.jsx";
import { LiveNumber } from "./LiveNumber.jsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const progress = (over = {}) => ({ fraction: 0.5, message: "Reading rows", counters: { bytesRead: 2048, size: 4096, rows: 120 }, stage: "profile", ...over });
const files = [new File(["x".repeat(4096)], "orders.csv")];
const sample = { bytes: new Uint8Array(100), windows: [{ offset: 0, length: 100, at: 0 }], fileSize: 4096, name: "orders.csv", shares: [0.5, 0.01, 0.49, 0, 0] };

describe("Theatre", () => {
  it("shows the live counters in the big readout and the stage rail with the active stage", () => {
    const { container } = render(<Theatre files={files} progress={progress()} sample={sample} onCancel={() => {}} />);
    expect(container.querySelector(".readout-figure").textContent).toBe("2,048");
    expect(screen.getByText("of 4.00 KB")).toBeInTheDocument();
    expect(container.querySelector(".counter dt").textContent).toBe("Rows");
    expect(container.querySelector(".counter dd").textContent).toBe("120");
    const states = [...container.querySelectorAll(".stage")].map((s) => s.getAttribute("data-state"));
    expect(states).toEqual(["done", "done", "active", "todo", "todo"]);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  });

  it("tells the truth about the stream: the real sample size and the measured class mix, largest first", () => {
    render(<Theatre files={files} progress={progress()} sample={sample} onCancel={() => {}} />);
    expect(screen.getByText("Streaming 100 B of real bytes from the start of the file")).toBeInTheDocument();
    cleanup();
    render(<Theatre files={files} progress={progress()} sample={{ ...sample, fileSize: 100 }} onCancel={() => {}} />);
    expect(screen.getByText("Streaming 100 B of real bytes from the whole file")).toBeInTheDocument();
    cleanup();
    const spread = { ...sample, fileSize: 1e6, bytes: new Uint8Array(12288), windows: new Array(9).fill({ offset: 0, length: 1, at: 0 }) };
    render(<Theatre files={files} progress={progress()} sample={spread} onCancel={() => {}} />);
    expect(screen.getByText("Streaming 12.0 KB of real bytes from 9 places in the file")).toBeInTheDocument();
    cleanup();
    render(<Theatre files={files} progress={progress()} sample={sample} onCancel={() => {}} />);
    const items = [...document.querySelectorAll(".sample-key-list li")].map((li) => li.textContent);
    expect(items).toEqual(["Zero 50%", "Text 49%", "Control 1%"]);
  });

  it("says so when there are no bytes to stream, instead of inventing any", () => {
    render(<Theatre files={[new File([], "e.bin")]} progress={progress()} sample={null} onCancel={() => {}} />);
    expect(screen.getByText("No bytes to stream.")).toBeInTheDocument();
  });

  it("marks every stage done and settles once the analysis is finished", () => {
    const { container } = render(<Theatre files={files} progress={progress({ fraction: 1, stage: "done" })} sample={sample} onCancel={() => {}} />);
    expect(container.querySelector(".theatre").getAttribute("data-settled")).toBe("true");
    expect([...container.querySelectorAll(".stage")].every((s) => s.getAttribute("data-state") === "done")).toBe(true);
  });

  it("names several files together and sums their size", () => {
    const many = [new File(["aa"], "a.txt"), new File(["bbb"], "b.txt")];
    render(<Theatre files={many} progress={progress({ counters: { bytesRead: 1, size: 5 } })} sample={null} onCancel={() => {}} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("2 files");
    expect(screen.getByText("of 5 B")).toBeInTheDocument();
  });
});

describe("LiveNumber", () => {
  it("counts up to a new value instead of jumping, and lands exactly on it", () => {
    const frames = [];
    vi.stubGlobal("requestAnimationFrame", (cb) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const { container, rerender } = render(<LiveNumber value={0} />);
    expect(container.textContent).toBe("0");
    rerender(<LiveNumber value={1000} />);
    const t0 = performance.now();
    act(() => frames.at(-1)(t0 + 100));
    const mid = Number(container.textContent.replace(/,/g, ""));
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1000);
    act(() => frames.at(-1)(t0 + 5000));
    expect(container.textContent).toBe("1,000");
  });

  it("jumps straight to the value under reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { container, rerender } = render(<LiveNumber value={5} />);
    rerender(<LiveNumber value={4321} />);
    expect(container.textContent).toBe("4,321");
  });
});
