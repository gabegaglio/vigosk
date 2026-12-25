"use strict";

// ══════════════════════════════════════════════════════════════════
// Layout switching + alternate-layout renderers.
// ──────────────────────────────────────────────────────────────────
// The default panel grid lives in app.js. This file owns:
//   1. The layout chip + modal (DFLT / GAUG / …)
//   2. The renderers for each non-default layout
// Each renderer is invoked from app.js's refresh() via window.layoutOnTick
// after it has computed its own smoothed values, so the gauges read the
// same numbers the user sees on the default panel.
// ══════════════════════════════════════════════════════════════════

const LAYOUTS = ["default", "gauges", "heatmap", "flowstrip", "minimal", "hub", "hubcards", "fleet", "hubfleet", "ambient", "perf"];
const LAYOUT_LABELS = {
  default:    "DEFAULT",
  gauges:     "GAUGES",
  heatmap:    "HEATMAP",
  flowstrip:  "FLOWSTRIP",
  minimal:    "MINIMAL",
  hub:        "HUB",
  hubcards:   "HUB · CARDS",
  fleet:      "FLEET",
  hubfleet:   "HUB · FLEET",
  ambient:    "AMBIENT",
  perf:       "PERFORMANCE",
};
const LAYOUT_CHIP = {
  default:    "DFLT",
  gauges:     "GAUG",
  heatmap:    "HEAT",
  flowstrip:  "FLOW",
  minimal:    "MNML",
  hub:        "HUB",
  hubcards:   "CARD",
  fleet:      "FLT",
  hubfleet:   "HFLT",
  ambient:    "AMB",
  perf:       "PERF",
};

let currentLayout = (() => {
  try {
    const q = new URLSearchParams(window.location.search).get("layout");
    if (q && LAYOUTS.includes(q)) return q;
    return localStorage.getItem("kiosk.layout") || "default";
  } catch (e) { return "default"; }
})();

function applyLayout(name, opts) {
  if (!LAYOUTS.includes(name)) name = "default";
  currentLayout = name;
  if (name === "default") document.documentElement.removeAttribute("data-layout");
  else document.documentElement.setAttribute("data-layout", name);
  try { localStorage.setItem("kiosk.layout", name); } catch (e) {}
  const valEl = document.getElementById("settings-layout-value");
  if (valEl) valEl.textContent = LAYOUT_LABELS[name];
  document.querySelectorAll(".layout-swatch").forEach((el) => {
    el.classList.toggle("selected", el.dataset.layout === name);
  });
  // Re-apply per-layout widget config — each layout owns its own
  // localStorage entry, so switching back later restores exactly the
  // toggles/order the user left for that layout.
  if (typeof window.__kioskApplyWidgets === "function") {
    window.__kioskApplyWidgets(name);
  }
  // The hub clock only runs while a hub layout is showing.
  _hubEnsureClock();
  if (window.__kioskArmRefresh) window.__kioskArmRefresh();
}

// Only the visible layout does work: renderers below bail unless their
// layout is active, and app.js reads this to skip the default panels.
window.__kioskLayout = () => currentLayout;
const _HUB_LAYOUTS = ["hub", "hubcards", "hubfleet"];

// Exposed for the settings modal in app.js so it can read the active
// layout's user-facing label and reopen the picker.
window.__kioskCurrentLayoutLabel = () => LAYOUT_LABELS[currentLayout];

// ── Layout picker modal ───────────────────────────────────────────
function buildLayoutSwatch(name) {
  const sw = document.createElement("div");
  sw.className = "layout-swatch";
  sw.dataset.layout = name;
  if (name === currentLayout) sw.classList.add("selected");

  // Each preview is a tiny but faithful sketch of the layout it
  // selects — same column counts, same row proportions, same heat
  // colour buckets — so the user can pick by silhouette rather than
  // having to read the label. The `preview-<name>` class drives all
  // dimensions from CSS; the JS only emits the matching DOM.
  const preview = document.createElement("div");
  preview.className = "preview preview-" + name;
  if (name === "default") {
    // Four tall vertical panels (CPU+GPU split · MEM · DISK+NET split
    // · PROCS). Split panels get a mid-height divider; non-split ones
    // are solid. Each panel holds a tiny sparkline at the top and a
    // couple of bar-like rows below to suggest the bars + tables.
    for (let i = 0; i < 4; i++) {
      const p = document.createElement("div");
      p.className = "panel-mini";
      if (i === 0 || i === 2) p.classList.add("split");
      p.innerHTML =
        '<div class="spark"></div>' +
        '<div class="line"></div>' +
        '<div class="line short"></div>';
      preview.appendChild(p);
    }
  } else if (name === "gauges") {
    // Top: four small dial circles. Bottom: three cards in the same
    // 1.4 / 1 / 1.3 column ratio as the live grid.
    const dials = document.createElement("div");
    dials.className = "dials";
    for (let i = 0; i < 4; i++) {
      const d = document.createElement("div");
      d.className = "dial";
      dials.appendChild(d);
    }
    const cards = document.createElement("div");
    cards.className = "cards";
    for (let i = 0; i < 3; i++) {
      const c = document.createElement("div");
      c.className = "card-mini";
      cards.appendChild(c);
    }
    preview.append(dials, cards);
  } else if (name === "heatmap") {
    // Top: five percent cells. Middle: 8-row heat grid (one row per
    // core, matching the live layout). Bottom: a single sparkline
    // strip that suggests the NET overlay graph.
    const pcts = document.createElement("div");
    pcts.className = "pcts";
    for (let i = 0; i < 5; i++) {
      const c = document.createElement("div");
      c.className = "pct";
      pcts.appendChild(c);
    }
    const heat = document.createElement("div");
    heat.className = "heat";
    // Fixed deterministic pattern — looks like real heatmap data
    // without depending on stats. Buckets match _hmHeatColor.
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 14; c++) {
        const cell = document.createElement("span");
        const v = (((r * 13 + c * 7) ^ (r + c)) % 5);
        cell.dataset.v = String(v);
        heat.appendChild(cell);
      }
    }
    const net = document.createElement("div");
    net.className = "net";
    preview.append(pcts, heat, net);
  } else if (name === "flowstrip") {
    // Top: six narrow columns, each a tall stack of [graph · pct ·
    // details · spark]. Bottom: a wide procs strip beneath. The
    // .col / .row markers drive all dimensions from CSS so the
    // preview tracks any future column-count change.
    const cols = document.createElement("div");
    cols.className = "cols";
    for (let i = 0; i < 6; i++) {
      const col = document.createElement("div");
      col.className = "col";
      col.innerHTML =
        '<div class="g"></div>' +
        '<div class="p"></div>' +
        '<div class="d"></div>' +
        '<div class="s"></div>';
      cols.appendChild(col);
    }
    const procs = document.createElement("div");
    procs.className = "procs";
    preview.append(cols, procs);
  } else if (name === "minimal") {
    // Top: a row of four big number blocks (the vitals). Bottom: three
    // ledger columns of stacked text lines. All dimensions come from the
    // .preview-minimal CSS so the sketch tracks the live proportions.
    const vitals = document.createElement("div");
    vitals.className = "vitals";
    for (let i = 0; i < 4; i++) {
      const v = document.createElement("div");
      v.className = "stat";
      v.innerHTML = '<span class="num"></span>';
      vitals.appendChild(v);
    }
    const ledger = document.createElement("div");
    ledger.className = "ledger";
    for (let i = 0; i < 3; i++) {
      const col = document.createElement("div");
      col.className = "lcol";
      col.innerHTML = '<span class="line head"></span><span class="line"></span>' +
                      '<span class="line"></span><span class="line short"></span>';
      ledger.appendChild(col);
    }
    preview.append(vitals, ledger);
  } else if (name === "hub") {
    // Centred clock with an inline weather line beneath it, a quote line
    // above the foot, and a thin vitals strip — the smart-home look.
    const clock = document.createElement("div");
    clock.className = "clock";
    const wx = document.createElement("div");
    wx.className = "wxline";
    const q = document.createElement("div");
    q.className = "qline";
    const strip = document.createElement("div");
    strip.className = "strip";
    preview.append(clock, wx, q, strip);
  } else if (name === "hubfleet") {
    // Clock block on the left, a 2×2 grid of machine cards on the
    // right, and the weather / quote banner along the bottom.
    const top = document.createElement("div");
    top.className = "top";
    const clock = document.createElement("div");
    clock.className = "clock";
    const cards = document.createElement("div");
    cards.className = "cards";
    for (let i = 0; i < 4; i++) {
      const c = document.createElement("div");
      c.className = "card-mini";
      cards.appendChild(c);
    }
    top.append(clock, cards);
    const strip = document.createElement("div");
    strip.className = "strip";
    preview.append(top, strip);
  } else if (name === "fleet") {
    // Summary strip over side-by-side machine columns, each with a big
    // number, a spark and a couple of bar rows — the fleet silhouette.
    const strip = document.createElement("div");
    strip.className = "strip";
    const nodes = document.createElement("div");
    nodes.className = "nodes";
    for (let i = 0; i < 3; i++) {
      const n = document.createElement("div");
      n.className = "node-mini";
      for (const cls of ["big", "spark", "line", "line short"]) {
        const x = document.createElement("div");
        x.className = cls;
        n.appendChild(x);
      }
      nodes.appendChild(n);
    }
    preview.append(strip, nodes);
  } else if (name === "hubcards") {
    // Two-column top — clock on the left, two stacked cards (weather ·
    // quote) on the right — over a thin vitals strip.
    const top = document.createElement("div");
    top.className = "top";
    const clock = document.createElement("div");
    clock.className = "clock";
    const cards = document.createElement("div");
    cards.className = "cards";
    for (let i = 0; i < 2; i++) {
      const c = document.createElement("div");
      c.className = "card-mini";
      cards.appendChild(c);
    }
    top.append(clock, cards);
    const strip = document.createElement("div");
    strip.className = "strip";
    preview.append(top, strip);
  } else if (name === "perf") {
    // Two machines, nothing but bars.
    for (let i = 0; i < 2; i++) {
      const col = document.createElement("div");
      for (const w of [70, 35, 85, 50, 20, 60]) {
        const b = document.createElement("i");
        b.style.width = (i ? 100 - w : w) + "%";
        col.appendChild(b);
      }
      preview.appendChild(col);
    }
  } else if (name === "ambient") {
    // A little node graph — the NEURAL scene in miniature.
    const pts = [[18, 30], [34, 18], [52, 24], [70, 16], [82, 34], [64, 44], [44, 50], [26, 54], [58, 66], [38, 74]];
    const links = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 2], [5, 6], [6, 7], [7, 0], [6, 8], [8, 9], [9, 7], [1, 6]];
    for (const [a, b] of links) {
      const [x1, y1] = pts[a], [x2, y2] = pts[b];
      const e = document.createElement("div");
      e.className = "e";
      e.style.left = x1 + "%"; e.style.top = y1 + "%";
      e.style.width = Math.hypot(x2 - x1, (y2 - y1) * 0.6) + "%";
      e.style.transform = "rotate(" + Math.atan2((y2 - y1) * 0.6, x2 - x1) + "rad)";
      preview.appendChild(e);
    }
    for (const [x, y] of pts) {
      const n = document.createElement("div");
      n.className = "n";
      n.style.left = "calc(" + x + "% - 2px)"; n.style.top = "calc(" + y + "% - 2px)";
      preview.appendChild(n);
    }
  }

  const label = document.createElement("div");
  label.textContent = LAYOUT_LABELS[name];

  // Per-layout reset — clears this layout's widget config without
  // switching to it. Useful for restoring "factory" widget order on
  // a layout you're not currently viewing.
  const reset = document.createElement("button");
  reset.className = "layout-swatch-reset";
  reset.type = "button";
  reset.textContent = "↻";
  reset.title = "Reset " + LAYOUT_LABELS[name] + " to default widgets";
  reset.setAttribute("aria-label", reset.title);
  const stopAll = (e) => { e.stopPropagation(); };
  reset.addEventListener("pointerdown", stopAll);
  reset.addEventListener("pointerup",   stopAll);
  reset.addEventListener("click", (e) => {
    e.stopPropagation();
    _wClearConfig(name);
    if (name === currentLayout) applyWidgetConfig(name);
    reset.classList.add("flash");
    setTimeout(() => reset.classList.remove("flash"), 400);
  });

  sw.append(preview, label, reset);

  sw.addEventListener("click", (e) => {
    e.stopPropagation();
    applyLayout(name);
    // Modal stays open so the user can keep cycling without
    // re-navigating into Settings → Layout each time. They close
    // it explicitly via the ← BACK button or by tapping outside.
    buildLayoutsGrid();
  });
  sw.addEventListener("pointerdown", (e) => e.stopPropagation());
  sw.addEventListener("pointerup",   (e) => e.stopPropagation());
  return sw;
}
function buildLayoutsGrid() {
  const root = document.getElementById("layouts-grid");
  if (!root) return;
  root.innerHTML = "";
  for (const name of LAYOUTS) root.appendChild(buildLayoutSwatch(name));
}
function openLayoutsModal() {
  buildLayoutsGrid();
  const m = document.getElementById("layouts-modal");
  if (m) m.classList.add("show");
}
function closeLayoutsModal() {
  const m = document.getElementById("layouts-modal");
  if (m) m.classList.remove("show");
}
window.__kioskOpenLayouts  = openLayoutsModal;
window.__kioskCloseLayouts = closeLayoutsModal;

const layoutsModalEl = document.getElementById("layouts-modal");
if (layoutsModalEl) {
  layoutsModalEl.addEventListener("click", (e) => {
    if (e.target === layoutsModalEl) closeLayoutsModal();
  });
  layoutsModalEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  layoutsModalEl.addEventListener("pointerup",   (e) => e.stopPropagation());
}
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeLayoutsModal();
});

// ══════════════════════════════════════════════════════════════════
// Gauges renderer
// ──────────────────────────────────────────────────────────────────
// pathLength=370.7079 on each ring matches 2π × r=59 from the SVG.
// Setting stroke-dasharray="<filled> <gap>" with that constant draws
// an arc covering pct% of the circumference. Value rendering is done
// every tick, but the layout-gauges container is display:none unless
// data-layout=gauges, so the cost when inactive is just attribute
// writes — no paint.
// ══════════════════════════════════════════════════════════════════

const GAUGE_CIRCUM = 370.7079;
const _g_proc_rows = [];

function _gColorClass(pct) {
  if (pct >= 90) return "crit";
  if (pct >= 75) return "warn";
  if (pct >= 50) return "calm";
  return "good";
}

function _gSetText(el, v) { if (el && el.textContent !== v) el.textContent = v; }

function _gSetArc(arcEl, pct) {
  if (!arcEl) return;
  pct = Math.max(0, Math.min(100, pct));
  const filled = (pct / 100) * GAUGE_CIRCUM;
  const next = filled.toFixed(2) + " " + (GAUGE_CIRCUM - filled).toFixed(2);
  if (arcEl.getAttribute("stroke-dasharray") !== next) {
    arcEl.setAttribute("stroke-dasharray", next);
  }
  // Theme-aware tint via class — strokes pull from CSS vars.
  const cls = _gColorClass(pct);
  if (arcEl._cls !== cls) {
    arcEl.classList.remove("good", "calm", "warn", "crit");
    arcEl.classList.add(cls);
    arcEl._cls = cls;
  }
}

function _gFmtBytes(n) {
  if (n < 1024) return n.toFixed(0) + " B";
  if (n < 1024**2) return (n/1024).toFixed(1) + " K";
  if (n < 1024**3) return (n/1024**2).toFixed(1) + " M";
  if (n < 1024**4) return (n/1024**3).toFixed(2) + " G";
  return (n/1024**4).toFixed(2) + " T";
}
function _gFmtRate(n) { return _gFmtBytes(n) + "/s"; }

// One-time DOM build for the cores grid; reused per tick.
let _gCoresBuilt = 0;
function _gBuildCores(n) {
  if (_gCoresBuilt === n) return;
  const root = document.getElementById("g-cores-grid");
  if (!root) return;
  root.innerHTML = "";
  for (let i = 0; i < n; i++) {
    const row = document.createElement("div");
    row.className = "g-core";
    row.innerHTML = `
      <span class="id">c${String(i).padStart(2, "0")}</span>
      <div class="bar"><div class="fill" id="g-core-fill-${i}"></div></div>
      <span class="pct" id="g-core-pct-${i}">0%</span>
    `;
    root.appendChild(row);
  }
  _gCoresBuilt = n;
}

function _gEnsureProcRows(n) {
  const root = document.getElementById("g-procs-rows");
  if (!root) return;
  while (root.children.length < n) {
    const row = document.createElement("div");
    row.className = "g-proc-row";
    const pid = document.createElement("span"); pid.className = "pid";
    const nm  = document.createElement("span"); nm.className  = "name";
    const cpu = document.createElement("span"); cpu.className = "cpu";
    const mem = document.createElement("span"); mem.className = "mem";
    row.append(pid, nm, cpu, mem);
    root.appendChild(row);
  }
  while (root.children.length > n) root.removeChild(root.lastChild);
}

// Pick the row count by *rounding* the container's height to the
// nearest natural-row-size multiple, then let CSS `flex: 1 1 0` on
// the rows distribute that height exactly. This means the count
// auto-fits whatever window the kiosk is running at — fewer rows on a
// short display, more on a tall one — and the last row is always a
// complete row instead of a fractional clip. Rounding (not flooring)
// reclaims the up-to-half-row of slack that floor() left empty.
//
// G_PROC_ROW_PX is the *target* height; the actual height per row is
// `clientHeight / count`, which lands within ~1px of the target by
// construction.
const G_PROC_ROW_PX = 14;
const G_PROC_ROW_MIN = 12;        // don't shrink rows below this
function _gMaxProcRows() {
  const root = document.getElementById("g-procs-rows");
  if (!root) return 0;
  const h = root.clientHeight;
  if (h < G_PROC_ROW_MIN) return 0;
  const ideal = Math.round(h / G_PROC_ROW_PX);
  const floor = Math.floor(h / G_PROC_ROW_MIN);   // hard ceiling
  return Math.max(1, Math.min(ideal, floor));
}

