// Several analysed files -> ONE profile: an overview tab, then a tab group per file.
// Additive contract field: Tab.group (string) = the file the tab belongs to. Tab titles also carry the file name
// so a renderer that ignores `group` still shows a readable, unambiguous tab bar.
import { formatBytes, formatInt } from "./analyze-steps.js";
import { msg, tr, trn } from "../i18n/core.js";

const MAX_INSIGHTS = 8;

/** Display words for the kind ids of profile.js. */
const KIND_WORDS = {
  tabular: msg("tabular"), pdf: "pdf", text: msg("text"), image: msg("image"), audio: msg("audio"),
  video: msg("video"), archive: msg("archive"), binary: msg("binary"), empty: msg("empty"),
};

const kindWord = (k) => (Object.hasOwn(KIND_WORDS, k) ? tr(KIND_WORDS[k]) : k);
const kindCount = ([k, n]) => tr("{n} {kind}", { n, kind: kindWord(k) });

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
      id: "ov-kpis", type: "kpis", title: tr("The batch at a glance"), span: 12,
      items: [
        { label: tr("Files"), value: profiles.length },
        { label: tr("Total size"), value: formatBytes(total), hint: tr("{n} bytes", { n: formatInt(total) }) },
        { label: tr("Kinds"), value: kinds.length, hint: kinds.map(kindCount).join(", ") },
        { label: tr("Largest"), value: shorten(largest(profiles).file.name, 22), hint: formatBytes(largest(profiles).file.size) },
      ],
    },
    { id: "ov-donut", type: "donut", title: tr("Files by kind"), span: 4, data: kinds.map(([k, value]) => ({ label: kindWord(k), value })), centerLabel: tr("files") },
    {
      id: "ov-treemap", type: "treemap", title: tr("Where the bytes are"), span: 8,
      nodes: profiles.map((p) => ({ label: p.file.name, value: Math.max(1, p.file.size), group: kindWord(p.kind) })),
    },
    {
      id: "ov-table", type: "table", title: tr("Every file, one line each"), span: 12,
      columns: [
        { key: "name", label: tr("File"), type: "string" },
        { key: "kind", label: tr("Kind"), type: "string" },
        { key: "size", label: tr("Bytes"), type: "number", align: "right" },
        { key: "headline", label: tr("What we found"), type: "string" },
      ],
      rows: profiles.map((p) => ({ name: p.file.name, kind: kindWord(p.kind), size: p.file.size, headline: p.headline })),
      totalRows: profiles.length,
    },
  ];
}

function batchHeadline(kinds, n, size) {
  const kind = kindWord(kinds[0][0]);
  if (kinds.length === 1) return tr("{n} files, {size} in total, all {kind}.", { n, size, kind });
  if (kinds[0][1] * 2 > n) return tr("{n} files, {size} in total, mostly {kind}.", { n, size, kind });
  return tr("{n} files, {size} in total, a mix of {count} kinds.", { n, size, count: kinds.length });
}

function largest(profiles) {
  return profiles.reduce((a, b) => (b.file.size > a.file.size ? b : a), profiles[0]);
}

function batchNotes(profiles, skipped) {
  const notes = [];
  profiles.forEach((p) => (p.notes || []).forEach((n) => notes.push(`${p.file.name}: ${n}`)));
  if (skipped > 0) notes.push(trn(skipped, "{n} more file was not analysed (batch limit).", "{n} more files were not analysed (batch limit).", { n: skipped }));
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
    file: { name: tr("{n} files", { n }), size: total, mime: "", ext: "" },
    kind: "archive",
    title: tr("{n} files", { n }),
    subtitle: `${formatBytes(total)} · ${kinds.map(kindCount).join(" · ")}`,
    headline: batchHeadline(kinds, n, formatBytes(total)),
    insights: profiles.slice(0, MAX_INSIGHTS).map((p) => ({ text: `${p.file.name}: ${p.headline}`, tone: "info" })),
    heroSection: "ov-treemap", // a batch is an archive: the signature chart is where the bytes are
    tabs: [
      { id: "overview", title: tr("Overview"), sections: overviewSections(profiles, total) },
      ...profiles.flatMap((p, i) => p.tabs.map((t) => prefixTab(t, i, p.file.name))),
    ],
    ...(notes.length ? { notes } : {}),
  };
}
