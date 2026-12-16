// XML / HTML analysis with a hand-written tag scanner (DOMParser does not exist in Web Workers).

import { section } from "../../core/profile.js";
import { tr } from "../../i18n/core.js";
import { fmtInt, kpi, truncate } from "./util.js";
import { newNode, childOf, toProfileTree, maxDepth } from "./treeUtil.js";

const NAME_RE = /[A-Za-z_][\w:.-]*/y;
const MAX_TAG = 4096; // a tag longer than this is treated as text
const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const RAW = new Set(["script", "style"]);
const SELF_CLOSING_TOP = new Set(["p", "li", "td", "th", "tr", "option", "dt", "dd"]);
const MAX_TEXT = 6 * 1024 * 1024;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function parseAttrs(src) {
  const attrs = {};
  const re = /([\w:.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(src)) !== null) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return attrs;
}

function newState(html) {
  return {
    html, elements: 0, attrs: 0, comments: 0, cdata: 0, textNodes: 0, maxDepth: 0, tags: new Map(),
    root: newNode(tr("document")), nodeCount: 1, maxNodes: 3000, overflow: false, text: [], textLen: 0,
    h: { stack: null, items: [] }, links: new Map(), linkTotal: 0, images: 0, imagesNoAlt: 0, scripts: 0, styles: 0,
    forms: 0, inputs: 0, meta: {}, title: "", lang: "", inTitle: false, inHead: false, tables: 0,
    budgetHit: false,
  };
}

const HTML_NOTES = {
  a: (st, attrs) => { if (attrs.href) noteLink(st, attrs.href); },
  img: (st, attrs) => { st.images++; if (!attrs.alt) st.imagesNoAlt++; },
  script: (st) => { st.scripts++; },
  style: (st) => { st.styles++; },
  link: (st, attrs) => { if (/stylesheet/i.test(attrs.rel || "")) st.styles++; },
  form: (st) => { st.forms++; },
  table: (st) => { st.tables++; },
  input: (st) => { st.inputs++; },
  select: (st) => { st.inputs++; },
  textarea: (st) => { st.inputs++; },
  meta: (st, attrs) => noteMeta(st, attrs),
  html: (st, attrs) => { if (attrs.lang) st.lang = attrs.lang; },
};

function noteHtml(st, name, attrs) {
  const fn = HTML_NOTES[name];
  if (fn) fn(st, attrs);
}

