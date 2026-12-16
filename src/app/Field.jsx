import { useEffect, useRef, useState } from "react";
import { DEFAULT_PALETTE, createField } from "./field.js";

const INTRO_DELAY_MS = 420;

function cssRgb(style, name, fallback) {
  const parts = style.getPropertyValue(name).trim().split(/[\s,]+/).map(Number);
  return parts.length === 3 && parts.every(Number.isFinite) ? parts : fallback;
}

function readPalette() {
  const style = getComputedStyle(document.documentElement);
  return {
    line: cssRgb(style, "--field-line", DEFAULT_PALETTE.line),
    dot: cssRgb(style, "--field-dot", DEFAULT_PALETTE.dot),
    accent: cssRgb(style, "--field-accent", DEFAULT_PALETTE.accent),
  };
}

function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Full-viewport canvas. `mode`: idle | drag | work. `progress` 0..1 drives the swirl while a file is analysed. */
export default function Field({ mode, progress, theme }) {
  const canvasRef = useRef(null);
  const engineRef = useRef(null);
  const [reduced] = useState(prefersReducedMotion);

  useEffect(() => {
    const engine = createField(canvasRef.current, { reducedMotion: reduced, palette: readPalette() });
    engineRef.current = engine;
    // one ripple out of the headline on first paint, so the page is alive before any pointer moves
    const intro = reduced ? 0 : setTimeout(() => engine.shock(window.innerWidth * 0.34, window.innerHeight * 0.44, 0.75), INTRO_DELAY_MS);
    return () => {
      clearTimeout(intro);
      engine.destroy();
      engineRef.current = null;
    };
  }, [reduced]);

  useEffect(() => {
    if (engineRef.current) engineRef.current.setMode(mode);
  }, [mode]);

  useEffect(() => {
    if (engineRef.current) engineRef.current.setProgress(progress);
  }, [progress]);

  useEffect(() => {
    if (engineRef.current) engineRef.current.setPalette(readPalette());
  }, [theme]);

  return <canvas ref={canvasRef} className="field" aria-hidden="true" />;
}
