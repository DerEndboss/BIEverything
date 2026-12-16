// Report sections for any list of archive entries (ZIP, TAR, GZ, OOXML/ODF packages).

import { section } from "../../core/profile.js";
import { fmtInt, fmtBytes, fmtPct, kpi, safeDiv, fileExt, baseName, truncate, plural, sizeChange } from "./util.js";
import { barFocus, leadCentre } from "./signature.js";

const CATEGORY_EXTS = {
  Code: "js mjs cjs jsx ts tsx py java kt c h cpp hpp cs go rs swift php rb sh bat ps1 sql lua gd dart scala vue svelte",
  "Web & style": "html htm css scss less xhtml",
  Images: "png jpg jpeg gif webp svg ico bmp tif tiff avif heic psd",
  "Audio & video": "mp3 wav ogg flac m4a aac mp4 mov mkv webm avi mpg",
  Documents: "pdf doc docx odt rtf txt md rst tex epub ppt pptx odp ppsx",
  Data: "json csv tsv xml yaml yml toml ini cfg properties xlsx xls ods db sqlite sqlite3 parquet npy log map plist",
  Archives: "zip jar war apk aab tar gz tgz bz2 xz 7z rar zst lz4 whl egg",
  "Binaries & libs": "exe dll so dylib class dex o a bin wasm lib pyc pyd node obj",
  Fonts: "ttf otf woff woff2 eot",
};

const EXT_TO_CATEGORY = new Map();
for (const [cat, list] of Object.entries(CATEGORY_EXTS)) for (const e of list.split(" ")) EXT_TO_CATEGORY.set(e, cat);

export const NESTED_EXTS = new Set(["zip", "jar", "war", "apk", "aab", "whl", "egg", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "tar", "gz", "tgz"]);

export function categoryOf(name) {
  const ext = fileExt(name);
  return EXT_TO_CATEGORY.get(ext) || (ext === "" ? "No extension" : "Other");
}

const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini|\.git)(\/|$)/i;

/** Every folder implied by the file paths, plus explicit directory entries: "a/b/c.txt" gives "a" and "a/b". */
function folderSet(entries) {
  const folders = new Set();
  for (const e of entries) {
    const parts = e.name.split("/").filter(Boolean);
    const depth = e.dir ? parts.length : parts.length - 1;
    for (let i = 1; i <= depth; i++) folders.add(parts.slice(0, i).join("/"));
  }
  return folders;
}

function dateRange(files) {
  const times = files.map((e) => e.mtime).filter((t) => Number.isFinite(t) && t > 0);
  if (times.length === 0) return null;
  return { oldest: Math.min(...times), newest: Math.max(...times), count: times.length };
}

export function summarize(entries) {
  const own = entries.filter((e) => !e.nested);
  const files = own.filter((e) => !e.dir);
  const folders = folderSet(own);
  const total = files.reduce((a, e) => a + e.size, 0);
  const packed = files.reduce((a, e) => a + (e.csize ?? 0), 0);
  const hasPacked = files.some((e) => e.csize !== null && e.csize !== undefined);
  const byCat = new Map();
  const byExt = new Map();
  for (const e of files) {
    const c = categoryOf(e.name);
    const row = byCat.get(c) || { size: 0, packed: 0, count: 0 };
    row.size += e.size; row.packed += e.csize ?? 0; row.count++;
    byCat.set(c, row);
    const x = fileExt(e.name) || "(none)";
    byExt.set(x, (byExt.get(x) || 0) + 1);
  }
  const maxPathDepth = files.reduce((m, e) => Math.max(m, e.name.split("/").filter(Boolean).length), 0);
  const nested = entries.filter((e) => e.nested && !e.dir);
  return {
    files, dirs: folders.size, total, packed, hasPacked, byCat, byExt, maxPathDepth, nested, dates: dateRange(files),
    encrypted: files.filter((e) => e.encrypted).length, partial: files.filter((e) => e.partial).length,
    nestedBytes: nested.reduce((a, e) => a + e.size, 0),
  };
}

function buildPathTree(entries, rootName) {
  const root = { name: rootName, size: 0, kids: new Map(), count: 0 };
  for (const e of entries) {
    const parts = e.name.split("/").filter(Boolean);
    let node = root;
    for (let i = 0; i < parts.length; i++) {
      let child = node.kids.get(parts[i]);
      if (!child) { child = { name: parts[i], size: 0, kids: new Map(), count: 0 }; node.kids.set(parts[i], child); }
      if (!e.dir && i === parts.length - 1) { child.size += e.size; child.count++; }
      node = child;
    }
  }
  return rollUp(root);
}

