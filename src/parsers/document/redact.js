// Masks values that look like credentials before any line preview or word reaches a report.
// A report is meant to be shared as a standalone file, so a pasted .env must not leak its secrets.

const MASK = "••••";

// Known token shapes: the recognisable prefix stays, the rest is masked.
const TOKEN_SHAPES = [
  /\b(sk_(?:live|test)_)[A-Za-z0-9]{8,}/g,
  /\b(rk_(?:live|test)_)[A-Za-z0-9]{8,}/g,
  /\b(gh[pousr]_)[A-Za-z0-9]{20,}/g,
  /\b(github_pat_)[A-Za-z0-9_]{20,}/g,
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(xox[baprs]-)[A-Za-z0-9-]{10,}/g,
  /\b(AIza)[0-9A-Za-z_-]{30,}/g,
  /\b(eyJ)[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/g,
  /(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]{0,4000}?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];

// user:password@host inside a URL.
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]{1,12}:\/\/[^\s:@/]{1,64}:)[^\s@/]{1,128}@/gi;

// KEY=value or key: value where the key name says "secret".
const SECRET_KEY = /(\b[\w.-]{0,40}(?:secret|token|passw(?:or)?d|passwd|pwd|api[_-]?key|private[_-]?key|access[_-]?key|auth[_-]?key|credential)[\w.-]{0,20}["']?\s*[=:]\s*["']?)([^\s"',;]{3,200})/gi;

function maskRest(prefix) {
  return `${prefix}${MASK}`;
}

/** Returns {text, count}: `text` with credential-looking values masked and how many were masked. */
export function redactSecrets(input) {
  let text = String(input);
  if (text.length < 8) return { text, count: 0 };
  let count = 0;
  const bump = (fn) => (...args) => { count++; return fn(...args); };
  text = text.replace(URL_CREDENTIALS, bump((m, pre) => `${pre}${MASK}@`));
  text = text.replace(SECRET_KEY, bump((m, pre, value) => (value.includes(MASK) ? m : `${pre}${MASK}`)));
  for (const re of TOKEN_SHAPES) text = text.replace(re, bump((m, pre) => maskRest(pre)));
  return { text, count };
}

/** True when the string contains something that redactSecrets would mask (cheap pre-check first). */
const QUICK = /secret|token|passw|pwd|api[_-]?key|private|credential|access[_-]?key|sk_|rk_|gh[pousr]_|github_pat_|AKIA|ASIA|xox|AIza|eyJ|:\/\/[^\s/]*@/i;
export function mayHaveSecrets(line) {
  return QUICK.test(line);
}
