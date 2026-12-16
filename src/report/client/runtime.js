/* global tr, num, locale, toNum, toDate, fmtDate, fmtCell, fmtNum, clip, lineChart, barChart, histogramChart, scatterChart */
/* Embedded client script of every exported report. Loaded as raw text and appended after format.js and the
   resizable chart modules (imports/exports stripped), so the format helpers and chart functions are in scope here.
   Everything is enhancement: the page is complete without this script. No storage, no network. */
(function biRuntime() {
  "use strict";
  const doc = document;
  const root = doc.documentElement;
  const readData = () => {
    try {
      return JSON.parse(doc.getElementById("bi-data").textContent);
    } catch {
      return null;
    }
  };
  const P = readData();
  if (!P) return;
  const mq = (q) => typeof matchMedia === "function" && matchMedia(q).matches;
  const reduce = mq("(prefers-reduced-motion: reduce)");
  const $ = (sel, from) => (from || doc).querySelector(sel);
  const $$ = (sel, from) => Array.from((from || doc).querySelectorAll(sel));
  const on = (sel, ev, fn) => {
    const el = $(sel);
    if (el) el.addEventListener(ev, fn);
  };
  const sectionAt = (sp) => {
    const [ti, si] = String(sp).split(".").map(Number);
    return P.tabs && P.tabs[ti] && P.tabs[ti].sections ? P.tabs[ti].sections[si] : null;
  };

  // ---- theme --------------------------------------------------------------------------------
  const effective = () => (root.dataset.theme === "auto" ? (mq("(prefers-color-scheme: light)") ? "light" : "dark") : root.dataset.theme);
  function syncTheme() {
    root.dataset.eff = effective();
    const btn = $("#bi-theme");
    if (btn) btn.setAttribute("aria-label", root.dataset.eff === "dark" ? tr("Switch to light theme") : tr("Switch to dark theme"));
  }
  function setTheme(t) {
    if (t !== "dark" && t !== "light" && t !== "auto") return;
    root.dataset.theme = t;
    syncTheme();
  }
  syncTheme();
  on("#bi-theme", "click", () => setTheme(effective() === "dark" ? "light" : "dark"));
  window.addEventListener("message", (e) => {
    if (e.data && e.data.type === "bi-theme") setTheme(e.data.theme);
    if (e.data && e.data.type === "bi-config" && e.data.downloads) $$(".tb-csv").forEach((b) => (b.hidden = false));
  });
  const isFramed = () => {
    try {
      return window.top !== window;
    } catch {
      return true;
    }
  };
  const printBtn = $("#bi-print");
  if (printBtn) printBtn.hidden = isFramed();
  on("#bi-print", "click", () => window.print());

  // ---- tooltip ------------------------------------------------------------------------------
  const tip = doc.createElement("div");
  tip.className = "tip";
  tip.setAttribute("role", "status");
  doc.body.appendChild(tip);
  const mk = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };
  function tipRow(color, value, name) {
    const r = mk("div", "tp-r");
    if (color) {
      const k = mk("i");
      k.style.setProperty("--c", color);
      r.appendChild(k);
    }
    r.appendChild(mk("b", "", value));
    if (name) r.appendChild(mk("span", "", name));
    return r;
  }
  function place(x, y) {
    const pad = 12;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    let left = x + 16;
    let top = y + 16;
    if (left + w > window.innerWidth - pad) left = Math.max(pad, x - w - 16);
    if (top + h > window.innerHeight - pad) top = Math.max(pad, y - h - 16);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }
  function showTip(nodes, x, y) {
    tip.textContent = "";
    nodes.forEach((n) => tip.appendChild(n));
    tip.classList.add("on");
    place(x, y);
  }
  let lit = null;
  let activeSvg = null;
  function hideTip() {
    tip.classList.remove("on");
    if (lit) lit.classList.remove("hv");
    lit = null;
    if (activeSvg) resetSvg(activeSvg);
    activeSvg = null;
  }
  function keyColor(k) {
    return /^s[1-8]$/.test(k || "") ? `var(--${k})` : null;
  }
  function markTip(el, x, y) {
    if (lit !== el) {
      if (lit) lit.classList.remove("hv");
      lit = el;
      el.classList.add("hv");
    }
    const d = el.dataset;
    const nodes = [mk("div", "tp-t", d.t), tipRow(keyColor(d.k), d.v || "")];
    if (d.x) nodes.push(mk("div", "tp-x", d.x));
    showTip(nodes, x, y);
  }

  // ---- svg hover: line crosshair + scatter nearest point ------------------------------------
  const cache = new WeakMap();
  const dataOf = (svg, attr) => {
    if (!cache.has(svg)) {
      try {
        cache.set(svg, JSON.parse(svg.getAttribute(attr)));
      } catch {
        cache.set(svg, null);
      }
    }
    return cache.get(svg);
  };
  function resetSvg(svg) {
    $$(".xd,.xh", svg).forEach((n) => {
      n.style.visibility = "hidden";
    });
  }
  const vbScale = (svg, e) => {
    const r = svg.getBoundingClientRect();
    const k = svg.viewBox.baseVal.width / r.width;
    return { k, x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  function nearestIndex(xs, x) {
    let lo = 0;
    let hi = xs.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] < x) lo = mid;
      else hi = mid;
    }
    return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
  }
  function lineHover(svg, e) {
    const d = dataOf(svg, "data-line");
    if (!d || !d.x.length) return;
    const i = nearestIndex(d.x, vbScale(svg, e).x);
    const xh = $(".xh", svg);
    xh.setAttribute("x1", d.x[i]);
    xh.setAttribute("x2", d.x[i]);
    xh.style.visibility = "visible";
    const dots = $$(".xd", svg);
    const rows = [mk("div", "tp-t", d.l[i])];
    d.s.forEach((s, k) => {
      const dot = dots[k];
      const y = d.y[k][i];
      if (dot && y !== null) {
        dot.setAttribute("cx", d.x[i]);
        dot.setAttribute("cy", y);
        dot.style.visibility = "visible";
      } else if (dot) dot.style.visibility = "hidden";
      if (s.v[i] !== null) rows.push(tipRow(s.c, s.v[i], d.s.length > 1 ? s.n : ""));
    });
    showTip(rows, e.clientX, e.clientY);
  }
  function scatterHover(svg, e) {
    const d = dataOf(svg, "data-pts");
    if (!d) return;
    const p = vbScale(svg, e);
    let best = null;
    let bestD = 28 * p.k;
    for (const c of d.p) {
      const dist = Math.hypot(c[0] - p.x, c[1] - p.y);
      if (dist < bestD) {
        bestD = dist;
        best = c;
      }
    }
    const dot = $(".xd", svg);
    if (!best) {
      dot.style.visibility = "hidden";
      tip.classList.remove("on");
      return;
    }
    dot.setAttribute("cx", best[0]);
    dot.setAttribute("cy", best[1]);
    dot.style.visibility = "visible";
    const rows = [];
    if (best[2]) rows.push(mk("div", "tp-t", best[2]));
    rows.push(tipRow(null, best[3], d.n[0]), tipRow(null, best[4], d.n[1]));
    if (best[5] && best[5] !== best[2]) rows.push(mk("div", "tp-x", best[5]));
    showTip(rows, e.clientX, e.clientY);
  }
  function onMove(e) {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const svg = t.closest("svg.ch-line,svg.ch-sc");
    if (activeSvg && activeSvg !== svg) hideTip();
    if (svg && t.classList.contains("hit")) {
      activeSvg = svg;
      (svg.classList.contains("ch-line") ? lineHover : scatterHover)(svg, e);
      return;
    }
    const m = t.closest("[data-t]");
    if (m) markTip(m, e.clientX, e.clientY);
    else hideTip();
  }
  doc.addEventListener("pointermove", onMove, { passive: true });
  doc.addEventListener("pointerdown", onMove, { passive: true });
  doc.addEventListener("pointerleave", hideTip);
  doc.addEventListener("scroll", hideTip, { passive: true });
  doc.addEventListener("keydown", (e) => e.key === "Escape" && hideTip());
  doc.addEventListener("focusin", (e) => {
    const m = e.target instanceof Element ? e.target.closest("[data-t]") : null;
    if (!m) return;
    const r = m.getBoundingClientRect();
    markTip(m, r.left + r.width / 2, r.top);
  });
  doc.addEventListener("focusout", hideTip);

  // ---- tabs, file groups + deep links -------------------------------------------------------
  const tabs = $$('[role="tab"]');
  const panels = $$('[role="tabpanel"]');
  const grouped = tabs.some((t) => t.dataset.g !== undefined);
  const visibleTabs = () => tabs.map((t, i) => i).filter((i) => !tabs[i].hidden);
  const safeDecode = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return "";
    }
  };
  const hashId = () => safeDecode(location.hash.slice(1));
  function syncGroup(i) {
    if (!grouped || !tabs[i]) return;
    const g = tabs[i].dataset.g;
    tabs.forEach((t) => {
      t.hidden = t.dataset.g !== g;
    });
    $$(".gp").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.g === g)));
    const sel = $(".gp-sel");
    if (sel) sel.value = g;
    const gc = $(".gc");
    if (gc && sel) gc.textContent = tr("{i} of {n}", { i: Number(g) + 1, n: sel.options.length });
    const list = $('[role="tablist"]');
    if (list) list.classList.toggle("solo", visibleTabs().length < 2);
  }
  function selectTab(i, focus) {
    tabs.forEach((t, k) => {
      t.setAttribute("aria-selected", String(k === i));
      t.tabIndex = k === i ? 0 : -1;
    });
    syncGroup(i);
    panels.forEach((p, k) => p.classList.toggle("on", k === i));
    if (focus && tabs[i]) tabs[i].focus();
    hideTip();
    resizeAll();
    animatePanel(panels[i]);
  }
  const current = () => Math.max(0, tabs.findIndex((t) => t.getAttribute("aria-selected") === "true"));
  /** A tab chosen by the reader replaces a stale deep-link hash so the URL never points at another tab. */
  function userSelect(i, focus) {
    selectTab(i, focus);
    try {
      if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    } catch {
      /* sandboxed: ignore */
    }
  }
  tabs.forEach((t, i) => t.addEventListener("click", () => userSelect(i, false)));
  const tabList = $('[role="tablist"]');
  if (tabList) {
    tabList.addEventListener("keydown", (e) => {
      const vis = visibleTabs();
      const at = Math.max(0, vis.indexOf(current()));
      const n = vis.length;
      const map = { ArrowRight: vis[(at + 1) % n], ArrowLeft: vis[(at + n - 1) % n], Home: vis[0], End: vis[n - 1] };
      if (e.key in map) {
        e.preventDefault();
        userSelect(map[e.key], true);
      }
    });
  }
  function selectGroup(g) {
    const first = tabs.findIndex((t) => t.dataset.g === String(g));
    if (first >= 0) userSelect(first, false);
  }
  $$(".gp").forEach((b) => b.addEventListener("click", () => selectGroup(b.dataset.g)));
  on(".gp-sel", "change", (e) => selectGroup(e.target.value));
  $$(".gstep").forEach((b) =>
    b.addEventListener("click", () => {
      const sel = $(".gp-sel");
      const to = Number(sel.value) + Number(b.dataset.d);
      if (to >= 0 && to < sel.options.length) selectGroup(to);
    }),
  );
  function goTo(id, push) {
    const target = id ? doc.getElementById(id) : null;
    if (!target) return false;
    const panel = target.closest('[role="tabpanel"]');
    const idx = panel ? panels.indexOf(panel) : -1;
    if (idx >= 0 && idx !== current()) selectTab(idx, false);
    target.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    if (push) {
      try {
        history.replaceState(null, "", `#${id}`);
      } catch {
        /* sandboxed: ignore */
      }
    }
    return true;
  }
  doc.addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href^="#"]') : null;
    if (!a) return;
    if (goTo(safeDecode(a.getAttribute("href").slice(1)), true)) e.preventDefault();
  });
  window.addEventListener("hashchange", () => goTo(hashId(), false));

  // ---- insight strip: first findings only, the rest on request ------------------------------
  const insMore = $(".ins-more");
  const insList = $(".ins");
  if (insMore && insList) {
    insMore.hidden = false;
    insList.classList.add("is-collapsed");
    insMore.addEventListener("click", () => {
      const open = insList.classList.toggle("is-collapsed") === false;
      insMore.setAttribute("aria-expanded", String(open));
      insMore.textContent = open ? tr("Show fewer") : tr("Show all {n} findings", { n: insList.children.length });
    });
  }

  // ---- chart <-> table view -----------------------------------------------------------------
  doc.addEventListener("click", (e) => {
    const btn = e.target instanceof Element ? e.target.closest(".tv-btn") : null;
    if (!btn) return;
    const sec = btn.closest(".sec");
    const viz = $(".viz", sec);
    const tv = $(".tvw", sec);
    if (!viz || !tv) return;
    const on = btn.getAttribute("aria-pressed") !== "true";
    btn.setAttribute("aria-pressed", String(on));
    viz.hidden = on;
    tv.hidden = !on;
    const label = $("span", btn);
    if (label) label.textContent = on ? tr("Chart") : tr("Table");
    if (!on) resizeAll();
  });

  // ---- responsive re-render of the SVG charts at their real width ---------------------------
  const RENDER = { line: lineChart, bar: barChart, histogram: histogramChart, scatter: scatterChart };
  function redraw(viz) {
    const w = Math.round(viz.clientWidth);
    if (w < 120 || viz.hidden) return;
    if (Math.abs(w - Number(viz.dataset.w)) <= 6) return;
    const sec = sectionAt(viz.dataset.sp);
    const fn = RENDER[viz.dataset.rr];
    if (!sec || !fn) return;
    try {
      const mh = Number(viz.dataset.mh);
      const res = fn(sec, mh > 0 ? { w, maxH: mh } : { w });
      if (res && res.html) {
        viz.innerHTML = res.html;
        viz.dataset.w = String(w);
      }
    } catch {
      /* keep the server render */
    }
  }
  function resizeAll() {
    $$(".viz[data-rr]").forEach(redraw);
  }
  function observeResize() {
    if (typeof ResizeObserver !== "function") return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(resizeAll);
    });
    $$(".viz[data-rr]").forEach((v) => ro.observe(v));
  }
  observeResize();

  // ---- table: sort, search, paging, CSV -----------------------------------------------------
  const PAGE = 25;
  const cmpFor = (type) => {
    if (type === "number") return (a, b) => a - b;
    if (type === "string") return (a, b) => String(a).localeCompare(String(b), locale(), { numeric: true, sensitivity: "base" });
    return (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  };
  const sortValue = (type, v) => {
    if (v === null || v === undefined || v === "") return null;
    if (type === "number") return toNum(v);
    if (type === "date") {
      const d = toDate(v);
      return d ? d.getTime() : null;
    }
    if (type === "bool") return v === true || v === "true" ? 1 : 0;
    return v;
  };
  function csvCell(v) {
    let s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    if (/^[=+@\t\r]|^-[^\d.]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  /** "<file name>-<table id>.csv", so two reports never export the same generic name. */
  const slugOf = (s, fallback) => String(s || "").replace(/\.[^./\\]{1,12}$/, "").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || fallback;
  const csvName = (sec) => `${slugOf(P.file && P.file.name, "report")}-${slugOf(String(sec.id || "").replace(/^f\d+-/, ""), "table")}.csv`;
  function initTable(box) {
    const sec = sectionAt(box.dataset.sp);
    if (!sec || !Array.isArray(sec.rows)) return;
    const heads = $$("th", box);
    const cols = heads.map((th) => ({ key: $("button", th).dataset.c, type: ((sec.columns || []).find((c) => String(c.key) === $("button", th).dataset.c) || {}).type || "string", align: th.className, label: $("button", th).textContent }));
    const st = { idx: sec.rows.map((_, i) => i), sort: null, dir: 1, q: "", page: 0, hay: null };
    const body = $("tbody", box);
    const info = $(".tb-i", box);
    const pageInfo = $(".tb-pi", box);
    const [prev, next] = $$(".tb-p", box);
    const pages = () => Math.max(1, Math.ceil(st.idx.length / PAGE));
    function drawRows() {
      const frag = doc.createDocumentFragment();
      const slice = st.idx.slice(st.page * PAGE, st.page * PAGE + PAGE);
      slice.forEach((ri) => {
        const line = doc.createElement("tr");
        cols.forEach((c) => {
          const v = sec.rows[ri][c.key];
          const td = mk("td", c.align);
          if (v === null || v === undefined || v === "") {
            td.classList.add("nu");
            td.textContent = "—";
          } else if (c.type === "bool") {
            td.appendChild(mk("span", `bl ${fmtCell("bool", v) === "true" ? "t" : "f"}`, fmtCell("bool", v)));
          } else {
            const text = fmtCell(c.type, v);
            td.textContent = clip(text, 400);
            if (c.type === "number" || c.type === "date") td.classList.add("mono");
            if (text.length > 40) td.title = clip(text, 300);
          }
          line.appendChild(td);
        });
        frag.appendChild(line);
      });
      if (!slice.length) {
        const line = doc.createElement("tr");
        const td = mk("td", "tb-em", tr("No rows match your search."));
        td.colSpan = cols.length;
        line.appendChild(td);
        frag.appendChild(line);
      }
      body.textContent = "";
      body.appendChild(frag);
    }
    function rowsLine() {
      const total = fmtNum(sec.rows.length);
      if (!st.idx.length) return tr("No matches (of {total} rows)", { total });
      const range = { from: fmtNum(st.page * PAGE + 1), to: fmtNum(Math.min(st.idx.length, (st.page + 1) * PAGE)), n: fmtNum(st.idx.length), total };
      return st.idx.length === sec.rows.length ? tr("Rows {from}–{to} of {n}", range) : tr("Rows {from}–{to} of {n} (of {total})", range);
    }
    function refresh() {
      drawRows();
      info.textContent = rowsLine();
      pageInfo.textContent = tr("Page {page} of {pages}", { page: st.page + 1, pages: pages() });
      prev.disabled = st.page === 0;
      next.disabled = st.page >= pages() - 1;
    }
    function apply() {
      let idx = sec.rows.map((_, i) => i);
      if (st.q) {
        if (!st.hay) st.hay = sec.rows.map((r) => cols.map((c) => `${fmtCell(c.type, r[c.key])}\u0002${r[c.key] ?? ""}`).join("\u0001").toLowerCase());
        idx = idx.filter((i) => st.hay[i].includes(st.q));
      }
      if (st.sort) {
        const c = cols.find((x) => x.key === st.sort);
        const cmp = cmpFor(c.type);
        const keyed = idx.map((i) => [i, sortValue(c.type, sec.rows[i][c.key])]);
        keyed.sort((a, b) => (a[1] === null ? (b[1] === null ? 0 : 1) : b[1] === null ? -1 : cmp(a[1], b[1]) * st.dir) || a[0] - b[0]);
        idx = keyed.map((k) => k[0]);
      }
      st.idx = idx;
      st.page = Math.min(st.page, pages() - 1);
      refresh();
    }
    heads.forEach((th) => {
      $("button", th).addEventListener("click", () => {
        const key = $("button", th).dataset.c;
        st.dir = st.sort === key ? -st.dir : 1;
        st.sort = key;
        heads.forEach((h) => h.setAttribute("aria-sort", h === th ? (st.dir === 1 ? "ascending" : "descending") : "none"));
        apply();
      });
    });
    $(".tb-q", box).addEventListener("input", (e) => {
      st.q = e.target.value.trim().toLowerCase();
      st.page = 0;
      apply();
    });
    prev.addEventListener("click", () => {
      st.page = Math.max(0, st.page - 1);
      refresh();
    });
    next.addEventListener("click", () => {
      st.page = Math.min(pages() - 1, st.page + 1);
      refresh();
    });
    const csvBtn = $(".tb-csv", box);
    csvBtn.hidden = isFramed();
    csvBtn.addEventListener("click", () => {
      const lines = [cols.map((c) => csvCell(c.label)).join(",")];
      st.idx.forEach((ri) => lines.push(cols.map((c) => csvCell(c.type === "date" ? fmtDate(sec.rows[ri][c.key]) : sec.rows[ri][c.key])).join(",")));
      const blob = new Blob([`\ufeff${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
      const a = doc.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = csvName(sec);
      doc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    });
  }
  $$(".tb").forEach(initTable);

  // ---- motion: only enhances, always starts from the visible resting state ------------------
  const EASE = "cubic-bezier(.2,.7,.2,1)";
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight * 1.15;
  };
  function countUp(el) {
    const to = Number(el.dataset.count);
    const dec = Number(el.dataset.dec || 0);
    if (!Number.isFinite(to) || to === 0) return;
    const final = el.textContent;
    const t0 = performance.now();
    const dur = 900;
    const step = (now) => {
      const p = Math.max(0, Math.min(1, (now - t0) / dur));
      const v = to * (1 - (1 - p) ** 3);
      el.textContent = p >= 1 ? final : num(v, { minimumFractionDigits: dec, maximumFractionDigits: dec });
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function grow(el, from, origin, delay) {
    el.style.transformOrigin = origin;
    el.style.transformBox = "fill-box";
    el.animate([{ transform: from }, { transform: "none" }], { duration: 700, delay, easing: EASE, fill: "backwards" });
  }
  function animateCharts(scope) {
    $$(".hb-b,.hb-g,.hb-st", scope).filter(inView).slice(0, 40).forEach((el, i) => grow(el, "scaleX(0)", "0 50%", Math.min(i * 28, 500)));
    $$(".ch:not(.ch-sc) path.mk,.ch:not(.ch-sc) rect.mk", scope).filter(inView).slice(0, 120).forEach((el, i) => grow(el, "scaleY(0)", "50% 100%", Math.min(i * 14, 500)));
    $$(".ln,.g-fill", scope).filter(inView).forEach((el, i) => el.animate([{ strokeDasharray: "1 1", strokeDashoffset: 1 }, { strokeDasharray: "1 1", strokeDashoffset: 0 }], { duration: 1100, delay: 120 + i * 90, easing: "ease-out" }));
    $$(".ar", scope).filter(inView).forEach((el) => el.animate([{ opacity: 0 }, { opacity: 0.1 }], { duration: 900, delay: 400, fill: "backwards" }));
    $$(".ch-sc .sd", scope).filter(inView).slice(0, 300).forEach((el, i) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: Math.min(i * 3, 600), fill: "backwards" }));
    $$(".dn-s", scope).filter(inView).forEach((el, i) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, delay: i * 70, fill: "backwards" }));
    $$(".hm-c", scope).filter(inView).slice(0, 400).forEach((el, i) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: Math.min(i * 4, 600), fill: "backwards" }));
    $$(".tm-t", scope).filter(inView).forEach((el, i) => el.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 520, delay: i * 25, easing: EASE, fill: "backwards" }));
  }
  function animatePanel(panel) {
    if (reduce || !panel || typeof panel.animate !== "function") return;
    $$(".sec", panel).filter(inView).slice(0, 10).forEach((el, i) => el.animate([{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }], { duration: 560, delay: i * 60, easing: EASE, fill: "backwards" }));
    $$(".kv[data-count]", panel).filter(inView).forEach(countUp);
    animateCharts(panel);
  }
  function intro() {
    if (reduce || typeof doc.body.animate !== "function") return;
    const hero = $(".hero");
    if (hero && hero.animate) {
      $$(".eyebrow,h1,.sub,.tt", hero).forEach((el, i) => el.animate([{ opacity: 0, transform: "translateY(16px)" }, { opacity: 1, transform: "none" }], { duration: 700, delay: i * 90, easing: EASE, fill: "backwards" }));
    }
    $$(".in").forEach((el, i) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, delay: 300 + i * 70, fill: "backwards" }));
  }
  resizeAll();
  intro();
  animatePanel($('[role="tabpanel"].on'));
  goTo(hashId(), false);
})();