function rollUp(node) {
  let kidsTotal = 0; let count = node.count;
  for (const k of node.kids.values()) { rollUp(k); kidsTotal += k.total; count += k.files; }
  // a nested archive is both a file and a folder: show its unpacked contents, never both sizes added
  node.total = node.size > 0 && kidsTotal > 0 ? Math.max(node.size, kidsTotal) : node.size + kidsTotal;
  node.files = count;
  return node;
}

function toTree(node, budget, depth = 0) {
  budget.n--;
  const out = { name: node.kids.size ? `${node.name}/` : node.name, value: node.total };
  if (node.kids.size === 0 || depth >= 7) return out;
  const kids = [...node.kids.values()].sort((a, b) => b.total - a.total || (a.name < b.name ? -1 : 1));
  const kept = [];
  for (const k of kids) {
    if (kept.length >= 10 || budget.n <= 1) break;
    kept.push(toTree(k, budget, depth + 1));
  }
  const rest = kids.slice(kept.length);
  if (rest.length) kept.push({ name: `+${rest.length} more (${fmtBytes(rest.reduce((a, k) => a + k.total, 0))})`, value: rest.reduce((a, k) => a + k.total, 0) });
  out.children = kept;
  return out;
}

export function fileTree(entries, rootName) {
  return toTree(buildPathTree(entries, rootName), { n: 240 });
}

const MAX_TILES = 59; // the chart folds anything past 60 tiles itself; stay below so the "rest" tile is ours

function dominantCategory(byCat) {
  let best = "";
  let bestSize = -1;
  for (const [cat, size] of byCat) if (size > bestSize) { best = cat; bestSize = size; }
  return best;
}

/** Folder path of a file cut to its first `depth` folders ("a/b/c.txt" at 1 gives "a"). */
function folderAt(name, depth) {
  return name.split("/").filter(Boolean).slice(0, -1).slice(0, depth).join("/");
}

function folderNodes(files, depth) {
  const groups = new Map();
  for (const e of files) {
    const key = folderAt(e.name, depth);
    const g = groups.get(key) || { size: 0, count: 0, byCat: new Map() };
    g.size += e.size; g.count++;
    const cat = categoryOf(e.name);
    g.byCat.set(cat, (g.byCat.get(cat) || 0) + e.size);
    groups.set(key, g);
  }
  return groups;
}

/** Deepest folder level that still gives a readable number of tiles (4 to 59), or null for flat archives. */
function folderView(files) {
  const deepest = files.reduce((m, e) => Math.max(m, e.name.split("/").filter(Boolean).length - 1), 0);
  for (let depth = deepest; depth >= 1; depth--) {
    const groups = folderNodes(files, depth);
    if (groups.size <= MAX_TILES) return groups.size >= 4 ? groups : null;
  }
  return null;
}

function treemapNodes(files) {
  if (files.length > MAX_TILES) {
    const groups = folderView(files);
    if (groups) {
      return [...groups.entries()].filter(([, g]) => g.size > 0)
        .map(([key, g]) => ({ label: `${truncate(key || "(top level)", 48)}${key ? "/" : ""}`, value: g.size, group: dominantCategory(g.byCat) }));
    }
  }
  const sorted = [...files].sort((a, b) => b.size - a.size);
  const top = sorted.slice(0, MAX_TILES);
  const nodes = top.filter((e) => e.size > 0).map((e) => ({ label: truncate(e.name, 60), value: e.size, group: categoryOf(e.name) }));
  const rest = sorted.slice(MAX_TILES);
  const sum = rest.reduce((a, e) => a + e.size, 0);
  if (sum > 0) nodes.push({ label: `${fmtInt(rest.length)} smaller files`, value: sum, group: "Other" });
  return nodes;
}

function ratioText(total, packed) {
  if (packed <= 0 || total <= 0) return "n/a";
  const r = total / packed;
  return `${r >= 10 ? r.toFixed(0) : r.toFixed(2)}×`;
}

function compressionKpi(sum, containerSize) {
  const ok = containerSize > 0 && sum.total > 0;
  const change = ok ? sizeChange(sum.total, containerSize) : "";
  const hint = !ok ? undefined : sum.total >= containerSize ? `${fmtPct(1 - containerSize / sum.total)} saved; file bytes only` : change;
  return kpi("Compression", ratioText(sum.total, containerSize), { hint });
}

