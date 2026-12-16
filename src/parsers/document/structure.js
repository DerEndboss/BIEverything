// Structure analysis for JSON, YAML / INI / TOML key files and Markdown.

import { section } from "../../core/profile.js";
import { tr, msg, getLang } from "../../i18n/core.js";
import { fmtInt, kpi, truncate } from "./util.js";
import { newNode, childOf, toProfileTree } from "./treeUtil.js";
import { barFocus, peakFocus, leadCentre } from "./signature.js";
import { WORD_RE } from "./words.js";

const TYPE_ORDER = ["object", "array", "string", "number", "boolean", "null"];

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

const MAX_VISIT = 40000000; // values walked before the counters stop (a 64 MB file holds far fewer)

function newJsonState(maxNodes) {
  return {
    nodes: 0, maxDepth: 0, types: Object.fromEntries(TYPE_ORDER.map((t) => [t, 0])), keys: new Map(),
    biggestArray: { name: "", len: 0 }, nodeCount: 1, maxNodes, overflow: false, strChars: 0, arrays: 0, truncated: false, depths: [],
  };
}

function isContainer(v) { return v !== null && typeof v === "object"; }

/** Counts one value: its type, depth and string length. Containers are pushed on the stack by the caller. */
function tallyValue(st, node, value, depth) {
  const t = typeOf(value);
  st.nodes++;
  st.types[t]++;
  if (node) node.types.add(t);
  if (depth > st.maxDepth) st.maxDepth = depth;
  st.depths[depth] = (st.depths[depth] || 0) + 1;
  if (t === "string") st.strChars += value.length;
}

function pushChild(st, stack, value, parent, key, depth, label) {
  const child = key === null ? parent : childOf(parent, key, st) || st.detached;
  child.count++;
  if (isContainer(value)) stack.push({ value, node: child, depth, label });
  else tallyValue(st, child, value, depth);
}

// A node that is not part of the printed tree: values below the tree cap are still counted, just not drawn.
function visitContainer(value, entry, st, stack) {
  const { node, depth, label } = entry;
  if (Array.isArray(value)) {
    st.arrays++;
    node.extra += value.length;
    if (value.length > st.biggestArray.len) st.biggestArray = { name: label, len: value.length };
    const item = childOf(node, "[]", st) || st.detached;
    for (const v of value) pushChild(st, stack, v, item, null, depth + 1, `${label}[]`);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    st.keys.set(k, (st.keys.get(k) || 0) + 1);
    pushChild(st, stack, v, node, k, depth + 1, k);
  }
}

function walkJson(root, maxVisit = MAX_VISIT) {
  const st = newJsonState(3000);
  st.detached = newNode("(not drawn)");
  const tree = newNode("root");
  tree.count = 1;
  const stack = [];
  if (isContainer(root)) stack.push({ value: root, node: tree, depth: 0, label: "root" });
  else tallyValue(st, tree, root, 0);
  while (stack.length) {
    if (st.nodes >= maxVisit) { st.truncated = true; break; }
    const entry = stack.pop();
    tallyValue(st, entry.node, entry.value, entry.depth);
    visitContainer(entry.value, entry, st, stack);
  }
  return { st, tree };
}

/** Display name of a path: the synthetic top-level "root" is translated, the user's own keys never are. */
export function shownPath(name) {
  return name === "root" ? tr("root") : name;
}

function jsonName(node, root) {
  const name = node === root ? tr("root") : node.name;
  const types = [...node.types].filter((t) => t !== "null");
  const hasNull = node.types.has("null");
  const base = types.join(" | ") || "null";
  if (node.types.has("array")) return tr("{name}: array, {n} items", { name, n: fmtInt(node.extra) });
  return `${name}: ${base}${hasNull && types.length ? " | null" : ""}`;
}

const SHAPE_TILES = 59;
const SHAPE_MAX_DESCENT = 4;

function weightOf(node) {
  let w = node.count;
  for (const c of node.children.values()) w += weightOf(c);
  return w;
}

function shapeGroup(node) {
  if (node.types.has("array")) return tr("Array");
  return node.types.has("object") ? tr("Object") : tr("Value");
}

/** Path of a child under `prefix`: "orders", "orders[]", "orders[].lines". */
function pathOf(prefix, name) {
  if (name === "[]") return `${prefix}[]`;
  return prefix ? `${prefix}.${name}` : name;
}

