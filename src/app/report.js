import { fallbackProfile } from "../core/analyze.js";
import { AnalysisError } from "../core/analyze-steps.js";
import { tr } from "../i18n/core.js";

async function tryRender(profile, theme) {
  try {
    // loaded on demand: the landing page does not pay for the report engine (fonts, chart code)
    const { renderReport } = await import("../report/render.js");
    const html = renderReport(profile, { theme });
    return typeof html === "string" && html.length > 0 ? html : null;
  } catch {
    return null;
  }
}

/**
 * The exact string that is previewed AND downloaded. If the report engine chokes on a profile, a measured
 * fallback profile for the same file is rendered instead; only if that fails too does the caller see an error.
 */
export async function buildReport(profile, theme, file) {
  const direct = await tryRender(profile, theme);
  if (direct) return { html: direct, profile };
  const fallback = fallbackProfile(file || new File([], profile.file.name), new Error(tr("the report engine could not draw this profile")));
  fallback.file = profile.file;
  const html = await tryRender(fallback, theme);
  if (!html) throw new AnalysisError("render", tr("The report could not be built."));
  return { html, profile: fallback };
}

export function safeBaseName(name) {
  const base = String(name || "report").replace(/\.[^./\\]{1,12}$/, "").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "");
  return base.slice(0, 60) || "report";
}

export function downloadName(profile) {
  return `${safeBaseName(profile.file.name)}-bi.html`;
}

export function saveHtml(html, filename) {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