function _gColorForPct(pct) {
  if (pct < 50) return "var(--fg-bright)";
  if (pct < 75) return "var(--accent-2)";
  if (pct < 90) return "var(--warn)";
  return "var(--crit)";
}

function _gPickPrimaryDisk(disks) {
  if (!Array.isArray(disks) || !disks.length) return null;
  // Prefer the largest non-root mount; fall back to "/" if that's all there is.
  const nonRoot = disks.filter(d => d.label !== "/");
  const pool = nonRoot.length ? nonRoot : disks;
  return pool.reduce((a, b) => (b.total > a.total ? b : a), pool[0]);
}

// Public hook called from app.js refresh() with the latest stats and
// the same EMA-smoothed values rendered on the default layout.
window.layoutOnTick = function (s, sm) {
  // Each layout renders only while it's on screen; a switch repaints
  // on the next tick (≤ one tick interval).
  if (currentLayout !== "gauges") return;
  const cpuPct  = sm && Number.isFinite(sm.cpuPct)  ? sm.cpuPct  : (s.cpu && s.cpu.avg) || 0;
  const memPct  = sm && Number.isFinite(sm.memPct)  ? sm.memPct  : (s.mem && s.mem.percent) || 0;
  const diskPct = sm && Number.isFinite(sm.diskPct) ? sm.diskPct : (s.disk && s.disk.percent) || 0;

  // ── CPU dial ──
  _gSetText(document.getElementById("g-cpu-pct"), cpuPct.toFixed(0) + "%");
  _gSetArc (document.getElementById("g-cpu-arc"), cpuPct);
  const cpuTemp = s.cpu && s.cpu.temp_c;
  _gSetText(document.getElementById("g-cpu-sub"), window.__kioskFmtTemp(cpuTemp));

  // ── MEM dial ──
  _gSetText(document.getElementById("g-mem-pct"), memPct.toFixed(0) + "%");
  _gSetArc (document.getElementById("g-mem-arc"), memPct);
  if (s.mem) {
    _gSetText(document.getElementById("g-mem-sub"),
      _gFmtBytes(s.mem.used) + " / " + _gFmtBytes(s.mem.total));
  }

  // ── DISK dial — show the primary data mount ──
  const primary = _gPickPrimaryDisk(s.disks) || (s.disk && {
    label: "/", total: s.disk.total, used: s.disk.used, percent: s.disk.percent,
  });
  if (primary) {
    _gSetText(document.getElementById("g-disk-pct"), primary.percent.toFixed(0) + "%");
    _gSetArc (document.getElementById("g-disk-arc"), primary.percent);
    // Always title the dial "DISK" — names like "hdd-vg/hdd-thin"
    // are noisy in the big slot. The mount path lives in the sub
    // line so it's visible without dominating the gauge.
    _gSetText(document.getElementById("g-disk-label"), "DISK");
    _gSetText(document.getElementById("g-disk-sub"),
      _gFmtBytes(primary.used) + " / " + _gFmtBytes(primary.total));
  }

  // ── GPU dial — visible only when the host reports a working iGPU.
  // The .gauges-row also collapses to a 3-track grid in that case so
  // CPU / MEM / DISK fan out to fill the full width instead of leaving
  // a blank slot. ──
  const gpuEl = document.getElementById("g-gpu");
  const gRowEl = document.getElementById("g-row");
  const gpu = s.gpu;
  if (gpu && gpu.available) {
    if (gpuEl.hidden) gpuEl.hidden = false;
    if (gRowEl) gRowEl.classList.remove("no-gpu");
    _gSetText(document.getElementById("g-gpu-pct"), (gpu.busy || 0).toFixed(0) + "%");
    _gSetArc (document.getElementById("g-gpu-arc"), gpu.busy || 0);
    let sub = "—";
    if (gpu.temp_c != null) sub = window.__kioskFmtTemp(gpu.temp_c);
    else if (gpu.power_w != null) sub = gpu.power_w.toFixed(1) + " W";
    _gSetText(document.getElementById("g-gpu-sub"), sub);
  } else {
    if (gpuEl && !gpuEl.hidden) gpuEl.hidden = true;
    if (gRowEl) gRowEl.classList.add("no-gpu");
  }

  // ── CPU sparkline (gauges card) — share the default-layout history ring ──
  // app.js owns the global history; if running standalone the gauges spark
  // simply stays empty rather than failing.
  if (window.__kioskHist && window.__kioskHist.cpu && typeof window.__kioskRenderSpark === "function") {
    window.__kioskRenderSpark(
      document.getElementById("g-cpu-spark"),
      window.__kioskHist.cpu.arr(),
      100,
      window.__kioskFrame,
    );
  }

  // ── Cores grid ──
  if (s.cpu && Array.isArray(s.cpu.per)) {
    _gBuildCores(s.cpu.count);
    _gSetText(document.getElementById("g-cores-meta"), s.cpu.count + " c");
    const per = (sm && sm.cpuPer) ? sm.cpuPer : s.cpu.per;
    for (let i = 0; i < s.cpu.per.length; i++) {
      const v = per[i] || 0;
      const f = document.getElementById(`g-core-fill-${i}`);
      const p = document.getElementById(`g-core-pct-${i}`);
      if (f) f.style.right = (100 - Math.max(0, Math.min(100, v))) + "%";
      if (p) {
        _gSetText(p, v.toFixed(0) + "%");
        if (p._color !== v) {
          p.style.color = _gColorForPct(v);
          p._color = v;
        }
      }
    }
  }

  // ── NET card ──
  const wan = s.net && s.net.wan;
  const wanRow = document.getElementById("g-wan-row");
  if (wan && wan.iface) {
    wanRow.hidden = false;
    _gSetText(document.getElementById("g-wan-rx"), _gFmtRate(wan.rx || 0));
    _gSetText(document.getElementById("g-wan-tx"), _gFmtRate(wan.tx || 0));
  } else if (wanRow) wanRow.hidden = true;

  const lan = s.net && s.net.lan;
  const lanRow = document.getElementById("g-lan-row");
  if (lan && Array.isArray(lan.ifaces) && lan.ifaces.length) {
    lanRow.hidden = false;
    _gSetText(document.getElementById("g-lan-rx"), _gFmtRate(lan.rx || 0));
    _gSetText(document.getElementById("g-lan-tx"), _gFmtRate(lan.tx || 0));
  } else if (lanRow) lanRow.hidden = true;

  const ping = s.net && s.net.ping;
  const renderSpark = window.__kioskRenderSpark;
  if (ping) {
    if (ping.gw) {
      _gSetText(document.getElementById("g-ping-gw-target"), ping.gw.target || "—");
      _gSetText(document.getElementById("g-ping-gw-ms"),
        ping.gw.ms == null ? "↯" : ping.gw.ms.toFixed(1) + " ms");
      if (renderSpark && Array.isArray(ping.gw.hist)) {
        renderSpark(document.getElementById("g-ping-gw-spark"),
                    ping.gw.hist, ping.gw.scale_ms || 100);
      }
    }
    if (ping.ext) {
      _gSetText(document.getElementById("g-ping-ext-target"), ping.ext.target || "—");
      _gSetText(document.getElementById("g-ping-ext-ms"),
        ping.ext.ms == null ? "↯" : ping.ext.ms.toFixed(1) + " ms");
      if (renderSpark && Array.isArray(ping.ext.hist)) {
        renderSpark(document.getElementById("g-ping-ext-spark"),
                    ping.ext.hist, (ping.ext.scale_ms || (ping.gw && ping.gw.scale_ms) || 100));
      }
    }
    if (ping.dns) {
      _gSetText(document.getElementById("g-ping-dns-target"), ping.dns.target || "—");
      _gSetText(document.getElementById("g-ping-dns-ms"),
        ping.dns.ms == null ? "↯" : ping.dns.ms.toFixed(1) + " ms");
      if (renderSpark && Array.isArray(ping.dns.hist)) {
        renderSpark(document.getElementById("g-ping-dns-spark"),
                    ping.dns.hist, (ping.dns.scale_ms || (ping.gw && ping.gw.scale_ms) || 100));
      }
    }
  }

  // Net meta — show "0–N ms" scale for the ping sparks (matches default
  // layout's PING block) when ping data is present, else iface · ip.
  const scale = ping && ping.gw && ping.gw.scale_ms;
  const netMeta = scale
    ? `${(wan && wan.iface) ? wan.iface + " · " : ""}0–${scale} ms`
    : ((wan && wan.iface) ? `${wan.iface}${wan.ip ? " · " + wan.ip : ""}` : "—");
  _gSetText(document.getElementById("g-net-meta"), netMeta);

  // Peak rates — read from app.js's running peak tracker. When the
  // kiosk has only just started these will be the current rates,
  // climbing as bigger transfers come through.
  const peaks = (typeof window.__kioskPeaks === "function") ? window.__kioskPeaks() : { rx: 0, tx: 0 };
  _gSetText(document.getElementById("g-peak-rx"), _gFmtRate(peaks.rx || 0));
  _gSetText(document.getElementById("g-peak-tx"), _gFmtRate(peaks.tx || 0));

  // ── Processes (throttled by the caller) ──
  if (Array.isArray(s.procs_top)) {
    _gSetText(document.getElementById("g-procs-meta"), s.procs + " total");
    // Honour the user's chosen process sort (set via the default
    // layout's column headers) so switching layouts keeps one ordering.
    const procList = (typeof window.__kioskSortProcs === "function")
      ? window.__kioskSortProcs(s.procs_top) : s.procs_top;
    // clientHeight is 0 while gauges layout is display:none. Skip the
    // resize in that case — when the user activates this layout the
    // next tick will measure correctly.
    const fit = _gMaxProcRows();
    const visible = fit > 0 ? Math.min(procList.length, fit) : procList.length;
    _gEnsureProcRows(visible);
    const root = document.getElementById("g-procs-rows");
    for (let i = 0; i < visible; i++) {
      const p = procList[i];
      const row = root.children[i];
      _gSetText(row.children[0], String(p.pid));
      if (row.children[1].textContent !== p.name) {
        row.children[1].textContent = p.name;
        row.children[1].title = p.name;
      }
      _gSetText(row.children[2], p.cpu.toFixed(0));
      row.children[2].style.color = _gColorForPct(Math.min(100, p.cpu));
      _gSetText(row.children[3], p.mem.toFixed(1));
      row.children[3].style.color = _gColorForPct(Math.min(100, p.mem));
    }
  }
};

// ══════════════════════════════════════════════════════════════════
// Heatmap renderer
// ──────────────────────────────────────────────────────────────────
// "The chart IS the interface": a per-core × time grid is the focal
// element. One heatmap cell ≈ 1 second of CPU usage on that core.
// We sample the latest cpuPer (smoothed) at most once a second based
// on wall-clock — independent of TICK_MS, so changing the polling
// rate doesn't stretch or compress the time axis. The grid keeps a
// rolling window of HM_COLS samples per core; the newest cell is on
// the right, the oldest on the left.
// ══════════════════════════════════════════════════════════════════

const HM_COLS = 60;                  // 60 visible cells = ~60 seconds of scope
const HM_COMMIT_MS = 1000;           // wall-clock interval between column shifts
const HM_STEP_PCT = 100 / (HM_COLS + 1);  // strip translateX step (one cell width)
const HM_NET_HIST = 600;             // net spark history depth

// Per-core CPU ring (built lazily once we know the core count).
let _hmCoresBuilt = 0;
let _hmCoreHist = [];                // [coreIdx] -> array of HM_COLS+1 (last is live)
let _hmCoreCellEls = [];             // [coreIdx][col] -> <span>
let _hmCoreStripEls = [];            // [coreIdx] -> <div class="hm-core-strip">
let _hmCorePctEls = [];              // [coreIdx] -> right-side <span>
let _hmLastSampleMs = 0;             // wall-clock of last column commit
let _hmRxHist = new Array(HM_NET_HIST).fill(0);
let _hmTxHist = new Array(HM_NET_HIST).fill(0);

function _hmHeatColor(pct) {
  // Quantise into five buckets so the grid reads as bands rather than
  // a noisy continuous gradient. The CSS variables stay theme-aware.
  if (pct <  2)  return "var(--grid)";
  if (pct < 25)  return "var(--good)";
  if (pct < 50)  return "var(--accent-2)";
  if (pct < 75)  return "var(--warn)";
  return "var(--crit)";
}

function _hmBuildCores(n) {
  if (_hmCoresBuilt === n) return;
  const root = document.getElementById("hm-cores");
  if (!root) return;
  root.innerHTML = "";
  _hmCoreHist = [];
  _hmCoreCellEls = [];
  _hmCoreStripEls = [];
  _hmCorePctEls = [];
  for (let i = 0; i < n; i++) {
    const row = document.createElement("div");
    row.className = "hm-core-row";
    const id = document.createElement("span");
    id.className = "hm-core-id";
    id.textContent = "c" + String(i).padStart(2, "0");
    // strip-wrap clips the strip to the visible HM_COLS cells; the strip
    // itself is one cell wider so a fresh "live" cell sits offscreen-right
    // and slides in over HM_COMMIT_MS, matching the CPU sparkline trick.
    const wrap = document.createElement("div");
    wrap.className = "hm-core-strip-wrap";
    const strip = document.createElement("div");
    strip.className = "hm-core-strip";
    const cells = [];
    for (let c = 0; c <= HM_COLS; c++) {
      const cell = document.createElement("span");
      cell.className = "hm-core-cell";
      strip.appendChild(cell);
      cells.push(cell);
    }
    wrap.appendChild(strip);
    const pct = document.createElement("span");
    pct.className = "hm-core-pct";
    pct.textContent = "0%";
    row.append(id, wrap, pct);
    root.appendChild(row);
    _hmCoreHist.push(new Array(HM_COLS + 1).fill(0));
    _hmCoreCellEls.push(cells);
    _hmCoreStripEls.push(strip);
    _hmCorePctEls.push(pct);
  }
  _hmCoresBuilt = n;
}

function _hmCommitColumn(per) {
  // One commit per HM_COMMIT_MS: shift each core's ring left by one
  // and seed the offscreen-right cell with the current live value.
  for (let i = 0; i < per.length && i < _hmCoreHist.length; i++) {
    const ring = _hmCoreHist[i];
    for (let c = 0; c < HM_COLS; c++) ring[c] = ring[c + 1];
    ring[HM_COLS] = per[i] || 0;
  }
}

function _hmUpdateLiveCell(per) {
  // Between commits, only the offscreen-right cell tracks the current
  // value — its colour glides via CSS transition as the bar slides in.
  for (let i = 0; i < per.length && i < _hmCoreHist.length; i++) {
    _hmCoreHist[i][HM_COLS] = per[i] || 0;
  }
}

function _hmRepaintCells() {
  for (let i = 0; i < _hmCoreHist.length; i++) {
    const ring = _hmCoreHist[i];
    const cells = _hmCoreCellEls[i];
    for (let c = 0; c <= HM_COLS; c++) {
      const colour = _hmHeatColor(ring[c]);
      if (cells[c]._c !== colour) {
        cells[c].style.backgroundColor = colour;
        cells[c]._c = colour;
      }
    }
  }
}

// Same scrolling trick the CPU sparkline uses: snap the strip to
// translateX(0) on each commit, then animate it left by exactly one
// cell width over HM_COMMIT_MS. Because we shifted the colour ring at
// the same instant we snapped, end-of-tick at translateX(-stepPct) is
// pixel-identical to start-of-next-tick at translateX(0) — the snap is
// invisible. Between commits the transform animation keeps gliding
// without restart.
function _hmAdvanceScroll(snap) {
  for (let i = 0; i < _hmCoreStripEls.length; i++) {
    const strip = _hmCoreStripEls[i];
    if (!strip._initialized) {
      strip.style.transition = "none";
      strip.style.transform  = "translateX(0)";
      strip._initialized = true;
      void strip.getBoundingClientRect();
      strip.style.transition = "transform " + HM_COMMIT_MS + "ms linear";
      strip.style.transform  = "translateX(-" + HM_STEP_PCT.toFixed(4) + "%)";
    } else if (snap) {
      strip.style.transition = "none";
      strip.style.transform  = "translateX(0)";
      void strip.getBoundingClientRect();
      strip.style.transition = "transform " + HM_COMMIT_MS + "ms linear";
      strip.style.transform  = "translateX(-" + HM_STEP_PCT.toFixed(4) + "%)";
    }
  }
}

function _hmFmtBytes(n) { return _gFmtBytes(n); }
function _hmFmtRate(n)  { return _gFmtRate(n); }

// Visible-window peak across both rx and tx so the heatmap NET block
// glyphs scale against a shared y-axis. A 1 KB/s floor keeps an idle
// row from amplifying noise into a busy-looking bar.
function _hmNetPeak() {
  let peak = 1024;
  for (let i = 0; i < _hmRxHist.length; i++) if (_hmRxHist[i] > peak) peak = _hmRxHist[i];
  for (let i = 0; i < _hmTxHist.length; i++) if (_hmTxHist[i] > peak) peak = _hmTxHist[i];
  return peak;
}