function noteLink(st, href) {
  st.linkTotal++;
  const m = /^(?:https?:)?\/\/([^/:?#]+)/i.exec(href);
  const host = m ? m[1].toLowerCase().replace(/^www\./, "") : tr("(same page / relative)");
  st.links.set(host, (st.links.get(host) || 0) + 1);
}

function noteMeta(st, attrs) {
  const key = attrs.name || attrs.property;
  if (key && attrs.content !== undefined && Object.keys(st.meta).length < 24) st.meta[key.toLowerCase()] = attrs.content;
}

function addText(st, raw) {
  const t = raw.trim();
  if (!t) return;
  st.textNodes++;
  if (st.textLen < MAX_TEXT && !(st.html && (st.inHead || st.inTitle))) {
    const dec = decodeEntities(t);
    st.text.push(dec);
    st.textLen += dec.length;
  }
  if (st.inTitle && !st.title) st.title = decodeEntities(t).slice(0, 200);
  if (st.h.stack) st.h.stack.text += `${t} `;
}

function openElement(st, stack, name, attrs, selfClosed) {
  const parent = stack[stack.length - 1];
  const node = childOf(parent, name, st) || newNode(name); // past the tree cap the element is still counted and nested
  node.count++;
  st.elements++;
  st.tags.set(name, (st.tags.get(name) || 0) + 1);
  st.attrs += Object.keys(attrs).length;
  if (st.html) noteHtml(st, name, attrs);
  if (!selfClosed && !(st.html && VOID.has(name))) {
    stack.push(node);
    st.maxDepth = Math.max(st.maxDepth, stack.length - 1);
  }
}

function closeElement(st, stack, name) {
  for (let i = stack.length - 1; i > 0; i--) {
    if (stack[i].name === name) { stack.length = i; return; }
  }
}

const HEADING_TAG = /^h[1-6]$/;

function closeTag(st, stack, name) {
  if (st.html && HEADING_TAG.test(name) && st.h.stack) {
    st.h.items.push({ level: Number(name[1]), text: st.h.stack.text.trim() });
    st.h.stack = null;
  }
  if (name === "title") st.inTitle = false;
  if (name === "head") st.inHead = false;
  closeElement(st, stack, name);
}

function htmlOpenEffects(st, name) {
  if (HEADING_TAG.test(name)) st.h.stack = { text: "" };
  if (name === "head") st.inHead = true;
  if (name === "body") st.inHead = false;
}

function openTag(st, stack, tag) {
  const { name } = tag;
  if (st.html && SELF_CLOSING_TOP.has(name) && stack[stack.length - 1].name === name) stack.pop();
  openElement(st, stack, name, parseAttrs(tag.attrs), tag.selfClose);
  if (st.html) htmlOpenEffects(st, name);
  if (name === "title") st.inTitle = true;
  return st.html && RAW.has(name) && !tag.selfClose ? name : null;
}

function handleTag(st, stack, tag) {
  const name = st.html ? tag.name.toLowerCase() : tag.name;
  if (!tag.closing) return openTag(st, stack, { ...tag, name });
  closeTag(st, stack, name);
  return null;
}

/** Index of the ">" that ends a tag, skipping quoted attribute values; -1 when none within `limit`. */
function tagEnd(text, from, limit) {
  let quote = 0;
  for (let i = from; i < limit; i++) {
    const c = text.charCodeAt(i);
    if (quote) { if (c === quote) quote = 0; continue; }
    if (c === 34 || c === 39) quote = c;
    else if (c === 62) return i;
  }
  return -1;
}

/** Reads the tag that starts at `lt`: name, attribute source, closing/self-closing flags and the end offset. */
function readTag(text, lt, gtAt) {
  const closing = text.charCodeAt(lt + 1) === 47;
  NAME_RE.lastIndex = lt + (closing ? 2 : 1);
  const m = NAME_RE.exec(text);
  if (!m) return null;
  const nameEnd = NAME_RE.lastIndex;
  const firstGt = gtAt(nameEnd);
  if (firstGt === -1) return { stop: true };
  if (firstGt - lt > MAX_TAG) return null; // the tag cannot end before this ">"
  const end = tagEnd(text, nameEnd, Math.min(text.length, lt + MAX_TAG));
  if (end === -1) return { none: true, work: MAX_TAG };
  const selfClose = text.charCodeAt(end - 1) === 47 && end - 1 >= nameEnd;
  return { kind: "tag", closing, name: m[0], attrs: text.slice(nameEnd, selfClose ? end - 1 : end), selfClose, end: end + 1, work: end - lt };
}

function readCdata(text, lt, ctx) {
  if (ctx.noCdataEnd) return undefined;
  const e = text.indexOf("]]>", lt + 9);
  if (e !== -1) return { kind: "cdata", body: text.slice(lt + 9, e), end: e + 3 };
  ctx.noCdataEnd = true;
  return undefined;
}

function readPi(text, lt, ctx) {
  const e = ctx.noPiEnd ? -1 : text.indexOf("?>", lt + 2);
  if (e === -1) ctx.noPiEnd = true;
  return e === -1 ? null : { kind: "pi", end: e + 2 };
}

/** Comments, CDATA, processing instructions and declarations. Returns undefined for anything else. */
function readSpecial(text, lt, ctx) {
  if (text.startsWith("<!--", lt)) {
    const e = text.indexOf("-->", lt + 4);
    return { kind: "comment", end: e === -1 ? text.length : e + 3 };
  }
  const cdata = text.startsWith("<![CDATA[", lt) ? readCdata(text, lt, ctx) : undefined;
  if (cdata) return cdata;
  if (text.startsWith("<?", lt)) return readPi(text, lt, ctx);
  if (!text.startsWith("<!", lt)) return undefined;
  const g = ctx.gtAt(lt + 2);
  return g === -1 ? { stop: true } : { kind: "decl", end: g + 1 };
}

/** Classifies the "<" at `lt`. Returns a token, null for a plain "<" character, or {stop:true} when no ">" is left. */
function readToken(text, lt, ctx) {
  const special = readSpecial(text, lt, ctx);
  if (special !== undefined) return special;
  const tag = readTag(text, lt, ctx.gtAt);
  if (tag && tag.work) ctx.work += tag.work;
  return tag && tag.none ? null : tag;
}

function newScanContext(text) {
  let gt = -2;
  const ctx = { work: 0, noCdataEnd: false, noPiEnd: false };
  // next ">" at or after pos; the pointer only moves forward, so all lookups together cost one pass
  ctx.gtAt = (pos) => {
    if (gt === -1) return -1;
    if (gt < pos) gt = text.indexOf(">", pos);
    return gt;
  };
  return ctx;
}

function applyToken(st, stack, tok) {
  if (tok.kind === "comment") st.comments++;
  else if (tok.kind === "cdata") { st.cdata++; addText(st, tok.body || ""); }
  else if (tok.kind === "tag") return handleTag(st, stack, tok);
  return null;
}

/** Scans markup. `html` toggles HTML rules (void tags, case folding, script/style bodies). */
export function scanMarkup(text, html) {
  const st = newState(html);
  const stack = [st.root];
  const ctx = newScanContext(text);
  const budget = 60 * text.length + 1000000;
  let last = 0;
  let lt = text.indexOf("<");
  while (lt !== -1) {
    if (ctx.work > budget) { st.budgetHit = true; break; }
    const tok = readToken(text, lt, ctx);
    if (tok && tok.stop) break;
    if (!tok) { lt = text.indexOf("<", lt + 1); continue; }
    if (lt > last) addText(st, text.slice(last, lt));
    last = tok.end;
    ctx.work += 1;
    const raw = applyToken(st, stack, tok);
    if (raw) last = skipRaw(st, text, raw, last);
    lt = text.indexOf("<", last);
  }
  if (last < text.length) addText(st, text.slice(last));
  return st;
}

function skipRaw(st, text, name, from) {
  st.lower ||= text.toLowerCase();
  const idx = st.lower.indexOf(`</${name}`, from);
  return idx === -1 ? text.length : idx;
}

function headingTree(items) {
  const root = { name: tr("Page"), value: items.length, children: [] };
  const stack = [{ level: 0, node: root }];
  for (const h of items.slice(0, 300)) {
    while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
    const node = { name: `H${h.level} ${truncate(h.text || tr("(empty)"), 64)}`, value: 1 };
    const parent = stack[stack.length - 1].node;
    (parent.children ||= []).push(node);
    stack.push({ level: h.level, node });
  }
  return root;
}

function tagBars(st, n = 15) {
  return [...st.tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([label, value]) => ({ label, value }));
}

function xmlTagName(node) { return node.count > 1 ? `${node.name}  ×${fmtInt(node.count)}` : node.name; }

export function xmlSections(st) {
  const depth = maxDepth(st.root);
  const out = [
    section("kpis", "x-kpis", tr("Document at a glance"), {
      span: 12,
      items: [kpi(tr("Elements"), st.elements), kpi(tr("Distinct tags"), st.tags.size), kpi(tr("Attributes"), st.attrs), kpi(tr("Max depth"), depth), kpi(tr("Text nodes"), st.textNodes), kpi(tr("Comments"), st.comments)],
    }),
    section("tree", "x-tree", tr("Element tree"), { span: 8, root: toProfileTree(st.root, xmlTagName), subtitle: tr("Same-named siblings are merged; ×N counts them.") }),
    section("bar", "x-tags", tr("Most common tags"), { span: 4, orientation: "h", data: tagBars(st), valueLabel: tr("elements") }),
  ];
  return out;
}

function metaFacts(st) {
  const keep = ["description", "viewport", "author", "generator", "og:title", "og:type", "twitter:card", "robots", "keywords", "theme-color"];
  const pairs = [];
  if (st.title) pairs.push({ k: tr("Title"), v: st.title });
  if (st.lang) pairs.push({ k: tr("Language attribute"), v: st.lang });
  for (const k of keep) if (st.meta[k]) pairs.push({ k, v: truncate(st.meta[k], 160) });
  return pairs;
}

export function htmlSections(st) {
  const hCount = st.h.items.length;
  const linkBars = [...st.links.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([label, value]) => ({ label, value }));
  const out = [
    section("kpis", "h-kpis", tr("Page at a glance"), {
      span: 12,
      items: [
        kpi(tr("Elements"), st.elements), kpi(tr("Headings"), hCount), kpi(tr("Links"), st.linkTotal), kpi(tr("Images"), st.images, { hint: st.images ? tr("{count} without alt text", { count: st.imagesNoAlt }) : undefined, status: st.imagesNoAlt ? "warning" : undefined }),
        kpi(tr("Scripts"), st.scripts), kpi(tr("Stylesheets"), st.styles), kpi(tr("Forms"), st.forms), kpi(tr("Tables"), st.tables),
      ],
    }),
    section("tree", "h-tree", tr("Element tree"), { span: 8, root: toProfileTree(st.root, xmlTagName), subtitle: tr("Same-named siblings are merged; ×N counts them.") }),
    section("bar", "h-tags", tr("Most common tags"), { span: 4, orientation: "h", data: tagBars(st), valueLabel: tr("elements") }),
  ];
  if (hCount) out.push(section("tree", "h-outline", tr("Heading outline"), { span: 6, root: headingTree(st.h.items) }));
  if (linkBars.length) out.push(section("bar", "h-links", tr("Where the links point"), { span: hCount ? 6 : 12, orientation: "h", data: linkBars, valueLabel: tr("links") }));
  const pairs = metaFacts(st);
  if (pairs.length) out.push(section("keyvalue", "h-meta", tr("Page metadata"), { span: 12, pairs }));
  return out;
}
