// Merged-path trees: sibling nodes with the same name collapse into one node with a count.

import { tr } from "../../i18n/core.js";

export function newNode(name) { return { name, count: 0, children: new Map(), types: new Set(), extra: 0 }; }

export function childOf(node, name, state) {
  let c = node.children.get(name);
  if (c) return c;
  if (state.nodeCount >= state.maxNodes) { state.overflow = true; return null; }
  c = newNode(name);
  state.nodeCount++;
  node.children.set(name, c);
  return c;
}

/**
 * Convert to the profile `tree` shape. Keeps at most `perNode` children per node (largest counts first)
 * and `budget` nodes in total; the rest is summarised in a "+N more" leaf.
 */
export function toProfileTree(root, label, { perNode = 14, budget = 260, depth = 9 } = {}) {
  const left = { n: budget };
  function conv(node, d, nameFn) {
    left.n--;
    const out = { name: nameFn(node), value: node.count };
    if (d >= depth || node.children.size === 0) {
      if (node.children.size > 0) out.children = [{ name: tr("{n} deeper levels not shown", { n: node.children.size }), value: 0 }];
      return out;
    }
    const kids = [...node.children.values()].sort((a, b) => b.count - a.count);
    const kept = [];
    for (const k of kids) {
      if (kept.length >= perNode || left.n <= 1) break;
      kept.push(conv(k, d + 1, nameFn));
    }
    const rest = kids.length - kept.length;
    if (rest > 0) kept.push({ name: tr("+{n} more", { n: rest }), value: kids.slice(kept.length).reduce((a, k) => a + k.count, 0) });
    out.children = kept;
    return out;
  }
  return conv(root, 0, label);
}

export function maxDepth(node) {
  let m = 0;
  for (const c of node.children.values()) m = Math.max(m, 1 + maxDepth(c));
  return m;
}