// ── Unicode block-glyph sparkline ─────────────────────────────────
// Renders the visible window of `data` as a single row of ▁▂▃▄▅▆▇█.
// Used in two places that explicitly want a quantised "bar shape"
// readout instead of a smooth line graph:
//   • heatmap layout's NET DL/UL rows (single-line block strip)
//   • flowstrip layout's bottom-of-column secondary readouts
//
// Design choices that make the bar shape readable:
//  • Auto-scale to the visible window's own peak (not the full ring)
//    so a stale spike from minutes ago doesn't pin every current
//    sample to the floor. Caller can pass a `floor` value as the
//    optional `peakFloor` argument.
//  • Map any non-zero value to at least ▂ — trickle traffic should
//    show as a clearly-visible bar, not the same flat space as 0.
//  • Square-root compression broadens small values without
//    flattening real spikes (logs were too aggressive — a 1 KB/s
//    blip became indistinguishable from a 1 MB/s burst).
const _BLOCK_GLYPHS = [
  " ", "▂", "▃", "▄",
  "▅", "▆", "▇", "█",
];
function _renderBlockSpark(el, data, peakFloor) {
  if (!el || !data || !data.length) return;
  // Tear down any leftover SVG from a previous line-graph render —
  // shouldn't happen for elements that are always block-glyph, but
  // guards against accidental re-targeting.
  if (el._svg && el.firstChild) {
    el.innerHTML = "";
    el._svg = null; el._line = null; el._area = null; el._scroll = null;
    el._w = 0; el._h = 0; el._initialized = false; el._sig = "";
    el._lastUpdate = 0;
  }
  const cs = window.getComputedStyle(el);
  const fs = parseFloat(cs.fontSize) || 14;
  const charW = fs * 0.55;
  const w = el.clientWidth || (el.parentElement && el.parentElement.clientWidth) || 0;
  if (w < 4) return;
  const cols = Math.max(8, Math.floor(w / charW));
  const start = Math.max(0, data.length - cols);

  // Visible-window peak with a sensible floor.
  let peak = peakFloor || 1;
  for (let i = start; i < data.length; i++) {
    if (data[i] > peak) peak = data[i];
  }
  const sqrtPeak = Math.sqrt(peak) || 1;
  const topLvl = _BLOCK_GLYPHS.length - 1;

  let out = "";
  // Pad on the left so a partially-filled history right-aligns to "now".
  const pad = cols - (data.length - start);
  for (let i = 0; i < pad; i++) out += _BLOCK_GLYPHS[0];
  for (let i = start; i < data.length; i++) {
    const v = data[i] || 0;
    if (v <= 0) { out += _BLOCK_GLYPHS[0]; continue; }
    let lvl = Math.round((Math.sqrt(v) / sqrtPeak) * topLvl);
    if (lvl < 1) lvl = 1;
    if (lvl > topLvl) lvl = topLvl;
    out += _BLOCK_GLYPHS[lvl];
  }
  if (el._spark !== out) {
    el.textContent = out;
    el._spark = out;
  }
}

// ── DOM bar sparkline (scrolling) ─────────────────────────────────
// Fills the host element with a row of variable-height bars that
// scroll right-to-left using the same translateX trick as the line
// sparkline. Unlike _renderBlockSpark (which is text glyphs capped
// at the host's font-size), the bars stretch to el.clientHeight, so
// the sparkline reads at any container height.
//
// Continuity at snap-time relies on the same identity the line spark
// uses: bar k (after data push) = bar k+1 (before push). At
// translateX(0) with the new bar list, viewport position k shows the
// same height as before the snap at translateX(-1bar) with the old
// list — so the snap is invisible, and the animation slides the
// newest bar in from offscreen-right.
function _renderBarSpark(el, data, peakFloor, version) {
  if (!el || !data || !data.length) return;

  // Clear any leftover SVG/text from a previous render path.
  if (el._svg) {
    el.innerHTML = "";
    el._svg = null; el._line = null; el._area = null; el._scroll = null;
    el._w = 0; el._h = 0; el._initialized = false; el._sig = "";
    el._lastUpdate = 0;
  }
  if (!el._barRoot && el.firstChild && !el._spark_is_bars) {
    el.textContent = "";
  }
  if (!el._barRoot) {
    const root = document.createElement("div");
    root.className = "bar-spark-wrap";
    el.appendChild(root);
    el._barRoot = root;
    el._bars = [];
    el._barCount = 0;
    el._initialized = false;
    el._lastUpdate = 0;
    el._sig = "";
    el._spark_is_bars = true;
  }

  const w = el.clientWidth || (el.parentElement && el.parentElement.clientWidth) || 0;
  if (w < 4) return;

  // ~3px per bar matches the line spark's sample density; bigger
  // hosts get more bars, smaller hosts get fewer but never below 8.
  const BAR_PX = 3;
  const N = Math.max(8, Math.min(200, Math.floor(w / BAR_PX)));
  const total = N + 1;  // +1 offscreen-right "live" bar for slide-in

  if (el._barCount !== total) {
    el._barRoot.innerHTML = "";
    el._bars = [];
    for (let i = 0; i < total; i++) {
      const b = document.createElement("div");
      b.className = "bar-spark-cell";
      el._barRoot.appendChild(b);
      el._bars.push(b);
    }
    el._barCount = total;
    el._initialized = false;
    // Wrap is one bar wider than the host so the +1 bar lives just
    // past the right edge and slides into view over `interval` ms.
    el._barRoot.style.width = (100 * total / N).toFixed(4) + "%";
  }

  // Visible-window peak with a sensible floor. Same sqrt compression
  // as _renderBlockSpark so small values stay readable next to spikes.
  const start = Math.max(0, data.length - total);
  const have = data.length - start;
  let peak = peakFloor || 1;
  for (let i = start; i < data.length; i++) {
    if (data[i] > peak) peak = data[i];
  }
  const sqrtPeak = Math.sqrt(peak) || 1;

  // Update bar heights. Left-pad with zero-height if the ring is
  // shorter than `total`; non-zero values clamp to a 2% floor so a
  // sub-peak value never disappears into the baseline.
  for (let i = 0; i < total; i++) {
    const k = i - (total - have);
    const v = (k >= 0) ? (data[start + k] || 0) : 0;
    let pct;
    if (v <= 0) pct = 0;
    else pct = Math.max(2, Math.min(100, (Math.sqrt(v) / sqrtPeak) * 100));
    const b = el._bars[i];
    if (b._pct !== pct) {
      b.style.height = pct.toFixed(2) + "%";
      b._pct = pct;
    }
  }

  // Scroll detection. Same sig trick as renderLineSpark — version is
  // the per-tick frame counter for caller-pushed rings so the slide
  // restarts every tick even when the underlying data plateaus.
  // Server-driven rings (ping) leave version undefined so the sig
  // falls back to content change detection and the slide rate
  // matches the actual sample interval.
  const len = data.length;
  const sig = (version != null ? version + "|" : "") +
              len + "|" + (data[len - 1] || 0) + "|" + (data[len - 2] || 0);
  const dataChanged = (el._sig !== sig);
  el._sig = sig;

  const stepPct = 100 / total;
  const tickMs = (typeof TICK_MS === "number" && TICK_MS > 0) ? TICK_MS : 100;
  const root = el._barRoot;

  if (!el._initialized) {
    root.style.transition = "none";
    root.style.transform = "translateX(0)";
    el._initialized = true;
    el._lastUpdate = performance.now();
    void root.getBoundingClientRect();
    root.style.transition = "transform " + tickMs + "ms linear";
    root.style.transform = "translateX(-" + stepPct.toFixed(4) + "%)";
  } else if (dataChanged) {
    const now = performance.now();
    const last = el._lastUpdate || 0;
    const interval = last ? Math.max(50, Math.min(2500, now - last)) : tickMs;
    el._lastUpdate = now;
    root.style.transition = "none";
    root.style.transform = "translateX(0)";
    void root.getBoundingClientRect();
    root.style.transition = "transform " + interval.toFixed(0) + "ms linear";
    root.style.transform = "translateX(-" + stepPct.toFixed(4) + "%)";
  }
}

// Public renderer — called from layoutOnTick when running.
function _renderHeatmap(s, sm) {
  // ── Top row: percentage cells ──
  const cpuPct  = sm && Number.isFinite(sm.cpuPct)  ? sm.cpuPct  : (s.cpu && s.cpu.avg) || 0;
  const memPct  = sm && Number.isFinite(sm.memPct)  ? sm.memPct  : (s.mem && s.mem.percent) || 0;
  const diskPct = sm && Number.isFinite(sm.diskPct) ? sm.diskPct : (s.disk && s.disk.percent) || 0;
  _gSetText(document.getElementById("hm-cpu-pct"),  cpuPct.toFixed(0)  + "%");
  _gSetText(document.getElementById("hm-mem-pct"),  memPct.toFixed(0)  + "%");
  _gSetText(document.getElementById("hm-disk-pct"), diskPct.toFixed(0) + "%");
  const load1 = (s.load && s.load[0]) || 0;
  _gSetText(document.getElementById("hm-load-val"), load1.toFixed(2));

  // GPU cell collapses out when the host has no usable iGPU, mirroring
  // the gauges layout's no-gpu collapse so the strip stays balanced.
  const gpuCell = document.getElementById("hm-gpu-cell");
  const pcts    = document.getElementById("hm-pcts");
  const gpu = s.gpu;
  if (gpu && gpu.available) {
    if (gpuCell.hidden) gpuCell.hidden = false;
    if (pcts) pcts.classList.remove("no-gpu");
    _gSetText(document.getElementById("hm-gpu-pct"), (gpu.busy || 0).toFixed(0) + "%");
  } else {
    if (gpuCell && !gpuCell.hidden) gpuCell.hidden = true;
    if (pcts) pcts.classList.add("no-gpu");
  }

  // ── Middle: cores × time heatmap ──
  if (s.cpu && Array.isArray(s.cpu.per)) {
    _hmBuildCores(s.cpu.count);
    _gSetText(document.getElementById("hm-cores-meta"),
              s.cpu.count + "c · " + HM_COLS + "s");
    // Use raw per-core values (not the EMA-smoothed sm.cpuPer) so each
    // heatmap cell updates in lockstep with the CPU sparkline. The EMA
    // (α=0.10) makes sense for the big numeric % displays where it
    // damps flicker, but applied to a 5-bucket quantised cell it just
    // delays colour transitions without smoothing anything visually —
    // and that delay reads as the heatmap "lagging" the sparkline.
    const per = s.cpu.per;

    // Wall-clock-paced commits (one column per HM_COMMIT_MS); between
    // commits we update only the offscreen-right "live" cell so it
    // glides into view colour-tinted by the current load.
    const now = (typeof s.ts === "number") ? s.ts * 1000 : Date.now();
    const isCommit = !_hmLastSampleMs || now - _hmLastSampleMs >= HM_COMMIT_MS;
    if (isCommit) {
      _hmCommitColumn(per);
      _hmLastSampleMs = now;
    } else {
      _hmUpdateLiveCell(per);
    }
    _hmRepaintCells();
    _hmAdvanceScroll(isCommit);

    for (let i = 0; i < per.length; i++) {
      const v = per[i] || 0;
      const el = _hmCorePctEls[i];
      if (el) {
        _gSetText(el, v.toFixed(0) + "%");
        const col = _gColorForPct(v);
        if (el._color !== col) { el.style.color = col; el._color = col; }
      }
    }
  }

  // ── Bottom: NET sparklines (DOWNLOAD and UPLOAD on stacked rows) ──
  // Each row auto-scales itself against its own visible window so the
  // bar shape is readable regardless of whether one direction is two
  // orders of magnitude busier than the other.
  const rx = (s.net && s.net.rx) || 0;
  const tx = (s.net && s.net.tx) || 0;
  _hmRxHist.push(rx); if (_hmRxHist.length > HM_NET_HIST) _hmRxHist.shift();
  _hmTxHist.push(tx); if (_hmTxHist.length > HM_NET_HIST) _hmTxHist.shift();

  // DOM-bar sparkline keeps the NET overlay reading as discrete
  // bars rather than a smooth line — the user wants the bar shape
  // here so a single glance separates "flatline" from "active".
  // Both rows share a peak so their heights stay comparable at a
  // glance, and the bars slide right-to-left in lockstep with the
  // cores heatmap above using the same translateX trick.
  const peak = _hmNetPeak();
  const hmVer = window.__kioskFrame;
  _renderBarSpark(document.getElementById("hm-rx-spark"), _hmRxHist, peak, hmVer);
  _renderBarSpark(document.getElementById("hm-tx-spark"), _hmTxHist, peak, hmVer);

  // Per-row instantaneous rates sit next to each label so the spark
  // glyphs are flanked by absolute numbers, not just relative shape.
  _gSetText(document.getElementById("hm-rx-rate"), _hmFmtRate(rx));
  _gSetText(document.getElementById("hm-tx-rate"), _hmFmtRate(tx));

  // Card-head meta keeps just the ping reading — the up/down rates now
  // live on their own rows so duplicating them here would be noise.
  const ping = s.net && s.net.ping;
  let pingFrag = "—";
  if (ping && ping.gw && ping.gw.ms != null) {
    pingFrag = "ping " + ping.gw.ms.toFixed(1) + " ms";
  } else if (ping && ping.ext && ping.ext.ms != null) {
    pingFrag = "ping " + ping.ext.ms.toFixed(1) + " ms";
  }
  _gSetText(document.getElementById("hm-net-meta"), pingFrag);
}

// Hook the heatmap renderer into the existing layoutOnTick — the
// gauges renderer already runs on every tick; we wrap it so both
// alternate layouts stay live regardless of which one is visible.
const _layoutOnTick_gauges = window.layoutOnTick;
window.layoutOnTick = function (s, sm) {
  if (typeof _layoutOnTick_gauges === "function") _layoutOnTick_gauges(s, sm);
  if (currentLayout === "heatmap") try { _renderHeatmap(s, sm); }
  catch (e) { /* keep ticks resilient if heatmap DOM not ready */ }
};

// ══════════════════════════════════════════════════════════════════
// Flowstrip renderer
// ──────────────────────────────────────────────────────────────────
// Six columns (CPU · GPU · MEM · DISK · WAN/LAN · PING), each a
// vertical stack of [primary graph · big number · details ·
// secondary sparkline]. A single full-width process table spans
// the bottom of the layout.
//
// All graphs and sparks go through window.__kioskRenderSpark so they
// inherit the active graph style (braille / line) and scroll
// smoothly via the same CPU-graph trick. Per-metric history rings
// live in this module — we don't reuse the heatmap rings because
// the two renderers can disagree on push cadence and we want each
// layout's data path to stand on its own.
// ══════════════════════════════════════════════════════════════════

const FS_HIST = 600;
let _fsTempHist     = new Array(FS_HIST).fill(0);
let _fsGpuPowerHist = new Array(FS_HIST).fill(0);
let _fsSwapHist     = new Array(FS_HIST).fill(0);
let _fsDiskPctHist  = new Array(FS_HIST).fill(0);
let _fsDiskIoHist   = new Array(FS_HIST).fill(0);
let _fsRxHist       = new Array(FS_HIST).fill(0);
let _fsTxHist       = new Array(FS_HIST).fill(0);

function _fsRingPush(ring, v) {
  ring.push(v);
  if (ring.length > FS_HIST) ring.shift();
}

function _fsPushHistory(s) {
  _fsRingPush(_fsTempHist,     (s.cpu && s.cpu.temp_c) || 0);
  _fsRingPush(_fsGpuPowerHist, (s.gpu && s.gpu.power_w) || 0);
  _fsRingPush(_fsSwapHist,     (s.swap && s.swap.percent) || 0);
  _fsRingPush(_fsDiskPctHist,  (s.disk && s.disk.percent) || 0);
  _fsRingPush(_fsDiskIoHist,
    ((s.disk && s.disk.read_rate) || 0) + ((s.disk && s.disk.write_rate) || 0));
  _fsRingPush(_fsRxHist, (s.net && s.net.rx) || 0);
  _fsRingPush(_fsTxHist, (s.net && s.net.tx) || 0);
}

function _fsPeak(ring, floor) {
  let peak = floor || 1;
  for (let i = 0; i < ring.length; i++) if (ring[i] > peak) peak = ring[i];
  return peak;
}

// Inline "name pct%" pair for the bottom proc banner. Lazily
// re-uses existing children by index so the banner doesn't reflow
// on every tick — only the values change.
const FS_BANNER_LIMIT = 8;
function _fsEnsureBannerItems(n) {
  const root = document.getElementById("fs-procs-banner");
  if (!root) return;
  while (root.children.length < n) {
    const item = document.createElement("span");
    item.className = "fs-banner-item";
    const nm = document.createElement("span"); nm.className = "name";
    const pc = document.createElement("span"); pc.className = "pct";
    item.append(nm, pc);
    root.appendChild(item);
  }
  while (root.children.length > n) root.removeChild(root.lastChild);
}
function _fsCompactRate(n) {
  // Reference template uses "116K" rather than "116.0 K/s" because
  // the big-number slot has limited horizontal room. Drop the "/s"
  // and shorten the unit; precision drops as the magnitude grows.
  if (n < 1024)        return Math.round(n) + "";
  if (n < 1024**2)     return (n / 1024).toFixed(n / 1024 < 10 ? 1 : 0) + "K";
  if (n < 1024**3)     return (n / 1024**2).toFixed(n / 1024**2 < 10 ? 1 : 0) + "M";
  return (n / 1024**3).toFixed(2) + "G";
}

