import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const m = vi.hoisted(() => ({ analyzeFiles: vi.fn(), renderReport: vi.fn() }));

vi.mock("../core/analyze.js", async (importOriginal) => ({ ...(await importOriginal()), analyzeFiles: m.analyzeFiles }));
vi.mock("../report/render.js", () => ({ renderReport: m.renderReport }));

const { default: App } = await import("./App.jsx");

const profileFor = (name = "data.csv", size = 12) => ({
  version: 1, file: { name, size, mime: "text/csv", ext: "csv" }, kind: "tabular", title: name, headline: "h", insights: [],
  tabs: [{ id: "story", title: "Story", sections: [] }],
});

function dropFiles(files) {
  fireEvent.drop(window, { dataTransfer: { files, items: [], types: ["Files"] } });
}

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = () => null; // jsdom has no canvas: the field must cope with that
});

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "");
  m.analyzeFiles.mockReset().mockImplementation(async (files) => profileFor(files[0].name, files[0].size));
  m.renderReport.mockReset().mockImplementation((p, o) => `<!doctype html>\n<html lang="en" data-theme="${o.theme}" data-mode="export"><head><title>${p.title}</title></head><body>report</body></html>`);
});

afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 15)); // jsdom delivers history.back() asynchronously: let it land with no listener attached
});

