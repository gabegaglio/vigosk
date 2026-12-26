"use strict";

// ══════════════════════════════════════════════════════════════════
// PERFORMANCE view (key P) — every machine's vital numbers, cheaply.
// ──────────────────────────────────────────────────────────────────
// Rules that keep it cheap:
//   • one request every 2 s (api/fleet), the rate machines report at
//   • nothing here asks for /api/stats, so the server's fast sampler,
//     pings, GPU probe and weather go to sleep while it is showing
//   • no animation frames, transitions or canvas; a machine's DOM is
//     only touched when it has sent a new sample, and only where the
//     text actually changed
// Up to a few machines get a full block each; when blocks would become
// too small to read, the view turns into one line per machine.
//
// Every string comes from other machines: textContent only, no innerHTML.
// ══════════════════════════════════════════════════════════════════
(() => {
  const POLL_MS = 2000, HIST = 180, SVGNS = "http://www.w3.org/2000/svg";
  const root = document.getElementById("layout-perf");
  if (!root) return;
  const isActive = () => document.documentElement.getAttribute("data-layout") === "perf";

  function el(tag, cls, parent, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  // Remember what each element shows; reading the DOM back isn't free.
  function put(e, text, level) {
    if (e._t !== text) e.textContent = e._t = text;
    if (level !== undefined && e._l !== level) {
      if (e._l) e.classList.remove("p-" + e._l);
      if (level) e.classList.add("p-" + level);
      e._l = level;
    }
  }
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const level = (p, warn = 75, bad = 90) => (p >= bad ? "bad" : p >= warn ? "warn" : "ok");
  function size(n) {
    n = num(n);
    let u = 0;
    while (n >= 1000 && u < 5) { n /= 1024; u++; }
    return (u && n < 10 ? n.toFixed(1) : n.toFixed(0)) + "BKMGTP"[u];
  }
  const pair = (used, total) => size(used) + "/" + size(total);
  const pct = (p) => num(p).toFixed(0) + "%";
  const temp = (t) => (t == null ? "—" : typeof fmtTemp === "function" ? fmtTemp(t) : t.toFixed(0) + "°C");
  function dur(s) {
    s = Math.max(0, Math.floor(num(s)));
    const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
    return d ? d + "d " + h + "h" : h ? h + "h " + m + "m" : m ? m + "m" : s + "s";
  }
  const isUp = (n) => !!n.m && n.status === "online";
  const worst = (m) => (m.disks || []).slice().sort((a, b) => num(b.pct) - num(a.pct));
  function guests(g) {
    if (!g) return null;
    const list = (g.list || []).filter((x) => !x.tpl), up = list.filter((x) => x.s === "running").length;
    return list.length ? up + "/" + list.length : String(num(g.ct) + num(g.vm));
  }

  // ── Frame: top line + grid ───────────────────────────────────────
  const top = el("div", "pf-top", root);
  const tNodes = el("b", "", top), tCpu = el("span", "", top), tMem = el("span", "", top), tNet = el("span", "", top);
  const tAlert = el("span", "pf-alert", top), tClock = el("span", "", top);
  const button = (text, fn) => {
    const b = el("button", "", top, text);
    b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
  };
  button("SETTINGS", () => window.__kioskOpenSettings && window.__kioskOpenSettings());
  button("EXIT", () => window.__kioskPerf.toggle());
  const grid = el("div", "pf-grid", root);
  // A swipe here must not cycle themes nobody can see.
  for (const t of ["pointerdown", "pointerup"]) root.addEventListener(t, (e) => e.stopPropagation());

  // ── One machine, full block ──────────────────────────────────────
  function meter(parent, key) {
    const r = el("div", "pf-row", parent), k = el("span", "pf-k", r, key);
    const bar = el("i", "", el("span", "pf-bar", r)), v = el("span", "pf-v", r), x = el("span", "pf-x", r);
    return { r, k, bar, v, x };
  }
  function setMeter(o, p, extra, lv = level(p)) {
    p = num(p);
    put(o.v, pct(p), lv);
    if (o._p !== o.v._t || o._lv !== lv) {
      o._p = o.v._t; o._lv = lv;
      o.bar.style.transform = "scaleX(" + Math.min(1, Math.round(p) / 100) + ")";
      o.bar.parentNode.className = "pf-bar p-" + lv;
    }
    if (o.x && extra !== undefined) put(o.x, extra);
  }
  function kv(parent, key) {
    const r = el("div", "pf-row", parent); el("span", "pf-k", r, key);
    return el("span", "", r);
  }

  function buildBlock() {
    const b = { e: el("div", "pf-node", grid), cores: [], disks: [], procs: [], seq: -1, status: "" };
    const h = el("div", "pf-head", b.e);
    b.name = el("b", "", h); b.state = el("span", "", h); b.info = el("span", "", h);
    const L = el("div", "pf-col", b.e), R = el("div", "pf-col", b.e);
    // CPU and MEM wear the colour of their line in the graph below.
    b.cpu = meter(L, "CPU"); b.cpu.r.classList.add("pf-cpu");
    b.coreBox = el("div", "pf-cores pf-cpu", L);
    b.mem = meter(L, "MEM"); b.mem.r.classList.add("pf-mem"); b.swp = meter(L, "SWP");
    b.load = kv(L, "LOAD"); b.sens = kv(L, "TEMP"); b.net = kv(L, "NET"); b.dio = kv(L, "I/O");
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("viewBox", "0 0 " + (HIST - 1) + " 100"); svg.setAttribute("preserveAspectRatio", "none");
    const line = (color) => { const p = document.createElementNS(SVGNS, "polyline"); p.style.stroke = color; svg.appendChild(p); return p; };
    b.memLine = line("var(--p-mem)"); b.cpuLine = line("var(--p-cpu)");
    const lg = el("div", "pf-row pf-legend", L);
    const entry = (cls, name) => { const s = el("span", cls, lg); el("i", "", s); el("span", "", s, name + " "); return el("b", "", s); };
    b.cpuNow = entry("pf-cpu", "CPU"); b.memNow = entry("pf-mem", "MEM");
    el("span", "p-dim", lg, "6 min");
    const g = el("div", "pf-graph", L), ax = el("div", "pf-axis", g);
    for (const t of ["100%", "50%", "0%"]) el("span", "", ax, t);
    el("div", "pf-plot", g).appendChild(svg);
    b.diskBox = el("div", "pf-disks", R); b.guests = kv(R, "GST");
    const ph = el("div", "pf-row p-dim", R);
    el("span", "pf-num pf-pid", ph, "PID"); el("span", "pf-name", ph, "PROCESS"); el("span", "pf-num", ph, "CPU%"); el("span", "pf-num", ph, "MEM%");
    b.procBox = el("div", "pf-col pf-procs", R);
    b.procH = 0; b.top = [];
    blockOf.set(b.procBox, b); procSize.observe(b.procBox);
    return b;
  }
  // The process list takes whatever height is left and shows as many whole
  // rows as fit. Its height never depends on its rows, so this can't loop.
  const blockOf = new WeakMap();
  const procSize = new ResizeObserver((es) => {
    for (const e of es) {
      const b = blockOf.get(e.target);
      if (!e.target.isConnected) procSize.unobserve(e.target);
      else if (b.procH !== e.contentRect.height) { b.procH = e.contentRect.height; fillProcs(b); }
    }
  });
  function fillProcs(b) {
    const fits = mode === "scroll" ? 12 : Math.floor(b.procH / (fontPx * LINE_H) + 0.02);
    const ps = b.top.slice(0, fits);
    rowsTo(b.procs, ps.length, () => {
      const r = el("div", "pf-row", b.procBox);
      return { r, pid: el("span", "pf-num pf-pid p-dim", r), name: el("span", "pf-name", r), cpu: el("span", "pf-num", r), mem: el("span", "pf-num", r) };
    });
    ps.forEach((p, i) => {
      const o = b.procs[i];
      put(o.pid, String(p.pid)); put(o.name, p.name || "?"); put(o.cpu, num(p.cpu).toFixed(1)); put(o.mem, num(p.mem).toFixed(1));
    });
  }
  // Grow or shrink a list of rows to n, reusing what's there.
  function rowsTo(list, n, make) {
    while (list.length < n) list.push(make());
    while (list.length > n) list.pop().r.remove();
  }

  function updateBlock(b, n) {
    const m = n.m, s = n.sys || {}, up = isUp(n);
    put(b.name, n.name || "?");
    put(b.state, up ? "up " + dur(m.up) : n.status === "pending" ? "waiting for data"
      : n.status + (n.age ? " " + dur(n.age) : ""), up ? "ok" : n.status === "pending" ? "dim" : "bad");
    put(b.info, [s.cpu_model, s.pve ? "PVE " + s.pve : s.os, s.kernel].filter(Boolean).join(" · "));
    if (b.status !== n.status) { b.status = n.status; b.e.classList.toggle("down", !up); }
    if (!m || n.seq === b.seq) return;
    b.seq = n.seq;
    const c = m.cpu, M = m.mem, per = c.per || [];
    setMeter(b.cpu, c.pct, c.mhz ? (c.mhz / 1000).toFixed(1) + "GHz" : "");
    rowsTo(b.cores, per.length, () => {
      const o = { r: el("div", "pf-row", b.coreBox) };
      o.bar = el("i", "", el("span", "pf-bar", o.r)); o.v = el("span", "pf-v", o.r);
      return o;
    });
    per.forEach((v, i) => setMeter(b.cores[i], v));
    setMeter(b.mem, M.pct, pair(M.used, M.total));
    const sp = M.swap_total ? num(M.swap_used) / M.swap_total * 100 : 0;
    // Used swap is normal; only a nearly full one deserves colour.
    setMeter(b.swp, sp, M.swap_total ? pair(M.swap_used, M.swap_total) : "none", level(sp, 80, 95));
    const load = c.load || [], cores = s.cores || per.length || 1;
    put(b.load, load.map((v) => num(v).toFixed(2)).join(" "), level(num(load[0]) / cores * 100, 100, 200));
    put(b.sens, temp(c.temp) + "  wait " + num(c.iow).toFixed(1) + "%", c.temp >= 90 || c.iow >= 30 ? "bad" : c.temp >= 80 || c.iow >= 10 ? "warn" : "");
    put(b.net, "↓" + size(m.net.rx) + "/s  ↑" + size(m.net.tx) + "/s");
    put(b.dio, "R " + size(m.dio.r) + "/s W " + size(m.dio.w) + "/s");
    const disks = worst(m).slice(0, 6);
    rowsTo(b.disks, disks.length, () => {
      const r = el("div", "pf-row", b.diskBox), lbl = el("span", "pf-lbl", r);
      return { r, lbl, bar: el("i", "", el("span", "pf-bar", r)), v: el("span", "pf-v", r), x: el("span", "pf-x", r) };
    });
    disks.forEach((d, i) => { put(b.disks[i].lbl, d.label || d.mount || "?"); setMeter(b.disks[i], d.pct, pair(d.used, d.total)); });
    const g = guests(n.guests);
    b.guests.parentNode.hidden = g == null;
    if (g != null) put(b.guests, g + " running");
    b.top = (n.procs && n.procs.top) || [];
    fillProcs(b);
    put(b.cpuNow, pct(c.pct)); put(b.memNow, pct(M.pct));
    const h = hist.get(n.id);
    if (h) for (const [ln, v] of [[b.cpuLine, h.cpu], [b.memLine, h.mem]]) {
      const off = HIST - v.length;
      ln.setAttribute("points", v.map((y, i) => (off + i) + "," + (100 - Math.min(100, num(y))).toFixed(1)).join(" "));
    }
  }

  // ── Many machines, one line each ─────────────────────────────────
  const LIST = ["NODE", "UP", "CPU", "LOAD", "TEMP", "IOW", "MEM", "SWAP", "DISK", "NET ↓", "NET ↑", "READ", "WRITE", "GUESTS", "BUSIEST"];
  let body = null;
  function buildLine() {
    const e = el("tr", "", body);
    return { e, c: LIST.map(() => el("td", "", e)), seq: -1, status: "" };
  }
  function updateLine(b, n) {
    if (n.seq === b.seq && n.status === b.status && n.status === "online") return;
    b.seq = n.seq; b.status = n.status;
    const set = (i, t, l = "") => put(b.c[i], t, l), m = n.m, up = isUp(n);
    set(0, n.name || "?");
    set(1, up ? dur(m.up) : n.status + (n.age ? " " + dur(n.age) : ""), up ? "" : n.status === "pending" ? "dim" : "bad");
    if (!m) return;
    const M = m.mem, sp = M.swap_total ? num(M.swap_used) / M.swap_total * 100 : 0, d = worst(m)[0], p = n.procs && n.procs.top && n.procs.top[0];
    const l1 = num((m.cpu.load || [])[0]), dim = up ? "" : "dim", lv = (v, a, z) => (up ? level(v, a, z) : "dim");
    set(2, pct(m.cpu.pct), lv(m.cpu.pct));
    set(3, l1.toFixed(2), lv(l1 / ((n.sys || {}).cores || 1) * 100, 100, 200));
    set(4, temp(m.cpu.temp), m.cpu.temp == null ? "dim" : lv(m.cpu.temp, 80, 90));
    set(5, num(m.cpu.iow).toFixed(1) + "%", lv(m.cpu.iow, 10, 30));
    set(6, pct(M.pct), lv(M.pct)); set(7, pct(sp), lv(sp, 80, 95));
    set(8, d ? pct(d.pct) + " " + (d.label || "") : "—", d ? lv(d.pct) : "dim");
    set(9, size(m.net.rx), dim); set(10, size(m.net.tx), dim); set(11, size(m.dio.r), dim); set(12, size(m.dio.w), dim);
    set(13, guests(n.guests) || "—", dim);
    set(14, p ? num(p.cpu).toFixed(0) + "% " + p.name : "—", dim);
  }

  // ── Fit: biggest text that still shows a full block per machine ──
  let mode = "", views = new Map(), order = "";
  // What one block needs, in ems: with every detail / with the extras dropped.
  const FULL_EM = 46, MIN_EM = 28, ROWS_EM = 23, LINE_H = 1.35;   // LINE_H as in perf.css
  let fontPx = 13;
  function fit(count) {
    const w = grid.clientWidth, h = grid.clientHeight;
    if (!w || !count) return;
    const tile = (em) => {
      let best = 0, cols = 1;
      for (let c = 1; c <= count; c++) {
        const f = Math.min(w / c / em, h / Math.ceil(count / c) / ROWS_EM);
        if (f > best) { best = f; cols = c; }
      }
      return { best, cols };
    };
    // Phones: full blocks in one scrolling column. Otherwise shrink the
    // text to 11 px, then drop details per block, then switch to the list.
    let { best, cols } = tile(FULL_EM);
    if (best < 10.4) { ({ best, cols } = tile(MIN_EM)); best = Math.min(best, 12); }
    const next = w < 620 ? "scroll" : best >= 10.4 ? "blocks" : "list";
    if (next !== mode) { mode = next; order = ""; }
    fontPx = mode === "blocks" ? Math.max(11, Math.min(20, Math.floor(best * 2) / 2)) : 13;
    const em = w / cols / fontPx;           // width each block really gets
    grid.className = "pf-grid" + (mode !== "blocks" ? " " + mode : em < 33 ? " slim tight" : em < 43 ? " slim" : "");
    grid.style.fontSize = mode === "blocks" ? fontPx + "px" : "";
    grid.style.gridTemplateColumns = mode === "blocks" ? "repeat(" + cols + ", minmax(0, 1fr))" : "";
    grid.style.gridAutoRows = mode === "blocks" ? "minmax(0, 1fr)" : "";
  }

  // ── Data ─────────────────────────────────────────────────────────
  const hist = new Map();     // node id → { seq, cpu: [], mem: [] }
  let seeded = false, last = null, timer = 0, busy = null;
  function ingest(nodes, withHist) {
    for (const n of nodes) {
      let h = hist.get(n.id);
      if (!h || (withHist && n.hist)) {
        h = { seq: n.seq, cpu: n.hist ? n.hist.cpu.slice(-HIST) : [], mem: n.hist ? n.hist.mem.slice(-HIST) : [] };
        hist.set(n.id, h);
      } else if (n.m && n.seq !== h.seq) {
        if (n.seq - h.seq > 3) seeded = false;      // missed some: refetch history next time
        h.seq = n.seq;
        h.cpu.push(n.m.cpu.pct); h.mem.push(n.m.mem.pct);
        if (h.cpu.length > HIST) { h.cpu.shift(); h.mem.shift(); }
      }
    }
    for (const id of hist.keys()) if (!nodes.some((n) => n.id === id)) hist.delete(id);
  }

  function summary(d, nodes) {
    let cores = 0, cpu = 0, used = 0, total = 0, rx = 0, tx = 0, on = 0;
    const issues = [];
    const flag = (rank, bad, text) => issues.push({ rank, bad, text });
    for (const n of nodes) {
      if (!isUp(n)) { if (n.status !== "pending") flag(1000, true, n.name + " " + n.status); continue; }
      const m = n.m, c = (n.sys || {}).cores || (m.cpu.per || []).length || 1;
      on++; cores += c; cpu += num(m.cpu.pct) * c; used += num(m.mem.used); total += num(m.mem.total); rx += num(m.net.rx); tx += num(m.net.tx);
      const dk = worst(m)[0];
      if (dk && dk.pct >= 75) flag(dk.pct, dk.pct >= 90, n.name + " disk " + dk.label + " " + pct(dk.pct));
      if (m.mem.pct >= 85) flag(m.mem.pct + 1, m.mem.pct >= 95, n.name + " memory " + pct(m.mem.pct));
      if (m.cpu.temp >= 80) flag(m.cpu.temp, m.cpu.temp >= 90, n.name + " " + temp(m.cpu.temp));
      if (m.cpu.pct >= 90) flag(m.cpu.pct - 5, false, n.name + " CPU " + pct(m.cpu.pct));
      if (m.cpu.iow >= 20) flag(m.cpu.iow + 50, m.cpu.iow >= 40, n.name + " iowait " + pct(m.cpu.iow));
    }
    if (d.hub && d.hub.error) flag(900, true, d.hub.error);
    issues.sort((a, b) => b.bad - a.bad || b.rank - a.rank);
    put(tNodes, on + "/" + nodes.length + " online");
    put(tCpu, "CPU " + pct(cores ? cpu / cores : 0)); put(tMem, "MEM " + pair(used, total));
    put(tNet, "↓" + size(rx) + "/s ↑" + size(tx) + "/s");
    put(tAlert, issues.slice(0, 3).map((i) => i.text).join(" · ") + (issues.length > 3 ? " · +" + (issues.length - 3) : "") || "OK",
      !issues.length ? (on ? "ok" : "dim") : issues[0].bad ? "bad" : "warn");
    put(tClock, new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  }

  function render() {
    const nodes = (last && last.nodes) || [];
    fit(nodes.length);
    const key = mode + "|" + nodes.map((n) => n.id).join("|");
    if (key !== order) {
      order = key; views = new Map(); grid.textContent = "";
      if (mode === "list") {
        const t = el("table", "pf-list", grid), tr = el("tr", "", el("thead", "", t));
        LIST.forEach((h) => el("th", "", tr, h));
        body = el("tbody", "", t);
      }
      for (const n of nodes) views.set(n.id, mode === "list" ? buildLine() : buildBlock());
    }
    for (const n of nodes) (mode === "list" ? updateLine : updateBlock)(views.get(n.id), n);
    if (last) summary(last, nodes);
  }

  async function poll() {
    if (busy || document.hidden || !isActive()) return;
    const ctl = busy = new AbortController(), withHist = !seeded;
    const giveUp = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch("api/fleet" + (withHist ? "?hist=1" : ""), { cache: "no-store", signal: ctl.signal });
      const d = await r.json();
      if (!isActive()) return;
      if (!r.ok) throw new Error(d.error || "fleet API " + r.status);
      seeded = true;
      ingest(d.nodes || [], withHist);
      last = d;
      render();
    } catch (e) {
      if (isActive()) put(tAlert, "no data: " + (e.name === "AbortError" ? "server timed out" : e.message), "bad");
    } finally { clearTimeout(giveUp); busy = null; }
  }

  function sync() {
    const on = isActive() && !document.hidden;
    if (on === !!timer) return;
    clearInterval(timer);
    timer = on ? setInterval(poll, POLL_MS) : 0;
    seeded = false;
    if (on) poll();
    else if (!isActive()) { grid.textContent = ""; views.clear(); order = ""; }   // free the DOM
  }

  // P / Settings / EXIT all toggle; leaving returns to the previous layout.
  window.__kioskPerf = {
    label: () => (isActive() ? "ON" : "OFF"),
    toggle() {
      const cur = window.__kioskLayout();
      let to = "perf";
      try {
        if (cur !== "perf") localStorage.setItem("kiosk.perfReturn", cur);
        else to = localStorage.getItem("kiosk.perfReturn") || "default";
      } catch (e) { if (cur === "perf") to = "default"; }
      applyLayout(cur === "perf" && to === "perf" ? "default" : to);
    },
  };

  new ResizeObserver(() => { if (timer && last) render(); }).observe(grid);
  new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ["data-layout"] });
  document.addEventListener("visibilitychange", sync);
  sync();
})();
