import { LANGS, tr } from "../i18n/core.js";
import { chooseLang, useLang } from "../i18n/index.js";

/** Compact language picker: a native select under a short label, so keyboard and touch behave as expected. */
export default function LangSelect() {
  const lang = useLang();
  return (
    <label className="lang-select">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.6 2.7 3.9 5.7 3.9 9S14.600 18.300 12 21c-2.6-2.7-3.9-5.7-3.9-9S9.400 5.700 12 3Z" />
      </svg>
      <span aria-hidden="true">{lang.toUpperCase()}</span>
      <select value={lang} onChange={(e) => chooseLang(e.target.value)} aria-label={tr("Language")}>
        {LANGS.map((l) => (
          <option key={l.id} value={l.id} lang={l.id}>{l.label}</option>
        ))}
      </select>
    </label>
  );
}
