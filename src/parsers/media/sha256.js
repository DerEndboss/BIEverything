// Incremental SHA-256 in plain JS: streams files of any size, and is the fallback when crypto.subtle is missing.
import { toHex } from "./util.js";

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const W = new Uint32Array(64);

function compress(h, block, off) {
  for (let i = 0; i < 16; i += 1) {
    const j = off + i * 4;
    W[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
  }
  for (let i = 16; i < 64; i += 1) {
    const a = W[i - 15];
    const b = W[i - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
  }
  let [a, b, c, d, e, f, g, hh] = h;
  for (let i = 0; i < 64; i += 1) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (hh + S1 + ch + K[i] + W[i]) >>> 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) >>> 0;
    hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
  h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
}

/** Incremental hasher: update(bytes) any number of times, then hex(). */
export function createSha256() {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const pending = new Uint8Array(64);
  let pendingLen = 0;
  let total = 0;

  function update(bytes) {
    total += bytes.length;
    let pos = 0;
    if (pendingLen > 0) {
      const take = Math.min(64 - pendingLen, bytes.length);
      pending.set(bytes.subarray(0, take), pendingLen);
      pendingLen += take;
      pos = take;
      if (pendingLen < 64) return;
      compress(h, pending, 0);
      pendingLen = 0;
    }
    for (; pos + 64 <= bytes.length; pos += 64) compress(h, bytes, pos);
    if (pos < bytes.length) {
      pending.set(bytes.subarray(pos), 0);
      pendingLen = bytes.length - pos;
    }
  }

  function hex() {
    const bits = total * 8;
    const padLen = pendingLen < 56 ? 64 : 128;
    const tail = new Uint8Array(padLen);
    tail.set(pending.subarray(0, pendingLen), 0);
    tail[pendingLen] = 0x80;
    const dv = new DataView(tail.buffer);
    dv.setUint32(padLen - 8, Math.floor(bits / 4294967296), false);
    dv.setUint32(padLen - 4, bits >>> 0, false);
    for (let i = 0; i < padLen; i += 64) compress(h, tail, i);
    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    for (let i = 0; i < 8; i += 1) odv.setUint32(i * 4, h[i], false);
    return toHex(out);
  }

  return { update, hex };
}

/** One-shot hash of in-memory bytes: crypto.subtle when available, pure JS otherwise. */
export async function sha256Hex(bytes) {
  const subtle = typeof globalThis !== "undefined" && globalThis.crypto && globalThis.crypto.subtle;
  if (subtle && bytes.length > 0) {
    try {
      return toHex(new Uint8Array(await subtle.digest("SHA-256", bytes)));
    } catch { /* fall through to the pure implementation */ }
  }
  const hasher = createSha256();
  hasher.update(bytes);
  return hasher.hex();
}

export const SHA256_EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
