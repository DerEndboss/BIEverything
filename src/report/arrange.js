// Layout pass over the tabs, before anything is numbered or embedded: signature chart first, low-priority
// sections out of the first screen, and the 12-column rows packed so no row ends in a hole.
// The arranged profile is the one that is embedded, so every `data-sp` index still points at its own section.
import { spanOf } from "./sections.js";
import { tr } from "../i18n/core.js";

const HERO_TYPES = ["line", "histogram", "treemap"];
const FIXED = new Set(["kpis", "table", "callout"]);
const OPTIONS = [3, 4, 6, 8, 12];
const LOOKAHEAD = 3;
const QUALITY_TAB = /quality/i;

const isLow = (s) => s.priority === "low";

function pickHero(tab, wanted) {
  const secs = tab.sections;
  const named = typeof wanted === "string" && wanted ? secs.findIndex((s) => s.id === wanted && !isLow(s)) : -1;
  if (named >= 0) return named;
  const picture = secs.findIndex((s) => s.type === "image");
  // a picture is the subject of its own report: no histogram is promoted above it
  if (picture >= 0) return picture;
  return secs.findIndex((s) => HERO_TYPES.includes(s.type) && !isLow(s));
}

/** Pulls the signature chart out of the first tab and puts it first, full width. */
function withHero(tabs, wanted) {
  if (!tabs.length) return tabs;
  const [first, ...rest] = tabs;
  const i = pickHero(first, wanted);
  if (i < 0) return tabs;
  const hero = { ...first.sections[i], span: 12, _role: "hero" };
  const others = first.sections.filter((_, k) => k !== i);
  return [{ ...first, sections: [hero, ...others] }, ...rest];
}

const gaugeValue = (s) => (s.type === "gauge" && Number.isFinite(Number(s.value)) ? Number(s.value) : null);

/** Where the low-priority sections of tab `ti` go: a Quality tab when there is one, else the end of their own tab. */
function lowTarget(tabs, ti) {
  const q = tabs.findIndex((t, i) => i !== ti && (QUALITY_TAB.test(t.id) || QUALITY_TAB.test(t.title) || t.title === tr("Quality")));
  return q >= 0 ? q : ti;
}

function markLow(s) {
  return s.type === "gauge" ? { ...s, span: 6, _role: "meter" } : s;
}

/** priority:'low' sections leave the story: they become a compact strip in the Quality tab (or at the end of their tab). */
function demoteLow(tabs) {
  const out = tabs.map((t) => ({ ...t, sections: t.sections.filter((s) => !isLow(s)) }));
  const front = new Map();
  tabs.forEach((t, ti) => {
    const low = t.sections.filter(isLow);
    if (!low.length) return;
    const to = lowTarget(tabs, ti);
    const twins = new Set(out[to].sections.map(gaugeValue).filter((v) => v !== null));
    const moved = low.filter((s) => gaugeValue(s) === null || !twins.has(gaugeValue(s))).map(markLow);
    if (to === ti) out[ti] = { ...out[ti], sections: [...out[ti].sections, ...moved] };
    else front.set(to, [...(front.get(to) || []), ...moved]);
  });
  front.forEach((moved, to) => {
    out[to] = { ...out[to], sections: [...moved, ...out[to].sections] };
  });
  return out;
}

// ---- row packing -------------------------------------------------------------------------------
const sum = (a) => a.reduce((x, y) => x + y, 0);

/** Cheapest way to grow the cards of a short row to exactly 12 columns: even growth, extra on the later cards. */
function growRow(spans) {
  let best = null;
  const n = spans.length;
  const walk = (i, cur) => {
    if (i === n) {
      if (sum(cur) !== 12) return;
      const g = cur.map((v, k) => v - spans[k]);
      const cost = sum(g.map((v) => v * v)) * 1000 + sum(g.map((v, k) => v * (n - k)));
      if (!best || cost < best.cost) best = { cost, cur };
      return;
    }
    for (const o of OPTIONS) if (o >= spans[i] && sum(cur) + o <= 12) walk(i + 1, [...cur, o]);
  };
  walk(0, []);
  return best ? best.cur : spans;
}

function takeNext(queue, free) {
  for (let i = 0; i < queue.length && i <= LOOKAHEAD; i += 1) {
    const q = queue[i];
    if (q.fixed || q.span >= 12) return -1; // a full-width card is a barrier: the story keeps its order around it
    if (q.span <= free) return i;
  }
  return -1;
}

export function packSections(sections) {
  const queue = sections.map((s) => ({ s, span: FIXED.has(s.type) ? 12 : spanOf(s), fixed: FIXED.has(s.type) }));
  const out = [];
  while (queue.length) {
    const row = [queue.shift()];
    let free = 12 - row[0].span;
    while (free > 0 && !row[0].fixed) {
      const i = takeNext(queue, free);
      if (i < 0) break;
      const [c] = queue.splice(i, 1);
      row.push(c);
      free -= c.span;
    }
    const spans = free > 0 ? growRow(row.map((r) => r.span)) : row.map((r) => r.span);
    row.forEach((r, k) => out.push({ ...r.s, span: spans[k] }));
  }
  return out;
}

/** @param {{id:string,title:string,sections:object[]}[]} tabs @param {string} [heroSection] */
export function arrangeTabs(tabs, heroSection) {
  return demoteLow(withHero(tabs, heroSection)).map((t) => ({ ...t, sections: packSections(t.sections) }));
}
