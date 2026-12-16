import { abortError } from "../core/analyze-steps.js";
import { getLang } from "../i18n/core.js";

/** True when a module Worker can be created here (false in jsdom and very old browsers). */
export function canUseWorker() {
  return typeof Worker === "function";
}

function workerFailure(message) {
  const e = new Error(message);
  e.workerFailure = true;
  return e;
}

/**
 * One lazily created module worker per analysis. `call` resolves with the worker's result, forwards progress
 * and terminates the worker on abort (the only real way to cancel a running parser).
 * Infrastructure problems (script fails to load, structured clone fails) reject with `workerFailure: true`
 * so the caller can retry on the main thread; parser errors reject normally.
 */
export function createWorkerChannel() {
  let worker = null;
  let nextId = 1;

  function dispose() {
    if (worker) worker.terminate();
    worker = null;
  }

  function get() {
    if (!worker) worker = new Worker(new URL("./analyze.worker.js", import.meta.url), { type: "module" });
    return worker;
  }

  function call(message, { onProgress, signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(abortError());
      const id = nextId++;
      let w;
      try {
        w = get();
      } catch (cause) {
        return reject(workerFailure(cause.message));
      }
      const cleanup = () => {
        w.removeEventListener("message", onMessage);
        w.removeEventListener("error", onError);
        w.removeEventListener("messageerror", onError);
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      function onMessage(event) {
        const m = event.data;
        if (!m || m.id !== id) return;
        if (m.type === "progress") return onProgress && onProgress(m.fraction, m.message, m.counters);
        cleanup();
        if (m.type === "result") return resolve(m.value);
        const err = new Error(m.message);
        err.name = m.name || "Error";
        err.code = m.code;
        reject(err);
      }
      function onError(event) {
        cleanup();
        dispose();
        reject(workerFailure((event && event.message) || "worker failed"));
      }
      function onAbort() {
        cleanup();
        dispose();
        reject(abortError());
      }
      w.addEventListener("message", onMessage);
      w.addEventListener("error", onError);
      w.addEventListener("messageerror", onError);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      try {
        w.postMessage({ id, lang: getLang(), ...message });
      } catch (cause) {
        cleanup();
        reject(workerFailure(cause.message));
      }
    });
  }

  return { call, dispose };
}