/**
 * Signature treemap of a JSON document: how many values sit below each key. A lone wrapper key ("data": {...}) is
 * stepped into, so the tiles show the first level that actually branches. Null when nothing branches.
 */
function shapeSection(tree) {
  let node = tree;
  let prefix = "";
  for (let i = 0; i < SHAPE_MAX_DESCENT; i++) {
    const next = stepInto(node);
    if (!next) break;
    prefix = pathOf(prefix, next.name);
    node = next.node;
  }
  if (node.children.size < 3 || node.children.size > SHAPE_TILES) return null; // a long tail of keys is a list, not a shape
  const kids = [...node.children.entries()].map(([name, c]) => ({ label: truncate(pathOf(prefix, name), 44), value: weightOf(c), group: shapeGroup(c) }));
  kids.sort((a, b) => b.value - a.value);
  if (kids[0].value < kids[kids.length - 1].value * 1.5) return null; // evenly sized tiles say nothing
  const subtitle = prefix ? tr("Values below each key under {path}; the tile area is how many values sit inside.", { path: truncate(prefix, 40) }) : tr("Values below each key; the tile area is how many values sit inside.");
  return section("treemap", "j-shape", tr("Where the values live"), {
    span: 12, nodes: kids, unit: tr("values"), subtitle,
  });
}

/** The child to look inside: the only one, or one that holds at least 75% of the values below this node. */
function stepInto(node) {
  if (node.children.size === 0) return null;
  const kids = [...node.children.entries()].map(([name, c]) => ({ name, node: c, w: weightOf(c) }));
  const total = kids.reduce((a, k) => a + k.w, 0);
  const top = kids.reduce((a, k) => (k.w > a.w ? k : a));
  return kids.length === 1 || top.w >= total * 0.75 ? top : null;
}

/** Signature bars for any JSON: how many values sit at each nesting level. */
function depthSection(st) {
  if (st.depths.length < 3 || st.depths.length > 48) return null; // one bar per level; absurdly deep documents get none
  const data = Array.from(st.depths, (n, d) => ({ label: d === 0 ? tr("Level 0 (root)") : tr("Level {level}", { level: d }), value: n || 0 }));
  return section("bar", "j-depth", tr("Values by nesting level"), {
    span: 12, orientation: "v", data, valueLabel: tr("values"), ordered: true, focus: barFocus(data),
    subtitle: tr("Level 0 is the document itself; each level is one step deeper into objects and arrays."),
  });
}

function typeCentre(types, nodes) {
  const lead = leadCentre(types);
  return lead ? tr("{lead} values", { lead }) : tr("{n} values", { n: fmtInt(nodes) });
}

function jsonSections(st, tree) {
  const keyBars = [...st.keys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([label, value]) => ({ label: truncate(label, 40), value }));
  const types = TYPE_ORDER.filter((t) => st.types[t] > 0).map((t) => ({ label: t, value: st.types[t] }));
  const out = [
    section("kpis", "j-kpis", tr("Structure at a glance"), {
      span: 12,
      items: [
        kpi(tr("Values"), st.nodes), kpi(tr("Max depth"), st.maxDepth), kpi(tr("Distinct keys"), st.keys.size),
        kpi(tr("Arrays"), st.arrays), kpi(tr("Biggest array"), st.biggestArray.len, { hint: shownPath(st.biggestArray.name) || undefined }),
        kpi(tr("Text in strings"), tr("{n} chars", { n: fmtInt(st.strChars) })),
      ],
    }),
    section("tree", "j-tree", tr("Shape of the document"), {
      span: 8, root: toProfileTree(tree, (node) => jsonName(node, tree)),
      subtitle: tr("Same-named siblings are merged; numbers count how often a path occurs."),
    }),
    section("donut", "j-types", tr("Value types"), { span: 4, data: types, centerLabel: typeCentre(types, st.nodes) }),
  ];
  if (keyBars.length) out.push(section("bar", "j-keys", tr("Most frequent keys"), { span: 12, orientation: "h", data: keyBars, valueLabel: tr("occurrences"), focus: barFocus(keyBars) }));
  const shape = shapeSection(tree);
  const depth = depthSection(st);
  const lead = shape || depth;
  if (lead) out.splice(1, 0, lead);
  if (shape && depth) out.splice(2, 0, depth);
  return { sections: out, hero: lead ? lead.id : "" };
}

