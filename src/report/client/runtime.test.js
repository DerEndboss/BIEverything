import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { renderReport } from "../render.js";
import { clientScript } from "./bundle.js";
import { salesProfile, allSectionsProfile } from "../fixtures.js";

// the script registers document/window listeners; track them so every test starts clean
const tracked = [];
const origDoc = document.addEventListener.bind(document);
const origWin = window.addEventListener.bind(window);

function mount(profile) {
  document.addEventListener = (t, f, o) => {
    tracked.push([document, t, f, o]);
    origDoc(t, f, o);
  };
  window.addEventListener = (t, f, o) => {
    tracked.push([window, t, f, o]);
    origWin(t, f, o);
  };
  const parsed = new DOMParser().parseFromString(renderReport(profile), "text/html");
  document.documentElement.setAttribute("data-theme", "dark");
  document.body.innerHTML = parsed.body.innerHTML;
  new Function(clientScript())();
  document.addEventListener = origDoc;
  window.addEventListener = origWin;
}

const fire = (el, type, init) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 50, clientY: 50, ...init }));

describe("embedded client script (jsdom)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    for (const [target, t, f, o] of tracked.splice(0)) target.removeEventListener(t, f, o);
  });

  it("switches tabs by click and keyboard", () => {
    mount(salesProfile(60));
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    tabs[1].click();
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(document.querySelectorAll(".panel.on")).toHaveLength(1);
    expect(document.querySelectorAll(".panel")[1].classList.contains("on")).toBe(true);
    document.querySelector('[role="tablist"]').dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(tabs[tabs.length - 1].getAttribute("aria-selected")).toBe("true");
    document.querySelector('[role="tablist"]').dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  });

  it("toggles the theme in memory", () => {
    mount(salesProfile(20));
    expect(document.documentElement.dataset.eff).toBe("dark");
    document.getElementById("bi-theme").click();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.eff).toBe("light");
    window.dispatchEvent(new MessageEvent("message", { data: { type: "bi-theme", theme: "dark" } }));
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("sorts, searches and pages the table", () => {
    mount(salesProfile(80));
    document.querySelectorAll('[role="tab"]')[1].click();
    const first = () => document.querySelector(".tb-t tbody tr td").textContent;
    expect(document.querySelectorAll(".tb-t tbody tr")).toHaveLength(25);
    const rev = [...document.querySelectorAll(".tb-h")].find((b) => b.textContent.includes("Revenue"));
    rev.click();
    const asc = [...document.querySelectorAll(".tb-t tbody tr")].map((r) => Number(r.children[8].textContent.replace(/,/g, "")));
    expect(asc).toEqual([...asc].sort((a, b) => a - b));
    rev.click();
    const desc = [...document.querySelectorAll(".tb-t tbody tr")].map((r) => Number(r.children[8].textContent.replace(/,/g, "")));
    expect(desc).toEqual([...desc].sort((a, b) => b - a));
    expect(rev.closest("th").getAttribute("aria-sort")).toBe("descending");
    const q = document.querySelector(".tb-q");
    q.value = "zzzz-no-match";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.querySelector(".tb-t tbody").textContent).toContain("No rows match");
    q.value = "";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('.tb-p[data-d="1"]').click();
    expect(document.querySelector(".tb-pi").textContent).toBe("Page 2 of 4");
    expect(first()).toBeTruthy();
  });

  it("shows tooltips from data attributes, built with textContent", () => {
    mount(allSectionsProfile());
    const row = document.querySelector(".hb-r");
    fire(row, "pointermove");
    const tip = document.querySelector(".tip");
    expect(tip.classList.contains("on")).toBe(true);
    expect(tip.textContent).toContain("Alpha");
    expect(tip.textContent).toContain("42");
    fire(document.body, "pointermove");
    expect(tip.classList.contains("on")).toBe(false);
  });

  it("reveals CSV export when the host allows downloads", () => {
    mount(salesProfile(40));
    const csv = document.querySelector(".tb-csv");
    csv.hidden = true;
    window.dispatchEvent(new MessageEvent("message", { data: { type: "bi-config", downloads: true } }));
    expect(csv.hidden).toBe(false);
  });

  it("toggles every chart into its table twin", () => {
    mount(allSectionsProfile());
    const sec = document.querySelector('.sec[data-type="bar"]');
    const btn = sec.querySelector(".tv-btn");
    btn.click();
    expect(sec.querySelector(".viz").hidden).toBe(true);
    expect(sec.querySelector(".tvw").hidden).toBe(false);
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    btn.click();
    expect(sec.querySelector(".viz").hidden).toBe(false);
  });

  const grouped = () => {
    const base = salesProfile(20);
    const mk = (f, t) => ({ id: `f${f}-${t}`, title: `file${f}.csv \u00b7 T${t}`, group: `file${f}.csv`, sections: [{ id: "x", type: "text", title: "x", paragraphs: ["p"] }] });
    return { ...base, tabs: [{ id: "overview", title: "Overview", sections: base.tabs[0].sections.slice(0, 1) }, ...[0, 1, 2].flatMap((f) => [0, 1, 2].map((t) => mk(f, t)))] };
  };

  it("switches between file groups and keeps arrow keys inside the visible group", () => {
    mount(grouped());
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    expect(tabs.filter((t) => !t.hidden)).toHaveLength(1);
    document.querySelectorAll(".gp")[2].click();
    expect(tabs.filter((t) => !t.hidden).map((t) => t.dataset.g)).toEqual(["2", "2", "2"]);
    expect(tabs.find((t) => t.getAttribute("aria-selected") === "true").dataset.g).toBe("2");
    expect(document.querySelectorAll(".gp")[2].getAttribute("aria-pressed")).toBe("true");
    const list = document.querySelector('[role="tablist"]');
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(tabs.find((t) => t.getAttribute("aria-selected") === "true").textContent).toContain("T0");
  });

  it("a malformed URL hash never throws", () => {
    mount(salesProfile(20));
    for (const h of ["#%", "#%E0%A4%A"]) {
      history.replaceState(null, "", h);
      expect(() => window.dispatchEvent(new HashChangeEvent("hashchange"))).not.toThrow();
    }
    history.replaceState(null, "", "/");
  });

  it("clears a stale deep-link hash when the reader picks another tab", () => {
    mount(salesProfile(20));
    history.replaceState(null, "", "#s-overview-kpis");
    document.querySelectorAll('[role="tab"]')[2].click();
    expect(location.hash).toBe("");
  });

  it("table search matches the raw value as well as the formatted text", () => {
    const p = salesProfile(20);
    const sec = p.tabs.flatMap((t) => t.sections).find((s) => s.type === "table");
    sec.rows[0][sec.columns.find((c) => c.type === "number").key] = 1251;
    mount(p);
    document.querySelectorAll('[role="tab"]')[1].click();
    const q = document.querySelector(".panel.on .tb-q");
    q.value = "1251";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.querySelector(".panel.on .tb-i").textContent).toMatch(/of 1 /);
    q.value = "1,251";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.querySelector(".panel.on .tb-i").textContent).toMatch(/of 1 /);
  });

  it("names the CSV export after the file", () => {
    mount(salesProfile(20));
    document.querySelectorAll('[role="tab"]')[1].click();
    let name = "";
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function grab() {
      name = this.download;
    };
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => {};
    const btn = document.querySelector(".panel.on .tb-csv");
    btn.hidden = false;
    btn.click();
    HTMLAnchorElement.prototype.click = click;
    expect(name).toMatch(/^sales-[a-z0-9-]+\.csv$/);
  });

  it("collapses and expands the findings strip", () => {
    const p = { ...salesProfile(20), insights: Array.from({ length: 7 }, (_, i) => ({ text: `finding ${i}`, tone: "info" })) };
    mount(p);
    const list = document.querySelector(".ins");
    const btn = document.querySelector(".ins-more");
    expect(btn.hidden).toBe(false);
    expect(list.classList.contains("is-collapsed")).toBe(true);
    btn.click();
    expect(list.classList.contains("is-collapsed")).toBe(false);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
  });
  it("says so when a table search matches nothing", () => {
    mount(salesProfile(20));
    document.querySelectorAll('[role="tab"]')[1].click();
    const q = document.querySelector(".panel.on .tb-q");
    q.value = "zzzzqqq";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.querySelector(".panel.on .tb-i").textContent).toBe("No matches (of 20 rows)");
  });

  it("never shows a negative number while a KPI counts up, even when the frame clock runs behind", () => {
    const frames = [];
    const { animate } = Element.prototype;
    const rect = Element.prototype.getBoundingClientRect;
    const raf = window.requestAnimationFrame;
    Element.prototype.animate = () => ({});
    Element.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 50, left: 0, right: 10, width: 10, height: 40 });
    window.requestAnimationFrame = (cb) => frames.push(cb);
    try {
      mount(salesProfile(20));
      const kv = document.querySelector(".kv[data-count]");
      expect(frames.length).toBeGreaterThan(0);
      frames.splice(0).forEach((cb) => cb(-5000));
      expect(kv.textContent).not.toMatch(/-/);
    } finally {
      Element.prototype.animate = animate;
      Element.prototype.getBoundingClientRect = rect;
      window.requestAnimationFrame = raf;
    }
  });
});
