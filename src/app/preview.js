// The preview is the exported report plus a small, clearly separated shell layer.
// `html` (what "Download HTML" saves) is never touched except for the theme; the preview string adds
// - data-mode="preview" and a style that hides the report's own brand bar (the shell already shows one),
// - a tiny script that forwards file drags out of the sandboxed frame, because drag events inside an iframe
//   never reach the parent window.
// Messages (always posted with targetOrigin "*": the sandboxed frame has an opaque origin):
//   shell -> report  {type:"bi-theme", theme}        {type:"bi-config", downloads:true}
//   report -> shell  {type:"bi-drag", state:"enter"}  {type:"bi-drop", files:[File]}

const SHELL_STYLE = "html[data-mode=preview] header.top{display:none!important}";

// Plain ES5 on purpose: it runs inside the report document, not through the bundler.
const DRAG_SHIM = `(function(){
function files(e){var t=e.dataTransfer&&e.dataTransfer.types;return !!t&&Array.prototype.indexOf.call(t,"Files")>=0}
addEventListener("dragenter",function(e){if(!files(e))return;e.preventDefault();parent.postMessage({type:"bi-drag",state:"enter"},"*")});
addEventListener("dragover",function(e){if(!files(e))return;e.preventDefault();e.dataTransfer.dropEffect="copy"});
addEventListener("drop",function(e){if(!files(e))return;e.preventDefault();parent.postMessage({type:"bi-drop",files:Array.prototype.slice.call(e.dataTransfer.files)},"*")});
})();`;

const HTML_TAG = /^(\s*<!doctype html>\s*<html\b[^>]*?)\sdata-theme="(?:dark|light|auto)"/i;
const MODE_ATTR = /^(\s*<!doctype html>\s*<html\b[^>]*?\sdata-mode=")export(")/i;

/** The export string with the given theme as its default. Only the root attribute changes. */
export function withTheme(html, theme) {
  if (theme !== "dark" && theme !== "light") return html;
  return html.replace(HTML_TAG, `$1 data-theme="${theme}"`);
}

/** What the iframe shows: the export plus the shell layer. Stable for a given report, so a theme switch never reloads it. */
export function toPreview(html) {
  const marked = html.replace(MODE_ATTR, "$1preview$2");
  const at = marked.lastIndexOf("</body>");
  const layer = `<style id="bi-shell-style">${SHELL_STYLE}</style><script id="bi-shell-shim">${DRAG_SHIM}</script>`;
  return at < 0 ? marked + layer : marked.slice(0, at) + layer + marked.slice(at);
}

/** Tells the report which theme to show without rebuilding it. */
export function postTheme(frameWindow, theme) {
  if (frameWindow) frameWindow.postMessage({ type: "bi-theme", theme }, "*");
}

/** Switches on the report's own CSV export button (it stays hidden when the frame may not download). */
export function postConfig(frameWindow) {
  if (frameWindow) frameWindow.postMessage({ type: "bi-config", downloads: true }, "*");
}
