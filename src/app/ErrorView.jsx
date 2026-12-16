import Wordmark from "./Wordmark.jsx";
import { tr } from "../i18n/core.js";

export default function ErrorView({ failure, files, onRetry, onNew }) {
  const names = files.map((f) => f.name).join(", ");
  return (
    <div className="landing">
      <header className="landing-bar">
        <Wordmark />
      </header>
      <main className="landing-main">
        <section className="zone problem" role="alert" aria-labelledby="problem-title">
          <i className="corner corner-tl" aria-hidden="true" />
          <i className="corner corner-tr" aria-hidden="true" />
          <i className="corner corner-bl" aria-hidden="true" />
          <i className="corner corner-br" aria-hidden="true" />
          <p className="zone-label">{names.length > 70 ? `${names.slice(0, 69)}…` : names}</p>
          <h1 id="problem-title" className="hero problem-title">
            {failure.title}
          </h1>
          <p className="problem-body">{failure.body}</p>
          {failure.detail ? <p className="problem-detail">{failure.detail}</p> : null}
          <div className="zone-actions">
            <button type="button" className="primary" onClick={onRetry} autoFocus>
              {tr("Try again")}
            </button>
            <button type="button" className="quiet" onClick={onNew}>
              {tr("Choose another file")}
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