export function archiveKpis(sum, { containerSize, nestedDepth, compressed = true, lowerBound = false }) {
  const bound = lowerBound ? "\u2265 " : "";
  const items = [
    kpi("Files", sum.files.length),
    kpi("Folders", sum.dirs, { hint: "from the file paths" }),
    kpi("Unpacked size", `${bound}${fmtBytes(sum.total)}`, { hint: lowerBound ? "only what could be read" : "file contents only" }),
    kpi("Archive size", fmtBytes(containerSize)),
  ];
  if (compressed) items.push(compressionKpi(sum, containerSize));
  const big = [...sum.files].sort((a, b) => b.size - a.size)[0];
  if (big) items.push(kpi("Largest file", fmtBytes(big.size), { hint: truncate(baseName(big.name), 40) }));
  items.push(kpi("Nested archives", nestedDepth, { hint: "levels of archives inside archives" }));
  return items;
}

function categoryDonut(sum) {
  const data = [...sum.byCat.entries()].sort((a, b) => b[1].size - a[1].size).map(([label, v]) => ({ label, value: v.size }));
  return section("donut", "a-types", "What the bytes are", { span: 4, data, unit: "bytes", centerLabel: leadCentre(data, "of file contents"), subtitle: "Unpacked size by file type" });
}

function extBars(sum) {
  const data = [...sum.byExt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([label, value]) => ({ label, value }));
  return section("bar", "a-exts", "Files by extension", { span: 4, orientation: "h", data, valueLabel: "files", focus: barFocus(data) });
}

function ratioBars(sum) {
  const data = [...sum.byCat.entries()]
    .filter(([, v]) => v.packed > 0 && v.size > 0)
    .map(([label, v]) => ({ label, value: Number((v.size / v.packed).toFixed(2)) }))
    .sort((a, b) => b.value - a.value);
  if (data.length < 2) return null;
  return section("bar", "a-ratio", "Compression by type", { span: 4, orientation: "h", data, valueLabel: "× smaller", focus: barFocus(data) });
}

const SIZE_BUCKETS = [
  ["under 1 KB", 1024], ["1 to 10 KB", 10 * 1024], ["10 to 100 KB", 100 * 1024],
  ["100 KB to 1 MB", 1024 * 1024], ["1 to 10 MB", 10 * 1024 * 1024], ["over 10 MB", Infinity],
];

function sizeDistribution(files) {
  if (files.length < 5) return null;
  const counts = SIZE_BUCKETS.map(() => 0);
  for (const e of files) counts[SIZE_BUCKETS.findIndex(([, max]) => e.size < max)]++;
  const data = SIZE_BUCKETS.map(([label], i) => ({ label, value: counts[i] })).filter((d) => d.value > 0);
  return section("bar", "a-sizes", "File size distribution", { span: 4, orientation: "h", data, valueLabel: "files", subtitle: "Files per size class, by unpacked size", focus: barFocus(data) });
}

function topFolders(files) {
  const bySize = new Map();
  for (const e of files) {
    const parts = e.name.split("/").filter(Boolean);
    if (parts.length < 2) continue;
    bySize.set(parts[0], (bySize.get(parts[0]) || 0) + e.size);
  }
  if (bySize.size < 2) return null;
  const data = [...bySize.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([label, value]) => ({ label: `${truncate(label, 30)}/`, value }));
  return section("bar", "a-folders", "Largest top-level folders", { span: 4, orientation: "h", data, unit: "bytes", valueLabel: "bytes", subtitle: "Unpacked bytes per first-level folder", focus: barFocus(data) });
}

function biggestTable(files, hasPacked) {
  const rows = [...files].sort((a, b) => b.size - a.size).slice(0, 25).map((e) => ({
    name: e.name, size: e.size, packed: e.csize ?? null, ratio: e.csize ? Number((e.size / e.csize).toFixed(2)) : null, type: categoryOf(e.name),
  }));
  const columns = [
    { key: "name", label: "File", type: "string" },
    { key: "size", label: "Size (B)", type: "number", align: "right" },
  ];
  if (hasPacked) columns.push({ key: "packed", label: "Packed (B)", type: "number", align: "right" }, { key: "ratio", label: "Ratio", type: "number", align: "right" });
  columns.push({ key: "type", label: "Type", type: "string" });
  return section("table", "a-biggest", "Biggest files", {
    span: 12, columns, rows, totalRows: files.length, note: files.length > 25 ? `Top 25 of ${fmtInt(files.length)} files by unpacked size.` : undefined,
  });
}

