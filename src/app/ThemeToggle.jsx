import { tr } from "../i18n/core.js";

export default function ThemeToggle({ theme, onChange }) {
  const next = theme === "dark" ? "light" : "dark";
  const label = next === "light" ? tr("Switch to light theme") : tr("Switch to dark theme");
  return (
    <button type="button" className="icon-button" onClick={() => onChange(next)} aria-label={label} title={label}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <circle cx="12" cy="12" r="8" />
        <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" />
      </svg>
    </button>
  );
}