function _renderFlowstrip(s, sm) {
  _fsPushHistory(s);

  const renderSpark = window.__kioskRenderSpark;
  const hist = window.__kioskHist;
  // Per-tick version stamp for line-graph stutter prevention. Local
  // history rings pass this through so the SVG keeps animating even
  // when the underlying value plateaus (idle GPU, idle disk i/o).
  // Block-glyph sparks at the bottom of each column don't need a
  // version — they re-render text on every call anyway.
  const ver = window.__kioskFrame;

  // ── CPU column ──
  const cpuPct = sm && Number.isFinite(sm.cpuPct) ? sm.cpuPct : (s.cpu && s.cpu.avg) || 0;
  _gSetText(document.getElementById("fs-cpu-pct"), cpuPct.toFixed(0) + "%");
  if (s.cpu) {
    // Sub-line mirrors the reference: "59°C · I7-6700"
    const tempStr = window.__kioskFmtTemp(s.cpu.temp_c, { compact: true, dash: "—" });
    const modelStr = (s.cpu.model || "").replace(/Intel\s+Core\s+/i, "").trim() || "—";
    _gSetText(document.getElementById("fs-cpu-sub"), tempStr + " · " + modelStr);
  }
  if (renderSpark && hist && hist.cpu) {
    renderSpark(document.getElementById("fs-cpu-graph"), hist.cpu.arr(), 100, ver);
  }
  _renderBarSpark(document.getElementById("fs-cpu-spark"), _fsTempHist, 1, ver);

  // ── MEM column ──
  const memPct = sm && Number.isFinite(sm.memPct) ? sm.memPct : (s.mem && s.mem.percent) || 0;
  _gSetText(document.getElementById("fs-mem-pct"), memPct.toFixed(0) + "%");
  if (s.mem) {
    _gSetText(document.getElementById("fs-mem-sub"),
      _gFmtBytes(s.mem.used) + " / " + _gFmtBytes(s.mem.total));
  }
  if (renderSpark && hist && hist.mem) {
    renderSpark(document.getElementById("fs-mem-graph"), hist.mem.arr(), 100, ver);
  }
  _renderBarSpark(document.getElementById("fs-mem-spark"), _fsSwapHist, 1, ver);

  // ── GPU column (auto-collapses on hosts with no usable iGPU) ──
  const gpuCol  = document.getElementById("fs-gpu-col");
  const cols    = document.getElementById("fs-cols");
  const gpu = s.gpu;
  if (gpu && gpu.available) {
    if (gpuCol && gpuCol.hidden) gpuCol.hidden = false;
    if (cols) cols.classList.remove("no-gpu");
    _gSetText(document.getElementById("fs-gpu-pct"), (gpu.busy || 0).toFixed(0) + "%");
    // "8.7 W · HD 530" style sub-line — power on the left, short
    // model name on the right. Falls back to temp if no power sensor.
    const powerStr = gpu.power_w != null ? gpu.power_w.toFixed(1) + " W"
      : window.__kioskFmtTemp(gpu.temp_c, { compact: true, dash: "—" });
    const gpuModel = (gpu.model || "").replace(/^Intel\s+/i, "").replace(/Graphics/i, "").trim() || "GPU";
    _gSetText(document.getElementById("fs-gpu-sub"), powerStr + " · " + gpuModel);
    if (renderSpark && hist && hist.gpu) {
      renderSpark(document.getElementById("fs-gpu-graph"), hist.gpu.arr(), 100, ver);
    }
    _renderBarSpark(document.getElementById("fs-gpu-spark"), _fsGpuPowerHist, 1, ver);
  } else {
    if (gpuCol && !gpuCol.hidden) gpuCol.hidden = true;
    if (cols) cols.classList.add("no-gpu");
  }

  // ── DISK column — primary fill % drives the big number; the
  // bottom block-glyph spark is read+write rate (more dynamic). ──
  const primary = _gPickPrimaryDisk(s.disks) || (s.disk && {
    label: "/", total: s.disk.total, used: s.disk.used, percent: s.disk.percent,
  });
  if (primary) {
    _gSetText(document.getElementById("fs-disk-pct"),  primary.percent.toFixed(0) + "%");
    _gSetText(document.getElementById("fs-disk-sub"),
      (primary.label || "/") + " · " + _gFmtBytes(primary.used));
  }
  if (renderSpark) {
    renderSpark(document.getElementById("fs-disk-graph"), _fsDiskPctHist, 100, ver);
  }
  _renderBarSpark(document.getElementById("fs-disk-spark"), _fsDiskIoHist, 1024, ver);

  // ── WAN column — big number is the current download rate (compact),
  // sub-line carries upload + interface name. ──
  const wan = s.net && s.net.wan;
  const rx = (s.net && s.net.rx) || 0;
  const tx = (s.net && s.net.tx) || 0;
  _gSetText(document.getElementById("fs-net-rx"), _fsCompactRate(rx));
  _gSetText(document.getElementById("fs-net-sub"),
    "↑ " + _fsCompactRate(tx) + " · " + ((wan && wan.iface) || "net"));
  if (renderSpark) {
    const netPeak = Math.max(_fsPeak(_fsRxHist, 1024), _fsPeak(_fsTxHist, 1024));
    renderSpark(document.getElementById("fs-net-graph"), _fsRxHist, netPeak, ver);
  }
  _renderBarSpark(document.getElementById("fs-net-spark"), _fsTxHist, 1024, ver);

  // ── PING column — server-provided history rings drive the top
  // graph; the animation pacer in renderLineSpark uses the actual
  // inter-sample interval (~1 Hz) so the graph slides continuously
  // between pings. The bottom block-glyph spark shows external
  // ping with a 5-bucket bar shape, complementing the smooth line. ──
  const ping = s.net && s.net.ping;
  if (ping) {
    if (ping.gw) {
      _gSetText(document.getElementById("fs-ping-gw"),
        ping.gw.ms == null ? "↯" : ping.gw.ms.toFixed(1));
      _gSetText(document.getElementById("fs-ping-sub"),
        "gw · " + (ping.gw.target || "—"));
      if (renderSpark && Array.isArray(ping.gw.hist)) {
        // No version: ping data is server-driven and only changes
        // when a fresh ping result arrives, not every client tick.
        renderSpark(document.getElementById("fs-ping-graph"),
          ping.gw.hist, ping.gw.scale_ms || 100);
      }
    }
    if (ping.ext && Array.isArray(ping.ext.hist)) {
      // No version: ping is server-driven at ~1 Hz, so the slide
      // paces itself off real sample arrivals, not the client tick.
      _renderBarSpark(document.getElementById("fs-ping-spark"),
        ping.ext.hist, 1);
    }
  }

  // ── Bottom proc banner: "TOP name pct% name pct% … +N more" ──
  if (Array.isArray(s.procs_top)) {
    const visible = Math.min(s.procs_top.length, FS_BANNER_LIMIT);
    _fsEnsureBannerItems(visible);
    const root = document.getElementById("fs-procs-banner");
    for (let i = 0; i < visible; i++) {
      const p = s.procs_top[i];
      const item = root.children[i];
      if (item.children[0].textContent !== p.name) {
        item.children[0].textContent = p.name;
      }
      _gSetText(item.children[1], p.cpu.toFixed(0) + "%");
    }
    const remaining = Math.max(0, (s.procs || 0) - visible);
    _gSetText(document.getElementById("fs-procs-more"),
      remaining > 0 ? "+" + remaining + " more" : "—");
  }
}

// Hook the flowstrip renderer in alongside heatmap/gauges so all
// alternate layouts stay live regardless of which one is visible.
const _layoutOnTick_heatmap = window.layoutOnTick;
window.layoutOnTick = function (s, sm) {
  if (typeof _layoutOnTick_heatmap === "function") _layoutOnTick_heatmap(s, sm);
  // History rings are cheap; keep them rolling so the sparklines are
  // full when you switch here, but only touch the DOM when visible.
  if (currentLayout === "flowstrip") try { _renderFlowstrip(s, sm); }
  catch (e) { /* keep ticks resilient if flowstrip DOM not ready */ }
  else try { _fsPushHistory(s); } catch (e) {}
};

// ══════════════════════════════════════════════════════════════════
// Minimal renderer
// ──────────────────────────────────────────────────────────────────
// Data-first: oversized vital percentages up top, a ledger of aligned
// tables below. No graphs — just numbers. Pulls from the same `s`/`sm`
// the other renderers use, and tints the headline numbers through
// _gColorForPct so a value only takes on colour when it crosses a
// threshold (the same alert semantics the rest of the kiosk uses).
// ──────────────────────────────────────────────────────────────────
function _mnSetColor(el, col) {
  if (el && el._c !== col) { el.style.color = col; el._c = col; }
}
function _mnSetPct(id, pct) {
  const el = document.getElementById(id);
  if (!el) return;
  _gSetText(el, pct.toFixed(0) + "%");
  _mnSetColor(el, _gColorForPct(Math.min(100, pct)));
}

const MN_PROC_ROW_PX = 15;
const MN_PROC_ROW_MIN = 13;
function _mnFitRows(root, px, minpx) {
  if (!root) return 0;
  const h = root.clientHeight;
  if (h < minpx) return 0;
  const ideal = Math.round(h / px);
  const floor = Math.floor(h / minpx);
  return Math.max(1, Math.min(ideal, floor));
}
function _mnEnsureProcRows(n) {
  const root = document.getElementById("mn-proc-rows");
  if (!root) return null;
  while (root.children.length < n) {
    const row = document.createElement("div");
    row.className = "mn-proc-row";
    const pid = document.createElement("span"); pid.className = "pid";
    const nm  = document.createElement("span"); nm.className  = "name";
    const cpu = document.createElement("span"); cpu.className = "cpu";
    const mem = document.createElement("span"); mem.className = "mem";
    row.append(pid, nm, cpu, mem);
    root.appendChild(row);
  }
  while (root.children.length > n) root.removeChild(root.lastChild);
  return root;
}
function _mnEnsureCtrRows(n) {
  const root = document.getElementById("mn-ctr-rows");
  if (!root) return null;
  while (root.children.length < n) {
    const row = document.createElement("div");
    row.className = "mn-ctr-row";
    const dot  = document.createElement("span"); dot.className  = "dot";
    const nm   = document.createElement("span"); nm.className   = "name";
    const host = document.createElement("span"); host.className = "host";
    const ms   = document.createElement("span"); ms.className   = "ms";
    row.append(dot, nm, host, ms);
    root.appendChild(row);
  }
  while (root.children.length > n) root.removeChild(root.lastChild);
  return root;
}
function _mnEnsureDiskRows(n) {
  const root = document.getElementById("mn-disk-rows");
  if (!root) return null;
  while (root.children.length < n) {
    const row = document.createElement("div");
    row.className = "mn-disk-row";
    const label = document.createElement("span"); label.className = "label";
    const cap   = document.createElement("span"); cap.className   = "cap";
    const pct   = document.createElement("span"); pct.className   = "pct";
    row.append(label, cap, pct);
    root.appendChild(row);
  }
  while (root.children.length > n) root.removeChild(root.lastChild);
  return root;
}

function _renderMinimal(s, sm) {
  // ── Vitals ──
  const cpuPct  = sm && Number.isFinite(sm.cpuPct)  ? sm.cpuPct  : (s.cpu && s.cpu.avg) || 0;
  const memPct  = sm && Number.isFinite(sm.memPct)  ? sm.memPct  : (s.mem && s.mem.percent) || 0;
  const diskPct = sm && Number.isFinite(sm.diskPct) ? sm.diskPct : (s.disk && s.disk.percent) || 0;

  _mnSetPct("mn-cpu-pct", cpuPct);
  _gSetText(document.getElementById("mn-cpu-sub"), window.__kioskFmtTemp(s.cpu && s.cpu.temp_c));

  _mnSetPct("mn-mem-pct", memPct);
  if (s.mem) {
    _gSetText(document.getElementById("mn-mem-sub"),
      _gFmtBytes(s.mem.used) + " / " + _gFmtBytes(s.mem.total));
  }

  const primary = _gPickPrimaryDisk(s.disks) || (s.disk && {
    label: "/", total: s.disk.total, used: s.disk.used, percent: s.disk.percent,
  });
  if (primary) {
    _mnSetPct("mn-disk-pct", primary.percent);
    _gSetText(document.getElementById("mn-disk-sub"),
      _gFmtBytes(primary.used) + " / " + _gFmtBytes(primary.total));
  }

  // GPU autohides; the vitals grid drops to 3 columns when absent.
  const gpuStat = document.getElementById("mn-stat-gpu");
  const vitals = document.getElementById("mn-vitals");
  const gpu = s.gpu;
  if (gpu && gpu.available) {
    if (gpuStat && gpuStat.hidden) gpuStat.hidden = false;
    if (vitals) vitals.classList.remove("no-gpu");
    _mnSetPct("mn-gpu-pct", gpu.busy || 0);
    let sub = "—";
    if (gpu.temp_c != null) sub = window.__kioskFmtTemp(gpu.temp_c);
    else if (gpu.power_w != null) sub = gpu.power_w.toFixed(1) + " W";
    _gSetText(document.getElementById("mn-gpu-sub"), sub);
  } else {
    if (gpuStat && !gpuStat.hidden) gpuStat.hidden = true;
    if (vitals) vitals.classList.add("no-gpu");
  }

  // ── Network ledger ──
  const wan = s.net && s.net.wan;
  const wanRow = document.getElementById("mn-wan-row");
  if (wan && wan.iface) {
    if (wanRow) wanRow.hidden = false;
    _gSetText(document.getElementById("mn-wan-rx"), _gFmtRate(wan.rx || 0));
    _gSetText(document.getElementById("mn-wan-tx"), _gFmtRate(wan.tx || 0));
  } else if (wanRow) wanRow.hidden = true;

  const lan = s.net && s.net.lan;
  const lanRow = document.getElementById("mn-lan-row");
  if (lan && Array.isArray(lan.ifaces) && lan.ifaces.length) {
    if (lanRow) lanRow.hidden = false;
    _gSetText(document.getElementById("mn-lan-rx"), _gFmtRate(lan.rx || 0));
    _gSetText(document.getElementById("mn-lan-tx"), _gFmtRate(lan.tx || 0));
  } else if (lanRow) lanRow.hidden = true;

  const peaks = (typeof window.__kioskPeaks === "function") ? window.__kioskPeaks() : { rx: 0, tx: 0 };
  _gSetText(document.getElementById("mn-peak-rx"), _gFmtRate(peaks.rx || 0));
  _gSetText(document.getElementById("mn-peak-tx"), _gFmtRate(peaks.tx || 0));

  const ping = s.net && s.net.ping;
  if (ping) {
    if (ping.gw) {
      _gSetText(document.getElementById("mn-gw-target"), ping.gw.target || "—");
      const gwEl = document.getElementById("mn-gw-ms");
      _gSetText(gwEl, ping.gw.ms == null ? "↯" : ping.gw.ms.toFixed(1) + " ms");
      _mnSetColor(gwEl, ping.gw.ms == null ? "var(--crit)"
        : (ping.gw.ms > 60 ? "var(--warn)" : "var(--fg-bright)"));
    }
    if (ping.ext) {
      _gSetText(document.getElementById("mn-ext-target"), ping.ext.target || "—");
      const exEl = document.getElementById("mn-ext-ms");
      _gSetText(exEl, ping.ext.ms == null ? "↯" : ping.ext.ms.toFixed(1) + " ms");
      _mnSetColor(exEl, ping.ext.ms == null ? "var(--crit)"
        : (ping.ext.ms > 60 ? "var(--warn)" : "var(--fg-bright)"));
    }
    if (ping.dns) {
      _gSetText(document.getElementById("mn-dns-target"), ping.dns.target || "—");
      const dnEl = document.getElementById("mn-dns-ms");
      _gSetText(dnEl, ping.dns.ms == null ? "↯" : ping.dns.ms.toFixed(1) + " ms");
      _mnSetColor(dnEl, ping.dns.ms == null ? "var(--crit)"
        : (ping.dns.ms > 60 ? "var(--warn)" : "var(--fg-bright)"));
    }
  }
  const scale = ping && ping.gw && ping.gw.scale_ms;
  _gSetText(document.getElementById("mn-net-meta"),
    scale ? `0–${scale} ms` : ((wan && wan.iface) ? wan.iface : "—"));

  // ── Storage ledger (fills out the network column) ──
  // Every mounted filesystem, highest usage first, on the same tabular
  // grid as the ping rows: label · used/total · percent (coloured).
  const disks = (Array.isArray(s.disks) && s.disks.length)
    ? s.disks
    : (s.disk ? [{ label: "/", total: s.disk.total, used: s.disk.used, percent: s.disk.percent }] : []);
  const diskRoot = document.getElementById("mn-disk-rows");
  if (diskRoot) {
    const sorted = disks.slice().sort((a, b) => (b.percent || 0) - (a.percent || 0));
    const fit = _mnFitRows(diskRoot, MN_PROC_ROW_PX, MN_PROC_ROW_MIN);
    const visible = fit > 0 ? Math.min(sorted.length, fit) : sorted.length;
    _mnEnsureDiskRows(visible);
    for (let i = 0; i < visible; i++) {
      const d = sorted[i];
      const row = diskRoot.children[i];
      if (row.children[0].textContent !== d.label) {
        row.children[0].textContent = d.label;
        row.children[0].title = d.label;
      }
      _gSetText(row.children[1], _gFmtBytes(d.used) + " / " + _gFmtBytes(d.total));
      _gSetText(row.children[2], (d.percent || 0).toFixed(0) + "%");
      _mnSetColor(row.children[2], _gColorForPct(Math.min(100, d.percent || 0)));
    }
  }

  // ── Processes ledger ──
  if (Array.isArray(s.procs_top)) {
    _gSetText(document.getElementById("mn-procs-meta"), (s.procs || s.procs_top.length) + " total");
    const procList = (typeof window.__kioskSortProcs === "function")
      ? window.__kioskSortProcs(s.procs_top) : s.procs_top;
    const root = document.getElementById("mn-proc-rows");
    const fit = _mnFitRows(root, MN_PROC_ROW_PX, MN_PROC_ROW_MIN);
    const visible = fit > 0 ? Math.min(procList.length, fit) : procList.length;
    _mnEnsureProcRows(visible);
    if (root) {
      for (let i = 0; i < visible; i++) {
        const p = procList[i];
        const row = root.children[i];
        _gSetText(row.children[0], String(p.pid));
        if (row.children[1].textContent !== p.name) {
          row.children[1].textContent = p.name;
          row.children[1].title = p.name;
        }
        _gSetText(row.children[2], p.cpu.toFixed(0));
        _mnSetColor(row.children[2], _gColorForPct(Math.min(100, p.cpu)));
        _gSetText(row.children[3], p.mem.toFixed(1));
        _mnSetColor(row.children[3], _gColorForPct(Math.min(100, p.mem)));
      }
    }
  }

  // ── Containers ledger ──
  // Stats ship containers as { interval_s, max_per_cycle, list:[…] };
  // the watch list lives under .list (same unwrap renderContainers uses).
  const list = (s.containers && Array.isArray(s.containers.list)) ? s.containers.list : [];
  const emptyEl = document.getElementById("mn-ctr-empty");
  const ctrRoot = document.getElementById("mn-ctr-rows");
  let up = 0, down = 0;
  for (const it of list) { if (it.up === true) up++; else if (it.up === false) down++; }
  const metaEl = document.getElementById("mn-ctr-meta");
  if (list.length) {
    _gSetText(metaEl, down > 0 ? `${up} up · ${down} down` : `${up} up`);
    _mnSetColor(metaEl, down > 0 ? "var(--crit)" : "var(--good)");
    if (emptyEl) emptyEl.hidden = true;
    if (ctrRoot) ctrRoot.hidden = false;
    const fit = _mnFitRows(ctrRoot, MN_PROC_ROW_PX, MN_PROC_ROW_MIN);
    const visible = fit > 0 ? Math.min(list.length, fit) : list.length;
    _mnEnsureCtrRows(visible);
    if (ctrRoot) {
      for (let i = 0; i < visible; i++) {
        const it = list[i];
        const row = ctrRoot.children[i];
        const state = it.up === true ? "up" : (it.up === false ? "down" : "pending");
        if (row.dataset.state !== state) {
          row.dataset.state = state;
          row.className = "mn-ctr-row ctr-" + state;
        }
        if (row.children[1].textContent !== it.name) {
          row.children[1].textContent = it.name;
          row.children[1].title = it.name;
        }
        _gSetText(row.children[2], it.host || "");
        let ms;
        if (it.up === true) ms = (it.ms != null ? it.ms.toFixed(1) + " ms" : "UP");
        else if (it.up === false) ms = "DOWN";
        else ms = "CNR";
        _gSetText(row.children[3], ms);
      }
    }
  } else {
    _gSetText(metaEl, "—");
    if (ctrRoot) { _mnEnsureCtrRows(0); ctrRoot.hidden = true; }
    if (emptyEl) emptyEl.hidden = false;
  }
}

