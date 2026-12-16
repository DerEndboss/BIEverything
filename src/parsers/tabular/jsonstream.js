// Streaming reader for a JSON file that is one big array of objects: [{...},{...},...].
// Splits the text into one record string per object without ever holding the whole file as a string or as a parsed
// tree (a 300 MB array needs about 2 GB as a tree). Only top-level arrays of objects stream; anything else (wrapped
// arrays, arrays of arrays) goes through the normal parse path.

const QUOTE = 34;
const BACKSLASH = 92;
const OPEN_BRACE = 123;
const OPEN_BRACKET = 91;
const CLOSE_BRACE = 125;
const CLOSE_BRACKET = 93;

/** Does the text start with "[" followed by "{" (after a BOM and whitespace)? */
export function opensObjectArray(head) {
  return /^\s*\[\s*\{/.test(head.charCodeAt(0) === 0xfeff ? head.slice(1) : head);
}

/**
 * Feed text chunks in order with `feed(text)`; each call returns the complete top-level records (as strings) that the
 * chunk finished. State (depth, inside a string, escape, the unfinished record) carries over between chunks.
 */
export function createRecordSplitter() {
  const st = { depth: 0, inStr: false, esc: false, recording: false, buf: "", start: -1 };

  /** One character while inside a string: only the closing quote matters, and not an escaped one. */
  function inString(c) {
    if (st.esc) st.esc = false;
    else if (c === BACKSLASH) st.esc = true;
    else if (c === QUOTE) st.inStr = false;
  }

  function open(c, i) {
    if (st.depth === 1 && c === OPEN_BRACE) {
      st.start = i;
      st.recording = true;
    }
    st.depth++;
  }

  function close(text, i, out) {
    st.depth--;
    if (st.depth !== 1 || !st.recording) return;
    out.push(st.buf + text.slice(Math.max(st.start, 0), i + 1));
    st.buf = "";
    st.recording = false;
    st.start = -1;
  }

  function scan(text, out) {
    st.start = st.recording ? 0 : -1;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (st.inStr) inString(c);
      else if (c === QUOTE) st.inStr = true;
      else if (c === OPEN_BRACE || c === OPEN_BRACKET) open(c, i);
      else if (c === CLOSE_BRACE || c === CLOSE_BRACKET) close(text, i, out);
    }
    if (st.recording) st.buf += text.slice(Math.max(st.start, 0));
  }

  return {
    feed(text) {
      const out = [];
      scan(text, out);
      return out;
    },
    /** Characters of a record that never closed (a truncated file). */
    get unfinished() {
      return st.recording ? st.buf.length : 0;
    },
  };
}
