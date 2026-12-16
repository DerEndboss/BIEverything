import { useEffect, useMemo, useRef } from "react";
import Wordmark from "./Wordmark.jsx";
import ThemeToggle from "./ThemeToggle.jsx";
import LangSelect from "./LangSelect.jsx";
import { postConfig, postTheme, toPreview } from "./preview.js";
import { formatBytes } from "../core/analyze-steps.js";
import { tr } from "../i18n/core.js";

// allow-downloads lets the report's own CSV export save a file; never allow-same-origin (the report stays an opaque origin)
const SANDBOX = "allow-scripts allow-downloads";

export default function ReportView({ profile, html, theme, onTheme, onNew, onDownload }) {
  const frame = useRef(null);
  // stable for the lifetime of this report: changing srcDoc would reload the frame and lose tab, scroll and search
  const srcDoc = useMemo(() => toPreview(html), [html]);
  const themeRef = useRef(theme);

  useEffect(() => {
    themeRef.current = theme;
    postTheme(frame.current && frame.current.contentWindow, theme);
  }, [theme]);

  const onLoad = () => {
    const target = frame.current && frame.current.contentWindow;
    postConfig(target);
    postTheme(target, themeRef.current);
  };

  return (
    <div className="report">
      <header className="topbar">
        <Wordmark onClick={onNew} label={tr("BI Everything, back to the start")} />
        <div className="topbar-file" title={profile.file.name}>
          <span className="topbar-name">{profile.file.name}</span>
          <span className="topbar-size">{formatBytes(profile.file.size)}</span>
        </div>
        <div className="topbar-actions">
          <LangSelect />
          <ThemeToggle theme={theme} onChange={onTheme} />
          <button type="button" className="primary compact" onClick={onDownload} aria-label={tr("Download HTML")}>
            <span className="long">{tr("Download HTML")}</span>
            <span className="short" aria-hidden="true">{tr("Download")}</span>
          </button>
          <button type="button" className="ghost compact" onClick={onNew} aria-label={tr("New file")}>
            <span className="long">{tr("New file")}</span>
            <span className="short" aria-hidden="true">{tr("New")}</span>
          </button>
        </div>
      </header>
      <iframe ref={frame} className="frame" title={tr("Dashboard for {name}", { name: profile.file.name })} sandbox={SANDBOX} srcDoc={srcDoc} onLoad={onLoad} />
    </div>
  );
}