const _layoutOnTick_flowstrip = window.layoutOnTick;
window.layoutOnTick = function (s, sm) {
  if (typeof _layoutOnTick_flowstrip === "function") _layoutOnTick_flowstrip(s, sm);
  if (currentLayout === "minimal") try { _renderMinimal(s, sm); }
  catch (e) { /* keep ticks resilient if minimal DOM not ready */ }
};

// ══════════════════════════════════════════════════════════════════
// Hub layout — casual smart-home screen
// ──────────────────────────────────────────────────────────────────
// An oversized clock + greeting + date are the hero; a weather card
// (opt-in, server-fetched via metrics.py) and a daily quote sit below,
// and a single slim strip of system vitals is kept deliberately small.
// The clock runs on its own 1 Hz timer so it stays smooth regardless of
// the /api/stats poll cadence; the data-bound parts (weather, vitals)
// update from the normal layoutOnTick stream.
// ══════════════════════════════════════════════════════════════════

// Bundled and fully offline — no external quote API, nothing tracked.
// Rotated deterministically by calendar day so the same line shows all
// day and changes at local midnight.
const HUB_QUOTES = [
  ["Simplicity is the ultimate sophistication.", "Leonardo da Vinci"],
  ["The best way to predict the future is to invent it.", "Alan Kay"],
  ["Make it work, make it right, make it fast.", "Kent Beck"],
  ["Programs must be written for people to read.", "Harold Abelson"],
  ["Any sufficiently advanced technology is indistinguishable from magic.", "Arthur C. Clarke"],
  ["Perfection is achieved when there is nothing left to take away.", "Antoine de Saint-Exupéry"],
  ["Talk is cheap. Show me the code.", "Linus Torvalds"],
  ["First, solve the problem. Then, write the code.", "John Johnson"],
  ["The only way to do great work is to love what you do.", "Steve Jobs"],
  ["Premature optimization is the root of all evil.", "Donald Knuth"],
  ["Stay hungry, stay foolish.", "Whole Earth Catalog"],
  ["It always seems impossible until it's done.", "Nelson Mandela"],
  ["The details are not the details. They make the design.", "Charles Eames"],
  ["What we know is a drop, what we don't know is an ocean.", "Isaac Newton"],
  ["Well begun is half done.", "Aristotle"],
  ["The journey of a thousand miles begins with a single step.", "Lao Tzu"],
  ["Quality is not an act, it is a habit.", "Aristotle"],
  ["Everything should be made as simple as possible, but not simpler.", "Albert Einstein"],
  ["The function of good software is to make the complex appear simple.", "Grady Booch"],
  ["Code is like humor. When you have to explain it, it's bad.", "Cory House"],
  ["A person who never made a mistake never tried anything new.", "Albert Einstein"],
  ["Knowledge is of no value unless you put it into practice.", "Anton Chekhov"],
  ["The best time to plant a tree was 20 years ago. The second best is now.", "Chinese Proverb"],
  ["Do not go where the path may lead, go instead where there is no path.", "Ralph Waldo Emerson"],
  ["Discipline equals freedom.", "Jocko Willink"],
  ["The obstacle is the way.", "Marcus Aurelius"],
  ["We suffer more in imagination than in reality.", "Seneca"],
  ["Small deeds done are better than great deeds planned.", "Peter Marshall"],
  ["Given enough eyeballs, all bugs are shallow.", "Linus's Law"],
  ["Measure twice, cut once.", "Carpenter's Proverb"],
];

function _hubQuoteOfDay(ms) {
  const day = Math.floor((ms || Date.now()) / 86400000);
  const i = ((day % HUB_QUOTES.length) + HUB_QUOTES.length) % HUB_QUOTES.length;
  return HUB_QUOTES[i];
}

