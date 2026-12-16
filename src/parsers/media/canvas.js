// Feature-detected canvas helpers (OffscreenCanvas in workers, DOM canvas on the main thread, nothing in jsdom).
import { dataUrlFromBytes, readSlice } from "./util.js";

const isJsdom = () => typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent || "");

export function canvasAvailable() {
  if (isJsdom()) return false;
  return typeof OffscreenCanvas !== "undefined" || (typeof document !== "undefined" && typeof document.createElement === "function");
}

/** @returns {{canvas:object, ctx:CanvasRenderingContext2D}|null} */
export function makeCanvas(width, height) {
  if (!canvasAvailable()) return null;
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  try {
    let canvas;
    if (typeof OffscreenCanvas !== "undefined") canvas = new OffscreenCanvas(w, h);
    else { canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    return ctx ? { canvas, ctx } : null;
  } catch {
    return null;
  }
}

export async function canvasToDataUrl(canvas, type = "image/jpeg", quality = 0.82) {
  if (typeof canvas.convertToBlob === "function") {
    const blob = await canvas.convertToBlob({ type, quality });
    return dataUrlFromBytes(await readSlice(blob), blob.type || type);
  }
  return canvas.toDataURL(type, quality);
}

/** Encode a canvas under a size cap by stepping quality, then size. Returns a data URL or null. */
export async function boundedDataUrl(source, width, height, { alpha = false, maxChars = 380000 } = {}) {
  let w = width;
  let h = height;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const target = makeCanvas(w, h);
    if (!target) return null;
    target.ctx.drawImage(source, 0, 0, Math.round(w), Math.round(h));
    const quality = [0.82, 0.7, 0.55][attempt % 3];
    const url = await canvasToDataUrl(target.canvas, alpha ? "image/webp" : "image/jpeg", quality);
    if (url.length <= maxChars) return url;
    if (attempt % 3 === 2) { w *= 0.75; h *= 0.75; }
  }
  return null;
}

/**
 * Decode an image file to something drawable. Tries createImageBitmap, then an <img> (needed for SVG).
 * @returns {Promise<{source:object,width:number,height:number,close:()=>void}|null>}
 */
export async function decodeDrawable(file) {
  if (!canvasAvailable()) return null;
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file);
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close && bmp.close() };
    } catch { /* fall through to <img> */ }
  }
  if (typeof Image === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) return null;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (value) => { URL.revokeObjectURL(url); resolve(value); };
    img.onload = () => done({ source: img, width: img.naturalWidth || 512, height: img.naturalHeight || 512, close: () => {} });
    img.onerror = () => done(null);
    img.src = url;
  });
}

/** Draw a drawable scaled so its longest side is <= max and read the pixels back. */
export function readPixels(drawable, max) {
  const f = Math.min(1, max / Math.max(drawable.width, drawable.height));
  const w = Math.max(1, Math.round(drawable.width * f));
  const h = Math.max(1, Math.round(drawable.height * f));
  const target = makeCanvas(w, h);
  if (!target) return null;
  target.ctx.drawImage(drawable.source, 0, 0, w, h);
  const data = target.ctx.getImageData(0, 0, w, h).data;
  return { rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: w, height: h };
}
