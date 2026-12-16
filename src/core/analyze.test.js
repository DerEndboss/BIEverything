import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  tabular: vi.fn(),
  document: vi.fn(),
  media: vi.fn(),
  dna: vi.fn(),
  detect: vi.fn(),
}));

vi.mock("../parsers/tabular.js", () => ({ analyzeTabular: m.tabular }));
vi.mock("../parsers/document.js", () => ({ analyzeDocument: m.document }));
vi.mock("../parsers/media.js", () => ({ analyzeMedia: m.media }));
vi.mock("../parsers/dna.js", () => ({ fileDna: m.dna }));
vi.mock("./detect.js", () => ({ detectKind: m.detect }));

const { analyzeFile, analyzeFiles, fallbackProfile } = await import("./analyze.js");
const { validateProfile } = await import("./profile.js");

const goodPartial = () => ({
  kind: "tabular",
  headline: "600 rows, 12 columns.",
  insights: [{ text: "3 columns have gaps", tone: "warning" }],
  tabs: [{ id: "story", title: "Story", sections: [{ id: "k", type: "kpis", title: "Rows", items: [{ label: "Rows", value: 600 }] }] }],
});
const dnaSections = [{ id: "dna-kv", type: "keyvalue", title: "DNA", pairs: [{ k: "SHA-256", v: "abc" }] }];
const csv = (name = "sales.csv", text = "a,b\n1,2\n") => new File([text], name, { type: "text/csv" });

