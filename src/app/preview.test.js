import { describe, expect, it, vi } from "vitest";
import { postConfig, postTheme, toPreview, withTheme } from "./preview.js";
import { describePhase, sessionName } from "./usePhaseEffects.js";

const report = (theme = "dark") =>
  `<!doctype html>\n<html lang="en" data-theme="${theme}" data-mode="export"><head><title>x</title></head><body><p data-theme="dark">hi</p><script>1</script></body></html>`;

describe("preview layer", () => {
  it("changes only the root theme attribute of the export", () => {
    const out = withTheme(report("dark"), "light");
    expect(out).toContain('<html lang="en" data-theme="light" data-mode="export">');
    expect(out).toContain('<p data-theme="dark">'); // content further down is untouched
    expect(out.length).toBe(report("dark").length + 1);
    expect(withTheme(report("dark"), "auto")).toBe(report("dark"));
    expect(withTheme("<p>no html tag</p>", "light")).toBe("<p>no html tag</p>");
  });

  it("marks the preview and adds the shell layer once, last before </body>, without touching the export", () => {
    const html = report();
    const preview = toPreview(html);
    expect(preview).toContain('data-mode="preview"');
    expect(preview.match(/bi-shell-shim/g)).toHaveLength(1);
    expect(preview.indexOf("bi-shell-shim")).toBeGreaterThan(preview.indexOf("<script>1</script>"));
    expect(preview.endsWith("</body></html>")).toBe(true);
    expect(html).not.toContain("bi-shell-shim");
    expect(preview.replace(/<style id="bi-shell-style">.*<\/script>(?=<\/body>)/s, "").replace('data-mode="preview"', 'data-mode="export"')).toBe(html);
  });

  it("hides the report's own brand bar and forwards file drags only, as plain ES5", () => {
    const preview = toPreview(report());
    expect(preview).toContain("header.top{display:none");
    expect(preview).toContain('"bi-drag"');
    expect(preview).toContain('"bi-drop"');
    expect(preview).not.toMatch(/=>|\blet\b|\bconst\b/);
    expect(() => new Function(preview.match(/<script id="bi-shell-shim">([\s\S]*?)<\/script>/)[1])).not.toThrow();
  });

  it("still returns a usable string for html without a body", () => {
    expect(toPreview("<p>x</p>")).toContain("bi-shell-shim");
  });

  it("posts theme and config to the frame with the wildcard origin the opaque sandbox requires", () => {
    const post = vi.fn();
    postTheme({ postMessage: post }, "light");
    postConfig({ postMessage: post });
    expect(post.mock.calls).toEqual([[{ type: "bi-theme", theme: "light" }, "*"], [{ type: "bi-config", downloads: true }, "*"]]);
    expect(() => { postTheme(null, "dark"); postConfig(undefined); }).not.toThrow();
  });
});

describe("phase descriptions", () => {
  it("gives every phase a title and a screen-reader announcement", () => {
    expect(describePhase("working", "a.csv")).toEqual({ title: "Analysing a.csv | BI Everything", announce: "Analysing a.csv. Press Escape to cancel." });
    expect(describePhase("report", "a.csv").announce).toBe("Report ready: a.csv");
    expect(describePhase("error", "a.csv").title).toContain("Could not read a.csv");
    expect(describePhase("landing", "").announce).toBe("");
  });

  it("names a session by file, count or finished profile", () => {
    expect(sessionName([{ name: "a.csv" }])).toBe("a.csv");
    expect(sessionName([{ name: "a" }, { name: "b" }])).toBe("2 files");
    expect(sessionName([], { file: { name: "3 files" } })).toBe("3 files");
    expect(sessionName([], null)).toBe("");
  });
});
