import { useCallback, useEffect, useReducer, useRef } from "react";
import { analyzeFiles, isAbort } from "../core/analyze.js";
import { buildReport } from "./report.js";
import { mergeCounters } from "./counters.js";
import { tr } from "../i18n/core.js";

const MIN_THEATRE_MS = 1100;
const HANDOFF_MS = 780; // the byte stream condenses into the ribbon, then the report takes over
const FLUSH_MS = 60;

const initial = {
  phase: "landing", run: 0, files: [], skipped: 0, progress: { fraction: 0, message: "", counters: {}, stage: "read" },
  profile: null, html: "", error: null,
};

function reduce(state, action) {
  switch (action.type) {
    case "start":
      return { ...initial, run: state.run + 1, phase: "working", files: action.files, skipped: action.skipped };
    case "progress": {
      const { fraction, message, counters, stage } = action;
      const merged = mergeCounters(state.progress.counters, counters);
      return { ...state, progress: { fraction: Math.max(state.progress.fraction, fraction), message, counters: merged, stage } };
    }
    case "done":
      return { ...state, phase: "report", profile: action.profile, html: action.html };
    case "fail":
      return { ...state, phase: "error", error: action.error };
    default:
      return { ...initial, run: state.run };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function prefersReducedMotion() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Owns the landing -> working -> report | error flow and the analysis lifetime (abort on new file). */
export function useSession(theme) {
  const [state, dispatch] = useReducer(reduce, initial);
  const control = useRef({ controller: null, theme, last: null, timer: 0, pending: null });

  useEffect(() => {
    control.current.theme = theme;
  }, [theme]);

  useEffect(() => {
    const c = control.current;
    return () => {
      if (c.controller) c.controller.abort();
      clearTimeout(c.timer);
    };
  }, []);

  const start = useCallback(async (files, skipped = 0) => {
    const c = control.current;
    if (c.controller) c.controller.abort();
    clearTimeout(c.timer);
    c.pending = null;
    const controller = new AbortController();
    c.controller = controller;
    c.last = { files, skipped };
    dispatch({ type: "start", files, skipped });
    const t0 = performance.now();
    const flush = () => {
      c.timer = 0;
      if (c.pending && !controller.signal.aborted) dispatch({ type: "progress", ...c.pending });
      c.pending = null;
    };
    const onProgress = (fraction, message, counters, stage) => {
      c.pending = { fraction, message, counters, stage };
      if (!c.timer) c.timer = setTimeout(flush, FLUSH_MS);
    };
    try {
      const raw = await analyzeFiles(files, { signal: controller.signal, onProgress, skipped });
      flush();
      dispatch({ type: "progress", fraction: 0.99, message: tr("Drawing the dashboard"), counters: {}, stage: "build" });
      const { html, profile } = await buildReport(raw, c.theme, files[0]);
      await sleep(Math.max(0, MIN_THEATRE_MS - (performance.now() - t0)));
      if (controller.signal.aborted) return;
      if (!prefersReducedMotion()) {
        dispatch({ type: "progress", fraction: 1, message: tr("Done"), counters: {}, stage: "done" });
        await sleep(HANDOFF_MS);
      }
      if (!controller.signal.aborted) dispatch({ type: "done", profile, html });
    } catch (err) {
      if (isAbort(err) || controller.signal.aborted) return;
      dispatch({ type: "fail", error: err });
    }
  }, []);

  const reset = useCallback(() => {
    const c = control.current;
    if (c.controller) c.controller.abort();
    clearTimeout(c.timer);
    dispatch({ type: "reset" });
  }, []);

  const retry = useCallback(() => {
    const last = control.current.last;
    if (last) start(last.files, last.skipped);
  }, [start]);

  return { state, start, reset, retry };
}
