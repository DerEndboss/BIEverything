import { useEffect, useRef } from "react";
import { msg, tr } from "../i18n/core.js";
import { useLang } from "../i18n/index.js";

const BASE_TITLE = msg("BI Everything: drop any file, get a dashboard");

/** One short name for the files of a session ("sales.csv", "3 files"). */
export function sessionName(files, profile) {
  if (profile && profile.file && profile.file.name) return profile.file.name;
  if (!files || files.length === 0) return "";
  return files.length === 1 ? files[0].name : tr("{n} files", { n: files.length });
}

/** Title and screen-reader announcement for a phase. Pure, so it can be tested without a DOM. */
export function describePhase(phase, name) {
  switch (phase) {
    case "working":
      return { title: tr("Analysing {name} | BI Everything", { name }), announce: tr("Analysing {name}. Press Escape to cancel.", { name }) };
    case "report":
      return { title: tr("{name} | BI Everything report", { name }), announce: tr("Report ready: {name}", { name }) };
    case "error":
      return { title: tr("Could not read {name} | BI Everything", { name }), announce: tr("Could not read {name}.", { name }) };
    default:
      return { title: tr(BASE_TITLE), announce: "" };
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
  const lang = useLang();
  useEffect(() => {
    const { title, announce } = describePhase(phase, name);
    document.title = title;
    setAnnouncement(announce);
  }, [phase, name, setAnnouncement, lang]);
  // separate from the title: a language switch must re-word the title without pulling the focus away from the picker
  useEffect(() => {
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
  }, [phase, name]);
}
