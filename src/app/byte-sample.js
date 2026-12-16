// A real sample of the dropped file for the analysis theatre: the head plus a few evenly spread windows, read with
// Blob.slice so even a multi-gigabyte file costs a few KB of memory. Every byte shown on screen comes from here.

export const BYTE_CLASSES = ["zero", "control", "text", "high", "ff"];
export const SAMPLE_BUDGET = 12288;
const HEAD = 4096;
const WINDOWS = 8;

/** Same classes as the report's byte map: 0x00, 0x01-0x1F, 0x20-0x7E, 0x7F-0xFE, 0xFF. */
export function byteClass(b) {
  if (b === 0) return 0;
  if (b < 32) return 1;
  if (b < 127) return 2;
  return b < 255 ? 3 : 4;
}

/** Which byte ranges of a file of `size` bytes are read: all of it when small, else the head and spread windows. */
export function planWindows(size, budget = SAMPLE_BUDGET) {
  if (size <= budget) return size > 0 ? [{ offset: 0, length: size }] : [];
  const length = Math.floor((budget - HEAD) / WINDOWS);
  const plan = [{ offset: 0, length: HEAD }];
  // from just after the head to the very end of the file: the first and last windows touch both ends, none overlap
  const room = size - HEAD - length;
  for (let k = 0; k < WINDOWS; k += 1) plan.push({ offset: HEAD + Math.floor((room * k) / (WINDOWS - 1)), length });
  return plan;
}

async function bytesOf(blob) {
  const buffer = typeof blob.arrayBuffer === "function" ? await blob.arrayBuffer() : await new Response(blob).arrayBuffer();
  return new Uint8Array(buffer);
}

/** Share of each byte class (0..1, summing to 1) in `bytes`. All zeros for no bytes. */
export function classShares(bytes) {
  const counts = [0, 0, 0, 0, 0];
  for (let i = 0; i < bytes.length; i += 1) counts[byteClass(bytes[i])] += 1;
  return counts.map((c) => (bytes.length ? c / bytes.length : 0));
}

/** Position (0..1) in the whole file of sample byte `index`, for the "where am I reading" marker. */
export function filePosition(sample, index) {
  const w = sample.windows;
  for (let k = w.length - 1; k >= 0; k -= 1) {
    if (index >= w[k].at) return Math.min(1, (w[k].offset + (index - w[k].at)) / Math.max(1, sample.fileSize));
  }
  return 0;
}

/**
 * Reads the sample of the first non-empty file. Resolves null when nothing can be read (empty files, unreadable
 * files): the theatre then simply has no particles, it never invents any.
 */
export async function readSample(files) {
  const file = Array.from(files || []).find((f) => f && f.size > 0);
  if (!file) return null;
  try {
    const parts = [];
    const windows = [];
    let at = 0;
    for (const w of planWindows(file.size)) {
      const bytes = await bytesOf(file.slice(w.offset, w.offset + w.length));
      windows.push({ offset: w.offset, length: bytes.length, at });
      parts.push(bytes);
      at += bytes.length;
    }
    const bytes = new Uint8Array(at);
    let pos = 0;
    for (const p of parts) {
      bytes.set(p, pos);
      pos += p.length;
    }
    return { bytes, windows, fileSize: file.size, name: file.name, shares: classShares(bytes) };
  } catch {
    return null;
  }
}
