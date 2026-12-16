import { useEffect, useMemo, useRef } from "react";
import Wordmark from "./Wordmark.jsx";
import ThemeToggle from "./ThemeToggle.jsx";
import { postConfig, postTheme, toPreview } from "./preview.js";
import { formatBytes } from "../core/analyze-steps.js";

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
        <Wordmark onClick={onNew} label="BI Everything, back to the start" />
        <div className="topbar-file" title={profile.file.name}>
          <span className="topbar-name">{profile.file.name}</span>
          <span className="topbar-size">{formatBytes(profile.file.size)}</span>
        </div>
        <div className="topbar-actions">
          <ThemeToggle theme={theme} onChange={onTheme} />
          <button type="button" className="primary compact" onClick={onDownload} aria-label="Download HTML">
            <span className="long">Download HTML</span>
            <span className="short" aria-hidden="true">Download</span>
          </button>
          <button type="button" className="ghost compact" onClick={onNew} aria-label="New file">
            <span className="long">New file</span>
            <span className="short" aria-hidden="true">New</span>
          </button>
        </div>
      </header>
      <iframe ref={frame} className="frame" title={`Dashboard for ${profile.file.name}`} sandbox={SANDBOX} srcDoc={srcDoc} onLoad={onLoad} />
    </div>
  );
}
