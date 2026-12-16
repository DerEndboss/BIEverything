import { STAGES, STAGE_EDGES } from "../core/analyze.js";

/**
 * Maps the analysis progress (uneven: profiling is 72% of the work) onto the evenly spaced stage rail, so each of the
 * five stages owns one fifth of the rail and a tick, and the fill moves through a stage in proportion to its real progress.
 */
export function railFraction(fraction, edges = STAGE_EDGES) {
  const f = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
  const stages = edges.length - 1;
  for (let i = 0; i < stages; i += 1) {
    if (f < edges[i + 1] || i === stages - 1) return (i + (f - edges[i]) / (edges[i + 1] - edges[i])) / stages;
  }
  return 1;
}

/** Which stage is running; the settled "done" stage is past the last one. */
export function activeStageIndex(stage) {
  if (stage === "done") return STAGES.length;
  return Math.max(0, STAGES.findIndex((s) => s.id === stage));
}
