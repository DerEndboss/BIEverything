import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";

const root = globalThis.process.cwd();
const read = (f) => readFileSync(`${root}/${f}`, "utf8");
const HOST = "https://everybi.pixel-cursor.com";

describe("public site files", () => {
  it("point every absolute URL at the one production host", () => {
    for (const f of ["index.html", "public/robots.txt", "public/sitemap.xml"]) {
      const hosts = read(f).match(/https:\/\/[a-z.-]*pixel-cursor\.com/g) || [];
      expect(hosts.length, f).toBeGreaterThan(0);
      expect(new Set(hosts), f).toEqual(new Set([HOST]));
    }
    expect(read("index.html")).toContain(`content="${HOST}/og-image.png"`);
  });
  it("ship the icons the page links to, drawn from the one logo", () => {
    const html = read("index.html");
    for (const f of ["favicon.svg", "favicon.png"]) {
      expect(html).toContain(`./${f}`);
      expect(existsSync(`${root}/public/${f}`), f).toBe(true);
    }
    expect(read("public/favicon.svg")).toBe(read("public/logo.svg"));
  });
  it("carry a 1200x630 PNG for link previews", () => {
    const png = readFileSync(`${root}/public/og-image.png`);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });
  it("keep the lint gate strict and the fixture script free of absolute paths", () => {
    expect(JSON.parse(read("package.json")).scripts.lint).toBe("eslint . --max-warnings 0");
    expect(read("scripts/render-fixtures.mjs")).not.toMatch(/["'`]\/(tmp|home)\//);
    expect(read(".gitignore")).toMatch(/^\.fixtures-out$/m);
  });
  it("reference README screenshots that live in docs/screenshots (the folder exists, the publisher fills it)", () => {
    expect(existsSync(`${root}/docs/screenshots`)).toBe(true);
    const refs = [...read("README.md").matchAll(/src="(docs\/[^"]+)"/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(r.startsWith("docs/screenshots/") || existsSync(`${root}/${r}`), r).toBe(true);
  });
});
