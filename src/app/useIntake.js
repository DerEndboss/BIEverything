import { useEffect, useRef, useState } from "react";
import { msg, tr } from "../i18n/core.js";
import { filesFromClipboard, filesFromDataTransfer, filesFromDroppedText, hasFiles, hasTextOrLink } from "./intake.js";

export const NOTICES = {
  busy: msg("An analysis is running. Press Escape to cancel it, then drop the file again."),
  link: msg("Drop a file, not a link. Nothing is fetched from the web."),
  junk: msg("Only system files were found there (.DS_Store, Thumbs.db, desktop.ini). Nothing to analyse."),
};

// a frame drag that never reaches the shell window (cancelled, left the page) must not leave the veil stuck
const FRAME_DRAG_GRACE_MS = 1500;

function isEditable(target) {
  const tag = target && target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || Boolean(target && target.isContentEditable);
}

/** The delivery step, gated by `enabled`: refuses with a notice instead of losing the drop. */
function makeDeliver(live) {
  return ({ files, skipped, ignored = 0, link = false }) => {
    const { onFiles, onNotice, enabled } = live.current;
    if (link) return onNotice(tr(NOTICES.link));
    if (!files.length) return ignored > 0 ? onNotice(tr(NOTICES.junk)) : undefined;
    if (!enabled) return onNotice(tr(NOTICES.busy));
    return onFiles(files, skipped);
  };
}

function dropData(dt, deliver) {
  if (hasFiles(dt)) return filesFromDataTransfer(dt).then(deliver, () => {});
  return Promise.resolve().then(() => deliver(filesFromDroppedText(dt)));
}

/**
 * Whole-window drop target plus paste support. Listeners stay attached in every phase: a file dropped while an
 * analysis runs must be swallowed (otherwise the browser opens it and destroys the page). Only the delivery is gated.
 * `onFiles(files, skipped)` gets whatever arrived; `onNotice(text)` explains a refused drop. Returns `dragging`.
 */
export function useIntake({ onFiles, onNotice, enabled }) {
  const [dragging, setDragging] = useState(false);
  const live = useRef({ onFiles, onNotice, enabled });
  useEffect(() => {
    live.current = { onFiles, onNotice, enabled };
  });

  useEffect(() => {
    let depth = 0;
    let graceTimer = 0;
    const deliver = makeDeliver(live);
    const show = () => setDragging(live.current.enabled);
    const hide = () => {
      depth = 0;
      clearTimeout(graceTimer);
      setDragging(false);
    };
    const onEnter = (e) => {
      if (!hasFiles(e.dataTransfer) && !hasTextOrLink(e.dataTransfer)) return;
      e.preventDefault();
      if (!hasFiles(e.dataTransfer)) return;
      depth += 1;
      show();
    };
    const onOver = (e) => {
      if (!hasFiles(e.dataTransfer) && !hasTextOrLink(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      clearTimeout(graceTimer);
    };
    const onLeave = (e) => {
      if (!hasFiles(e.dataTransfer)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e) => {
      if (!hasFiles(e.dataTransfer) && !hasTextOrLink(e.dataTransfer)) return;
      e.preventDefault();
      hide();
      dropData(e.dataTransfer, deliver);
    };
    const onPaste = (e) => {
      if (isEditable(e.target)) return;
      const got = filesFromClipboard(e.clipboardData);
      if (got.files.length) {
        e.preventDefault();
        deliver(got);
      }
    };
    const onFrameMessage = (e) => {
      const frame = document.querySelector("iframe.frame");
      if (!frame || e.source !== frame.contentWindow || !e.data) return;
      if (e.data.type === "bi-drag") {
        show();
        clearTimeout(graceTimer);
        graceTimer = setTimeout(() => depth === 0 && setDragging(false), FRAME_DRAG_GRACE_MS);
      } else if (e.data.type === "bi-drop" && Array.isArray(e.data.files)) {
        hide();
        deliver(filesFromClipboard({ files: e.data.files }));
      }
    };
    const events = [
      ["dragenter", onEnter], ["dragover", onOver], ["dragleave", onLeave], ["drop", onDrop], ["paste", onPaste], ["message", onFrameMessage],
    ];
    events.forEach(([name, fn]) => window.addEventListener(name, fn));
    return () => {
      events.forEach(([name, fn]) => window.removeEventListener(name, fn));
      clearTimeout(graceTimer);
    };
  }, []);

  return dragging;
}
