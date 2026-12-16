// The logo mark without its tile: three ascending bars and the rising accent line (same geometry as public/logo.svg).
export function Glyph({ size = 22 }) {
  return (
    <svg className="glyph" width={size} height={size} viewBox="8 7 48 48" aria-hidden="true">
      <path d="M10 54V45a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3V54z" fill="currentColor" opacity="0.4" />
      <path d="M26 54V37a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3V54z" fill="currentColor" opacity="0.68" />
      <path d="M42 54V29a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3V54z" fill="currentColor" />
      <path d="M13 33L30 23L39 28L51 13" fill="none" stroke="var(--accent)" strokeWidth="4.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="51" cy="13" r="5.4" fill="var(--accent)" />
    </svg>
  );
}

export default function Wordmark({ onClick, label }) {
  const inner = (
    <>
      <Glyph />
      <span className="wordmark-text">BI Everything</span>
    </>
  );
  if (!onClick) return <div className="wordmark">{inner}</div>;
  return (
    <button type="button" className="wordmark wordmark-button" onClick={onClick} aria-label={label}>
      {inner}
    </button>
  );
}
