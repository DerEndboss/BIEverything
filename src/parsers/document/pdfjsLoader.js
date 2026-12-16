// Loads pdf.js lazily. The legacy build ships polyfills, so one code path works in every browser and in tests.

import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

let cached = null;
// Held in a variable so bundlers leave this node-only fallback (1.2 MB) out of the browser build.
const FAKE_WORKER = "pdfjs-dist/legacy/build/pdf.worker.mjs";

export function loadPdfjs() {
  if (!cached) {
    cached = (async () => {
      const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (typeof Worker === "undefined") {
        // No Worker (Node, jsdom): run pdf.js' worker code inline through its "fake worker" hook.
        await import(/* @vite-ignore */ FAKE_WORKER);
      } else {
        lib.GlobalWorkerOptions.workerSrc = workerUrl;
      }
      return lib;
    })();
    cached.catch(() => { cached = null; });
  }
  return cached;
}
