// Source-code language detection and comment/blank/code line classification.

import { createRibbon } from "./ribbon.js";

const C = { line: ["//"], block: [["/*", "*/"]] };
const HASH = { line: ["#"], block: [] };

/** name -> { exts, line prefixes, block [open, close] pairs } */
const LANGS = [
  { name: "JavaScript", exts: ["js", "mjs", "cjs", "jsx"], ...C },
  { name: "TypeScript", exts: ["ts", "tsx", "mts", "cts"], ...C },
  { name: "Python", exts: ["py", "pyw", "pyi"], line: ["#"], block: [['"""', '"""'], ["'''", "'''"]] },
  { name: "Java", exts: ["java"], ...C },
  { name: "Kotlin", exts: ["kt", "kts"], ...C },
  { name: "C", exts: ["c", "h"], ...C },
  { name: "C++", exts: ["cpp", "cc", "cxx", "hpp", "hh", "hxx"], ...C },
  { name: "C#", exts: ["cs"], ...C },
  { name: "Go", exts: ["go"], ...C },
  { name: "Rust", exts: ["rs"], ...C },
  { name: "Swift", exts: ["swift"], ...C },
  { name: "Dart", exts: ["dart"], ...C },
  { name: "Scala", exts: ["scala"], ...C },
  { name: "PHP", exts: ["php"], line: ["//", "#"], block: [["/*", "*/"]] },
  { name: "Ruby", exts: ["rb", "rake"], ...HASH },
  { name: "Shell", exts: ["sh", "bash", "zsh", "fish"], ...HASH },
  { name: "PowerShell", exts: ["ps1", "psm1"], line: ["#"], block: [["<#", "#>"]] },
  { name: "SQL", exts: ["sql"], line: ["--"], block: [["/*", "*/"]] },
  { name: "Lua", exts: ["lua"], line: ["--"], block: [["--[[", "]]"]] },
  { name: "CSS", exts: ["css"], line: [], block: [["/*", "*/"]] },
  { name: "SCSS", exts: ["scss", "less", "sass"], ...C },
  { name: "GDScript", exts: ["gd"], ...HASH },
  { name: "GDShader", exts: ["gdshader", "glsl", "frag", "vert", "wgsl"], ...C },
  { name: "R", exts: ["r"], ...HASH },
  { name: "Perl", exts: ["pl", "pm"], ...HASH },
  { name: "Haskell", exts: ["hs"], line: ["--"], block: [["{-", "-}"]] },
  { name: "Elixir", exts: ["ex", "exs"], ...HASH },
  { name: "Makefile", exts: ["mk", "makefile"], ...HASH },
  { name: "Dockerfile", exts: ["dockerfile"], ...HASH },
  { name: "Batch", exts: ["bat", "cmd"], line: ["rem ", "::"], block: [] },
  { name: "Vue/Svelte", exts: ["vue", "svelte"], line: ["//"], block: [["/*", "*/"], ["<!--", "-->"]] },
  { name: "LaTeX", exts: ["tex", "sty"], line: ["%"], block: [] },
  { name: "MATLAB", exts: ["m"], line: ["%"], block: [["%{", "%}"]] },
  { name: "Assembly", exts: ["asm", "s"], line: [";", "#"], block: [] },
  { name: "Clojure/Lisp", exts: ["clj", "cljs", "lisp", "el", "scm"], line: [";"], block: [] },
  { name: "Zig", exts: ["zig"], line: ["//"], block: [] },
  { name: "Nim", exts: ["nim"], ...HASH },
  { name: "Terraform", exts: ["tf", "hcl"], line: ["#", "//"], block: [["/*", "*/"]] },
];

const SHEBANGS = [
  [/python|pypy|\buv\b|\bpipx\b/, "Python"], [/node|deno|bun/, "JavaScript"], [/bash|\bsh\b|zsh/, "Shell"],
  [/ruby/, "Ruby"], [/perl/, "Perl"], [/php/, "PHP"], [/lua/, "Lua"],
];

