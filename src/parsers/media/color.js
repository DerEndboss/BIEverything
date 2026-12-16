// Pure pixel maths on RGBA buffers: statistics, k-means palette, histograms, tiled heatmaps. No DOM.
import { clamp, round, fin, dec } from "./util.js";
import { tr, msg } from "../../i18n/core.js";

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("")}`;

export function rgbToHsl(r, g, b) {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === rf) h = ((gf - bf) / d) % 6;
  else if (max === gf) h = (bf - rf) / d + 2;
  else h = (rf - gf) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

const HUES = [[15, msg("red")], [40, msg("orange")], [65, msg("yellow")], [90, msg("lime")], [150, msg("green")], [185, msg("teal")], [205, msg("cyan")], [255, msg("blue")], [285, msg("violet")], [330, msg("magenta")], [345, msg("pink")]];

function hueName(h) {
  for (const [limit, name] of HUES) if (h < limit) return name;
  return "red";
}

function greyName(l) {
  if (l < 0.35) return tr("dark grey");
  return l > 0.7 ? tr("light grey") : tr("grey");
}

function neutralName(s, l) {
  if (l < 0.1) return tr("near black");
  if (l > 0.93 && s < 0.4) return tr("near white");
  return s < 0.12 ? greyName(l) : null;
}

/** A short human colour name ("dark blue", "light grey", "vivid orange"). `vivid: false` leaves out the "vivid". */
export function colorName(r, g, b, { vivid = true } = {}) {
  const [h, s, l] = rgbToHsl(r, g, b);
  const neutral = neutralName(s, l);
  if (neutral) return neutral;
  const hue = tr(hueName(h));
  if (l < 0.3) return tr("dark {hue}", { hue });
  if (l > 0.75) return tr("light {hue}", { hue });
  return vivid && s > 0.75 ? tr("vivid {hue}", { hue }) : hue;
}

/** Tiny deterministic PRNG so palettes are reproducible. */
function lcg(seed) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}

function sampleOpaque(rgba, maxSamples) {
  const n = rgba.length / 4;
  const step = Math.max(1, Math.floor(n / maxSamples));
  const out = [];
  for (let i = 0; i < n; i += step) if (rgba[i * 4 + 3] >= 128) out.push(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  return Float32Array.from(out);
}

function nearest(px, i, centers) {
  let best = 0;
  let bestD = Infinity;
  for (let c = 0; c < centers.length; c += 3) {
    const d = (px[i] - centers[c]) ** 2 + (px[i + 1] - centers[c + 1]) ** 2 + (px[i + 2] - centers[c + 2]) ** 2;
    if (d < bestD) { bestD = d; best = c / 3; }
  }
  return [best, bestD];
}

function seedCenters(px, k, rand) {
  const count = px.length / 3;
  const centers = [];
  const first = Math.floor(rand() * count) * 3;
  centers.push(px[first], px[first + 1], px[first + 2]);
  while (centers.length < k * 3) {
    let bestIdx = 0;
    let bestD = -1;
    for (let t = 0; t < 64; t += 1) {
      const idx = Math.floor(rand() * count) * 3;
      const [, d] = nearest(px, idx, centers);
      if (d > bestD) { bestD = d; bestIdx = idx; }
    }
    centers.push(px[bestIdx], px[bestIdx + 1], px[bestIdx + 2]);
  }
  return Float32Array.from(centers);
}

/** k-means on RGB triplets (Float32Array). Returns [{rgb:[r,g,b], count}] sorted by size. */
export function kmeans(px, k = 6, iterations = 10, seed = 7) {
  const count = Math.floor(px.length / 3);
  if (count === 0) return [];
  const kk = Math.min(k, count);
  let centers = seedCenters(px, kk, lcg(seed));
  let sizes = new Array(kk).fill(0);
  for (let it = 0; it < iterations; it += 1) {
    const sums = new Float64Array(kk * 3);
    sizes = new Array(kk).fill(0);
    for (let i = 0; i < px.length; i += 3) {
      const [c] = nearest(px, i, centers);
      sums[c * 3] += px[i]; sums[c * 3 + 1] += px[i + 1]; sums[c * 3 + 2] += px[i + 2];
      sizes[c] += 1;
    }
    centers = Float32Array.from(centers, (v, idx) => (sizes[Math.floor(idx / 3)] ? sums[idx] / sizes[Math.floor(idx / 3)] : v));
  }
  return sizes.map((n, c) => ({ rgb: [centers[c * 3], centers[c * 3 + 1], centers[c * 3 + 2]], count: n })).filter((c) => c.count > 0).sort((a, b) => b.count - a.count);
}

const MIN_SWATCH_SHARE = 0.01;

/** Dominant colours as swatches [{hex,share,name}], near-duplicates merged. */
export function dominantColors(rgba, { k = 8, keep = 6, maxSamples = 20000 } = {}) {
  const px = sampleOpaque(rgba, maxSamples);
  const clusters = kmeans(px, k);
  const total = clusters.reduce((n, c) => n + c.count, 0);
  if (!total) return [];
  const merged = [];
  for (const c of clusters) {
    const twin = merged.find((m) => Math.hypot(m.rgb[0] - c.rgb[0], m.rgb[1] - c.rgb[1], m.rgb[2] - c.rgb[2]) < 28);
    if (twin) twin.count += c.count;
    else merged.push({ ...c });
  }
  const ranked = merged.sort((a, b) => b.count - a.count).slice(0, keep);
  // Anti-aliasing leaves clusters of a fraction of a percent; they are not colours of the picture.
  const visible = ranked.filter((c, i) => i === 0 || c.count / total >= MIN_SWATCH_SHARE);
  return visible.map((c) => {
    const [r, g, b] = c.rgb.map(Math.round);
    return { hex: hex(r, g, b), share: round(c.count / total, 4), name: colorName(r, g, b) };
  });
}

/** Per-channel 256-bin histograms over non-transparent pixels. */
export function channelHistograms(rgba) {
  const out = { r: new Float64Array(256), g: new Float64Array(256), b: new Float64Array(256), l: new Float64Array(256), count: 0 };
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    out.r[rgba[i]] += 1; out.g[rgba[i + 1]] += 1; out.b[rgba[i + 2]] += 1;
    out.l[Math.round(luma(rgba[i], rgba[i + 1], rgba[i + 2]))] += 1;
    out.count += 1;
  }
  return out;
}

/** Collapse a 256-bin histogram to `bins` points as percentages: [{x, y}]. */
export function histogramPoints(hist, total, bins = 64) {
  const per = 256 / bins;
  const pts = [];
  for (let b = 0; b < bins; b += 1) {
    let sum = 0;
    for (let v = b * per; v < (b + 1) * per; v += 1) sum += hist[v];
    pts.push({ x: Math.round(b * per), y: total ? round((sum / total) * 100, 3) : 0 });
  }
  return pts;
}

function newAcc() {
  return { opaque: 0, transparent: 0, l: 0, l2: 0, s: 0, rg: 0, rg2: 0, yb: 0, yb2: 0, dark: 0, mid: 0, bright: 0, lo: 0, hi: 0, seen: new Set() };
}

function addPixel(acc, r, g, b) {
  const y = luma(r, g, b);
  const mx = Math.max(r, g, b);
  const rg = r - g;
  const yb = 0.5 * (r + g) - b;
  acc.opaque += 1; acc.l += y; acc.l2 += y * y;
  acc.s += mx === 0 ? 0 : (mx - Math.min(r, g, b)) / mx;
  acc.rg += rg; acc.rg2 += rg * rg; acc.yb += yb; acc.yb2 += yb * yb;
  if (y < 85) acc.dark += 1;
  else if (y < 170) acc.mid += 1;
  else acc.bright += 1;
  if (y <= 2) acc.lo += 1;
  if (y >= 253) acc.hi += 1;
  if (acc.seen.size < 70000) acc.seen.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
}

function summarize(acc, total) {
  const o = acc.opaque;
  const meanL = acc.l / o;
  const varRg = Math.max(0, acc.rg2 / o - (acc.rg / o) ** 2);
  const varYb = Math.max(0, acc.yb2 / o - (acc.yb / o) ** 2);
  return {
    opaque: o,
    brightness: meanL / 255,
    contrast: Math.sqrt(Math.max(0, acc.l2 / o - meanL * meanL)) / 255,
    saturation: acc.s / o,
    colorfulness: Math.sqrt(varRg + varYb) + 0.3 * Math.hypot(acc.rg / o, acc.yb / o),
    transparentShare: acc.transparent / total,
    tonal: { shadows: acc.dark / o, midtones: acc.mid / o, highlights: acc.bright / o },
    clippedShadows: acc.lo / o,
    clippedHighlights: acc.hi / o,
    distinctColors: acc.seen.size,
  };
}

/** Brightness, contrast, saturation, colourfulness, clipping, transparency, tonal split. */
export function pixelStats(rgba) {
  const total = rgba.length / 4;
  const acc = newAcc();
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a < 255) acc.transparent += 1;
    if (a > 0) addPixel(acc, rgba[i], rgba[i + 1], rgba[i + 2]);
  }
  return acc.opaque === 0 ? { opaque: 0, transparentShare: total ? acc.transparent / total : 0 } : summarize(acc, total);
}

function lumaGrid(rgba, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i += 1) g[i] = rgba[i * 4 + 3] === 0 ? 0 : luma(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  return g;
}

/** Share of pixels with a strong Sobel gradient per tile + overall edge density. */
function edgeGrid(l, w, h) {
  const edge = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const gx = l[i - w + 1] + 2 * l[i + 1] + l[i + w + 1] - l[i - w - 1] - 2 * l[i - 1] - l[i + w - 1];
      const gy = l[i + w - 1] + 2 * l[i + w] + l[i + w + 1] - l[i - w - 1] - 2 * l[i - w] - l[i - w + 1];
      if (Math.hypot(gx, gy) > 110) edge[i] = 1;
    }
  }
  return edge;
}

export function tileShape(w, h, size = 16) {
  const wide = w >= h;
  const cols = wide ? size : clamp(Math.round((size * w) / h), 2, size);
  const rows = wide ? clamp(Math.round((size * h) / w), 2, size) : size;
  return { rows, cols };
}

/** Tiled brightness (% luma) and edge density (% of pixels) heatmaps plus the overall edge density. */
export function tileMaps(rgba, w, h, size = 16) {
  const { rows, cols } = tileShape(w, h, size);
  const l = lumaGrid(rgba, w, h);
  const edge = edgeGrid(l, w, h);
  const bright = [];
  const edges = [];
  let edgeTotal = 0;
  for (let r = 0; r < rows; r += 1) {
    const rowB = [];
    const rowE = [];
    for (let c = 0; c < cols; c += 1) {
      const x0 = Math.floor((c * w) / cols); const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * w) / cols));
      const y0 = Math.floor((r * h) / rows); const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * h) / rows));
      let sum = 0; let e = 0; let n = 0; let seen = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) { sum += l[y * w + x]; e += edge[y * w + x]; n += 1; seen += rgba[(y * w + x) * 4 + 3] > 0 ? 1 : 0; }
      }
      // A tile with no visible pixel has no brightness: it stays empty instead of reading as black.
      rowB.push(seen ? round((sum / n / 255) * 100, 1) : null);
      rowE.push(seen ? round((e / n) * 100, 1) : null);
      edgeTotal += e;
    }
    bright.push(rowB);
    edges.push(rowE);
  }
  return { rows, cols, brightness: bright, edges, edgeDensity: fin(edgeTotal / (w * h)) };
}

/** Box-average downscale of an RGBA buffer so the longest side is at most `max`. Returns {rgba,width,height}. */
export function downscaleRgba(rgba, w, h, max = 512) {
  const f = Math.max(w, h) / max;
  if (f <= 1) return { rgba, width: w, height: h };
  const nw = Math.max(1, Math.round(w / f));
  const nh = Math.max(1, Math.round(h / f));
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y += 1) {
    const y0 = Math.floor((y * h) / nh); const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / nh));
    for (let x = 0; x < nw; x += 1) {
      const x0 = Math.floor((x * w) / nw); const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / nw));
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      for (let yy = y0; yy < y1; yy += 1) for (let xx = x0; xx < x1; xx += 1) { const i = (yy * w + xx) * 4; r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; a += rgba[i + 3]; n += 1; }
      out.set([r / n, g / n, b / n, a / n], (y * nw + x) * 4);
    }
  }
  return { rgba: out, width: nw, height: nh };
}

/** Closest simple ratio name for an aspect ratio ("16:9", "4:3", "1:1") or a decimal. */
export function aspectLabel(w, h) {
  if (!w || !h) return tr("unknown");
  const common = [[1, 1], [5, 4], [4, 3], [3, 2], [16, 10], [16, 9], [2, 1], [21, 9], [3, 1], [4, 5], [3, 4], [2, 3], [10, 16], [9, 16]];
  const r = w / h;
  for (const [a, b] of common) if (Math.abs(r - a / b) / (a / b) < 0.012) return `${a}:${b}`;
  return `${dec(r, 2)}:1`;
}
