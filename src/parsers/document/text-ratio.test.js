import { describe, it, expect } from "vitest";
import { analyzeDocument } from "../document.js";
import { file } from "./testkit.js";

describe("text wording numbers", () => {
  it("groups the long-line ratio and uses a real multiplication sign", async () => {
    const long = "word ".repeat(608).trim();
    const body = `${Array(40).fill("abc").join("\n")}\n${long}\n`;
    const p = await analyzeDocument(file(body, "notes.txt"), {}, {});
    const text = p.insights.map((i) => i.text).find((t) => /median line/.test(t));
    expect(text).toMatch(/characters, [\d,]+× the median line/);
    expect(text).toMatch(/\d,\d{3}×/);
    expect(text).not.toMatch(/\dx the/);
  });
});
