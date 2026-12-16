import { useCallback, useEffect, useRef, useState } from "react";
import Field from "./Field.jsx";
import Stream from "./Stream.jsx";
import Landing from "./Landing.jsx";
import Theatre from "./Theatre.jsx";
import ReportView from "./ReportView.jsx";
import ErrorView from "./ErrorView.jsx";
import Notice from "./Notice.jsx";
import { describeFailure } from "./messages.js";
import { downloadName, saveHtml } from "./report.js";
import { filesFromInput } from "./intake.js";
import { withTheme } from "./preview.js";
import { NOTICES, useIntake } from "./useIntake.js";
import { useSession } from "./useSession.js";
import { useSample } from "./useSample.js";
import { useTheme } from "./useTheme.js";
import { useBackStack } from "./useBackStack.js";
import { tr } from "../i18n/core.js";
import { useLang } from "../i18n/index.js";
import { sessionName, usePhaseEffects } from "./usePhaseEffects.js";
import { makeSample } from "../core/samples.js";

const NOTICE_MS = 6000;

function fieldMode(phase, dragging) {
  if (phase === "working") return "work";
  return dragging && phase !== "report" ? "drag" : "idle";
}

function Veil({ show }) {
  return (
    <div className="veil" data-show={show ? "true" : "false"} aria-hidden="true">
      <p>{tr("Drop to analyse another file")}</p>
    </div>
  );
}

function useNotice() {
  const [notice, setNotice] = useState("");
  const timer = useRef(0);
  const show = useCallback((text) => {
    clearTimeout(timer.current);
    setNotice(text);
    timer.current = setTimeout(() => setNotice(""), NOTICE_MS);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [notice, show];
}

export default function App() {
  const [theme, setTheme] = useTheme();
  const { state, start, reset, retry } = useSession(theme);
  const { phase, run, files, progress, profile, html, error } = state;
  const [announcement, setAnnouncement] = useState("");
  const [notice, showNotice] = useNotice();
  const { enter, leave } = useBackStack(reset);
  const streaming = phase === "working" || phase === "report";
  const sample = useSample(files, streaming);
  const lang = useLang();
  // findings are worded while the file is analysed, so a language switch re-runs the analysis of the open files
  const worded = useRef(lang);
  useEffect(() => {
    if (worded.current === lang) return;
    worded.current = lang;
    if (phase === "report" || phase === "working") retry();
  }, [lang, phase, retry]);

  const begin = useCallback((list, skipped) => {
    enter();
    start(list, skipped);
  }, [enter, start]);
  const dragging = useIntake({ onFiles: begin, onNotice: showNotice, enabled: phase !== "working" });
  usePhaseEffects(phase, sessionName(files, profile), setAnnouncement);

  const onPick = useCallback((list) => {
    const { files: picked, skipped, ignored } = filesFromInput(list);
    if (picked.length) begin(picked, skipped);
    else if (ignored > 0) showNotice(tr(NOTICES.junk));
  }, [begin, showNotice]);

  const onSample = useCallback((id) => begin([makeSample(id)], 0), [begin]);

  useEffect(() => {
    if (phase !== "working" && phase !== "error") return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") leave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, leave]);

  // the preview never reloads on a theme switch, so the saved file gets the theme that is on screen right now
  const download = () => saveHtml(withTheme(html, theme), downloadName(profile));

  return (
    <div className="app" data-phase={phase}>
      {phase !== "report" ? <Field mode={fieldMode(phase, dragging)} progress={progress.fraction} theme={theme} /> : null}
      {streaming ? <Stream key={run} sample={sample} fraction={progress.fraction} stage={progress.stage} phase={phase} theme={theme} /> : null}
      {phase === "landing" ? <Landing dragging={dragging} theme={theme} onTheme={setTheme} onPick={onPick} onSample={onSample} /> : null}
      {phase === "working" ? <Theatre files={files} progress={progress} sample={sample} onCancel={leave} /> : null}
      {phase === "report" ? (
        <ReportView profile={profile} html={html} theme={theme} onTheme={setTheme} onNew={leave} onDownload={download} />
      ) : null}
      {phase === "error" ? <ErrorView failure={describeFailure(error)} files={files} onRetry={retry} onNew={leave} /> : null}
      <Veil show={dragging && phase === "report"} />
      <Notice text={notice} announcement={announcement} />
    </div>
  );
}
