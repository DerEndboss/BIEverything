// Module Web Worker: runs the worker-safe parsers (tabular, document text/archive, media binary/empty) and File DNA.
// Protocol: in {id, task:'parse'|'dna', kind, file, info}; out {id, type:'progress'|'result'|'error', ...}.
import { runParse, runDna } from "../core/analyze-steps.js";
import { loadLang } from "../i18n/core.js";

function reply(id, type, payload) {
  self.postMessage({ id, type, ...payload });
}

async function handle(msg) {
  const { id, task, kind, file, info } = msg;
  await loadLang(msg.lang);
  const ctx = {
    onProgress: (fraction, message, counters) => reply(id, "progress", { fraction, message, counters }),
    signal: undefined,
  };
  try {
    const value = task === "dna" ? await runDna(file, ctx) : await runParse(kind, file, ctx, info);
    reply(id, "result", { value });
  } catch (err) {
    reply(id, "error", { name: err && err.name, code: err && err.code, message: err && err.message ? err.message : String(err) });
  }
}

self.onmessage = (event) => {
  handle(event.data);
};