beforeEach(() => {
  m.detect.mockReset().mockReturnValue({ kind: "tabular", mime: "text/csv", label: "CSV table", ext: "csv" });
  m.tabular.mockReset().mockResolvedValue(goodPartial());
  m.document.mockReset().mockResolvedValue(goodPartial());
  m.media.mockReset().mockResolvedValue({ kind: "binary", headline: "Noise.", insights: [], tabs: [{ id: "story", title: "Story", sections: [] }] });
  m.dna.mockReset().mockResolvedValue(dnaSections);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("analyzeFile", () => {
  it("omits the modified date when the browser reports none, instead of showing 1970", async () => {
    const dated = csv("dated.csv");
    const undated = Object.defineProperty(csv("undated.csv"), "lastModified", { value: 0 });
    expect((await analyzeFile(dated)).file.lastModified).toBeGreaterThan(0);
    expect(await analyzeFile(undated)).toHaveProperty("file.name", "undated.csv");
    expect((await analyzeFile(undated)).file).not.toHaveProperty("lastModified");
  });

  it("builds a valid profile and always ends with the File DNA tab", async () => {
    const stages = [];
    const profile = await analyzeFile(csv(), { onProgress: (f, msg, c, stage) => stages.push([stage, f]) });
    expect(validateProfile(profile)).toEqual([]);
    expect(profile.version).toBe(1);
    expect(profile.file).toMatchObject({ name: "sales.csv", ext: "csv", mime: "text/csv" });
    expect(profile.title).toBe("sales.csv");
    expect(profile.subtitle).toContain("CSV table");
    expect(profile.tabs.at(-1)).toMatchObject({ id: "dna", title: "File DNA", sections: dnaSections });
    expect(m.tabular).toHaveBeenCalledTimes(1);
    const order = [...new Set(stages.map(([s]) => s))];
    expect(order).toEqual(["read", "detect", "profile", "dna"]);
    const fractions = stages.map(([, f]) => f);
    expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
  });

  it("dispatches by kind", async () => {
    m.detect.mockReturnValue({ kind: "pdf", mime: "application/pdf", label: "PDF", ext: "pdf" });
    await analyzeFile(new File(["%PDF-"], "x.pdf"));
    expect(m.document).toHaveBeenCalledTimes(1);
    m.detect.mockReturnValue({ kind: "image", mime: "image/png", label: "PNG", ext: "png" });
    await analyzeFile(new File(["x"], "x.png"));
    expect(m.media).toHaveBeenCalledTimes(1);
  });

  it("turns a parser exception into an honest fallback profile", async () => {
    m.tabular.mockRejectedValue(new Error("Unexpected token at\n    at parse (secret/path.js:1:1)"));
    const profile = await analyzeFile(csv());
    expect(validateProfile(profile)).toEqual([]);
    expect(profile.kind).toBe("tabular"); // the detected kind survives the failure, so the eyebrow matches the file
    expect(profile.tabs.at(-1).id).toBe("dna");
    const text = JSON.stringify(profile);
    expect(text).toContain("Unexpected token at");
    expect(text).not.toContain("secret/path.js");
    expect(profile.tabs[0].sections.some((s) => s.type === "callout")).toBe(true);
    expect(profile.notes[0]).toContain("failed");
  });

  it("treats a 0-byte file as empty and says so", async () => {
    m.detect.mockReturnValue({ kind: "binary", mime: "x", label: "Unknown", ext: "" });
    const profile = await analyzeFile(new File([], "nothing"));
    expect(profile.kind).toBe("empty");
    expect(m.media).toHaveBeenCalledTimes(1);
    m.media.mockRejectedValue(new Error("boom"));
    const again = await analyzeFile(new File([], "nothing"));
    expect(again.headline).toMatch(/exactly nothing/);
    expect(validateProfile(again)).toEqual([]);
  });

  it("falls back when a parser returns a profile that fails validation", async () => {
    m.tabular.mockResolvedValue({ headline: "x", insights: [], tabs: [{ id: "t", title: "T", sections: [{ id: "a", type: "nonsense", title: "A" }] }] });
    const profile = await analyzeFile(csv());
    expect(validateProfile(profile)).toEqual([]);
    expect(JSON.stringify(profile)).toContain("incomplete");
  });

  it("fills defaults when a parser omits headline, title and subtitle", async () => {
    m.tabular.mockResolvedValue({ insights: [], tabs: [{ id: "s", title: "S", sections: [] }] });
    const profile = await analyzeFile(csv());
    expect(profile.headline).toContain("sales.csv");
    expect(profile.title).toBe("sales.csv");
    expect(validateProfile(profile)).toEqual([]);
  });

  it("keeps the DNA tab truthful when fileDna fails or returns nothing", async () => {
    m.dna.mockRejectedValue(new Error("no digest"));
    const failed = await analyzeFile(csv());
    const dna = failed.tabs.at(-1);
    expect(dna.sections.map((s) => s.type)).toEqual(["keyvalue", "callout"]);
    expect(validateProfile(failed)).toEqual([]);
    m.dna.mockResolvedValue([]);
    const empty = await analyzeFile(csv());
    expect(empty.tabs.at(-1).sections[0].pairs.find((p) => p.k === "Name").v).toBe("sales.csv");
  });

  it("does not turn cancellation into a fake report", async () => {
    const controller = new AbortController();
    m.tabular.mockImplementation(async () => {
      controller.abort();
      throw new Error("whatever the parser says after abort");
    });
    await expect(analyzeFile(csv(), { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    const pre = new AbortController();
    pre.abort();
    await expect(analyzeFile(csv(), { signal: pre.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reports an unreadable file as a typed error", async () => {
    const f = csv();
    f.slice = () => ({ arrayBuffer: () => Promise.reject(new Error("NotReadableError")) });
    await expect(analyzeFile(f)).rejects.toMatchObject({ code: "unreadable" });
  });

  it("samples slices instead of reading a huge file whole, and says so", async () => {
    const size = 700 * 1024 * 1024;
    const fake = {
      name: "huge.bin", size, type: "", lastModified: 1,
      slice: (a, b) => ({ arrayBuffer: async () => new ArrayBuffer(Math.min(b, size) - a) }),
    };
    m.detect.mockReturnValue({ kind: "binary", mime: "x", label: "Binary", ext: "bin" });
    const profile = await analyzeFile(fake);
    const meta = m.dna.mock.calls[0][2];
    expect(meta).toMatchObject({ sampled: true, size });
    expect(m.dna.mock.calls[0][0].length).toBe(meta.sampleBytes);
    expect(profile.notes.join(" ")).toMatch(/too large/);
  });
});

class FakeWorker extends EventTarget {
  static mode = "ok";
  static instances = [];
  constructor() {
    super();
    this.terminated = false;
    FakeWorker.instances.push(this);
  }
  terminate() { this.terminated = true; }
  postMessage(msg) {
    if (FakeWorker.mode === "crash") return queueMicrotask(() => this.dispatchEvent(Object.assign(new Event("error"), { message: "boom" })));
    if (FakeWorker.mode === "hang") return undefined;
    const value = msg.task === "dna" ? { sections: dnaSections, meta: { sampled: false } } : { ...goodPartial(), headline: "from worker" };
    queueMicrotask(() => {
      this.dispatchEvent(Object.assign(new Event("message"), { data: { id: msg.id, type: "progress", fraction: 0.5, message: "half", counters: { rows: 3 } } }));
      this.dispatchEvent(Object.assign(new Event("message"), { data: { id: msg.id, type: "result", value } }));
    });
    return undefined;
  }
}

describe("worker path", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
  });

  it("uses the worker for worker-safe kinds and forwards progress counters", async () => {
    FakeWorker.mode = "ok";
    const seen = [];
    const profile = await analyzeFile(csv(), { onProgress: (f, msg, c) => seen.push(c) });
    expect(profile.headline).toBe("from worker");
    expect(m.tabular).not.toHaveBeenCalled();
    expect(seen.some((c) => c.rows === 3)).toBe(true);
    expect(FakeWorker.instances[0].terminated).toBe(true);
  });

  it("keeps main-thread kinds off the worker", async () => {
    FakeWorker.mode = "ok";
    m.detect.mockReturnValue({ kind: "image", mime: "image/png", label: "PNG", ext: "png" });
    await analyzeFile(new File(["x"], "a.png"));
    expect(m.media).toHaveBeenCalledTimes(1);
  });

  it("retries on the main thread when the worker itself breaks", async () => {
    FakeWorker.mode = "crash";
    const profile = await analyzeFile(csv());
    expect(m.tabular).toHaveBeenCalledTimes(1);
    expect(profile.headline).toBe("600 rows, 12 columns.");
  });

  it("terminates the worker on abort", async () => {
    FakeWorker.mode = "hang";
    const controller = new AbortController();
    const run = analyzeFile(csv(), { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeWorker.instances[0].terminated).toBe(true);
  });
});

describe("analyzeFiles", () => {
  it("combines several files into one valid profile with an overview and a tab group per file", async () => {
    const profile = await analyzeFiles([csv("a.csv"), csv("b.csv"), new File(["zz"], "c.txt")]);
    expect(validateProfile(profile)).toEqual([]);
    expect(profile.tabs[0].id).toBe("overview");
    const ids = profile.tabs.flatMap((t) => [t.id, ...t.sections.map((s) => s.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...new Set(profile.tabs.map((t) => t.group).filter(Boolean))]).toEqual(["a.csv", "b.csv", "c.txt"]);
    expect(profile.title).toBe("3 files");
    const table = profile.tabs[0].sections.find((s) => s.type === "table");
    expect(table.rows).toHaveLength(3);
  });

  it("a single file is just analyzeFile, and a broken file in a batch does not sink the batch", async () => {
    expect((await analyzeFiles([csv()])).title).toBe("sales.csv");
    const bad = csv("bad.csv");
    bad.slice = () => ({ arrayBuffer: () => Promise.reject(new Error("locked")) });
    const profile = await analyzeFiles([csv("ok.csv"), bad]);
    expect(validateProfile(profile)).toEqual([]);
    expect(profile.tabs.some((t) => t.group === "bad.csv")).toBe(true);
  });

  it("a batch invents no mime type and no modified date", async () => {
    const profile = await analyzeFiles([csv("a.csv"), csv("b.csv")]);
    expect(profile.file.mime).toBe("");
    expect(profile.file).not.toHaveProperty("lastModified");
  });

  it("fallbackProfile keeps the detected kind, and an empty file stays empty", () => {
    const xml = new File(["<a/>"], "deep.xml", { type: "text/xml" });
    expect(fallbackProfile(xml, new Error("Maximum call stack size exceeded"), { kind: "text", label: "XML document", ext: "xml" }).kind).toBe("text");
    expect(fallbackProfile(new File([], "e.txt"), new Error("x"), { kind: "text", label: "Text", ext: "txt" }).kind).toBe("empty");
    expect(fallbackProfile(xml, new Error("x"), { kind: "bogus" }).kind).toBe("binary");
  });

  it("fallbackProfile is valid on its own", () => {
    expect(validateProfile(fallbackProfile(csv(), new Error("x")))).toEqual([]);
  });
});
