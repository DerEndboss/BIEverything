import { DEFAULT_STREAM_PALETTE } from "./byte-stream.js";

function triplet(style, name, fallback) {
  const parts = style.getPropertyValue(name).trim().split(/[\s,]+/).map(Number);
  return parts.length === 3 && parts.every(Number.isFinite) ? parts : fallback;
}

export function readStreamPalette() {
  const style = getComputedStyle(document.documentElement);
  return {
    classes: DEFAULT_STREAM_PALETTE.classes.map((fallback, k) => triplet(style, `--byte-${k}`, fallback)),
    accent: triplet(style, "--field-accent", DEFAULT_STREAM_PALETTE.accent),
    dim: triplet(style, "--stream-dim", DEFAULT_STREAM_PALETTE.dim),
  };
}
