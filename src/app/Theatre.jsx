import { STAGES } from "../core/analyze.js";
import { formatBytes } from "../core/analyze-steps.js";
import { activeStageIndex, railFraction } from "./stage-rail.js";
import { LiveNumber } from "./LiveNumber.jsx";
import { msg, tr, trn } from "../i18n/core.js";

// Labels for the counter keys the parsers emit; an unknown key falls back to its humanised name.
const LABELS = {
  size: msg("File size"), bytesRead: msg("Bytes read"), type: msg("Type"), file: msg("File"), files: msg("Files"),
  lines: msg("Lines"), pages: msg("Pages"), words: msg("Words"), rows: msg("Rows"), sheets: msg("Sheets"),
  samples: msg("Samples"), frames: msg("Frames"),
};
const HIDDEN = new Set(["bytesRead", "size"]);
const CLASS_NAMES = [msg("Zero"), msg("Control"), msg("Text"), msg("High"), "0xFF"];
const MAX_EXTRA = 4;

function humanize(key) {
  if (Object.hasOwn(LABELS, key)) return tr(LABELS[key]);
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
        <span className="readout-label">{tr("Bytes read")}</span>
        <span className="readout-figure"><LiveNumber value={read} /></span>
        <span className="readout-of">{tr("of {size}", { size: formatBytes(size) })}</span>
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

function streamLine(sample) {
  const places = sample.windows.length;
  const size = formatBytes(sample.bytes.length);
  if (sample.bytes.length >= sample.fileSize) return tr("Streaming {size} of real bytes from the whole file", { size });
  return trn(places, "Streaming {size} of real bytes from the start of the file", "Streaming {size} of real bytes from {n} places in the file", { size, n: places });
}

/** What the particles are, said plainly: the measured class mix of the sampled bytes, with the colour key. */
function SampleKey({ sample }) {
  if (!sample) return <p className="sample-key sample-key-empty">{tr("No bytes to stream.")}</p>;
  const rows = sample.shares.map((share, k) => ({ k, share })).filter((r) => r.share > 0).sort((a, b) => b.share - a.share);
  return (
    <div className="sample-key">
      <p className="sample-key-line">{streamLine(sample)}</p>
      <ul className="sample-key-list">
        {rows.map(({ k, share }) => (
          <li key={k}>
            <i className="key-swatch" style={{ "--c": `rgb(var(--byte-${k}))` }} aria-hidden="true" />
            {tr(CLASS_NAMES[k])} <b>{tr("{n}%", { n: share < 0.01 ? "<1" : Math.round(share * 100) })}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Theatre({ files, progress, sample, onCancel }) {
  const activeIndex = activeStageIndex(progress.stage);
  const active = STAGES[Math.min(activeIndex, STAGES.length - 1)];
  const name = files.length === 1 ? files[0].name : tr("{n} files", { n: files.length });
  const size = files.reduce((s, f) => s + f.size, 0);
  const rail = railFraction(progress.fraction);

  return (
    <div className="theatre" data-settled={progress.stage === "done" ? "true" : "false"}>
      <header className="landing-bar">
        <span className="theatre-kicker">{tr("Analysing")}</span>
        <span className="theatre-esc">
          <button type="button" className="quiet" onClick={onCancel} data-focus-target="cancel">
            {tr("Cancel")}
          </button>
          <kbd aria-hidden="true">Esc</kbd>
        </span>
      </header>

      <main className="theatre-main">
        <div className="theatre-copy">
          <h1 className="theatre-title">{name}</h1>
          <p className="visually-hidden" role="status" aria-live="polite">
            {`${tr(active.label)}${progress.message ? `: ${progress.message}` : ""}`}
          </p>

          <Readout counters={progress.counters} size={size} />
          <SampleKey sample={sample} />

          <div className="meter" role="progressbar" aria-label={tr("Analysis progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.fraction * 100)}>
            <span className="meter-fill" style={{ transform: `scaleX(${rail})` }} />
          </div>
          <ol className="pipeline">
            {STAGES.map((s, i) => (
              <li key={s.id} className="stage" data-state={stageState(i, activeIndex)}>
                <span className="stage-mark" aria-hidden="true" />
                <span className="stage-index">{String(i + 1).padStart(2, "0")}</span>
                <span className="stage-label">{tr(s.label)}</span>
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
