// Live counters of the analysis theatre. Parsers name the same thing differently ("bytes", "bytesRead"), so keys are
// aliased and merged: one live "Bytes read" that advances, never a stale one beside a live twin.
const ALIASES = { bytes: "bytesRead", bytesProcessed: "bytesRead", bytesSeen: "bytesRead" };

function canonical(counters) {
  const out = {};
  for (const [key, value] of Object.entries(counters || {})) out[ALIASES[key] || key] = value;
  return out;
}

export function mergeCounters(previous, incoming) {
  return { ...canonical(previous), ...canonical(incoming) };
}
