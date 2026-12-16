import { useEffect, useRef } from "react";

const BASE_TITLE = "BI Everything: drop any file, get a dashboard";

/** One short name for the files of a session ("sales.csv", "3 files"). */
export function sessionName(files, profile) {
  if (profile && profile.file && profile.file.name) return profile.file.name;
  if (!files || files.length === 0) return "";
  return files.length === 1 ? files[0].name : `${files.length} files`;
}

/** Title and screen-reader announcement for a phase. Pure, so it can be tested without a DOM. */
export function describePhase(phase, name) {
  switch (phase) {
    case "working":
      return { title: `Analysing ${name} | BI Everything`, announce: `Analysing ${name}. Press Escape to cancel.` };
    case "report":
      return { title: `${name} | BI Everything report`, announce: `Report ready: ${name}` };
    case "error":
      return { title: `Could not read ${name} | BI Everything`, announce: `Could not read ${name}.` };
    default:
      return { title: BASE_TITLE, announce: "" };
  }
}

function focusTarget(phase) {
  if (phase === "report") return "iframe.frame";
  return phase === "working" ? "[data-focus-target='cancel']" : "[data-focus-target='choose']";
}

/**
 * Keeps document.title and a persistent polite live region in step with the phase, and moves keyboard focus to the
 * new view's primary control after every change (not on first paint, which would steal focus from the page).
 */
export function usePhaseEffects(phase, name, setAnnouncement) {
  const first = useRef(true);
  useEffect(() => {
    const { title, announce } = describePhase(phase, name);
    document.title = title;
    setAnnouncement(announce);
    if (first.current) {
      first.current = false;
      return undefined;
    }
    if (phase === "error") return undefined; // the error view focuses its own retry button
    const id = requestAnimationFrame(() => {
      const el = document.querySelector(focusTarget(phase));
      if (el) el.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [phase, name, setAnnouncement]);
}
