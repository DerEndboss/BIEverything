// Turning drops, pastes and folders into File lists. No DOM access at import time.
export const MAX_FILES = 24;
const JUNK = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

/** System litter is recognised by its last path segment: folder inputs hand over "folder/.DS_Store". */
export function isJunk(name) {
  return JUNK.has(String(name).split(/[\\/]/).pop());
}

function readEntries(reader) {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function entryFile(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function listDirectory(entry) {
  const reader = entry.createReader();
  const all = [];
  for (;;) {
    const batch = await readEntries(reader);
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

/** Keeps the relative path as the file name so a folder drop stays readable (sub/data.csv). */
function withPath(file, path) {
  if (path === file.name) return file;
  return new File([file], path, { type: file.type, lastModified: file.lastModified });
}

async function walk(entry, out, limit) {
  if (entry.isDirectory) {
    for (const child of await listDirectory(entry)) await walk(child, out, limit);
    return;
  }
  if (isJunk(entry.name)) {
    out.ignored += 1;
    return;
  }
  if (out.files.length >= limit) {
    out.skipped += 1;
    return;
  }
  const file = await entryFile(entry);
  out.files.push(withPath(file, (entry.fullPath || entry.name).replace(/^\//, "")));
}

/** @returns {Promise<{files: File[], skipped: number, ignored: number}>} `ignored` counts system files that were left out. */
export async function filesFromDataTransfer(dt, limit = MAX_FILES) {
  // entries must be grabbed synchronously, the DataTransfer is emptied after the event handler returns
  const items = Array.from(dt.items || []);
  const entries = items.map((i) => (i.kind === "file" && i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  const plain = Array.from(dt.files || []);
  if (!entries.some((e) => e && e.isDirectory)) return capped(plain, limit);
  const out = { files: [], skipped: 0, ignored: 0 };
  for (const entry of entries) if (entry) await walk(entry, out, limit);
  return out;
}

export function capped(list, limit = MAX_FILES) {
  const files = list.filter((f) => !isJunk(f.name));
  return { files: files.slice(0, limit), skipped: Math.max(0, files.length - limit), ignored: list.length - files.length };
}

export function filesFromInput(list, limit = MAX_FILES) {
  const files = Array.from(list || []).map((f) => withPath(f, f.webkitRelativePath || f.name));
  return capped(files, limit);
}

function sniffDelimited(text) {
  const lines = text.split(/\r?\n/).filter(Boolean).slice(0, 6);
  if (lines.length < 2) return null;
  for (const [ch, ext] of [["\t", "tsv"], [",", "csv"], [";", "csv"]]) {
    const counts = lines.map((l) => l.split(ch).length - 1);
    if (counts[0] > 0 && counts.every((c) => c === counts[0])) return ext;
  }
  return null;
}

/** Name pasted text so detection finds the right reader: JSON, a spreadsheet selection (TSV/CSV) or plain text. */
export function nameForPastedText(text) {
  const t = text.trim();
  if (/^[[{]/.test(t)) {
    try {
      JSON.parse(t);
      return "pasted.json";
    } catch {
      // not JSON after all, fall through
    }
  }
  const delimited = sniffDelimited(text);
  return `pasted.${delimited || "txt"}`;
}

/** @returns {{files: File[], skipped: number}} clipboard files, or the clipboard text as one text file. */
export function filesFromClipboard(data) {
  if (!data) return { files: [], skipped: 0 };
  if (data.files && data.files.length) return capped(Array.from(data.files));
  const text = data.getData ? data.getData("text/plain") : "";
  if (!text || !text.trim()) return { files: [], skipped: 0 };
  return { files: [new File([text], nameForPastedText(text), { type: "text/plain" })], skipped: 0 };
}

const LINK_RE = /^(https?|ftp):\/\/\S+$/i;

function dragTypes(dt) {
  return dt ? Array.from(dt.types || []) : [];
}

/** True for a drag that carries a link or text rather than a file. */
export function hasTextOrLink(dt) {
  const types = dragTypes(dt);
  return types.includes("text/plain") || types.includes("text/uri-list") || types.includes("text/html");
}

/**
 * What a dropped link or text turns into. A link is never fetched (nothing leaves the tab): the caller shows a hint.
 * Other text is analysed exactly like a paste.
 * @returns {{files: File[], skipped: number, link: boolean}}
 */
export function filesFromDroppedText(dt) {
  const read = (type) => (dt && dt.getData ? dt.getData(type) || "" : "");
  const text = read("text/plain");
  const uriLine = read("text/uri-list").split(/\r?\n/).find((l) => l && !l.startsWith("#")) || "";
  const single = text.trim() || uriLine.trim();
  if (!single) return { files: [], skipped: 0, link: false };
  if (LINK_RE.test(single)) return { files: [], skipped: 0, link: true };
  return { ...filesFromClipboard({ files: [], getData: (type) => (type === "text/plain" ? text : "") }), link: false };
}

export function hasFiles(dt) {
  return dragTypes(dt).includes("Files");
}