/** Parses JSON text. Returns {ok:false,error} on a syntax error instead of throwing. */
export function analyzeJson(text, opts = {}) {
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { return { ok: false, error: String(e.message || e) }; }
  const { st, tree } = walkJson(parsed, opts.maxVisit);
  const top = typeOf(parsed);
  const notes = [];
  if (st.overflow) notes.push(tr("The structure tree draws the first 3,000 distinct paths; the value, type, depth and key counts cover the whole document."));
  if (st.truncated) notes.push(tr("The walk stopped after {n} values; the counts describe that part of the document.", { n: fmtInt(st.nodes) }));
  return { ok: true, top, st, rootLength: Array.isArray(parsed) ? parsed.length : 0, ...jsonSections(st, tree), notes };
}

// ---------- YAML / INI / TOML / .env style key files ----------

const YAML_KEY = /^(\s*)(?:-\s+)?("[^"]+"|'[^']+'|[^\s#:'"-][^:#]*?|-[^\s:][^:]*?)\s*:(?:\s|$)/;
const INI_SECTION = /^\s*\[{1,2}([^\]]+)\]{1,2}\s*$/;
const INI_KEY = /^\s*([^\s=:#;][^=:]*?)\s*[=:]\s*(.*)$/;

function addPath(root, path, st) {
  let node = root;
  for (const p of path) {
    node = childOf(node, p, st);
    if (!node) return;
    node.count++;
  }
}

/** Counts comments, list items and document breaks; returns the key match for lines that hold a key. */
function yamlKeyMatch(line, c) {
  if (/^\s*#/.test(line)) { c.comments++; return null; }
  if (/^---/.test(line) && c.stack.length) { c.docs++; c.stack.length = 0; return null; }
  if (/^\s*-\s/.test(line)) c.lists++;
  return YAML_KEY.exec(line);
}

function yamlTree(lines) {
  const root = newNode("root");
  const st = { nodeCount: 1, maxNodes: 2500, overflow: false };
  const c = { stack: [], keys: 0, lists: 0, comments: 0, docs: 1, deepest: 0 }; // stack entries: {indent, key}
  for (const raw of lines) {
    if (raw.length > LONG_LINE) continue;
    const line = raw.trimEnd();
    const m = yamlKeyMatch(line, c);
    if (!m) continue;
    c.keys++;
    const indent = m[1].length + (/^\s*-\s/.test(line) ? 2 : 0);
    while (c.stack.length && c.stack[c.stack.length - 1].indent >= indent) c.stack.pop();
    c.stack.push({ indent, key: m[2].replace(/^["']|["']$/g, "") });
    c.deepest = Math.max(c.deepest, c.stack.length);
    addPath(root, c.stack.map((s) => s.key), st);
  }
  return { root, keys: c.keys, lists: c.lists, comments: c.comments, docs: c.docs, overflow: st.overflow, depth: c.deepest };
}

function iniTree(lines, toml) {
  const root = newNode("root");
  const st = { nodeCount: 1, maxNodes: 2500, overflow: false };
  let section_ = [];
  let keys = 0; let sections = 0; let comments = 0; let deepest = 0;
  for (const raw of lines) {
    if (raw.length > LONG_LINE) continue;
    const line = raw.trim();
    if (line === "") continue;
    if (/^[#;]/.test(line)) { comments++; continue; }
    const sec = INI_SECTION.exec(line);
    if (sec) { section_ = toml ? sec[1].split(".").map((s) => s.trim()) : [sec[1].trim()]; sections++; deepest = Math.max(deepest, section_.length); addPath(root, section_, st); continue; }
    const kv = INI_KEY.exec(line);
    if (kv) { keys++; deepest = Math.max(deepest, section_.length + 1); addPath(root, [...section_, kv[1].trim()], st); }
  }
  return { root, keys, sections, comments, docs: 1, lists: 0, overflow: st.overflow, depth: deepest };
}

export function analyzeKeyFile(text, flavor) {
  const lines = text.split(/\r?\n/);
  const r = flavor === "yaml" ? yamlTree(lines) : iniTree(lines, flavor === "toml");
  const items = [kpi(tr("Keys"), r.keys), kpi(tr("Comment lines"), r.comments)];
  if (flavor === "yaml") items.push(kpi(tr("List items"), r.lists), kpi(tr("Documents"), r.docs));
  else items.push(kpi(tr("Sections"), r.sections));
  items.push(kpi(tr("Nesting depth"), r.depth));
  const sections = [
    section("kpis", "k-kpis", tr("Configuration at a glance"), { span: 12, items }),
    section("tree", "k-tree", tr("Key hierarchy"), {
      span: 12, root: toProfileTree(r.root, (n) => (n === r.root ? tr("root") : n.name)),
      subtitle: flavor === "yaml" ? tr("Inferred from indentation, not from a full YAML parser.") : tr("Sections and keys as written in the file."),
    }),
  ];
  return { sections, keys: r.keys, notes: r.overflow ? [tr("The key tree draws the first 2,500 distinct paths; key counts and nesting depth cover the whole file.")] : [], depth: r.depth };
}

// ---------- Markdown ----------

const FENCE = /^\s*(```|~~~)/;

function mdScan(text) {
  const st = { headings: [], codeBlocks: 0, links: 0, images: 0, listItems: 0, tableRows: 0, quotes: 0, prose: [], frontMatter: false, tasks: 0, doneTasks: 0, intro: 0 };
  let inFence = false;
  const lines = text.split(/\r?\n/);
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) { st.frontMatter = true; lines.splice(0, end + 1); }
  }
  for (const line of lines) {
    if (FENCE.test(line)) { inFence = !inFence; if (inFence) st.codeBlocks++; continue; }
    if (inFence) continue;
    mdLine(line, st);
  }
  return st;
}

const LONG_LINE = 10000; // headings and tables never run this long; lines beyond it are plain text

/** At the "]" at index `i` that closes the label opened at `from`: the index of the ")" ending "(target)", or -1. */
function linkEnd(line, i, from, cursor) {
  if (from < 0 || line.charCodeAt(i + 1) !== 40) return -1;
  if (cursor.close !== -1 && cursor.close < i + 2) cursor.close = line.indexOf(")", i + 2);
  return cursor.close;
}

/** The link or image closed by the "]" at `i` (its label opened at `from`), or null. */
function linkAt(line, i, from, cursor) {
  const end = linkEnd(line, i, from, cursor);
  if (end === -1) return null;
  const image = from > 0 && line.charCodeAt(from - 1) === 33;
  return !image && i === from + 1 ? null : { end, image }; // "[](...)" is not a link
}

/**
 * Finds [label](target) and ![alt](target) in one pass without regular expressions, so a line of
 * thousands of "[" cannot make the scan quadratic. Returns {links, images, text} where `text` has every
 * link replaced by its label.
 */
export function scanMdLinks(line) {
  const r = { links: 0, images: 0 };
  const cursor = { close: -2 }; // index of the last ")" found; -1 once none is left
  let out = ""; let copied = 0; let open = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 91 && open < 0) open = i;
    if (c !== 93) continue;
    const from = open;
    open = -1;
    const hit = linkAt(line, i, from, cursor);
    if (!hit) continue;
    r[hit.image ? "images" : "links"]++;
    out += line.slice(copied, hit.image ? from - 1 : from) + line.slice(from + 1, i);
    copied = hit.end + 1;
    i = hit.end;
  }
  return { ...r, text: copied === 0 ? line : out + line.slice(copied) };
}

function mdLine(line, st) {
  const h = line.length <= LONG_LINE ? /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line) : null;
  if (h) st.headings.push({ level: h[1].length, text: h[2], words: 0 });
  if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) st.listItems++;
  if (/^\s*[-*+]\s+\[[ xX]\]/.test(line)) { st.tasks++; if (/\[[xX]\]/.test(line)) st.doneTasks++; }
  if (/^\s*\|.*\|\s*$/.test(line)) st.tableRows++;
  if (/^\s*>/.test(line)) st.quotes++;
  const md = scanMdLinks(line);
  st.images += md.images;
  st.links += md.links;
  const prose = md.text.replace(/`[^`]*`/g, " ").replace(/^[#>\-*+\s|]+/, "");
  st.prose.push(prose);
  if (!h) countMdWords(st, prose);
}

/** Words belong to the heading above them (or to the text before the first heading). */
function countMdWords(st, prose) {
  const n = lineWords(prose);
  if (n === 0) return;
  if (st.headings.length === 0) st.intro += n;
  else st.headings[st.headings.length - 1].words += n;
}

function lineWords(text) {
  const m = text.length <= LONG_LINE ? text.match(WORD_RE) : null;
  return m ? m.length : 0;
}

function outlineTree(headings) {
  const root = { name: tr("Document"), value: headings.length, children: [] };
  const stack = [{ level: 0, node: root }];
  for (const h of headings.slice(0, 400)) {
    while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
    const node = { name: truncate(h.text, 70), value: 1, children: [] };
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level: h.level, node });
  }
  return prune(root);
}

function prune(n) {
  if (n.children.length === 0) delete n.children;
  else n.children.forEach(prune);
  return n;
}

/** Words per section: split at the top heading level (or the next one when the top level is used fewer than 3 times). */
function markdownUnits(st) {
  const levels = st.headings.map((h) => h.level);
  if (levels.length === 0) return [];
  const top = Math.min(...levels);
  const splitAt = levels.filter((l) => l === top).length >= 3 ? top : Math.min(top + 1, 3);
  const units = st.intro > 0 ? [{ label: tr("Before the first heading"), words: st.intro }] : [];
  for (const h of st.headings) {
    if (h.level <= splitAt || units.length === 0) units.push({ label: truncate(h.text, 44), words: 0 });
    units[units.length - 1].words += h.words;
  }
  return units.filter((u) => u.words > 0).slice(0, 60);
}

function unitsSection(st) {
  const units = markdownUnits(st);
  if (units.length < 3) return null;
  if (units.length > 24) {
    const points = units.map((u, i) => ({ x: i + 1, y: u.words }));
    return section("line", "m-units", tr("Words per section"), {
      span: 12, xType: "linear", xLabel: tr("section"), yLabel: tr("words"), area: true, series: [{ name: tr("words"), points }], focus: peakFocus(points, tr("densest section")),
    });
  }
  const data = units.map((u) => ({ label: u.label, value: u.words }));
  // additive is explicit: the chart otherwise guesses it from the word "per", which only exists in the English title
  return section("bar", "m-units", tr("Words per section"), { span: 12, orientation: "v", valueLabel: tr("words"), additive: getLang() === "en" ? undefined : false, data, focus: barFocus(data, tr("densest section"), 1) });
}

/** Structure tiles that are not zero; a document without any gets no tile row. */
function mdKpis(st) {
  const items = [
    [msg("Headings"), st.headings.length], [msg("Code blocks"), st.codeBlocks], [msg("Links"), st.links], [msg("Images"), st.images],
    [msg("List items"), st.listItems], [msg("Table rows"), st.tableRows],
  ].filter(([, n]) => n > 0).map(([label, n]) => kpi(tr(label), n));
  if (st.tasks) items.push(kpi(tr("Tasks done"), `${st.doneTasks} / ${st.tasks}`));
  return items.length ? section("kpis", "m-kpis", tr("Document structure"), { span: 12, items }) : null;
}

export function analyzeMarkdown(text) {
  const st = mdScan(text);
  const levels = [1, 2, 3, 4, 5, 6].map((l) => ({ label: `H${l}`, value: st.headings.filter((h) => h.level === l).length })).filter((d) => d.value > 0);
  const sections = [mdKpis(st)].filter(Boolean);
  if (st.headings.length) {
    sections.push(section("tree", "m-outline", tr("Outline"), { span: 8, root: outlineTree(st.headings), subtitle: tr("Headings in reading order.") }));
    sections.push(section("bar", "m-levels", tr("Headings by level"), { span: 4, orientation: "v", data: levels, valueLabel: tr("headings") }));
  }
  const units = unitsSection(st);
  if (units) sections.splice(sections.length && sections[0].id === "m-kpis" ? 1 : 0, 0, units);
  // Running text: hardly any headings and no lists, code or tables. Its structure says little, its words say more.
  const plain = st.headings.length < 3 && st.codeBlocks === 0 && st.listItems === 0 && st.tableRows === 0;
  return {
    sections, hero: units ? "m-units" : "", plain: plain && !units, headings: st.headings.length, prose: st.prose.join("\n"),
    frontMatter: st.frontMatter, links: st.links, images: st.images, codeBlocks: st.codeBlocks,
  };
}
