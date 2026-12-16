import { STAGES } from "../core/analyze.js";
import { formatBytes } from "../core/analyze-steps.js";
import { activeStageIndex, railFraction } from "./stage-rail.js";
import { LiveNumber } from "./LiveNumber.jsx";

const LABELS = { size: "File size", bytesRead: "Bytes read" };
const HIDDEN = new Set(["bytesRead", "size"]);
const CLASS_NAMES = ["Zero", "Control", "Text", "High", "0xFF"];
const MAX_EXTRA = 4;

function humanize(key) {
  if (LABELS[key]) return LABELS[key];
  const spaced = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function stageState(index, activeIndex) {
  if (index < activeIndex) return "done";
  return index === activeIndex ? "active" : "todo";
}

function Readout({ counters, size }) {
  const read = typeof counters.bytesRead === "number" ? counters.bytesRead : 0;
  const extra = Object.entries(counters).filter(([k, v]) => !HIDDEN.has(k) && v !== undefined && v !== null && v !== "").slice(0, MAX_EXTRA);
  return (
    <div className="readout">
      <p className="readout-main">
        <span className="readout-label">Bytes read</span>
        <span className="readout-figure"><LiveNumber value={read} /></span>
        <span className="readout-of">of {formatBytes(size)}</span>
      </p>
      {extra.length ? (
        <dl className="counters">
          {extra.map(([key, value]) => (
            <div key={key} className="counter">
              <dt>{humanize(key)}</dt>
              <dd>{typeof value === "number" ? <LiveNumber value={value} /> : String(value)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

function where(sample) {
  const places = sample.windows.length;
  if (sample.bytes.length >= sample.fileSize) return "the whole file";
  return places === 1 ? "the start of the file" : `${places} places in the file`;
}

/** What the particles are, said plainly: the measured class mix of the sampled bytes, with the colour key. */
function SampleKey({ sample }) {
  if (!sample) return <p className="sample-key sample-key-empty">No bytes to stream.</p>;
  const rows = sample.shares.map((share, k) => ({ k, share })).filter((r) => r.share > 0).sort((a, b) => b.share - a.share);
  return (
    <div className="sample-key">
      <p className="sample-key-line">{`Streaming ${formatBytes(sample.bytes.length)} of real bytes from ${where(sample)}`}</p>
      <ul className="sample-key-list">
        {rows.map(({ k, share }) => (
          <li key={k}>
            <i className="key-swatch" style={{ "--c": `rgb(var(--byte-${k}))` }} aria-hidden="true" />
            {CLASS_NAMES[k]} <b>{share < 0.01 ? "<1" : Math.round(share * 100)}%</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Theatre({ files, progress, sample, onCancel }) {
  const activeIndex = activeStageIndex(progress.stage);
  const active = STAGES[Math.min(activeIndex, STAGES.length - 1)];
  const name = files.length === 1 ? files[0].name : `${files.length} files`;
  const size = files.reduce((s, f) => s + f.size, 0);
  const rail = railFraction(progress.fraction);

  return (
    <div className="theatre" data-settled={progress.stage === "done" ? "true" : "false"}>
      <header className="landing-bar">
        <span className="theatre-kicker">Analysing</span>
        <span className="theatre-esc">
          <button type="button" className="quiet" onClick={onCancel} data-focus-target="cancel">
            Cancel
          </button>
          <kbd aria-hidden="true">Esc</kbd>
        </span>
      </header>

      <main className="theatre-main">
        <div className="theatre-copy">
          <h1 className="theatre-title">{name}</h1>
          <p className="visually-hidden" role="status" aria-live="polite">
            {`${active.label}${progress.message ? `: ${progress.message}` : ""}`}
          </p>

          <Readout counters={progress.counters} size={size} />
          <SampleKey sample={sample} />

          <div className="meter" role="progressbar" aria-label="Analysis progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.fraction * 100)}>
            <span className="meter-fill" style={{ transform: `scaleX(${rail})` }} />
          </div>
          <ol className="pipeline">
            {STAGES.map((s, i) => (
              <li key={s.id} className="stage" data-state={stageState(i, activeIndex)}>
                <span className="stage-mark" aria-hidden="true" />
                <span className="stage-index">{String(i + 1).padStart(2, "0")}</span>
                <span className="stage-label">{s.label}</span>
                <span className="stage-detail">{i === activeIndex ? progress.message : ""}</span>
              </li>
            ))}
          </ol>
        </div>

        <div className="theatre-core" data-core aria-hidden="true">
          <span className="core-pct"><LiveNumber value={Math.round(progress.fraction * 100)} /><small>%</small></span>
        </div>
      </main>
    </div>
  );
}
