import { useRef } from "react";
import Wordmark from "./Wordmark.jsx";
import ThemeToggle from "./ThemeToggle.jsx";
import HeroPlate from "./HeroPlate.jsx";
import { SAMPLES } from "../core/samples.js";

const FORMATS = "CSV · Excel · PDF · images · audio · video · ZIP · anything";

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
        <ThemeToggle theme={theme} onChange={onTheme} />
      </header>

      <main className="landing-main">
        <section className="zone" aria-labelledby="hero-title">
          <i className="corner corner-tl" aria-hidden="true" />
          <i className="corner corner-tr" aria-hidden="true" />
          <i className="corner corner-bl" aria-hidden="true" />
          <i className="corner corner-br" aria-hidden="true" />
          <HeroPlate />
          <div className="zone-copy">
            <p className="zone-label">{dragging ? "Release to analyse" : "Any file. Any size. Nothing uploaded."}</p>
            <h1 id="hero-title" className="hero">
              <span className="hero-line">Drop anything.</span>
              <span className="hero-line hero-dim">Get a <em>dashboard.</em></span>
            </h1>
            <div className="zone-actions">
              <button type="button" className="primary" onClick={() => fileInput.current.click()} data-focus-target="choose">
                Choose a file
              </button>
              <button type="button" className="quiet" onClick={() => folderInput.current.click()}>
                or a folder
              </button>
              <span className="hint">or paste with Ctrl+V</span>
            </div>
          </div>
          <input ref={fileInput} type="file" multiple hidden onChange={picked} aria-label="Choose files to analyse" />
          <input ref={folderInput} type="file" webkitdirectory="" directory="" multiple hidden onChange={picked} aria-label="Choose a folder to analyse" />
        </section>

        <nav className="samples" aria-label="Sample files">
          <span className="samples-label">No file at hand? Try one</span>
          <ul>
            {SAMPLES.map((s) => (
              <li key={s.id}>
                <button type="button" className="sample" onClick={() => onSample(s.id)}>
                  <span className="sample-name">{s.name}</span>
                  <span className="sample-hint">{s.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </main>

      <footer className="landing-foot">
        <p>Everything runs in this tab. No upload, no account, no tracking.</p>
        <a className="foot-home" href="https://pixel-cursor.com">A PixelCursor app</a>
        <p className="formats">{FORMATS}</p>
      </footer>
    </div>
  );
}
