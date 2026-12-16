import { useRef } from "react";
import Wordmark from "./Wordmark.jsx";
import ThemeToggle from "./ThemeToggle.jsx";
import HeroPlate from "./HeroPlate.jsx";
import LangSelect from "./LangSelect.jsx";
import { SAMPLES } from "../core/samples.js";
import { msg, tr } from "../i18n/core.js";

const FORMATS = msg("CSV · Excel · PDF · images · audio · video · ZIP · anything");

/** The second headline line is one translatable sentence; <em> marks the accented words wherever they fall in it. */
function accented(text) {
  const parts = text.split(/<\/?em>/);
  if (parts.length !== 3) return text;
  return (
    <>
      {parts[0]}
      <em>{parts[1]}</em>
      {parts[2]}
    </>
  );
}

export default function Landing({ dragging, theme, onTheme, onPick, onSample }) {
  const fileInput = useRef(null);
  const folderInput = useRef(null);

  const picked = (e) => {
    onPick(e.target.files);
    e.target.value = "";
  };

  return (
    <div className="landing" data-dragging={dragging ? "true" : "false"}>
      <header className="landing-bar">
        <Wordmark />
        <div className="bar-tools">
          <LangSelect />
          <ThemeToggle theme={theme} onChange={onTheme} />
        </div>
      </header>

      <main className="landing-main">
        <section className="zone" aria-labelledby="hero-title">
          <i className="corner corner-tl" aria-hidden="true" />
          <i className="corner corner-tr" aria-hidden="true" />
          <i className="corner corner-bl" aria-hidden="true" />
          <i className="corner corner-br" aria-hidden="true" />
          <HeroPlate />
          <div className="zone-copy">
            <p className="zone-label">{dragging ? tr("Release to analyse") : tr("Any file. Any size. Nothing uploaded.")}</p>
            <h1 id="hero-title" className="hero">
              <span className="hero-line">{tr("Drop anything.")}</span>
              <span className="hero-line hero-dim">{accented(tr("Get a <em>dashboard.</em>"))}</span>
            </h1>
            <div className="zone-actions">
              <button type="button" className="primary" onClick={() => fileInput.current.click()} data-focus-target="choose">
                {tr("Choose a file")}
              </button>
              <button type="button" className="quiet" onClick={() => folderInput.current.click()}>
                {tr("or a folder")}
              </button>
              <span className="hint">{tr("or paste with Ctrl+V")}</span>
            </div>
          </div>
          <input ref={fileInput} type="file" multiple hidden onChange={picked} aria-label={tr("Choose files to analyse")} />
          <input ref={folderInput} type="file" webkitdirectory="" directory="" multiple hidden onChange={picked} aria-label={tr("Choose a folder to analyse")} />
        </section>

        <nav className="samples" aria-label={tr("Sample files")}>
          <span className="samples-label">{tr("No file at hand? Try one")}</span>
          <ul>
            {SAMPLES.map((s) => (
              <li key={s.id}>
                <button type="button" className="sample" onClick={() => onSample(s.id)}>
                  <span className="sample-name">{s.name}</span>
                  <span className="sample-hint">{tr(s.hint)}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </main>

      <footer className="landing-foot">
        <p>{tr("Everything runs in this tab. No upload, no account, no tracking.")}</p>
        <a className="foot-home" href="https://pixel-cursor.com">{tr("A PixelCursor app")}</a>
        <p className="formats">{tr(FORMATS)}</p>
      </footer>
    </div>
  );
}
