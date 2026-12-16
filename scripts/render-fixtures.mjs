// Renders the report fixtures to standalone HTML files for visual checks.
// Usage: node scripts/render-fixtures.mjs [outDir]   (default: .fixtures-out/ in the repository, git-ignored)
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const out = process.argv[2] || fileURLToPath(new URL("../.fixtures-out", import.meta.url));
await mkdir(out, { recursive: true });
const server = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try {
  const { renderReport } = await server.ssrLoadModule("/src/report/render.js");
  const { FIXTURES } = await server.ssrLoadModule("/src/report/fixtures.js");
  for (const [name, make] of Object.entries(FIXTURES)) {
    for (const theme of ["dark", "light"]) {
      const t0 = performance.now();
      const html = renderReport(make(), { theme, mode: "export" });
      await writeFile(`${out}/${name}-${theme}.html`, html);
      console.log(`${name}-${theme}.html  ${(html.length / 1024).toFixed(0)} KB  ${(performance.now() - t0).toFixed(0)} ms`);
    }
  }
} finally {
  await server.close();
}
