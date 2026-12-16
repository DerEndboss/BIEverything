import { Component, useCallback, useEffect, useRef, useState } from "react";
import { createStream } from "./byte-stream.js";
import { readStreamPalette } from "./stream-palette.js";

function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The ring the particles flow into is whatever element carries data-core, so the layout decides where it sits. */
function coreOf() {
  const el = document.querySelector("[data-core]");
  if (!el) return null;
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2, r: Math.min(box.width, box.height) * 0.4 };
}

function StreamCanvas({ sample, fraction, stage, phase, theme, onGone }) {
  const canvasRef = useRef(null);
  const engineRef = useRef(null);
  const [reduced] = useState(prefersReducedMotion);

  useEffect(() => {
    const engine = createStream(canvasRef.current, { reducedMotion: reduced, palette: readStreamPalette(), getCore: coreOf });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [reduced]);

  useEffect(() => {
    if (engineRef.current) engineRef.current.setSample(sample);
  }, [sample]);

  useEffect(() => {
    if (engineRef.current) engineRef.current.setProgress(fraction);
  }, [fraction]);

  useEffect(() => {
    if (engineRef.current) engineRef.current.setPalette(readStreamPalette());
  }, [theme]);

  useEffect(() => {
    if (stage === "done" && engineRef.current) engineRef.current.condense();
  }, [stage]);

  useEffect(() => {
    if (phase === "report" && engineRef.current) engineRef.current.fadeOut(onGone);
  }, [phase, onGone]);

  return <canvas ref={canvasRef} className="stream" aria-hidden="true" />;
}

/** The stream is decoration: if it ever throws, the analysis and the report carry on without it. */
class Guard extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Real bytes of the dropped file streaming into the core while it is analysed, condensing into a class ribbon when the
 * analysis is done, and fading out over the report. Mounted from the start of the analysis; removes itself when done.
 */
export default function Stream(props) {
  const [gone, setGone] = useState(false);
  const onGone = useCallback(() => setGone(true), []);
  return gone ? null : (
    <Guard>
      <StreamCanvas {...props} onGone={onGone} />
    </Guard>
  );
}