/** Full archive section set. `opts`: {containerSize, rootName, nestedDepth, extra: Section[]} */
export function archiveSections(entries, opts) {
  const sum = summarize(entries);
  const out = [section("kpis", "a-kpis", "Archive at a glance", { span: 12, items: archiveKpis(sum, opts) })];
  if (sum.files.length > 0) {
    const nestedNote = sum.nested.length > 0 ? " Includes the files inside nested archives." : "";
    const nodes = treemapNodes(sum.files);
    if (nodes.length) {
      const byFolder = nodes.some((n) => n.label.endsWith("/") || n.label === "(top level)");
      out.push(section("treemap", "a-treemap", "Where the bytes live", { span: 12, nodes, unit: "bytes", subtitle: byFolder ? "Folders sized by the bytes inside them, coloured by their main file type." : "Largest files, coloured by type." }));
    }
    out.push(section("tree", "a-tree", "File tree", { span: 8, unit: "bytes", root: fileTree(entries, opts.rootName), subtitle: `Folders sized by everything inside them.${nestedNote}` }));
    out.push(categoryDonut(sum), extBars(sum));
    const rb = ratioBars(sum);
    for (const extra of [rb, sizeDistribution(sum.files), topFolders(sum.files)]) if (extra) out.push(extra);
    out.push(biggestTable(sum.files, sum.hasPacked));
  }
  if (opts.extra) out.push(...opts.extra);
  return { sections: out, sum, hero: out.some((x) => x.id === "a-treemap") ? "a-treemap" : "" };
}

function sizeInsights(sum, containerSize, compressed) {
  const out = [];
  if (compressed && sum.total > 0 && containerSize > 0) {
    const change = sizeChange(sum.total, containerSize);
    out.push({ text: `${fmtBytes(sum.total)} of file contents packed into ${fmtBytes(containerSize)}: ${change}.`, tone: "info" });
  }
  const biggest = [...sum.files].sort((a, b) => b.size - a.size)[0];
  if (biggest && sum.total > 0 && sum.files.length > 1) {
    const share = biggest.size / sum.total;
    if (share >= 0.01) out.push({ text: `The biggest file (${baseName(biggest.name)}) is ${fmtPct(share)} of all file contents.`, tone: "info" });
  }
  return out;
}

function nameInsights(sum) {
  const out = [];
  const junk = sum.files.filter((e) => JUNK.test(e.name)).length;
  if (junk > 0) out.push({ text: `${plural(junk, "junk file")} (.DS_Store, __MACOSX, Thumbs.db or .git) inside.`, tone: "warning" });
  const zero = sum.files.filter((e) => e.size === 0).length;
  if (zero > 0) out.push({ text: `${plural(zero, "zero-byte file")}.`, tone: "info" });
  if (sum.files.some((e) => /(^|\/)node_modules\//.test(e.name))) out.push({ text: "Contains a node_modules folder.", tone: "fun" });
  const dupes = dupBaseNames(sum.files);
  if (dupes > 0) out.push({ text: `${plural(dupes, "file name")} ${dupes === 1 ? "appears" : "appear"} more than once in different folders.`, tone: "info" });
  return out;
}

function stateInsights(sum) {
  const out = [];
  if (sum.encrypted > 0) out.push({ text: `${plural(sum.encrypted, "file")} ${sum.encrypted === 1 ? "is" : "are"} password protected: names and sizes are readable, the contents were not opened.`, tone: "warning" });
  if (sum.partial > 0) out.push({ text: `${plural(sum.partial, "file")} ${sum.partial === 1 ? "is" : "are"} cut off: only the bytes that exist in this file are counted.`, tone: "warning" });
  if (sum.nested.length > 0) out.push({ text: `${plural(sum.nested.length, "file")} found inside nested archives (${fmtBytes(sum.nestedBytes)}); the totals and charts above leave them out, the file tree includes them.`, tone: "info" });
  if (sum.dates) out.push({ text: `File dates run from ${new Date(sum.dates.oldest).toISOString().slice(0, 10)} to ${new Date(sum.dates.newest).toISOString().slice(0, 10)}.`, tone: "info" });
  return out;
}

/** `compressed` is false for a plain TAR: its size is the sum of its parts plus padding, not a compression result. */
export function archiveInsights(sum, containerSize, compressed = true) {
  return [...stateInsights(sum), ...sizeInsights(sum, containerSize, compressed), ...nameInsights(sum)];
}

function dupBaseNames(files) {
  const seen = new Map();
  for (const f of files) { const b = baseName(f.name); seen.set(b, (seen.get(b) || 0) + 1); }
  let n = 0;
  for (const c of seen.values()) if (c > 1) n++;
  return n;
}

export { safeDiv, ratioText };
