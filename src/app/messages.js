// Designed, human error messages. The UI never shows a raw exception.
const MEMORY = /allocation|out of memory|invalid array length|too large/i;

export function describeFailure(err) {
  const code = err && err.code;
  const text = err && err.message ? String(err.message) : "";
  if (code === "unreadable") {
    return {
      title: "That file would not open",
      body: "Your browser could not read it. It may have been moved or deleted, be locked by another program, or live on a drive that disconnected. Nothing was uploaded anywhere.",
      detail: text,
    };
  }
  if (code === "render" || MEMORY.test(text)) {
    return {
      title: MEMORY.test(text) ? "This file is too big for the browser" : "The dashboard could not be drawn",
      body: MEMORY.test(text)
        ? "The tab ran out of memory while working on it. Try a smaller file, or close other heavy tabs and retry."
        : "The analysis finished, but turning it into a report failed. Retry, or try a different file.",
      detail: text,
    };
  }
  return {
    title: "Something went wrong",
    body: "The analysis stopped unexpectedly. Your file is untouched and nothing left your browser. Retrying usually works.",
    detail: text,
  };
}