function _hubGreeting(h) {
  if (h < 5)  return "Good night";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

let _hubClockTimer = null;
let _hubLastQuoteDay = -1;

// Set the same text on several elements by id (missing ones skipped) —
// lets the clock/quote drive both the inline `hub` layout and the
// card-based `hubcards` layout from one tick.
function _setAll(ids, text) {
  for (const id of ids) { const el = document.getElementById(id); if (el) _gSetText(el, text); }
}

function _hubTickClock() {
  if (!_HUB_LAYOUTS.includes(currentLayout)) return;
  const now = new Date();
  const h = now.getHours(), m = now.getMinutes(), s = now.getSeconds();
  let h12 = h % 12; if (h12 === 0) h12 = 12;
  _setAll(["hub-time", "hc-time", "hf-time"], h12 + ":" + String(m).padStart(2, "0"));
  _setAll(["hub-secs", "hc-secs", "hf-secs"], String(s).padStart(2, "0"));
  _setAll(["hub-ampm", "hc-ampm", "hf-ampm"], h >= 12 ? "PM" : "AM");
  _setAll(["hub-greeting", "hc-greeting", "hf-greeting"], _hubGreeting(h));
  let dateStr = null;
  try {
    dateStr = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  } catch (e) { /* locale API missing — leave prior text */ }
  if (dateStr) _setAll(["hub-date", "hc-date", "hf-date"], dateStr);
  // Roll the quote at local midnight.
  const day = Math.floor(now.getTime() / 86400000);
  if (day !== _hubLastQuoteDay) {
    _hubLastQuoteDay = day;
    const q = _hubQuoteOfDay(now.getTime());
    _setAll(["hub-quote-text", "hc-quote-text", "hf-quote-text"], "“" + q[0] + "”");
    _setAll(["hub-quote-author", "hc-quote-author", "hf-quote-author"], "— " + q[1]);
  }
}

function _hubEnsureClock() {
  if (!_HUB_LAYOUTS.includes(currentLayout)) { clearInterval(_hubClockTimer); _hubClockTimer = null; return; }
  if (_hubClockTimer) { _hubTickClock(); return; }
  _hubTickClock();
  _hubClockTimer = setInterval(_hubTickClock, 1000);
}

function _hubFmtUptime(sec) {
  sec = Number(sec) || 0;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return d + "d " + h + "h";
  if (h > 0) return h + "h " + m + "m";
  return m + "m";
}

// Build the "feels … · H…° L…° · N% hum" detail string shared by both
// weather presentations.
function _hubWxMeta(wx) {
  const parts = [];
  if (wx.feels != null) parts.push("feels " + Math.round(wx.feels) + "°");
  if (wx.hi != null && wx.lo != null) parts.push("H " + Math.round(wx.hi) + "° L " + Math.round(wx.lo) + "°");
  if (wx.humidity != null) parts.push(Math.round(wx.humidity) + "% hum");
  return parts;
}
function _hubWxReady(wx) { return !!(wx && wx.enabled && wx.ok && wx.temp != null); }

// `hub` layout — weather as one inline line under the date.
function _renderWeatherInline(s) {
  const wx = s.weather;
  const line = document.getElementById("hub-wx-line");
  if (_hubWxReady(wx)) {
    if (line) line.hidden = false;
    _gSetText(document.getElementById("hub-wx-icon"), wx.icon || "🌡️");
    _gSetText(document.getElementById("hub-wx-temp"), Math.round(wx.temp) + "°");
    const cond = wx.text && wx.text !== "—" ? wx.text : "";
    _gSetText(document.getElementById("hub-wx-text"), wx.label ? (cond ? cond + " · " + wx.label : wx.label) : cond);
    _gSetText(document.getElementById("hub-wx-meta"), _hubWxMeta(wx).join(" · "));
  } else if (line) {
    line.hidden = true;   // off / no location / unavailable → just hide it
  }
}

// `hubfleet` layout — weather as the left half of the bottom banner
// (hidden when weather is off, so the quote gets the whole line).
function _renderWeatherBanner(s) {
  const wx = s.weather;
  const box = document.getElementById("hf-wx");
  if (!box) return;
  if (_hubWxReady(wx)) {
    box.hidden = false;
    _gSetText(document.getElementById("hf-wx-icon"), wx.icon || "🌡️");
    _gSetText(document.getElementById("hf-wx-temp"), Math.round(wx.temp) + "°");
    const cond = wx.text && wx.text !== "—" ? wx.text : "";
    _gSetText(document.getElementById("hf-wx-text"), wx.label ? (cond ? cond + " · " + wx.label : wx.label) : cond);
    // Banner is one line: keep feels + high/low, leave humidity to the hub layouts.
    _gSetText(document.getElementById("hf-wx-meta"), _hubWxMeta(wx).filter((x) => !/hum$/.test(x)).join(" · "));
  } else {
    box.hidden = true;
  }
}

// `hubcards` layout — weather as a card, with a config hint when off.
function _renderWeatherCard(s) {
  const wx = s.weather;
  const card = document.getElementById("hc-weather");
  const off  = document.getElementById("hc-weather-off");
  if (_hubWxReady(wx)) {
    if (card) card.hidden = false;
    if (off)  off.hidden  = true;
    _gSetText(document.getElementById("hc-wx-icon"), wx.icon || "🌡️");
    _gSetText(document.getElementById("hc-wx-temp"), Math.round(wx.temp) + "°");
    _gSetText(document.getElementById("hc-wx-text"), wx.text || "—");
    _gSetText(document.getElementById("hc-wx-meta"), _hubWxMeta(wx).join("   ·   ") || (wx.unit === "f" ? "°F" : "°C"));
    _gSetText(document.getElementById("hc-wx-place"), wx.label || "");
  } else {
    if (card) card.hidden = true;
    if (off)  off.hidden  = false;
    const hint = off && off.querySelector(".hc-wx-hint");
    if (hint) {
      hint.innerHTML = (wx && wx.enabled && !wx.ok)
        ? "Weather unavailable<br>retrying…"
        : "Set a location in<br>OPTIONS → WEATHER";
    }
  }
}

// Shared vitals footer for both hub layouts — `p` is the id prefix
// ("hub" or "hc"). Reads the shared _hubContainers snapshot.
function _renderHubVitals(s, sm, p) {
  const cpuPct  = sm && Number.isFinite(sm.cpuPct)  ? sm.cpuPct  : (s.cpu && s.cpu.avg) || 0;
  const memPct  = sm && Number.isFinite(sm.memPct)  ? sm.memPct  : (s.mem && s.mem.percent) || 0;
  const diskPct = sm && Number.isFinite(sm.diskPct) ? sm.diskPct : (s.disk && s.disk.percent) || 0;
  _gSetText(document.getElementById(p + "-host"), s.host || "—");
  const cpuEl = document.getElementById(p + "-cpu");
  if (cpuEl) { _gSetText(cpuEl, Math.round(cpuPct) + "%"); cpuEl.style.color = _gColorForPct(Math.min(100, cpuPct)); }
  const memEl = document.getElementById(p + "-mem");
  if (memEl) { _gSetText(memEl, Math.round(memPct) + "%"); memEl.style.color = _gColorForPct(Math.min(100, memPct)); }
  const diskEl = document.getElementById(p + "-disk");
  if (diskEl) { _gSetText(diskEl, Math.round(diskPct) + "%"); diskEl.style.color = _gColorForPct(Math.min(100, diskPct)); }
  const tempItem = document.getElementById(p + "-temp-item");
  const t = s.cpu && s.cpu.temp_c;
  if (t != null) {
    if (tempItem) tempItem.hidden = false;
    _gSetText(document.getElementById(p + "-temp"), window.__kioskFmtTemp(t));
  } else if (tempItem) tempItem.hidden = true;
  _gSetText(document.getElementById(p + "-up"), _hubFmtUptime(s.uptime));
  _renderHubSvc(p);
}

// Container up/down summary (autohides with no targets) — the tappable
// SVC item in each hub footer / banner. `p` is the id prefix.
// One watched service's status. `state` (running / stopped) comes from
// the Proxmox node the service's guest lives on; `up` is this machine's
// ping. A running guest that doesn't answer is NO REPLY (e.g. a stale IP
// in the watch-list), not UP.
function _svcStatus(it) {
  if (it.state === "stopped") return "down";
  if (it.up === true) return "up";
  if (it.up === false) return it.state === "running" ? "noreply" : "down";
  return it.state === "running" ? "up" : "pending";
}

// Watched services grouped by the node their guest runs on ("" = not a
// Proxmox guest, e.g. a router), in name order with "" last.
function _svcByNode(list) {
  const groups = new Map();
  for (const it of list) {
    const k = it.node || "";
    if (!groups.has(k)) groups.set(k, { up: 0, down: 0, items: [] });
    const g = groups.get(k), st = _svcStatus(it);
    if (st === "up") g.up++;
    else if (st === "down" || st === "noreply") g.down++;
    g.items.push(it);
  }
  return new Map([...groups.entries()].sort((a, b) =>
    (a[0] === "") - (b[0] === "") || a[0].localeCompare(b[0])));
}

// Tappable SVC item in each hub footer / banner (`p` = id prefix). When
// the watched services are spread over several machines it shows one
// "node up/total" per machine, each coloured on its own; otherwise the
// classic "N up · M down".
function _renderHubSvc(p) {
  const list = _hubContainers;
  const ctrItem = document.getElementById(p + "-ctr-item");
  const ctrEl = document.getElementById(p + "-ctr");
  if (!list.length) { if (ctrItem) ctrItem.hidden = true; return; }
  if (ctrItem) ctrItem.hidden = false;
  if (!ctrEl) return;
  const groups = _svcByNode(list);
  let parts;
  if ([...groups.keys()].filter(Boolean).length > 1) {
    parts = [...groups.entries()].map(([k, g]) => [(k || "other") + " " + g.up + "/" + g.items.length, g.down > 0]);
  } else {
    let up = 0, down = 0;
    for (const g of groups.values()) { up += g.up; down += g.down; }
    parts = [[down > 0 ? up + " up · " + down + " down" : up + " up", down > 0]];
  }
  const sig = JSON.stringify(parts);
  if (ctrEl.dataset.sig === sig) return;
  ctrEl.dataset.sig = sig;
  ctrEl.textContent = "";
  ctrEl.style.color = "";
  parts.forEach(([txt, bad], k) => {
    if (k) {
      const sep = document.createElement("span");
      sep.className = "svc-sep"; sep.textContent = " · ";
      ctrEl.appendChild(sep);
    }
    const seg = document.createElement("span");
    seg.textContent = txt;
    seg.style.color = bad ? "var(--crit)" : "var(--good)";
    ctrEl.appendChild(seg);
  });
}

function _renderHub(s, sm) {
  _hubContainers = (s.containers && Array.isArray(s.containers.list)) ? s.containers.list : [];
  _renderWeatherInline(s);   // hub layout
  _renderWeatherCard(s);     // hubcards layout
  _renderHubVitals(s, sm, "hub");
  _renderHubVitals(s, sm, "hc");
  _renderWeatherBanner(s);   // hubfleet layout
  _renderHubSvc("hf");
  // Keep the services modal live while it's open.
  if (_svcModalOpen) _renderServicesModal();
}

// ── Services status modal ──────────────────────────────────────────
// Tapping the SVC footer item opens a read-only up/down list of every
// configured container. Data comes from the same /api/stats snapshot
// (_hubContainers), so it stays in sync with the footer as it ticks.
let _hubContainers = [];
let _svcModalOpen = false;

// Per-node guest inventories from /api/services, polled only while the
// modal is open.
let _svcData = null;
let _svcTimer = null;
async function _fetchServices() {
  const m = document.getElementById("services-modal");
  if (!m || !m.classList.contains("show")) {           // closed (any way) → stop polling
    _svcModalOpen = false;
    if (_svcTimer) { clearInterval(_svcTimer); _svcTimer = null; }
    return;
  }
  try {
    const r = await fetch("api/services", { cache: "no-store" });
    if (r.ok) { _svcData = await r.json(); if (_svcModalOpen) _renderServicesModal(); }
  } catch (e) { /* keep the last view */ }
}

const _SVC_LABEL = { up: "UP", down: "DOWN", noreply: "NO REPLY", pending: "…" };
function _svcEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function _svcRow(state, name, sub, label, extraCls) {
  const row = _svcEl("div", "svc-row" + (extraCls ? " " + extraCls : ""));
  const mid = _svcEl("span", "svc-mid");
  mid.append(_svcEl("span", "svc-name", name), _svcEl("span", "svc-host", sub));
  row.append(_svcEl("span", "svc-dot " + state), mid, _svcEl("span", "svc-state " + state, label));
  return row;
}
function _svcWatchedRow(it) {
  const st = _svcStatus(it);
  let label = _SVC_LABEL[st];
  if (st === "up" && it.ms != null) label = it.ms.toFixed(1) + " ms";
  if (st === "down" && it.state === "stopped") label = "STOPPED";
  const where = it.vmid ? (it.gtype === "vm" ? "VM " : "CT ") + it.vmid : "";
  return _svcRow(st, it.name || it.host || "—", [where, it.host].filter(Boolean).join(" · "), label);
}
const _svcRank = (it) => ({ down: 0, noreply: 1, pending: 2, up: 3 })[_svcStatus(it)];
const _svcSort = (a, b) => _svcRank(a) - _svcRank(b) || String(a.name || "").localeCompare(String(b.name || ""));

function _renderServicesModal() {
  const listEl = document.getElementById("svc-list");
  const sumEl  = document.getElementById("svc-summary");
  const modal  = document.getElementById("services-modal");
  if (!listEl) return;
  const items = Array.isArray(_hubContainers) ? _hubContainers : [];
  const nodes = (_svcData && Array.isArray(_svcData.nodes)) ? _svcData.nodes : [];
  let up = 0, down = 0;
  for (const it of items) { const st = _svcStatus(it); if (st === "up") up++; else if (st === "down" || st === "noreply") down++; }
  if (sumEl) {
    sumEl.textContent = "";
    if (items.length) {
      sumEl.append(_svcEl("span", "up", up + " up"), _svcEl("span", "down", down + " down"),
                   _svcEl("span", "tot", items.length + " watched" + (nodes.length > 1 ? " · " + nodes.length + " machines" : "")));
    }
  }
  if (modal) modal.classList.toggle("grouped", nodes.length > 0);

  // No Proxmox inventory (not a PVE host, no agents): the flat list.
  if (!nodes.length) {
    if (!items.length) {
      listEl.replaceChildren(_svcEl("div", "svc-empty", "No services configured — add them in OPTIONS → CONTAINERS."));
      return;
    }
    const frag = document.createDocumentFragment();
    items.slice().sort(_svcSort).forEach((it) => frag.appendChild(_svcWatchedRow(it)));
    listEl.replaceChildren(frag);
    return;
  }

  // One column per machine: its watched services (ping + guest state),
  // then any other running guests, then a single line of stopped ones.
  const groups = _svcByNode(items);
  const grid = _svcEl("div", "svc-nodes");
  for (const nd of nodes) {
    const col = _svcEl("section", "svc-node");
    col.dataset.status = nd.status || "online";
    const g = groups.get(nd.name) || { up: 0, down: 0, items: [] };
    const head = _svcEl("div", "svc-node-head");
    head.append(_svcEl("span", "svc-dot " + (nd.status === "offline" ? "down" : g.down ? "noreply" : "up")),
                _svcEl("span", "svc-node-name", String(nd.name || "?").toUpperCase()));
    if (nd.role === "hub") head.append(_svcEl("span", "fl-tag", "HUB"));
    const meta = _svcEl("span", "svc-node-meta",
      nd.status === "offline" ? "offline · last known"
        : (g.items.length ? g.up + "/" + g.items.length + " up" : "no watched services"));
    if (g.down) meta.style.color = "var(--crit)";
    head.append(meta);
    col.appendChild(head);
    const body = _svcEl("div", "svc-node-body");
    g.items.slice().sort(_svcSort).forEach((it) => body.appendChild(_svcWatchedRow(it)));
    // Guests on this node that aren't the matched instance of a watched service.
    const shown = new Set(g.items.map((it) => it.vmid));
    const others = (nd.guests || []).filter((x) => !x.tpl && !shown.has(x.id));
    others.filter((x) => x.s === "running").forEach((x) => body.appendChild(
      _svcRow("up", x.n || ((x.t === "vm" ? "VM " : "CT ") + x.id), (x.t === "vm" ? "VM " : "CT ") + x.id + " · not watched", "RUNNING", "unwatched")));
    col.appendChild(body);
    // Busy machines take two grid tracks and flow their rows into two columns.
    if (body.childElementCount > 6) col.classList.add("wide");
    const stopped = others.filter((x) => x.s !== "running");
    if (stopped.length) {
      col.appendChild(_svcEl("div", "svc-stopped-line",
        "stopped · " + stopped.map((x) => x.n || ((x.t === "vm" ? "VM " : "CT ") + x.id)).join(" · ")));
    }
    grid.appendChild(col);
  }
  const other = groups.get("");
  if (other && other.items.length) {
    const col = _svcEl("section", "svc-node");
    const head = _svcEl("div", "svc-node-head");
    head.append(_svcEl("span", "svc-dot " + (other.down ? "noreply" : "up")), _svcEl("span", "svc-node-name", "OTHER HOSTS"),
                _svcEl("span", "svc-node-meta", other.up + "/" + other.items.length + " up"));
    col.appendChild(head);
    other.items.slice().sort(_svcSort).forEach((it) => col.appendChild(_svcWatchedRow(it)));
    grid.appendChild(col);
  }
  listEl.replaceChildren(grid);
}

function _openServicesModal() {
  _svcModalOpen = true;
  _renderServicesModal();
  if (typeof _modalShow === "function") _modalShow("services-modal");
  _fetchServices();
  if (!_svcTimer) _svcTimer = setInterval(_fetchServices, 3000);
}
function _closeServicesModal() {
  _svcModalOpen = false;
  if (_svcTimer) { clearInterval(_svcTimer); _svcTimer = null; }
  if (typeof _modalHide === "function") _modalHide("services-modal");
}

(function _wireServicesModal() {
  // Both hub layouts expose a tappable SVC footer item.
  for (const id of ["hub-ctr-item", "hc-ctr-item", "hf-ctr-item"]) {
    const openItem = document.getElementById(id);
    if (openItem) {
      openItem.addEventListener("click", (e) => { e.stopPropagation(); _openServicesModal(); });
    }
  }
  const modal = document.getElementById("services-modal");
  if (modal) {
    // Backdrop tap closes; taps inside the box don't bubble out.
    modal.addEventListener("click", (e) => { if (e.target === modal) _closeServicesModal(); });
    const back = modal.querySelector(".modal-back");
    if (back) back.addEventListener("click", (e) => { e.stopPropagation(); _closeServicesModal(); });
  }
})();

const _layoutOnTick_minimal = window.layoutOnTick;
window.layoutOnTick = function (s, sm) {
  if (typeof _layoutOnTick_minimal === "function") _layoutOnTick_minimal(s, sm);
  if (_HUB_LAYOUTS.includes(currentLayout)) try { _renderHub(s, sm); }
  catch (e) { /* keep ticks resilient if hub DOM not ready */ }
  else if (_svcModalOpen) _renderServicesModal();
};

// The clock is independent of the stats stream so it never stalls.
_hubEnsureClock();

// Apply persisted layout on initial load (silent — no toast).
applyLayout(currentLayout);

// ══════════════════════════════════════════════════════════════════
// Widget modularity — per-layout enable/disable + reorder.
// ──────────────────────────────────────────────────────────────────
// Each layout exposes a catalog of widgets grouped by their parent
// container. The user can reorder widgets within a group (▲▼) and
// toggle individual widgets off. Anchor widgets cannot be hidden
// (e.g. heatmap's cores × time card — without it the layout has
// nothing to show).
//
// When the stored config diverges from the default the group's
// container is flagged with [data-modular="1"], which switches its
// grid to auto-flow column with minmax(0, 1fr) tracks so visible
// widgets proportionally fill the empty space at any screen size.
// Persisted under kiosk.widgets.<layout> so each layout keeps its
// own configuration across reloads and back-and-forth switches.
// ══════════════════════════════════════════════════════════════════

const LAYOUT_WIDGETS = {
  default: {
    label: "DEFAULT",
    // The default layout uses a column model instead of slot groups:
    // each column hosts one widget (single) or two widgets stacked
    // 50/50 (pair). The user can reshape any column at runtime via
    // the WIDGETS picker — top/bottom widget choice + mode toggle.
    columnSpec: {
      container: ".panels",
      widgets: [
        { id: "cpu",  label: "CPU",  selector: '[data-widget="cpu"]'  },
        { id: "gpu",  label: "GPU",  selector: '[data-widget="gpu"]', autohide: true },
        { id: "mem",  label: "MEM",  selector: '[data-widget="mem"]'  },
        { id: "disk", label: "DISK", selector: '[data-widget="disk"]' },
        { id: "net",  label: "NET",  selector: '[data-widget="net"]'  },
        { id: "proc", label: "PROC", selector: '[data-widget="proc"]' },
        { id: "containers", label: "CONTAINERS", selector: '[data-widget="containers"]', autohide: true },
      ],
      defaultColumns: [
        { top: "cpu",  bottom: "gpu"        },
        { top: "mem",  bottom: null         },
        { top: "disk", bottom: "net"        },
        { top: "proc", bottom: "containers" },
      ],
    },
  },
  gauges: {
    label: "GAUGES",
    groups: [
      {
        label: "DIALS",
        container: ".gauges-row",
        widgets: [
          { id: "g-cpu",  label: "CPU",  selector: "#g-cpu" },
          { id: "g-gpu",  label: "GPU",  selector: "#g-gpu",  autohide: true },
          { id: "g-mem",  label: "MEM",  selector: "#g-mem" },
          { id: "g-disk", label: "DISK", selector: "#g-disk" },
        ],
      },
      {
        label: "CARDS",
        container: ".gauges-grid",
        widgets: [
          { id: "g-card-cpu",  label: "CPU + CORES", selector: ".g-cpu-card" },
          { id: "g-card-net",  label: "NETWORK",     selector: ".g-net" },
          { id: "g-card-proc", label: "PROCESSES",   selector: ".g-procs" },
        ],
      },
    ],
  },
  heatmap: {
    label: "HEATMAP",
    groups: [
      {
        label: "STATS STRIP",
        container: ".hm-pcts",
        widgets: [
          { id: "hm-cpu",  label: "CPU",  selector: "#hm-pct-cpu" },
          { id: "hm-mem",  label: "MEM",  selector: "#hm-pct-mem" },
          { id: "hm-disk", label: "DISK", selector: "#hm-pct-disk" },
          { id: "hm-gpu",  label: "GPU",  selector: "#hm-gpu-cell", autohide: true },
          { id: "hm-load", label: "LOAD", selector: "#hm-pct-load" },
        ],
      },
      {
        label: "SECTIONS",
        container: ".layout-heatmap",
        widgets: [
          { id: "hm-cores", label: "CORES × TIME", selector: ".hm-cores-card", anchor: true },
          { id: "hm-net",   label: "NET",          selector: ".hm-net-card" },
        ],
      },
    ],
  },
  flowstrip: {
    label: "FLOWSTRIP",
    groups: [
      {
        label: "COLUMNS",
        container: ".fs-cols",
        widgets: [
          { id: "fs-cpu",  label: "CPU",  selector: ".fs-cols > .fs-cpu" },
          { id: "fs-mem",  label: "MEM",  selector: ".fs-cols > .fs-mem" },
          { id: "fs-gpu",  label: "GPU",  selector: "#fs-gpu-col", autohide: true },
          { id: "fs-disk", label: "DISK", selector: ".fs-cols > .fs-disk" },
          { id: "fs-net",  label: "WAN",  selector: ".fs-cols > .fs-net" },
          { id: "fs-ping", label: "PING", selector: ".fs-cols > .fs-ping" },
        ],
      },
      {
        label: "BOTTOM STRIP",
        container: ".layout-flowstrip",
        widgets: [
          { id: "fs-procs", label: "TOP PROCESSES BANNER", selector: ".fs-procs-banner" },
        ],
      },
    ],
  },
};

// Storage model: per layout we save a "slots" object — one array
// per group, each entry is either a widget ID (the widget to show
// at that slot) or null (slot is OFF). Default config = slot i
// contains spec.widgets[i].id for each group. This shape lets each
// slot be independently re-targeted via a single cycle button —
// the picker shows N rows (one per slot) rather than reordering a
// list. A widget can be referenced from only one slot at a time;
// cycling to a widget already in another slot SWAPS the two.
const WIDGET_STORAGE_PREFIX = "kiosk.widgets.";

function _wLoadConfig(layout) {
  try {
    const raw = localStorage.getItem(WIDGET_STORAGE_PREFIX + layout);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch (e) {}
  return null;
}
function _wSaveConfig(layout, cfg) {
  try { localStorage.setItem(WIDGET_STORAGE_PREFIX + layout, JSON.stringify(cfg)); }
  catch (e) {}
}
function _wClearConfig(layout) {
  try { localStorage.removeItem(WIDGET_STORAGE_PREFIX + layout); } catch (e) {}
}

// Each slot has TWO independent properties:
//   • id  — which widget type this slot displays (changed via the
//           cycle button; cycling never goes to "OFF", so widgets
//           can't accidentally leak away when stepping past nulls)
//   • on  — whether this slot is currently visible (changed via
//           the per-row ON/OFF toggle; independent of the cycle)
// Cycling swaps id with whatever other slot currently has that
// target id, so each widget appears at most once across the
// group. Toggling on/off is purely local to the slot — no swaps.
function _wResolveGroupSlots(group, storedGroup) {
  const validIds = new Set(group.widgets.map((w) => w.id));
  const N = group.widgets.length;

  let slots;
  if (Array.isArray(storedGroup) && storedGroup.length) {
    slots = storedGroup.map((entry, idx) => {
      const fallbackId = (group.widgets[idx] && group.widgets[idx].id) || group.widgets[0].id;
      if (entry == null) {
        // Earlier slot-only ["id" | null, …] shape — null meant OFF.
        return { id: fallbackId, on: false };
      }
      if (typeof entry === "string") {
        return { id: validIds.has(entry) ? entry : fallbackId, on: true };
      }
      if (typeof entry === "object" && entry !== null) {
        return {
          id: validIds.has(entry.id) ? entry.id : fallbackId,
          on: entry.on !== false,
        };
      }
      return { id: fallbackId, on: true };
    });
    while (slots.length < N) {
      slots.push({ id: group.widgets[slots.length].id, on: true });
    }
    slots.length = N;
  } else {
    slots = group.widgets.map((w) => ({ id: w.id, on: true }));
  }

  // Duplicates allowed: cycling no longer swaps with collisions, so
  // two slots can hold the same widget id. _wApplyGroup renders the
  // widget at the first ON occurrence; subsequent matching slots
  // show the same name in the picker but don't render an extra copy
  // (there's only one DOM element per widget). The user toggles OFF
  // any duplicates they don't want.

  // Anchors are fixed at their declared slot and stay ON forever.
  for (const w of group.widgets) {
    if (!w.anchor) continue;
    const declared = group.widgets.findIndex((x) => x.id === w.id);
    const current  = slots.findIndex((s) => s.id === w.id);
    if (current !== declared) {
      const displaced = slots[declared];
      slots[declared] = { id: w.id, on: true };
      if (current >= 0) slots[current] = displaced;
    }
    slots[declared].on = true;
  }
  return slots;
}

function _wResolveLayout(layout) {
  const spec = LAYOUT_WIDGETS[layout];
  if (!spec) return null;
  const stored = _wLoadConfig(layout);
  if (spec.columnSpec) {
    return {
      layout, label: spec.label, kind: "columns",
      spec: spec.columnSpec,
      columns: _wResolveColumns(spec.columnSpec, stored),
    };
  }
  const groups = spec.groups.map((g) => ({
    label: g.label,
    container: g.container,
    widgets: g.widgets,
    slots: _wResolveGroupSlots(g, stored && stored.groups && stored.groups[g.label]),
  }));
  return { layout, label: spec.label, kind: "groups", groups };
}

// ── Column model (default layout) ─────────────────────────────────
// Stored as { version: 2, columns: [{top, bottom}, ...] }. Legacy
// configs in the v1 "groups" shape are ignored and we fall back to
// defaults — the v1 shape grouped CPU+GPU into a single widget so
// there is no clean migration to per-half pairing.
function _wResolveColumns(cspec, stored) {
  const validIds = new Set(cspec.widgets.map((w) => w.id));
  const defaults = cspec.defaultColumns;
  let src = null;
  if (stored && stored.version === 2 && Array.isArray(stored.columns)) {
    src = stored.columns;
  }
  const cols = defaults.map((d, i) => {
    const entry = src && src[i] ? src[i] : d;
    const top = entry && validIds.has(entry.top) ? entry.top : null;
    const bottom = entry && validIds.has(entry.bottom) ? entry.bottom : null;
    return { top, bottom };
  });
  return cols;
}

function _wIsWidgetAvailable(widget) {
  if (!widget) return false;
  if (!widget.autohide) return true;
  // Autohide widgets (GPU, CONTAINERS) hide their own DOM via the
  // `hidden` attribute when the metrics feed reports no data. A
  // configured autohide widget that has no data should not occupy a
  // column slot — the column collapses to the other half (or hides
  // entirely if both halves are unavailable).
  //
  // Read .hidden off the *retained* element reference, NOT a fresh
  // document query: _wApplyColumns detaches every widget element from
  // the DOM before this check runs, so document.querySelector would
  // return null for a perfectly available widget and it would be
  // dropped every time — the bug that made GPU vanish whenever it
  // shared (or owned) a column. The detached node keeps its .hidden.
  const el = widget.el || document.querySelector(widget.selector);
  return !!(el && !el.hidden);
}

function _wApplyColumns(resolved) {
  const cspec = resolved.spec;
  const container = document.querySelector(cspec.container);
  if (!container) return;

  // Pull each widget element out of its current home so columns can
  // be (re)built in any order.
  const widgetById = new Map();
  cspec.widgets.forEach((w) => {
    const el = document.querySelector(w.selector);
    widgetById.set(w.id, { ...w, el });
    if (el && el.parentElement) el.parentElement.removeChild(el);
  });

  // Sections are recreated from scratch every apply so column add /
  // remove from the picker is just a config-array edit — no need to
  // track section identity. Existing sections get wiped first.
  Array.from(container.querySelectorAll('section.panel[data-col-id]'))
    .forEach((s) => s.remove());

  const placed = new Set();
  let visibleCount = 0;
  resolved.columns.forEach((cfg, idx) => {
    const section = document.createElement("section");
    section.className = "panel";
    section.dataset.colId = String(idx + 1);

    // First-claim-wins: a widget id already placed in an earlier
    // column shows as empty here. Lets the user configure freely
    // without surprise swaps; the modal flags duplicates explicitly.
    const wantTop = cfg.top && !placed.has(cfg.top) ? widgetById.get(cfg.top) : null;
    const wantBot = cfg.bottom && !placed.has(cfg.bottom) ? widgetById.get(cfg.bottom) : null;
    const topOK = wantTop && wantTop.el && _wIsWidgetAvailable(wantTop);
    const botOK = wantBot && wantBot.el && _wIsWidgetAvailable(wantBot);

    if (!topOK && !botOK) {
      // Empty column — drop the section entirely so the grid reflows.
      return;
    }
    visibleCount++;
    if (topOK && botOK) {
      section.dataset.colMode = "pair";
      section.classList.add("split-panel");
      section.appendChild(wantTop.el);
      section.appendChild(wantBot.el);
      placed.add(wantTop.id);
      placed.add(wantBot.id);
    } else {
      section.dataset.colMode = "single";
      const w = topOK ? wantTop : wantBot;
      section.appendChild(w.el);
      placed.add(w.id);
    }
    container.appendChild(section);
  });

  // Widgets that didn't land anywhere get parked at the end, hidden,
  // so a later re-apply can pick them up without losing their event
  // listeners or live-update bindings.
  widgetById.forEach((w) => {
    if (!w.el) return;
    if (!w.el.parentElement) {
      container.appendChild(w.el);
      w.el.classList.add("widget-hidden");
    } else {
      w.el.classList.remove("widget-hidden");
    }
  });

  container.style.setProperty("--visible-cols", String(visibleCount || 1));
  container.dataset.visibleCols = String(visibleCount);
}

function _wIsDefaultGroup(group) {
  for (let i = 0; i < group.widgets.length; i++) {
    if (group.slots[i].id !== group.widgets[i].id) return false;
    if (!group.slots[i].on) return false;
  }
  return true;
}

function _wApplyGroup(group) {
  const container = document.querySelector(group.container);
  if (!container) return;
  const isDefault = _wIsDefaultGroup(group);
  if (isDefault) container.removeAttribute("data-modular");
  else container.setAttribute("data-modular", "1");

  // Each widget renders at the FIRST ON slot that holds its id;
  // additional ON slots claiming the same id are visible in the
  // picker as duplicates but only contribute one rendered copy of
  // the widget (there's a single DOM element per widget). Slots
  // whose id is never ON anywhere mark their widget hidden.
  const firstOnSlot = new Map();
  group.slots.forEach((s, idx) => {
    if (s.on && !firstOnSlot.has(s.id)) firstOnSlot.set(s.id, idx);
  });
  group.widgets.forEach((w) => {
    const el = document.querySelector(w.selector);
    if (!el) return;
    const slotIdx = firstOnSlot.get(w.id);
    if (slotIdx == null) {
      el.classList.add("widget-hidden");
      el.style.order = "";
    } else {
      el.classList.remove("widget-hidden");
      el.style.order = String(slotIdx + 1);
    }
  });

  // Whole-group-empty signal — used by the gauges layout to
  // collapse the row entirely when every dial / card is OFF, so
  // the surviving section fills the available space.
  const allEmpty = group.slots.every((s) => !s.on);
  if (allEmpty) container.setAttribute("data-empty", "1");
  else container.removeAttribute("data-empty");
}

function applyWidgetConfig(layout) {
  const resolved = _wResolveLayout(layout);
  if (!resolved) return;
  if (resolved.kind === "columns") {
    _wApplyColumns(resolved);
    return;
  }
  resolved.groups.forEach(_wApplyGroup);
}
window.__kioskApplyWidgets = applyWidgetConfig;

// ── Autohide-aware column re-apply ────────────────────────────────
// The column model (default layout) decides at apply-time whether an
// autohide widget (GPU, CONTAINERS) is available — it reads the
// widget element's `hidden` attribute, which the per-tick renderers
// flip as data arrives or dries up. But the very first apply happens
// before any /api/stats response, so every autohide widget looks
// unavailable and gets parked with `widget-hidden`; nothing re-ran
// the apply when its data later showed up, so e.g. a GPU paired in a
// column never reappeared. This watcher recomputes a tiny
// availability signature each tick and re-applies the default columns
// only when it actually changes — cheap, and it lets autohide widgets
// (re)claim their column slot the moment their data starts/stops.
let _wLastAvailSig = null;
function _wReapplyColumnsIfAvailabilityChanged() {
  const spec = LAYOUT_WIDGETS.default && LAYOUT_WIDGETS.default.columnSpec;
  if (!spec) return;
  let sig = "";
  for (const w of spec.widgets) {
    if (!w.autohide) { sig += "1"; continue; }
    const el = document.querySelector(w.selector);
    sig += (el && !el.hidden) ? "1" : "0";
  }
  if (sig === _wLastAvailSig) return;
  _wLastAvailSig = sig;
  applyWidgetConfig("default");
}
window.__kioskReapplyColumns = _wReapplyColumnsIfAvailabilityChanged;

function _wCurrentLayoutName() {
  const a = document.documentElement.getAttribute("data-layout");
  return a || "default";
}

function _wPersistFromResolved(layout, resolved) {
  if (resolved.kind === "columns") {
    _wSaveConfig(layout, { version: 2, columns: resolved.columns.map(
      (c) => ({ top: c.top || null, bottom: c.bottom || null })
    ) });
    return;
  }
  const cfg = { groups: {} };
  for (const g of resolved.groups) {
    cfg.groups[g.label] = g.slots.map((s) => ({ id: s.id, on: !!s.on }));
  }
  _wSaveConfig(layout, cfg);
}

// ── Column model helpers (modal-facing) ───────────────────────────
// Cycling a slot rotates through (OFF, ...widget ids) for the bottom
// half and (...widget ids) for the top. Picking a widget that's
// already used in another column does NOT swap — duplicates are
// allowed in the config, and the apply step renders only the first
// claim (later columns show "—DUP—" in the picker so the user can
// spot it). The user can keep the duplicate or pick something else.
function _wColumnsCycleSlot(resolved, colIdx, pos, dir) {
  const cspec = resolved.spec;
  // Include autohide widgets (GPU, CONTAINERS) in the rotation even
  // when they currently have no data and are hidden — otherwise the
  // user can never assign a slot to the container-health widget before
  // configuring its targets, and it stays undiscoverable in the picker.
  // A slot pointed at an unavailable widget simply renders nothing (the
  // column collapses to its other half) until the data starts flowing,
  // at which point the availability watcher re-applies and it appears.
  const options = [null];
  cspec.widgets.forEach((w) => { options.push(w.id); });
  // Both top and bottom can be OFF — top OFF + bottom set means the
  // bottom widget renders full-height; both OFF removes the column
  // from the rendered grid.
  const col = resolved.columns[colIdx];
  const currentId = col[pos];
  let cursor = options.indexOf(currentId);
  if (cursor < 0) cursor = 0;
  cursor = (cursor + dir + options.length) % options.length;
  resolved.columns[colIdx][pos] = options[cursor];
}

function _wColumnsSetMode(resolved, colIdx, mode) {
  const col = resolved.columns[colIdx];
  if (mode === "single") {
    col.bottom = null;
  } else if (mode === "pair") {
    if (col.bottom == null) {
      // Promote to pair with the first available widget. Preferred
      // candidate is one not already used in another column, but it's
      // OK to start with a duplicate — the user can immediately cycle
      // away from it via the BOT picker.
      const used = new Set();
      resolved.columns.forEach((c) => {
        if (c.top)    used.add(c.top);
        if (c.bottom) used.add(c.bottom);
      });
      const cspec = resolved.spec;
      let cand = cspec.widgets.find((w) => {
        if (used.has(w.id)) return false;
        if (w.autohide) {
          const el = document.querySelector(w.selector);
          if (el && el.hidden) return false;
        }
        return true;
      });
      if (!cand) {
        cand = cspec.widgets.find((w) => {
          if (w.autohide) {
            const el = document.querySelector(w.selector);
            if (el && el.hidden) return false;
          }
          return true;
        });
      }
      col.bottom = cand ? cand.id : null;
    }
  }
}

// Clearing a column drops both widget picks but preserves the row
// in the picker, so the user can re-enable the column later by
// cycling its TOP picker to a widget — no separate "add column"
// flow needed. Apply skips columns with nothing set, so the grid
// reflows like the column was removed.
function _wColumnsClear(resolved, colIdx) {
  resolved.columns[colIdx] = { top: null, bottom: null };
}

function _wColumnLabel(cspec, id) {
  if (!id) return "— OFF";
  const w = cspec.widgets.find((x) => x.id === id);
  return w ? w.label : "?";
}

// Returns true when this slot's widget id is already taken by an
// earlier slot — the picker uses this to flag duplicates so the
// user understands why their pick isn't rendering.
function _wColumnsIsDup(columns, colIdx, pos) {
  const id = columns[colIdx][pos];
  if (!id) return false;
  for (let i = 0; i < colIdx; i++) {
    if (columns[i].top === id) return true;
    if (columns[i].bottom === id) return true;
  }
  if (pos === "bottom" && columns[colIdx].top === id) return true;
  return false;
}

// Cycle slot `idx` to the next widget TYPE in the rotation.
// Cycling only mutates this slot — other slots are untouched, so
// duplicates can occur (the user explicitly opted into this so
// they can compose any combination and toggle OFF unwanted
// repeats). Visibility is separate (the row's ON/OFF toggle).
function _wCycleSlot(group, idx, dir) {
  const opts = group.widgets.map((w) => w.id);
  const currentId = group.slots[idx].id;
  const currentSpec = group.widgets.find((w) => w.id === currentId);
  if (currentSpec && currentSpec.anchor) return;
  let cursor = opts.indexOf(currentId);
  if (cursor < 0) cursor = 0;
  for (let step = 0; step < opts.length; step++) {
    cursor = (cursor + dir + opts.length) % opts.length;
    const cnd = opts[cursor];
    if (cnd === currentId) continue;
    // Skip anchored widgets — they can only live at their declared
    // slot, so they're not valid targets for any other slot.
    const cndSpec = group.widgets.find((w) => w.id === cnd);
    if (cndSpec && cndSpec.anchor) continue;
    // Skip widgets the renderer has auto-hidden (no usable data)
    // so the user can't land on a slot that would render blank.
    if (cndSpec && cndSpec.autohide) {
      const el = document.querySelector(cndSpec.selector);
      if (el && el.hidden) continue;
    }
    group.slots[idx] = { id: cnd, on: group.slots[idx].on };
    return;
  }
}

function _wToggleSlot(group, idx) {
  const spec = group.widgets.find((w) => w.id === group.slots[idx].id);
  if (spec && spec.anchor) return; // anchors are always on
  group.slots[idx].on = !group.slots[idx].on;
}

function _wSlotLabel(group, id) {
  const spec = group.widgets.find((w) => w.id === id);
  return spec ? spec.label : "?";
}

function _renderWidgetsModal() {
  const root = document.getElementById("widgets-list");
  const titleEl = document.getElementById("widgets-title");
  if (!root) return;
  const layout = _wCurrentLayoutName();
  const resolved = _wResolveLayout(layout);
  root.innerHTML = "";
  if (titleEl) titleEl.textContent = (resolved && resolved.label) || "—";
  if (!resolved) return;

  if (resolved.kind === "columns") {
    _renderColumnsModal(root, layout, resolved);
    return;
  }

  resolved.groups.forEach((group) => {
    const sec = document.createElement("div");
    sec.className = "widgets-group";

    const head = document.createElement("div");
    head.className = "widgets-group-head";
    head.textContent = group.label + " · " + group.slots.length + " slots";
    sec.appendChild(head);

    group.slots.forEach((slot, idx) => {
      const row = document.createElement("div");
      row.className = "widgets-row";
      const spec = group.widgets.find((w) => w.id === slot.id);
      const isAnchor = !!(spec && spec.anchor);
      if (isAnchor)  row.classList.add("anchor");
      if (!slot.on)  row.classList.add("off");

      const pos = document.createElement("span");
      pos.className = "widgets-pos";
      pos.textContent = String(idx + 1);

      const prev = document.createElement("button");
      prev.className = "widgets-move";
      prev.textContent = "◀";
      prev.setAttribute("aria-label", "Previous widget");
      prev.disabled = isAnchor;
      prev.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isAnchor) return;
        _wCycleSlot(group, idx, -1);
        _wPersistFromResolved(layout, resolved);
        applyWidgetConfig(layout);
        _renderWidgetsModal();
      });
      prev.addEventListener("pointerdown", (e) => e.stopPropagation());
      prev.addEventListener("pointerup",   (e) => e.stopPropagation());

      // Cycle button shows the widget TYPE currently assigned to
      // this slot. Tapping advances to the next type (with
      // swap-on-collision so each type appears at most once).
      // It does NOT toggle visibility — that's the ON/OFF button.
      const cycle = document.createElement("button");
      cycle.className = "widgets-cycle";
      cycle.textContent = _wSlotLabel(group, slot.id);
      cycle.title = isAnchor ? "Anchor — required by this layout"
                             : "Tap to cycle widget type at this slot";
      cycle.disabled = isAnchor;
      if (slot.on)   cycle.classList.add("on");
      if (isAnchor)  cycle.classList.add("anchor");
      cycle.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isAnchor) return;
        _wCycleSlot(group, idx, +1);
        _wPersistFromResolved(layout, resolved);
        applyWidgetConfig(layout);
        _renderWidgetsModal();
      });
      cycle.addEventListener("pointerdown", (e) => e.stopPropagation());
      cycle.addEventListener("pointerup",   (e) => e.stopPropagation());

      const next = document.createElement("button");
      next.className = "widgets-move";
      next.textContent = "▶";
      next.setAttribute("aria-label", "Next widget");
      next.disabled = isAnchor;
      next.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isAnchor) return;
        _wCycleSlot(group, idx, +1);
        _wPersistFromResolved(layout, resolved);
        applyWidgetConfig(layout);
        _renderWidgetsModal();
      });
      next.addEventListener("pointerdown", (e) => e.stopPropagation());
      next.addEventListener("pointerup",   (e) => e.stopPropagation());

      // Independent ON/OFF toggle — hides/shows this slot's
      // widget without disturbing its assigned type or swapping
      // with neighbouring slots. Cycling later is non-destructive.
      const toggle = document.createElement("button");
      toggle.className = "widgets-toggle";
      if (isAnchor) {
        toggle.textContent = "LOCKED";
        toggle.disabled = true;
        toggle.title = "Required by this layout";
      } else {
        toggle.textContent = slot.on ? "ON" : "OFF";
        toggle.classList.toggle("on", !!slot.on);
        toggle.addEventListener("click", (e) => {
          e.stopPropagation();
          _wToggleSlot(group, idx);
          _wPersistFromResolved(layout, resolved);
          applyWidgetConfig(layout);
          _renderWidgetsModal();
        });
        toggle.addEventListener("pointerdown", (e) => e.stopPropagation());
        toggle.addEventListener("pointerup",   (e) => e.stopPropagation());
      }

      row.append(pos, prev, cycle, next, toggle);
      sec.appendChild(row);
    });

    root.appendChild(sec);
  });

  const reset = document.createElement("button");
  reset.className = "widgets-reset";
  reset.textContent = "RESET TO DEFAULTS";
  reset.addEventListener("click", (e) => {
    e.stopPropagation();
    _wClearConfig(layout);
    applyWidgetConfig(layout);
    _renderWidgetsModal();
  });
  reset.addEventListener("pointerdown", (e) => e.stopPropagation());
  reset.addEventListener("pointerup",   (e) => e.stopPropagation());
  root.appendChild(reset);
}

