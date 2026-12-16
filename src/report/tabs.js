// Tab bar. Few tabs: one flat, scrollable row. A multi-file report (tabs carry `group`, more than GROUP_MIN tabs):
// a file switcher on top (buttons, or a select above MAX_BUTTON_GROUPS) and only the active file's tabs underneath.
import { esc, clip } from "./format.js";
import { tr } from "../i18n/core.js";

export const GROUP_MIN = 8;
export const MAX_BUTTON_GROUPS = 6;
const NAME_MAX = 28;

/** A grouped tab title repeats the file name ("name · Quality"); the switcher already shows it. */
export function shortTitle(tab) {
  if (!tab.group) return tab.title;
  const names = [`${tab.group} · `, `${tab.group.slice(0, NAME_MAX - 1)}… · `];
  const hit = names.find((n) => tab.title.startsWith(n));
  return hit && tab.title.length > hit.length ? tab.title.slice(hit.length) : tab.title;
}

/** Assigns every tab a group index. Consecutive tabs of one file share a group; an ungrouped tab is its own. */
export function groupTabs(tabs) {
  const groups = [];
  const of = tabs.map((t, i) => {
    const last = groups[groups.length - 1];
    if (t.group && last && last.name === t.group) {
      last.count += 1;
      return groups.length - 1;
    }
    groups.push({ name: t.group || t.title, count: 1, first: i });
    return groups.length - 1;
  });
  return { groups, of };
}

export function hasGroups(tabs) {
  return tabs.length > GROUP_MIN && tabs.some((t) => t.group);
}

function tabButton(tab, ti, slug, label) {
  return `<button type="button" class="tab" role="tab" id="tab-${esc(slug)}" aria-controls="panel-${esc(slug)}" aria-selected="${ti === 0}" tabindex="${ti === 0 ? 0 : -1}"><span class="tn">${label}</span>${esc(shortTitle(tab))}</button>`;
}

function flatBar(tabs, slugs) {
  const nums = tabs.map((_, i) => String(i + 1).padStart(2, "0"));
  return `<nav class="tabs" aria-label="${esc(tr("Report sections"))}"><div class="wrap"><div class="tl" role="tablist">${tabs.map((t, i) => tabButton(t, i, slugs[i], nums[i])).join("")}</div></div></nav>`;
}

function groupSwitcher(g) {
  const { groups } = g;
  if (groups.length <= MAX_BUTTON_GROUPS) {
    const btns = groups.map((x, i) => `<button type="button" class="gp" data-g="${i}" aria-pressed="${i === 0}">${esc(clip(x.name, NAME_MAX))}</button>`).join("");
    return `<div class="grp" role="group" aria-label="${esc(tr("Files"))}">${btns}</div>`;
  }
  const opts = groups.map((x, i) => `<option value="${i}"${i === 0 ? " selected" : ""}>${esc(clip(x.name, 60))}</option>`).join("");
  return (
    `<div class="grp sel" role="group" aria-label="${esc(tr("Files"))}"><label class="gsel"><span class="gl">${esc(tr("File"))}</span><select class="gp-sel" aria-label="${esc(tr("Choose a file"))}">${opts}</select></label>` +
    `<span class="gc">${esc(tr("{i} of {n}", { i: 1, n: groups.length }))}</span><button type="button" class="gstep" data-d="-1" aria-label="${esc(tr("Previous file"))}">‹</button><button type="button" class="gstep" data-d="1" aria-label="${esc(tr("Next file"))}">›</button></div>`
  );
}

function groupedBar(tabs, slugs) {
  const g = groupTabs(tabs);
  const within = tabs.map((_, i) => i - g.groups[g.of[i]].first + 1);
  const btns = tabs
    .map((t, i) => tabButton(t, i, slugs[i], String(within[i]).padStart(2, "0")).replace('class="tab"', `class="tab" data-g="${g.of[i]}"${g.of[i] === 0 ? "" : " hidden"}`))
    .join("");
  const solo = g.groups[0].count < 2 ? " solo" : "";
  return `<nav class="tabs grouped" aria-label="${esc(tr("Report sections"))}"><div class="wrap">${groupSwitcher(g)}<div class="tl${solo}" role="tablist">${btns}</div></div></nav>`;
}

/** @returns {{nav:string, hiddenSingle:string}} */
export function tabsNav(tabs, slugs) {
  if (tabs.length > 1) return { nav: hasGroups(tabs) ? groupedBar(tabs, slugs) : flatBar(tabs, slugs), single: "" };
  const single = tabs.length === 1 ? `<div class="wrap" role="tablist" hidden>${tabButton(tabs[0], 0, slugs[0], "01")}</div>` : "";
  return { nav: "", single };
}
