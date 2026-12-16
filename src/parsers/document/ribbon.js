// A fixed-size summary of a stream along its length: at most `cap` slices, every slice counts a fixed number
// of lines. When the slices run out, neighbours merge pairwise and the slice width doubles (O(1) per line).

export function createRibbon(channels, cap = 48) {
  const bins = [];
  let width = 1;

  function merge() {
    const out = [];
    for (let i = 0; i < bins.length; i += 2) {
      const a = bins[i];
      const b = bins[i + 1];
      out.push(b ? { n: a.n + b.n, v: a.v.map((x, k) => x + b.v[k]) } : a);
    }
    bins.length = 0;
    bins.push(...out);
    width *= 2;
  }

  function open() {
    let b = bins[bins.length - 1];
    if (b && b.n < width) return b;
    if (bins.length >= cap) merge();
    b = bins[bins.length - 1];
    if (b && b.n < width) return b;
    b = { n: 0, v: new Array(channels).fill(0) };
    bins.push(b);
    return b;
  }

  return {
    /** Adds one line; `values` has one number per channel. */
    add(values) {
      const b = open();
      b.n++;
      for (let k = 0; k < channels; k++) b.v[k] += values[k];
    },
    /** [{start (1-based line number), n (lines), v (channel sums)}] */
    result() {
      let start = 1;
      return bins.map((b) => { const out = { start, n: b.n, v: [...b.v] }; start += b.n; return out; });
    },
  };
}