describe("App", () => {
  it("renders the landing with the hero, the button and three samples", () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Drop anything.");
    expect(screen.getByRole("button", { name: "Choose a file" })).toBeInTheDocument();
    for (const name of ["sales.csv", "empty.pdf", "noise.bin"]) expect(screen.getByRole("button", { name: new RegExp(name) })).toBeInTheDocument();
    expect(screen.getByText(/nothing uploaded/i)).toBeInTheDocument();
  });

  it("handles a window drop: theatre first, then the sandboxed report iframe and a named download", async () => {
    render(<App />);
    const file = new File(["a,b\n1,2"], "orders.csv", { type: "text/csv" });
    dropFiles([file]);
    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    expect(m.analyzeFiles).toHaveBeenCalledTimes(1);
    expect(m.analyzeFiles.mock.calls[0][0]).toEqual([file]);

    const frame = await screen.findByTitle(/Dashboard for orders\.csv/, {}, { timeout: 4000 });
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-downloads");
    expect(frame.getAttribute("sandbox")).not.toContain("same-origin");
    expect(frame.getAttribute("srcdoc")).toContain("report");

    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const clicked = [];
    const spy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() { clicked.push(this.download); });
    fireEvent.click(screen.getByRole("button", { name: /Download HTML/ }));
    expect(clicked).toEqual(["orders-bi.html"]);
    spy.mockRestore();
  });

  it("runs a sample and can go back to the landing with 'New file'", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /sales\.csv/ }));
    await screen.findByTitle(/Dashboard for sales\.csv/, {}, { timeout: 4000 });
    expect(m.analyzeFiles.mock.calls[0][0][0].name).toBe("sales.csv");
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Drop anything.");
  });

  it("cancelling during analysis aborts it and returns to the landing", async () => {
    let signal;
    m.analyzeFiles.mockImplementation((files, opts) => {
      signal = opts.signal;
      return new Promise(() => {});
    });
    render(<App />);
    dropFiles([new File(["x"], "slow.bin")]);
    await screen.findByRole("progressbar");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Drop anything.");
  });

  it("shows a designed error with retry when the file cannot be read", async () => {
    m.analyzeFiles.mockRejectedValueOnce(Object.assign(new Error("NotReadableError"), { code: "unreadable" }));
    render(<App />);
    dropFiles([new File(["x"], "gone.bin")]);
    expect(await screen.findByRole("alert")).toHaveTextContent(/would not open/i);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByTitle(/Dashboard for gone\.bin/, {}, { timeout: 4000 });
    expect(m.analyzeFiles).toHaveBeenCalledTimes(2);
  });

  it("treats pasted text as a text file", async () => {
    render(<App />);
    act(() => {
      const e = new Event("paste", { bubbles: true, cancelable: true });
      e.clipboardData = { files: [], getData: () => "a,b\n1,2\n3,4\n" };
      document.body.dispatchEvent(e);
    });
    await waitFor(() => expect(m.analyzeFiles).toHaveBeenCalled());
    expect(m.analyzeFiles.mock.calls[0][0][0].name).toBe("pasted.csv");
  });

  it("switches the theme in place: srcdoc stays byte-identical, the frame gets a message, the download carries the new theme", async () => {
    render(<App />);
    dropFiles([new File(["x"], "t.csv")]);
    const frame = await screen.findByTitle(/Dashboard for t\.csv/, {}, { timeout: 4000 });
    const before = frame.getAttribute("srcdoc");
    expect(before).toContain('data-theme="dark"');
    expect(before).toContain('data-mode="preview"');
    const post = vi.fn();
    Object.defineProperty(frame, "contentWindow", { value: { postMessage: post }, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: /Switch to light theme/ }));
    expect(post).toHaveBeenCalledWith({ type: "bi-theme", theme: "light" }, "*");
    expect(screen.getByTitle(/Dashboard for t\.csv/).getAttribute("srcdoc")).toBe(before);
    expect(m.renderReport).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("bie:theme")).toBe("light");

    const blobs = [];
    URL.createObjectURL = vi.fn((blob) => { blobs.push(blob); return "blob:x"; });
    URL.revokeObjectURL = vi.fn();
    const spy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: /Download HTML/ }));
    spy.mockRestore();
    const saved = await blobs[0].text();
    expect(saved).toContain('data-theme="light"');
    expect(saved).not.toContain("bi-shell-shim");
    expect(before).toContain("bi-shell-shim");
  });

  it("sends the CSV-export switch and the current theme once the frame has loaded", async () => {
    render(<App />);
    dropFiles([new File(["x"], "t.csv")]);
    const frame = await screen.findByTitle(/Dashboard for t\.csv/, {}, { timeout: 4000 });
    const post = vi.fn();
    Object.defineProperty(frame, "contentWindow", { value: { postMessage: post }, configurable: true });
    fireEvent.load(frame);
    expect(post).toHaveBeenCalledWith({ type: "bi-config", downloads: true }, "*");
    expect(post).toHaveBeenCalledWith({ type: "bi-theme", theme: "dark" }, "*");
  });

  it("falls back to a measured report when the report engine throws", async () => {
    m.renderReport.mockImplementationOnce(() => { throw new Error("chart exploded"); });
    render(<App />);
    dropFiles([new File(["x"], "odd.csv")]);
    await screen.findByTitle(/Dashboard for odd\.csv/, {}, { timeout: 4000 });
    expect(m.renderReport).toHaveBeenCalledTimes(2);
  });

  it("swallows a file dropped while analysing and says why, instead of letting the browser navigate away", async () => {
    m.analyzeFiles.mockImplementation(() => new Promise(() => {}));
    render(<App />);
    dropFiles([new File(["x"], "slow.bin")]);
    await screen.findByRole("progressbar");
    const dt = { files: [new File(["y"], "second.csv")], items: [], types: ["Files"] };
    for (const type of ["dragEnter", "dragOver", "drop"]) expect(fireEvent[type](window, { dataTransfer: dt })).toBe(false); // false = preventDefault was called
    await waitFor(() => expect(screen.getAllByRole("status").map((n) => n.textContent).join(" ")).toMatch(/Press Escape to cancel/));
    expect(m.analyzeFiles).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("blocks a dropped link with a hint, and analyses dropped text like a paste", async () => {
    render(<App />);
    const link = { files: [], items: [], types: ["text/uri-list", "text/plain"], getData: () => "https://example.com/x.csv" };
    expect(fireEvent.dragOver(window, { dataTransfer: link })).toBe(false);
    expect(fireEvent.drop(window, { dataTransfer: link })).toBe(false);
    await waitFor(() => expect(screen.getAllByRole("status").some((n) => /not a link/.test(n.textContent))).toBe(true));
    expect(m.analyzeFiles).not.toHaveBeenCalled();

    const text = { files: [], items: [], types: ["text/plain"], getData: (t) => (t === "text/plain" ? "a,b\n1,2\n3,4\n" : "") };
    fireEvent.drop(window, { dataTransfer: text });
    await waitFor(() => expect(m.analyzeFiles).toHaveBeenCalled());
    expect(m.analyzeFiles.mock.calls[0][0][0].name).toBe("pasted.csv");
  });

  it("explains a folder that held nothing but system files", async () => {
    const { container } = render(<App />);
    const input = container.querySelector("input[webkitdirectory]");
    const junk = Object.defineProperty(new File(["x"], ".DS_Store"), "webkitRelativePath", { value: "junk/.DS_Store" });
    fireEvent.change(input, { target: { files: [junk] } });
    await waitFor(() => expect(screen.getAllByRole("status").some((n) => /system files/.test(n.textContent))).toBe(true));
    expect(m.analyzeFiles).not.toHaveBeenCalled();
  });

  it("moves focus and the document title with every phase and announces the finished report", async () => {
    render(<App />);
    expect(document.title).toMatch(/drop any file/);
    fireEvent.click(screen.getByRole("button", { name: /sales\.csv/ }));
    await screen.findByRole("progressbar");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" })));
    expect(document.title).toMatch(/^Analysing sales\.csv/);

    const frame = await screen.findByTitle(/Dashboard for sales\.csv/, {}, { timeout: 4000 });
    await waitFor(() => expect(document.activeElement).toBe(frame));
    expect(document.title).toMatch(/^sales\.csv \| BI Everything report/);
    expect(screen.getAllByRole("status").some((n) => n.textContent === "Report ready: sales.csv")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Choose a file" })));
    expect(document.title).toMatch(/drop any file/);
  });

  it("the browser Back button returns from the report to the landing page", async () => {
    const push = vi.spyOn(window.history, "pushState");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /sales\.csv/ }));
    await screen.findByTitle(/Dashboard for sales\.csv/, {}, { timeout: 4000 });
    expect(push).toHaveBeenCalledTimes(1);
    push.mockRestore();
    expect(window.history.state).toMatchObject({ "bie-session": true });
    window.history.back();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Drop anything."));
  });

  it("a file drag over the sandboxed report shows the veil, and a file dropped there is analysed", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /sales\.csv/ }));
    const frame = await screen.findByTitle(/Dashboard for sales\.csv/, {}, { timeout: 4000 });
    const veil = () => document.querySelector(".veil").getAttribute("data-show");
    expect(veil()).toBe("false");
    fireEvent(window, new MessageEvent("message", { data: { type: "bi-drag", state: "enter" }, source: window })); // wrong source: ignored
    expect(veil()).toBe("false");
    act(() => {
      fireEvent(window, new MessageEvent("message", { data: { type: "bi-drag", state: "enter" }, source: frame.contentWindow }));
    });
    expect(veil()).toBe("true");
    const dropped = new File(["a,b"], "new.csv");
    act(() => {
      fireEvent(window, new MessageEvent("message", { data: { type: "bi-drop", files: [dropped] }, source: frame.contentWindow }));
    });
    expect(veil()).toBe("false");
    await waitFor(() => expect(m.analyzeFiles).toHaveBeenCalledTimes(2));
    expect(m.analyzeFiles.mock.calls[1][0]).toEqual([dropped]);
  });

  it("hands the profile to the report engine untouched: heroSection, focus and priority arrive exactly as the parser set them", async () => {
    const section = { id: "trend", type: "line", title: "T", series: [], xType: "time", focus: { index: 2, label: "peak" }, priority: "low" };
    const profile = { ...profileFor("hero.csv"), heroSection: "trend", tabs: [{ id: "story", title: "Story", sections: [section] }] };
    m.analyzeFiles.mockImplementation(async () => profile);
    render(<App />);
    dropFiles([new File(["x"], "hero.csv")]);
    await screen.findByTitle(/Dashboard for hero\.csv/, {}, { timeout: 4000 });
    const given = m.renderReport.mock.calls[0][0];
    expect(given).toBe(profile);
    expect(given.heroSection).toBe("trend");
    expect(given.tabs[0].sections[0]).toBe(section);
  });

  it("settles the theatre on 'done' and lets the byte stream hand over before the report appears", async () => {
    const seen = [];
    const watch = new MutationObserver(() => {
      const el = document.querySelector(".theatre");
      if (el) seen.push(el.getAttribute("data-settled"));
    });
    watch.observe(document.body, { subtree: true, attributes: true, childList: true });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /sales\.csv/ }));
    await screen.findByTitle(/Dashboard for sales\.csv/, {}, { timeout: 4000 });
    watch.disconnect();
    expect(seen).toContain("true");
    expect(document.querySelector(".theatre")).toBeNull();
  });

  it("skips the hand-over under reduced motion", async () => {
    vi.stubGlobal("matchMedia", (q) => ({ matches: /reduce/.test(q), addEventListener() {}, removeEventListener() {} }));
    const seen = [];
    const watch = new MutationObserver(() => {
      const el = document.querySelector(".theatre");
      if (el) seen.push(el.getAttribute("data-settled"));
    });
    watch.observe(document.body, { subtree: true, attributes: true, childList: true });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /sales\.csv/ }));
    await screen.findByTitle(/Dashboard for sales\.csv/, {}, { timeout: 4000 });
    watch.disconnect();
    vi.unstubAllGlobals();
    expect(seen).not.toContain("true");
  });

  it("a theme switch never remounts the report frame, so the tab, scroll and search inside it survive", async () => {
    render(<App />);
    dropFiles([new File(["x"], "keep.csv")]);
    const frame = await screen.findByTitle(/Dashboard for keep\.csv/, {}, { timeout: 4000 });
    fireEvent.click(screen.getByRole("button", { name: /Switch to light theme/ }));
    fireEvent.click(screen.getByRole("button", { name: /Switch to dark theme/ }));
    expect(screen.getByTitle(/Dashboard for keep\.csv/)).toBe(frame);
    expect(m.renderReport).toHaveBeenCalledTimes(1);
  });
});