// ── Columns modal renderer (default layout) ───────────────────────
// One row per column. Each row exposes:
//   • a SINGLE/PAIR mode toggle
//   • a TOP widget picker (◀ name ▶)
//   • a BOTTOM widget picker shown only in PAIR mode; its picker can
//     land on "— OFF" which behaves like flipping the column back to
//     SINGLE without losing the top widget choice
// Picking a widget already used in another column SWAPS the two so
// each widget appears in at most one place.
function _renderColumnsModal(root, layout, resolved) {
  const cspec = resolved.spec;
  const persist = () => {
    _wPersistFromResolved(layout, resolved);
    applyWidgetConfig(layout);
    _renderWidgetsModal();
  };

  const mkBtn = (cls, txt, onClick, opts) => {
    const b = document.createElement("button");
    b.className = cls;
    b.textContent = txt;
    if (opts && opts.title) b.title = opts.title;
    if (opts && opts.disabled) b.disabled = true;
    b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    b.addEventListener("pointerup",   (e) => e.stopPropagation());
    return b;
  };

  resolved.columns.forEach((col, idx) => {
    const isPair = col.bottom != null;

    const card = document.createElement("div");
    card.className = "widgets-col-card";

    const head = document.createElement("div");
    head.className = "widgets-col-head";
    const pos = document.createElement("span");
    pos.className = "widgets-col-pos";
    pos.textContent = "COL " + (idx + 1);
    head.appendChild(pos);

    const modeBtn = mkBtn(
      "widgets-col-mode" + (isPair ? " pair" : ""),
      isPair ? "PAIR" : "SINGLE",
      () => {
        _wColumnsSetMode(resolved, idx, isPair ? "single" : "pair");
        persist();
      },
      { title: "Toggle column between single widget and stacked pair" }
    );
    head.appendChild(modeBtn);

    const clearBtn = mkBtn(
      "widgets-col-remove",
      "✕",
      () => { _wColumnsClear(resolved, idx); persist(); },
      { title: "Clear both picks (column hides until you cycle TOP back to a widget)" }
    );
    head.appendChild(clearBtn);

    card.appendChild(head);

    // `placeholder:true` renders an inert BOT row that occupies the same
    // vertical space as a live picker. Keeping the card's footprint
    // identical in SINGLE and PAIR mode means toggling the mode never
    // reflows the modal — so the next tap can't bleed through to a row
    // that shifted under the finger (the pair/single collapse bug).
    const makePickerRow = (label, posKey, placeholder) => {
      const row = document.createElement("div");
      row.className = "widgets-row widgets-col-row";
      const tag = document.createElement("span");
      tag.className = "widgets-pos";
      tag.textContent = label;
      if (placeholder) {
        row.classList.add("placeholder");
        const prev = mkBtn("widgets-move", "◀", () => {}, { disabled: true });
        const cycle = mkBtn("widgets-cycle", "— tap PAIR",
          () => { _wColumnsSetMode(resolved, idx, "pair"); persist(); },
          { title: "Add a second stacked widget to this column" });
        const next = mkBtn("widgets-move", "▶", () => {}, { disabled: true });
        row.append(tag, prev, cycle, next);
        return row;
      }
      const isDup = _wColumnsIsDup(resolved.columns, idx, posKey);
      if (isDup) row.classList.add("dup");
      const prev = mkBtn("widgets-move", "◀",
        () => { _wColumnsCycleSlot(resolved, idx, posKey, -1); persist(); },
        { title: "Previous widget" });
      const widgetLabel = _wColumnLabel(cspec, col[posKey]);
      const text = isDup ? widgetLabel + "  · DUP" : widgetLabel;
      const cycle = mkBtn(
        "widgets-cycle" + (col[posKey] ? " on" : "") + (isDup ? " dup" : ""),
        text,
        () => { _wColumnsCycleSlot(resolved, idx, posKey, +1); persist(); },
        { title: isDup ? "Already used in an earlier column — pick a different one"
                       : "Cycle widget" }
      );
      const next = mkBtn("widgets-move", "▶",
        () => { _wColumnsCycleSlot(resolved, idx, posKey, +1); persist(); },
        { title: "Next widget" });
      row.append(tag, prev, cycle, next);
      return row;
    };

    card.appendChild(makePickerRow("TOP", "top", false));
    // Always render a BOT row so the card height is stable across the
    // SINGLE↔PAIR toggle; in SINGLE mode it's an inert placeholder.
    card.appendChild(makePickerRow("BOT", "bottom", !isPair));

    root.appendChild(card);
  });

  const hint = document.createElement("div");
  hint.className = "widgets-col-hint";
  hint.textContent = "tap PAIR to stack two widgets · ✕ clears a column · DUP marks a widget already used elsewhere";
  root.appendChild(hint);

  const reset = mkBtn("widgets-reset", "RESET TO DEFAULTS", () => {
    _wClearConfig(layout);
    applyWidgetConfig(layout);
    _renderWidgetsModal();
  });
  root.appendChild(reset);
}

