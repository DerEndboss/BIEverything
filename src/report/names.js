// Display-name sanitiser: file and entry names come from untrusted input. Bidirectional controls and other
// invisible format characters can reverse or hide parts of a name ("txt.exe.csv" shown as "vsc.exe.txt"),
// so they are replaced with a visible <U+XXXX> marker. Pure; safe in a worker and in the client bundle.

const INVISIBLE = new RegExp("[\\u061C\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\uFEFF]", "g");

/** Replace bidi controls and zero-width characters with a visible <U+XXXX> placeholder. */
export function safeName(s) {
  return String(s ?? "").replace(INVISIBLE, (c) => `<U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);
}
