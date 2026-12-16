import { useEffect, useRef, useState } from "react";
import { formatInt } from "../core/analyze-steps.js";

const TWEEN_MS = 480;

function reducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A number that counts up to its latest value. The text is written straight to the DOM (never through React state), so
 * a counter that updates ten times a second costs no renders. The first value is what React renders; later ones tween.
 */
export function LiveNumber({ value }) {
  const ref = useRef(null);
  const shown = useRef(value);
  const [first] = useState(() => formatInt(value));
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    if (reducedMotion() || typeof requestAnimationFrame !== "function") {
      shown.current = value;
      el.textContent = formatInt(value);
      return undefined;
    }
    const from = shown.current;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now) => {
      const u = Math.min(1, (now - t0) / TWEEN_MS);
      shown.current = from + (value - from) * (1 - (1 - u) ** 3);
      el.textContent = formatInt(Math.round(shown.current));
      if (u < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span ref={ref}>{first}</span>;
}