function openWidgetsModal() {
  _renderWidgetsModal();
  const m = document.getElementById("widgets-modal");
  if (m) m.classList.add("show");
}
function closeWidgetsModal() {
  const m = document.getElementById("widgets-modal");
  if (m) m.classList.remove("show");
}
window.__kioskOpenWidgets  = openWidgetsModal;
window.__kioskCloseWidgets = closeWidgetsModal;

const widgetsModalEl = document.getElementById("widgets-modal");
if (widgetsModalEl) {
  widgetsModalEl.addEventListener("click", (e) => {
    if (e.target === widgetsModalEl) closeWidgetsModal();
  });
  widgetsModalEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  widgetsModalEl.addEventListener("pointerup",   (e) => e.stopPropagation());
}
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeWidgetsModal();
});

// ── One-time migration for widgets added after a user saved their
// custom default-layout columns ───────────────────────────────────
// A widget introduced later (e.g. CONTAINERS) is absent from any
// previously-saved column config, so it can never claim a slot and
// stays invisible — even once its data flows. We seed it into the
// first empty slot of an existing column ONCE, persist that, and
// record it in a marker so we never touch the user's choice again
// (they're then free to move or remove it; it won't resurrect, and
// disabling a column keeps working). Widgets added here must be in
// the default columnSpec already; the migration just surfaces them in
// pre-existing custom configs.
const WIDGETS_ADDED_AFTER_LAUNCH = ["containers"];
function _wMigrateNewWidgets(layout) {
  const spec = LAYOUT_WIDGETS[layout] && LAYOUT_WIDGETS[layout].columnSpec;
  if (!spec) return;
  const markerKey = WIDGET_STORAGE_PREFIX + layout + ".migrated";
  let marker = [];
  try { marker = JSON.parse(localStorage.getItem(markerKey)) || []; } catch (e) {}
  const pending = WIDGETS_ADDED_AFTER_LAUNCH.filter((id) => !marker.includes(id));
  if (!pending.length) return;

  const validIds = new Set(spec.widgets.map((w) => w.id));
  const stored = _wLoadConfig(layout);
  const hasCustom = stored && stored.version === 2 && Array.isArray(stored.columns);

  // No custom config → defaults already include the new widget, so just
  // record it as migrated and move on without rewriting anything.
  if (hasCustom) {
    const cols = stored.columns;
    const placed = new Set();
    cols.forEach((c) => { if (c.top) placed.add(c.top); if (c.bottom) placed.add(c.bottom); });
    let changed = false;
    for (const id of pending) {
      if (!validIds.has(id) || placed.has(id)) continue;
      // First empty half of an already-active column (never resurrect a
      // fully-disabled column — that's a deliberate user choice).
      let target = null;
      for (const c of cols) {
        if (c.top && !c.bottom) { target = c; target._pos = "bottom"; break; }
        if (!c.top && c.bottom) { target = c; target._pos = "top"; break; }
      }
      if (target) {
        target[target._pos] = id; delete target._pos;
        placed.add(id); changed = true;
      }
    }
    if (changed) _wSaveConfig(layout, { version: 2, columns: cols.map(
      (c) => ({ top: c.top || null, bottom: c.bottom || null })) });
  }
  try { localStorage.setItem(markerKey, JSON.stringify(marker.concat(pending))); } catch (e) {}
}

// Apply for every layout on load so hidden layouts (data-layout
// inactive) are already configured the moment the user switches
// to them — config persistence is per-layout, so each one keeps
// its own ON/OFF set and ordering across reloads.
(function _wApplyAll() {
  _wMigrateNewWidgets("default");
  for (const name of Object.keys(LAYOUT_WIDGETS)) applyWidgetConfig(name);
})();

// ══════════════════════════════════════════════════════════════════
// VIGOSK main menu + unified keyboard router
// ──────────────────────────────────────────────────────────────────
// Escape toggles the menu when no picker/settings modal is open.
// The menu is just a transparent overlay with a backdrop blur — the
// live kiosk keeps ticking behind it. Three actions: SETTINGS, HELP,
// QUIT. Arrow keys move focus between actions, Enter activates.
//
// Global shortcuts (active when no modal/menu is up):
//   s · open settings        a · prev theme
//   w · open widgets         d · next theme
//   l · open layouts         1-4 · jump to layout
//   g · open line mode       ?   · show help
//   t · open theme picker    esc · open VIGOSK menu
// ══════════════════════════════════════════════════════════════════
function openVtermMenu() {
  const help = document.getElementById("vigosk-help");
  if (help) help.classList.remove("show");
  const m = document.getElementById("vigosk-menu");
  if (m) {
    m.classList.add("show");
    _vigoskFocusAction(0);
  }
}
function closeVtermMenu() {
  const m = document.getElementById("vigosk-menu");
  if (m) m.classList.remove("show");
  const help = document.getElementById("vigosk-help");
  if (help) help.classList.remove("show");
}
function openVtermHelp() {
  const m = document.getElementById("vigosk-menu");
  if (m) m.classList.remove("show");
  const help = document.getElementById("vigosk-help");
  if (help) help.classList.add("show");
}
window.__kioskOpenVtermMenu  = openVtermMenu;
window.__kioskCloseVtermMenu = closeVtermMenu;
window.__kioskOpenVtermHelp  = openVtermHelp;

// Focus tracking for arrow-key navigation across action buttons.
let _vigoskActionIdx = 0;
function _vigoskActions() {
  return [...document.querySelectorAll("#vigosk-menu .vigosk-menu-action")];
}
function _vigoskFocusAction(idx) {
  const els = _vigoskActions();
  if (!els.length) return;
  _vigoskActionIdx = ((idx % els.length) + els.length) % els.length;
  els.forEach((el, i) => el.classList.toggle("focused", i === _vigoskActionIdx));
  if (els[_vigoskActionIdx]) els[_vigoskActionIdx].focus({ preventScroll: true });
}
function _vigoskActivate() {
  const els = _vigoskActions();
  const el = els[_vigoskActionIdx];
  if (el) el.click();
}

(function _wireVtermMenu() {
  const m = document.getElementById("vigosk-menu");
  if (m) {
    m.addEventListener("click", (e) => { if (e.target === m) closeVtermMenu(); });
  }
  const setBtn = document.getElementById("vigosk-settings-btn");
  if (setBtn) setBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeVtermMenu();
    if (typeof window.__kioskOpenSettings === "function") window.__kioskOpenSettings();
  });
  const helpBtn = document.getElementById("vigosk-help-btn");
  if (helpBtn) helpBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openVtermHelp();
  });
  const quitBtn = document.getElementById("vigosk-quit-btn");
  if (quitBtn) quitBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    // window.close() only succeeds on tabs opened by script — on
    // the kiosk chromium it generally no-ops, which is the right
    // safety default. Hook this to a real shutdown command (e.g.
    // POST /kiosk/shutdown) if/when the operator wants it active.
    try { window.close(); } catch (_) {}
    closeVtermMenu();
  });
  const help = document.getElementById("vigosk-help");
  if (help) help.addEventListener("click", () => closeVtermMenu());
})();

// Per-modal arrow/Enter navigation. Each modal exposes a flat list
// of focusable items + a column count for 2D arrow nav. The first
// arrow press auto-focuses index 0 if nothing is focused yet.
const _MODAL_NAV = {
  "settings-modal": { sel: ".settings-btn",      cols: 1 },
  "theme-modal":    { sel: ".theme-swatch",      cols: 3 },
  "layouts-modal":  { sel: ".layout-swatch",     cols: 2 },
  "graph-modal":    { sel: ".graph-swatch",      cols: 2 },
};
const _modalFocusIdx = {};

function _modalItems(modalId) {
  const cfg = _MODAL_NAV[modalId];
  if (!cfg) return [];
  return [...document.querySelectorAll("#" + modalId + " " + cfg.sel)];
}
function _modalSetFocus(modalId, idx) {
  const items = _modalItems(modalId);
  if (!items.length) { _modalFocusIdx[modalId] = -1; return; }
  idx = ((idx % items.length) + items.length) % items.length;
  _modalFocusIdx[modalId] = idx;
  items.forEach((el, i) => el.classList.toggle("focused", i === idx));
  if (items[idx]) items[idx].focus({ preventScroll: true });
}
function _modalMove(modalId, dRow, dCol) {
  const items = _modalItems(modalId);
  if (!items.length) return;
  const cols = _MODAL_NAV[modalId].cols;
  let cur = _modalFocusIdx[modalId];
  if (cur == null || cur < 0) { _modalSetFocus(modalId, 0); return; }
  if (cols === 1) {
    _modalSetFocus(modalId, cur + dRow);
    return;
  }
  const row = Math.floor(cur / cols);
  const col = cur % cols;
  const rows = Math.ceil(items.length / cols);
  const newRow = ((row + dRow) % rows + rows) % rows;
  const newCol = ((col + dCol) % cols + cols) % cols;
  let newIdx = newRow * cols + newCol;
  if (newIdx >= items.length) newIdx = items.length - 1;
  _modalSetFocus(modalId, newIdx);
}
function _modalActivate(modalId) {
  const items = _modalItems(modalId);
  const idx = _modalFocusIdx[modalId];
  if (idx == null || idx < 0 || !items[idx]) return;
  items[idx].click();
}

// The widgets picker is structured row × {prev, cycle, toggle, next},
// so arrow nav is custom: ↑↓ moves between slots, ←→ cycles the
// widget at the focused slot, Enter toggles ON/OFF.
function _widgetsRows() {
  return [...document.querySelectorAll("#widgets-modal .widgets-row")];
}
let _widgetsRowIdx = 0;
function _widgetsFocusRow(idx) {
  const rows = _widgetsRows();
  if (!rows.length) { _widgetsRowIdx = -1; return; }
  idx = ((idx % rows.length) + rows.length) % rows.length;
  _widgetsRowIdx = idx;
  rows.forEach((r, i) => r.classList.toggle("focused", i === idx));
  const cycle = rows[idx] && rows[idx].querySelector(".widgets-cycle");
  if (cycle) cycle.focus({ preventScroll: true });
}
function _widgetsRowClick(selector) {
  const rows = _widgetsRows();
  const r = rows[_widgetsRowIdx];
  if (!r) return;
  const btn = r.querySelector(selector);
  if (btn && !btn.disabled) btn.click();
}

function _routeModalKey(e) {
  // Identify which modal is on top. The check order matches the
  // back-navigation chain so sub-modals win over the settings modal.
  const order = ["widgets-modal", "graph-modal", "network-modal", "containers-modal", "theme-modal", "layouts-modal", "settings-modal"];
  let active = null;
  for (const id of order) {
    const el = document.getElementById(id);
    if (el && el.classList.contains("show")) { active = id; break; }
  }
  if (!active) return;

  if (active === "widgets-modal") {
    if (e.key === "ArrowDown") { e.preventDefault(); _widgetsFocusRow(_widgetsRowIdx + 1); return; }
    if (e.key === "ArrowUp")   { e.preventDefault(); _widgetsFocusRow(_widgetsRowIdx - 1); return; }
    if (e.key === "ArrowLeft") { e.preventDefault(); _widgetsRowClick(".widgets-move:first-of-type"); return; }
    if (e.key === "ArrowRight"){ e.preventDefault(); _widgetsRowClick(".widgets-move:last-of-type"); return; }
    if (e.key === "Enter")     { e.preventDefault(); _widgetsRowClick(".widgets-toggle"); return; }
    return;
  }

  // Grid-style pickers (settings is single-column, others are grids).
  if (e.key === "ArrowDown")  { e.preventDefault(); _modalMove(active, +1,  0); return; }
  if (e.key === "ArrowUp")    { e.preventDefault(); _modalMove(active, -1,  0); return; }
  if (e.key === "ArrowRight") { e.preventDefault(); _modalMove(active,  0, +1); return; }
  if (e.key === "ArrowLeft")  { e.preventDefault(); _modalMove(active,  0, -1); return; }
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    if (_modalFocusIdx[active] == null || _modalFocusIdx[active] < 0) {
      _modalSetFocus(active, 0);
    } else {
      _modalActivate(active);
    }
    return;
  }
}

// Reset modal focus state whenever an open call runs so each
// re-entry starts at the top row instead of stale state from a
// previous session.
function _resetModalFocus(modalId) {
  _modalFocusIdx[modalId] = -1;
  const items = _modalItems(modalId);
  items.forEach((el) => el.classList.remove("focused"));
}
const _origOpenSettings = window.__kioskOpenSettings;
if (typeof _origOpenSettings === "function") {
  window.__kioskOpenSettings = function() {
    _origOpenSettings();
    _resetModalFocus("settings-modal");
  };
}
const _origOpenWidgets = window.__kioskOpenWidgets;
if (typeof _origOpenWidgets === "function") {
  window.__kioskOpenWidgets = function() {
    _origOpenWidgets();
    _widgetsRowIdx = -1;
    document.querySelectorAll("#widgets-modal .widgets-row").forEach((r) => r.classList.remove("focused"));
  };
}

// Unified keyboard router. Runs in the capture phase so it can
// short-circuit the per-modal Escape handlers above when the
// VIGOSK menu or help overlay is the layer that should respond.
function _anyPickerModalOpen() {
  return !!document.querySelector(".theme-modal.show");
}
function _vigoskMenuOpen() {
  const m = document.getElementById("vigosk-menu");
  return !!(m && m.classList.contains("show"));
}
function _vigoskHelpOpen() {
  const m = document.getElementById("vigosk-help");
  return !!(m && m.classList.contains("show"));
}

window.addEventListener("keydown", (e) => {
  // Don't capture keys when the user is typing into an input.
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || (e.target && e.target.isContentEditable)) return;

  // ── Help overlay layer: Escape returns to menu, anything else closes. ──
  if (_vigoskHelpOpen()) {
    if (e.key === "Escape") { e.preventDefault(); openVtermMenu(); return; }
    return;
  }

  // ── VIGOSK menu layer: arrow nav + Enter to activate. ──
  if (_vigoskMenuOpen()) {
    if (e.key === "Escape") {
      e.preventDefault(); closeVtermMenu(); return;
    }
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault(); _vigoskFocusAction(_vigoskActionIdx + 1); return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault(); _vigoskFocusAction(_vigoskActionIdx - 1); return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault(); _vigoskActivate(); return;
    }
    return;
  }

  // ── Picker/settings modal layer ──
  if (_anyPickerModalOpen()) {
    _routeModalKey(e);
    return;
  }

  // ── Kiosk live layer: all global shortcuts ──
  // Lowercase EVERY key (Escape, ArrowRight, single letters) so the
  // switch below stays case-insensitive — the earlier "k.length===1"
  // guard left "Escape" capitalised and silently fell through.
  const lower = (typeof e.key === "string") ? e.key.toLowerCase() : "";
  switch (lower) {
    case "escape": e.preventDefault(); openVtermMenu(); break;
    case "s": e.preventDefault(); if (window.__kioskOpenSettings) window.__kioskOpenSettings(); break;
    case "w": e.preventDefault(); if (window.__kioskOpenWidgets)  window.__kioskOpenWidgets();  break;
    case "l": e.preventDefault(); if (window.__kioskOpenLayouts)  window.__kioskOpenLayouts();  break;
    case "g": e.preventDefault(); if (typeof openGraphModal === "function") openGraphModal();   break;
    case "t": e.preventDefault(); if (typeof openThemeModal === "function") openThemeModal();   break;
    case "a": e.preventDefault(); if (typeof cycleTheme === "function") cycleTheme(-1); break;
    case "d": e.preventDefault(); if (typeof cycleTheme === "function") cycleTheme(+1); break;
    case "?": e.preventDefault(); openVtermHelp(); break;
    case "1": e.preventDefault(); applyLayout("default");   break;
    case "2": e.preventDefault(); applyLayout("gauges");    break;
    case "3": e.preventDefault(); applyLayout("heatmap");   break;
    case "4": e.preventDefault(); applyLayout("flowstrip"); break;
    case "5": e.preventDefault(); applyLayout("minimal");   break;
    case "6": e.preventDefault(); applyLayout("hub");       break;
    case "7": e.preventDefault(); applyLayout("hubcards");  break;
    case "8": e.preventDefault(); applyLayout("fleet");     break;
    case "9": e.preventDefault(); applyLayout("hubfleet");  break;
    case "0": e.preventDefault(); applyLayout("ambient");   break;
    case "p": e.preventDefault(); if (window.__kioskPerf) window.__kioskPerf.toggle(); break;
    case "v":
      if (currentLayout === "fleet" && typeof window.__kioskFleetCycleView === "function") {
        e.preventDefault(); window.__kioskFleetCycleView();
      }
      break;
  }
}, true);

