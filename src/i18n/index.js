// React side of the language choice. First visit follows the browser; only an active pick is stored (no cookie).
import { useSyncExternalStore } from "react";
import { getLang, isLang, loadLang } from "./core.js";

const KEY = "bie:lang";
const listeners = new Set();
let request = 0;

function storedLang() {
  try {
    const saved = localStorage.getItem(KEY);
    return saved && isLang(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function browserLang(list = typeof navigator === "undefined" ? [] : navigator.languages || []) {
  for (const tag of list) {
    const id = String(tag).toLowerCase().split("-")[0];
    if (isLang(id)) return id;
  }
  return "en";
}

async function activate(id) {
  const mine = ++request;
  const got = await loadLang(id);
  if (mine !== request) return;
  document.documentElement.lang = got === "zh" ? "zh-CN" : got;
  listeners.forEach((fn) => fn());
}

export function initLang() {
  return activate(storedLang() || browserLang());
}

export function chooseLang(id) {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // private mode: the choice just does not persist
  }
  return activate(id);
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Current language id; re-renders the caller when it changes. */
export function useLang() {
  return useSyncExternalStore(subscribe, getLang);
}