const BY_EXT = new Map();
for (const l of LANGS) for (const e of l.exts) BY_EXT.set(e, l);
const BY_NAME = new Map(LANGS.map((l) => [l.name, l]));

const FILE_NAMES = { dockerfile: "Dockerfile", makefile: "Makefile", gemfile: "Ruby", rakefile: "Ruby", jenkinsfile: "Java" };

export function codeLanguageByName(name) { return BY_NAME.get(name) || null; }

/** Returns the language definition for a file name (and optional first line for shebangs), or null. */
export function detectCodeLanguage(fileName, firstLine = "") {
  const lower = String(fileName || "").toLowerCase();
  const ext = lower.includes(".") ? lower.split(".").pop() : "";
  if (BY_EXT.has(ext)) return BY_EXT.get(ext);
  const byFile = FILE_NAMES[lower];
  if (byFile) return BY_NAME.get(byFile) || null;
  if (firstLine.startsWith("#!")) {
    for (const [re, name] of SHEBANGS) if (re.test(firstLine)) return BY_NAME.get(name);
  }
  return null;
}

const PY_LINE = /^(?:import [\w.]+|from [\w.]+ import |def \w+\s*\(|class \w+\s*[:(]|if __name__ ?==|@\w+|async def \w+)/;
const JS_LINE = /^(?:import .+ from ['"]|import ['"]|const \w+ = (?:require\(|\(|async|function)|export (?:default|const|function|class)|function \w+\s*\(|module\.exports)/;
const SH_LINE = /^(?:set -[euo]|if \[|fi$|esac$|for \w+ in |export \w+=|source |echo )/;
const SNIFF = [["Python", PY_LINE, 0.1], ["JavaScript", JS_LINE, 0.12], ["Shell", SH_LINE, 0.15]];

/**
 * Looks at the first lines of an extension-less or .txt file and decides whether it is source code.
 * Needs at least 4 telltale lines and a clear share of all non-blank lines, so prose is never mistaken for code.
 */
export function sniffCodeLanguage(head) {
  const lines = head.split(/\r?\n/).slice(0, 400).map((l) => l.trim()).filter((l) => l !== "");
  if (lines.length < 6) return null;
  if (lines.some((l) => /^# \/\/\/ script\b/.test(l))) return BY_NAME.get("Python");
  for (const [name, re, share] of SNIFF) {
    const hits = lines.filter((l) => re.test(l)).length;
    if (hits >= 4 && hits / lines.length >= share) return BY_NAME.get(name);
  }
  return null;
}

export function isCodeExtension(ext) { return BY_EXT.has(String(ext || "").toLowerCase()); }

function startsWithAny(line, prefixes) {
  for (const p of prefixes) if (line.startsWith(p)) return true;
  return false;
}

function openBlock(line, blocks) {
  for (const [open, close] of blocks) {
    if (line.startsWith(open)) return { open, close };
  }
  return null;
}

/** Line classifier keeping block-comment state across lines (and across stream chunks). */
export function createCodeHook(lang) {
  const counts = { code: 0, comment: 0, blank: 0 };
  const ribbon = createRibbon(3, 40);
  let closer = null;
  function classify(trimmed) {
    if (closer) {
      if (trimmed.includes(closer)) closer = null;
      return "comment";
    }
    if (startsWithAny(trimmed.toLowerCase(), lang.line)) return "comment";
    const b = openBlock(trimmed, lang.block);
    if (!b) return "code";
    if (!trimmed.slice(b.open.length).includes(b.close)) closer = b.close;
    return "comment";
  }
  return {
    line(raw) {
      const t = raw.trim();
      const kind = t === "" ? "blank" : classify(t);
      counts[kind]++;
      ribbon.add([kind === "code" ? 1 : 0, kind === "comment" ? 1 : 0, kind === "blank" ? 1 : 0]);
    },
    result() { return { ...counts, ribbon: ribbon.result() }; },
  };
}
