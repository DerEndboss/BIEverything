// Several analysed files -> ONE profile: an overview tab, then a tab group per file.
// Additive contract field: Tab.group (string) = the file the tab belongs to. Tab titles also carry the file name
// so a renderer that ignores `group` still shows a readable, unambiguous tab bar.
import { formatBytes, formatInt } from "./analyze-steps.js";

const MAX_INSIGHTS = 8;

function shorten(name, max = 28) {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

function prefixTab(tab, index, name) {
  const p = `f${index + 1}-`;
  return {
    id: p + tab.id,
    title: `${shorten(name)} · ${tab.title}`,
    group: name,
    sections: tab.sections.map((s) => ({ ...s, id: p + s.id })),
  };
}

function countBy(profiles, pick) {
  const map = new Map();
  for (const p of profiles) map.set(pick(p), (map.get(pick(p)) || 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

function overviewSections(profiles, total) {
  const kinds = countBy(profiles, (p) => p.kind);
  return [
    {
      id: "ov-kpis", type: "kpis", title: "The batch at a glance", span: 12,
      items: [
        { label: "Files", value: profiles.length },
        { label: "Total size", value: formatBytes(total), hint: `${formatInt(total)} bytes` },
        { label: "Kinds", value: kinds.length, hint: kinds.map(([k, n]) => `${n} ${k}`).join(", ") },
        { label: "Largest", value: shorten(largest(profiles).file.name, 22), hint: formatBytes(largest(profiles).file.size) },
      ],
    },
    { id: "ov-donut", type: "donut", title: "Files by kind", span: 4, data: kinds.map(([label, value]) => ({ label, value })), centerLabel: "files" },
    {
      id: "ov-treemap", type: "treemap", title: "Where the bytes are", span: 8,
      nodes: profiles.map((p) => ({ label: p.file.name, value: Math.max(1, p.file.size), group: p.kind })),
    },
    {
      id: "ov-table", type: "table", title: "Every file, one line each", span: 12,
      columns: [
        { key: "name", label: "File", type: "string" },
        { key: "kind", label: "Kind", type: "string" },
        { key: "size", label: "Bytes", type: "number", align: "right" },
        { key: "headline", label: "What we found", type: "string" },
      ],
      rows: profiles.map((p) => ({ name: p.file.name, kind: p.kind, size: p.file.size, headline: p.headline })),
      totalRows: profiles.length,
    },
  ];
}

function mixPhrase(kinds, n) {
  if (kinds.length === 1) return `all ${kinds[0][0]}`;
  if (kinds[0][1] * 2 > n) return `mostly ${kinds[0][0]}`;
  return `a mix of ${kinds.length} kinds`;
}

function largest(profiles) {
  return profiles.reduce((a, b) => (b.file.size > a.file.size ? b : a), profiles[0]);
}

function batchNotes(profiles, skipped) {
  const notes = [];
  profiles.forEach((p) => (p.notes || []).forEach((n) => notes.push(`${p.file.name}: ${n}`)));
  if (skipped > 0) notes.push(`${skipped} more file${skipped === 1 ? " was" : "s were"} not analysed (batch limit).`);
  return notes;
}

export function combineProfiles(profiles, { skipped = 0 } = {}) {
  const total = profiles.reduce((s, p) => s + p.file.size, 0);
  const kinds = countBy(profiles, (p) => p.kind);
  const n = profiles.length;
  const notes = batchNotes(profiles, skipped);
  return {
    version: 1,
    // no mime type and no date: a batch is not one file, so nothing is invented for it
    file: { name: `${n} files`, size: total, mime: "", ext: "" },
    kind: "archive",
    title: `${n} files`,
    subtitle: `${formatBytes(total)} · ${kinds.map(([k, c]) => `${c} ${k}`).join(" · ")}`,
    headline: `${n} files, ${formatBytes(total)} in total, ${mixPhrase(kinds, n)}.`,
    insights: profiles.slice(0, MAX_INSIGHTS).map((p) => ({ text: `${p.file.name}: ${p.headline}`, tone: "info" })),
    heroSection: "ov-treemap", // a batch is an archive: the signature chart is where the bytes are
    tabs: [
      { id: "overview", title: "Overview", sections: overviewSections(profiles, total) },
      ...profiles.flatMap((p, i) => p.tabs.map((t) => prefixTab(t, i, p.file.name))),
    ],
    ...(notes.length ? { notes } : {}),
  };
}
