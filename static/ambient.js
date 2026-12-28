"use strict";

// ══════════════════════════════════════════════════════════════════
// AMBIENT layout (key 0) — full-screen generative scenes.
// ──────────────────────────────────────────────────────────────────
// One canvas, several scenes. Each scene is a plain object:
//   init(w, h)            build geometry for the current size
//   frame(ctx, dt, t)     draw one frame (dt seconds, t = clock seconds)
//   stir(x, y, vx, vy, down)  pointer moved (canvas px, px/s); `down`
//                         is false for mouse hover, true while dragging
//   tap(x, y)             short tap / click
//   pinch(r, x, y, twist, dx, dy) / wheel(r, x, y)  optional zoom by
//                         ratio r about (x, y); pinch also gets the
//                         two-finger twist (rad) and midpoint movement
//   reset()               optional, for a RESET VIEW button in the HUD
//   hud()                 HTML for the overlay (called ~1 Hz; esc() any
//                         server strings)
//   enter() / leave()     optional lifecycle hooks (start/stop polling)
//   palette()             optional, rebuild cached art on theme change
//   action(name)          optional, a HUD button with data-amb-action
//   fps                   optional ceiling for scenes that need less
//   release               true: init() runs again on every visit, and
//                         free() drops caches when the scene is left
//   trails                informational: the scene fades its own canvas
//                         instead of clearing it — each frame() owns that
// More scenes live in ambient-live.js and ambient-crew.js: each pushes a
// factory onto window.__ambientScenes that gets the shared KIT below.
// The loop only runs while data-layout="ambient" and the tab is
// visible, so the other layouts pay nothing for this file.
// Scenes read live numbers from the same /api/stats tick as every
// other layout (wrapped layoutOnTick below), and THREATS polls
// /api/threats while it is on screen.
// ══════════════════════════════════════════════════════════════════
(() => {
  const root = document.getElementById("layout-ambient");
  const canvas = document.getElementById("ambient-canvas");
  if (!root || !canvas) return;
  const ctx = canvas.getContext("2d", { alpha: false });
  // Transparent layer for markers that move over a trails scene (FLOW's
  // nodes) — cleared every frame it's used, so labels never smear.
  const overEl = document.createElement("canvas");
  overEl.className = "amb-over";
  canvas.after(overEl);
  const octx = overEl.getContext("2d");
  let overDirty = false;
  function overlay() { octx.clearRect(0, 0, W, H); overDirty = true; return octx; }
  function clearOverlay() { if (overDirty) { octx.clearRect(0, 0, W, H); overDirty = false; } }
  const hudEl = document.getElementById("ambient-hud");
  const dockEl = document.getElementById("ambient-dock");
  const html = document.documentElement;

  // ── Small utilities ─────────────────────────────────────────────
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

  function parseColor(str, fallback) {
    const s = (str || "").trim();
    let m = /^#([0-9a-f]{3,8})$/i.exec(s);
    if (m) {
      let h = m[1];
      if (h.length <= 4) h = h.split("").map((c) => c + c).join("");
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    m = /rgba?\(([^)]+)\)/i.exec(s);
    if (m) return m[1].split(/[ ,/]+/).slice(0, 3).map(Number);
    return fallback;
  }

  // Theme palette — re-read whenever data-theme changes.
  let PAL = {};
  let FONT = "monospace";
  function readPalette() {
    const cs = getComputedStyle(html);
    const g = (n, f) => parseColor(cs.getPropertyValue(n), f);
    PAL = {
      bg: g("--bg", [6, 5, 4]), fg: g("--fg", [235, 229, 214]), bright: g("--fg-bright", [255, 255, 255]),
      dim: g("--dim", [148, 143, 128]), grid: g("--grid", [26, 23, 20]),
      accent: g("--accent", [0, 255, 200]), warn: g("--warn", [240, 216, 160]),
      crit: g("--crit", [240, 168, 160]), good: g("--good", [120, 255, 160]),
    };
    PAL.light = (PAL.bg[0] * 0.299 + PAL.bg[1] * 0.587 + PAL.bg[2] * 0.114) > 140;
    PAL.ice = g("--accent-2", PAL.fg);
    PAL.deep = g("--accent-3", PAL.accent);
    PAL.tints = [PAL.accent, PAL.ice, PAL.good, PAL.warn, PAL.crit, PAL.fg];
    FONT = getComputedStyle(document.body).fontFamily || "monospace";
    PAL.paper = rgba(PAL.bg, 1);
    halos.clear();
    buildHeat();
  }
  const glow = () => (PAL.light ? "source-over" : "lighter");

  // Usage → colour. Idle reads as the theme's cool ink, half a core as
  // its warning tone, and a whole core (or more) as red. Themes whose
  // crit/warn tones aren't really colours (wireframe, e-ink) fall back to
  // a true red/amber so a hot process is never ambiguous. Ramps are
  // quantised so halo() can cache one sprite per step.
  const HEAT_STEPS = 16;
  let HEAT = [], HEAT_WHITE = [];
  function buildHeat() {
    const sat = (c) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
    PAL.hot = sat(PAL.crit) > 90 ? PAL.crit : PAL.light ? [196, 28, 40] : [255, 66, 74];
    PAL.warm = sat(PAL.warn) > 60 ? PAL.warn : PAL.light ? [184, 112, 0] : [255, 178, 52];
    const ramp = (cool) => Array.from({ length: HEAT_STEPS }, (_, i) => {
      const t = i / (HEAT_STEPS - 1);
      return t < 0.5 ? mix(cool, PAL.warm, t * 2) : mix(PAL.warm, PAL.hot, (t - 0.5) * 2);
    });
    HEAT = ramp(PAL.accent);
    PAL.idle = mix(PAL.dim, PAL.bg, 0.35);
    HEAT_WHITE = ramp(PAL.light ? PAL.fg : PAL.bright);
    // Eight categorical hues for TESSERACT's cells, spun from the theme
    // accent so every theme gets its own family; deeper on paper themes.
    const [r, g, b] = PAL.accent.map((v) => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    let hue = 0;
    if (mx !== mn) hue = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4;
    PAL.cells = Array.from({ length: 8 }, (_, i) => hsl(((hue * 60 + i * 45) % 360 + 360) % 360, 0.72, PAL.light ? 0.4 : 0.64));
  }
  function hsl(h, s, l) {
    const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0) * 255, f(8) * 255, f(4) * 255].map(Math.round);
  }
  // cpu is psutil-style: 100 = one full core.
  const heatOf = (cpu) => clamp(cpu / 100, 0, 1) ** 0.75;
  const heatIdx = (cpu) => Math.round(heatOf(cpu) * (HEAT_STEPS - 1));
  const heatKey = (ramp, lo = "idle", hi = "1 core") =>
    `<div class="amb-heatkey"><span>${lo}</span><i style="background:linear-gradient(90deg,${[0, 5, 10, 15].map((i) => rgba(ramp[i], 1)).join(",")})"></i><span>${hi}</span></div>`;

  // Cache the light falloff once per tint. On paper this is a wash of ink.
  const halos = new Map();
  function halo(c, col, x, y, r, alpha) {
    let img = halos.get(col);
    if (!img) {
      img = document.createElement("canvas"); img.width = img.height = 96;
      const b = img.getContext("2d"), g = b.createRadialGradient(48, 48, 0, 48, 48, 48);
      g.addColorStop(0, rgba(col, 1)); g.addColorStop(0.18, rgba(col, 0.55));
      g.addColorStop(0.5, rgba(col, 0.15)); g.addColorStop(1, rgba(col, 0));
      b.fillStyle = g; b.fillRect(0, 0, 96, 96);
      halos.set(col, img);
    }
    c.globalAlpha = alpha * (PAL.light ? 0.48 : 1);
    c.drawImage(img, x - r, y - r, 2 * r, 2 * r);
    c.globalAlpha = 1;
  }

  // Match CSS rgba's 8-bit alpha without reparsing a colour per point.
  const opacity = (a) => Math.min(255, Math.round(a * 255)) / 255;
  const ink = (col) => col.ink || (col.ink = rgba(col, 1));
  function dot(c, x, y, r, col, alpha) {
    c.fillStyle = ink(col); c.globalAlpha = opacity(alpha);
    c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
    c.globalAlpha = 1;
  }

  // Monotone chain on projected nodes. The previous frame's order
  // needs only a few swaps, and the firing pool keeps its own order.
  const cross = (o, a, b) => (a.sx - o.sx) * (b.sy - o.sy) - (a.sy - o.sy) * (b.sx - o.sx);
  function hull(pts, out) {
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      let j = i;
      while (j && (pts[j - 1].sx > p.sx || (pts[j - 1].sx === p.sx && pts[j - 1].sy > p.sy))) {
        pts[j] = pts[j - 1]; j--;
      }
      pts[j] = p;
    }
    let n = 0;
    for (const p of pts) {
      while (n >= 2 && cross(out[n - 2], out[n - 1], p) <= 0) n--;
      out[n++] = p;
    }
    const lower = n;
    for (let i = pts.length - 2; i >= 0; i--) {
      const p = pts[i];
      while (n > lower && cross(out[n - 2], out[n - 1], p) <= 0) n--;
      out[n++] = p;
    }
    return n - 1;
  }

  function clear(c) {
    c.fillStyle = PAL.paper; c.fillRect(0, 0, W, H);
  }

  function heading(name, badge = "") {
    return `<div class="amb-title">${name} ${badge}</div>`;
  }

  // Live stats from the shared /api/stats tick.
  let STATS = null;
  const _prevTick = window.layoutOnTick;
  window.layoutOnTick = function (s, sm) {
    if (typeof _prevTick === "function") _prevTick(s, sm);
    if (s && !s.loading) { STATS = s; statsAt = performance.now(); }
  };

  // ── Eased telemetry for the art ─────────────────────────────────
  // Samples arrive about once a second; frames far more often. LIVE holds
  // smoothed 0..1 levels that glide between samples, so scenes never poll
  // or jump. When samples stop, levels sink to zero and `ok` turns false.
  let statsAt = -1e9;
  const LIVE = { ok: false, cpu: 0, gpu: 0, mem: 0, read: 0, write: 0, disk: 0, rx: 0, tx: 0, net: 0 };
  // Rates span bytes to gigabytes: 10 KB/s ≈ 0.07, 1 MB/s ≈ 0.45, 100 MB/s ≈ 0.89.
  const rateLevel = (v) => clamp(Math.log10(1 + (v || 0) / 1e4) / 4.5, 0, 1);
  function easeLive(dt) {
    const s = STATS, ok = !!s && performance.now() - statsAt < 10000;
    const k = 1 - Math.exp(-dt * 1.4), go = (key, v) => { LIVE[key] += ((ok && v ? v : 0) - LIVE[key]) * k; };
    LIVE.ok = ok;
    if (!s) return;
    const d = s.disk || {}, n = s.net || {};
    go("cpu", clamp((s.cpu?.avg || 0) / 100, 0, 1)); go("gpu", s.gpu?.available ? clamp((s.gpu.busy || 0) / 100, 0, 1) : 0);
    go("mem", clamp((s.mem?.percent || 0) / 100, 0, 1));
    go("read", rateLevel(d.read_rate)); go("write", rateLevel(d.write_rate)); go("disk", rateLevel((d.read_rate || 0) + (d.write_rate || 0)));
    go("rx", rateLevel(n.rx)); go("tx", rateLevel(n.tx)); go("net", rateLevel((n.rx || 0) + (n.tx || 0)));
  }

  // ── Live process groups (/api/procs) ────────────────────────────
  // Per-name groups ranked by usage on the server (all "chromium"
  // workers are one row). Polled only while a process-driven scene is
  // on screen; `hist` keeps a short CPU trace per name for the card.
  const PROCS = { groups: [], byName: new Map(), rows: [], ncpu: 1, memTotal: 0, ts: 0, hist: new Map() };
  let procTimer = 0, procAll = false, procRequest;
  async function pollProcs() {
    if (procRequest) return;
    procRequest = new AbortController();
    const { signal } = procRequest;
    try {
      const d = await (await fetch(procAll ? "api/procs?all=1" : "api/procs", { cache: "no-store", signal })).json();
      if (signal.aborted || !d || !Array.isArray(d.groups)) return;
      PROCS.rows = Array.isArray(d.procs) ? d.procs : [];
      PROCS.groups = d.groups; PROCS.ncpu = d.ncpu || 1; PROCS.memTotal = d.mem_total || 0; PROCS.ts = d.ts || Date.now();
      PROCS.byName = new Map(d.groups.map((g) => [g.name, g]));
      for (const g of d.groups) {
        let h = PROCS.hist.get(g.name);
        if (!h) PROCS.hist.set(g.name, (h = []));
        h.push(g.cpu); if (h.length > 60) h.shift();
      }
      if (PROCS.hist.size > 160) for (const k of PROCS.hist.keys()) if (!PROCS.byName.has(k)) PROCS.hist.delete(k);
    } catch (e) { /* keep the last good list */ }
    finally { if (!signal.aborted) procRequest = null; }
  }
  // `all` also fetches individual processes (up to 400) for TESSERACT.
  function procsOn(on, all) {
    procRequest?.abort(); procRequest = null;
    clearInterval(procTimer); procTimer = 0; procAll = !!all;
    if (on) { pollProcs(); procTimer = setInterval(pollProcs, 2000); }
  }

  // Fixed slots (brain regions, flow emitters) with sticky owners: a
  // process keeps its place while it stays in the top list, and a newly
  // ranked one takes the free slot that `prefer` lists first.
  class SlotMap {
    constructor(k, prefer) {
      this.slots = Array.from({ length: k }, () => ({ name: null, cpu: 0, mem: 0 }));
      this.prefer = prefer || this.slots.map((_, i) => i);
      this.ts = 0;
    }
    update(dt) {
      if (PROCS.ts !== this.ts) {
        this.ts = PROCS.ts;
        const top = PROCS.groups.slice(0, this.slots.length).map((g) => g.name);
        const keep = new Set(top);
        for (const s of this.slots) if (s.name && !keep.has(s.name)) s.name = null;
        const owned = new Set(this.slots.map((s) => s.name).filter(Boolean));
        const free = this.prefer.filter((i) => !this.slots[i].name);
        for (const name of top) if (!owned.has(name) && free.length) { const s = this.slots[free.shift()]; s.name = name; s.cpu = 0; }
      }
      // Ease toward the live numbers so colours breathe, not flicker.
      const k = 1 - Math.exp(-dt * 2.5);
      for (const s of this.slots) {
        const g = s.name && PROCS.byName.get(s.name);
        s.cpu = lerp(s.cpu, g ? g.cpu : 0, k); s.mem = g ? g.mem : 0;
      }
    }
  }

  // Detail card for one process group — opened by tapping a region,
  // stream or column; refreshed with the HUD while it stays open.
  const card = { name: null, at: 0, html: null };   // html: a scene's own card
  const cardEl = document.createElement("div");
  cardEl.className = "amb-card"; cardEl.hidden = true;
  root.appendChild(cardEl);
  function openCard(name, html) { card.html = html || null; card.name = name; card.at = performance.now(); renderCard(); }
  function closeCard() { card.name = null; cardEl.hidden = true; }
  function renderCard() {
    if (!card.name) return;
    if (performance.now() - card.at > 20000) { closeCard(); return; }
    if (card.html) {
      cardEl.innerHTML = `<button class="amb-card-x" data-amb-action="close-card" aria-label="Close">×</button>${card.html()}`;
      cardEl.hidden = false; return;
    }
    const g = PROCS.byName.get(card.name), hist = PROCS.hist.get(card.name) || [];
    const col = g ? HEAT[heatIdx(g.cpu)] : PAL.dim;
    const mb = g && PROCS.memTotal ? (g.mem / 100) * PROCS.memTotal / 1048576 : 0;
    const max = Math.max(100, ...hist);
    const pts = hist.map((v, i) => `${(i / Math.max(1, hist.length - 1) * 100).toFixed(1)},${(30 - v / max * 28).toFixed(1)}`).join(" ");
    cardEl.innerHTML = `<button class="amb-card-x" data-amb-action="close-card" aria-label="Close">×</button>
      <div class="amb-cap">PROCESS</div>
      <div class="amb-card-name" style="color:${rgba(col, 1)}">${esc(card.name)}</div>
      ${g ? `<div class="amb-card-row"><span>CPU</span><b>${g.cpu.toFixed(1)}%</b><span class="amb-dim">${(g.cpu / PROCS.ncpu).toFixed(1)}% of ${PROCS.ncpu} cores</span></div>
      <div class="amb-card-meter"><i style="width:${(heatOf(g.cpu) * 100).toFixed(0)}%;background:${rgba(col, 1)}"></i></div>
      <div class="amb-card-row"><span>MEM</span><b>${g.mem.toFixed(1)}%</b><span class="amb-dim">${mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : mb.toFixed(0) + " MB"}</span></div>
      <div class="amb-card-row"><span>PROCS</span><b>${g.n}</b><span class="amb-dim">pid ${g.pids.map((x) => esc(x)).join(" ")}</span></div>
      <div class="amb-card-row"><span>USER</span><b>${g.users.map((u) => esc(u)).join(", ") || "—"}</b><span></span></div>
      ${hist.length > 1 ? `<svg class="amb-spark" viewBox="0 0 100 30" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${rgba(col, 1)}" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg>` : ""}`
      : `<div class="amb-sub">no longer among the busiest processes</div>`}`;
    cardEl.hidden = false;
  }

  // ── 3D simplex noise (Gustavson), seeded once ───────────────────
  const noise3 = (() => {
    const g = [[1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],[1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],[0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1]];
    const p = new Uint8Array(512);
    const base = Array.from({ length: 256 }, (_, i) => i).sort(() => Math.random() - 0.5);
    for (let i = 0; i < 512; i++) p[i] = base[i & 255];
    const F3 = 1 / 3, G3 = 1 / 6;
    function corner(x, y, z, index) {
      let t = 0.6 - x * x - y * y - z * z;
      if (t <= 0) return 0;
      t *= t;
      const v = g[index % 12];
      return t * t * (v[0] * x + v[1] * y + v[2] * z);
    }
    return (x, y, z) => {
      const s = (x + y + z) * F3;
      const i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s);
      const t = (i + j + k) * G3;
      const x0 = x - i + t, y0 = y - j + t, z0 = z - k + t;
      let i1, j1, k1, i2, j2, k2;
      if (x0 >= y0) {
        if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
        else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
        else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
      } else {
        if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
        else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
        else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
      }
      const ii = i & 255, jj = j & 255, kk = k & 255;
      return 32 * (
        corner(x0, y0, z0, p[ii + p[jj + p[kk]]]) +
        corner(x0 - i1 + G3, y0 - j1 + G3, z0 - k1 + G3, p[ii + i1 + p[jj + j1 + p[kk + k1]]]) +
        corner(x0 - i2 + 2 * G3, y0 - j2 + 2 * G3, z0 - k2 + 2 * G3, p[ii + i2 + p[jj + j2 + p[kk + k2]]]) +
        corner(x0 - 0.5, y0 - 0.5, z0 - 0.5, p[ii + 1 + p[jj + 1 + p[kk + 1]]])
      );
    };
  })();

  // ── Coarse velocity grid — the "fluid" your finger stirs ────────
  // Semi-Lagrangian self-advection + blur + decay. No pressure solve:
  // it doesn't need to be physically right, just to swirl and linger.
  class Fluid {
    constructor(cols, rows) {
      this.still = true;  // untouched pointer grids stay at zero
      this.c = cols; this.r = rows;
      const n = cols * rows;
      this.u = new Float32Array(n); this.v = new Float32Array(n);
      this.u2 = new Float32Array(n); this.v2 = new Float32Array(n);
    }
    inject(nx, ny, vx, vy, rad) {
      this.still = false;
      const { c, r } = this;
      const cx = nx * (c - 1), cy = ny * (r - 1), rr = rad * c;
      const x0 = Math.max(0, Math.floor(cx - rr)), x1 = Math.min(c - 1, Math.ceil(cx + rr));
      const y0 = Math.max(0, Math.floor(cy - rr)), y1 = Math.min(r - 1, Math.ceil(cy + rr));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const d2 = ((x - cx) ** 2 + (y - cy) ** 2) / (rr * rr);
        if (d2 > 1) continue;
        const w = (1 - d2) ** 2, k = y * c + x;
        this.u[k] += vx * w; this.v[k] += vy * w;
      }
    }
    sample(nx, ny, out) {
      if (this.still) { out[0] = out[1] = 0; return; }
      this._sample(nx * (this.c - 1), ny * (this.r - 1), out);
    }
    _sample(fx, fy, out) {
      const { c, r, u, v } = this;
      fx = clamp(fx, 0, c - 1.001); fy = clamp(fy, 0, r - 1.001);
      const x = fx | 0, y = fy | 0, tx = fx - x, ty = fy - y, k = y * c + x;
      out[0] = lerp(lerp(u[k], u[k + 1], tx), lerp(u[k + c], u[k + c + 1], tx), ty);
      out[1] = lerp(lerp(v[k], v[k + 1], tx), lerp(v[k + c], v[k + c + 1], tx), ty);
    }
    step(dt) {
      if (this.still) return;
      const { c, r, u, v, u2, v2 } = this;
      for (let y = 0; y < r; y++) for (let x = 0; x < c; x++) {
        const k = y * c + x;
        this._sample(x - u[k] * dt * (c - 1), y - v[k] * dt * (r - 1), tmp2);
        u2[k] = tmp2[0]; v2[k] = tmp2[1];
      }
      const decay = Math.exp(-dt * 0.8);
      for (let y = 0; y < r; y++) for (let x = 0; x < c; x++) {
        const k = y * c + x;
        const l = x > 0 ? k - 1 : k, rt = x < c - 1 ? k + 1 : k, up = y > 0 ? k - c : k, dn = y < r - 1 ? k + c : k;
        u[k] = (u2[k] * 4 + u2[l] + u2[rt] + u2[up] + u2[dn]) / 8 * decay;
        v[k] = (v2[k] * 4 + v2[l] + v2[rt] + v2[up] + v2[dn]) / 8 * decay;
      }
    }
  }

  // U scales line weights and halos with the short side.
  let W = 0, H = 0, DPR = 1, U = 1;
  const tmp2 = [0, 0];
  // Finger/mouse currently down on the canvas (scenes reveal extra
  // detail while you press); `at` = last change, for fades.
  const press = { on: false, at: 0 };

  // ══════════════════════════════════════════════════════════════
  // NEURAL — a brain made of graph nodes. Synapses fire along the
  // edges (rate follows CPU load); drag to push the nodes around.
  // ══════════════════════════════════════════════════════════════
  const neural = (() => {
    const nodes = [], edges = [], pulses = [];
    let backdrop, fluid, scale = 1, cx = 0, cy = 0, spawnAcc = 0;
    let hover = -1, focus = 0, yaw = 0, tilt = 0, aimX = 0, aimY = 0;
    // Sagittal outline, facing right. Seed the rim and folds first so
    // even a sparse graph keeps the cleft above the cerebellum.
    const cortex = [
      [-0.96,0.08],[-0.97,-0.05],[-0.9,-0.23],[-0.8,-0.35],[-0.76,-0.35],[-0.7,-0.45],[-0.54,-0.54],
      [-0.46,-0.55],[-0.34,-0.64],[-0.16,-0.68],[-0.09,-0.66],[0.03,-0.7],[0.22,-0.69],[0.28,-0.65],
      [0.4,-0.65],[0.59,-0.57],[0.72,-0.44],[0.78,-0.43],[0.91,-0.27],[0.98,-0.09],[0.96,0.03],
      [0.9,0.14],[0.79,0.2],[0.64,0.17],[0.55,0.11],[0.49,0.23],[0.46,0.33],[0.34,0.39],[0.18,0.36],
      [0.05,0.29],[-0.13,0.3],[-0.25,0.22],[-0.48,0.16],[-0.65,0.23],[-0.8,0.28],[-0.92,0.22],
    ];
    const rear = [[-0.79,0.34],[-0.6,0.26],[-0.47,0.23],[-0.29,0.29],[-0.24,0.42],[-0.38,0.54],[-0.59,0.56],[-0.74,0.49]];
    const stem = [[-0.21,0.27],[0.03,0.31],[0.03,0.42],[-0.09,0.55],[-0.14,0.77],[-0.25,0.73],[-0.21,0.53],[-0.14,0.41]];
    const folds = [
      [[-0.13,-0.61],[-0.01,-0.49],[-0.06,-0.37],[0.07,-0.26],[0.1,-0.15]],
      [[-0.49,-0.14],[-0.31,-0.05],[-0.21,-0.08],[-0.04,0.04],[0.22,0.02],[0.46,0.09]],
      [[0.32,-0.57],[0.25,-0.43],[0.35,-0.32],[0.54,-0.35],[0.68,-0.25]],
      [[-0.75,-0.03],[-0.59,-0.16],[-0.59,-0.29],[-0.44,-0.39]],
    ];
    function inside(path, x, y) {
      let yes = false;
      for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
        const [a, b] = path[i], [u, v] = path[j];
        if ((b > y) !== (v > y) && x < a + (u - a) * (y - b) / (v - b)) yes = !yes;
      }
      return yes;
    }

    function build() {
      const add = (x, y, part, rim) => {
        const lobe = part || (y > -0.03 + x * 0.16 ? 3 : x > y * -0.24 ? 0 : x < -0.56 ? 2 : 1);
        const z = Math.sqrt(Math.max(0, 1 - x * x - ((y + 0.12) / 0.65) ** 2));
        nodes.push({ hx: x, hy: y, x, y, sx: 0, sy: 0, vx: 0, vy: 0, lobe, part, rim,
          z: rim ? 0 : (z * rand(-0.25, 0.55) + rand(-0.06, 0.06)), flash: 0, near: 0, adj: [], ph: rand(0, TAU) });
        return nodes.length - 1;
      };
      const link = (a, b, rim = false) => {
        if (a.adj.includes(b)) return;
        edges.push({ a, b, rim }); a.adj.push(b); b.adj.push(a);
      };
      for (const path of [cortex, rear, stem, ...folds]) {
        const part = path === rear ? 4 : path === stem ? 5 : 0, loop = !folds.includes(path);
        const start = nodes.length;
        for (let i = 0; i < path.length; i++) {
          const [x, y] = path[i], [u, v] = path[(i + 1) % path.length];
          const count = !loop && i === path.length - 1 ? 1 : Math.ceil(Math.hypot(x - u, y - v) / 0.095);
          for (let j = 0; j < count; j++) {
            const k = add(lerp(x, u, j / count), lerp(y, v, j / count), part, loop);
            if (k > start) link(nodes[k - 1], nodes[k], true);
          }
        }
        if (loop) link(nodes[start], nodes[nodes.length - 1], true);
      }
      for (let tries = 0; nodes.length < 380 && tries < 20000; tries++) {
        const x = rand(-1, 1), y = rand(-0.7, 0.77);
        const part = inside(cortex, x, y) ? 0 : inside(rear, x, y) ? 4 : inside(stem, x, y) ? 5 : -1;
        if (part < 0 || nodes.some((n) => (n.x - x) ** 2 + (n.y - y) ** 2 < 0.052 ** 2)) continue;
        add(x, y, part, false);
      }
      for (const a of nodes) {
        const distance = (b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        const near = nodes.filter((b) => a !== b && a.part === b.part).sort((b, d) => distance(b) - distance(d));
        for (let i = 0; i < 4; i++) if (distance(near[i]) < 0.18 ** 2) link(a, near[i]);
        if (near.length > 24 && Math.random() < 0.55) link(a, near[Math.floor(rand(6, 24))]);
        if (a.part && a.y < 0.35) {
          const bridge = nodes.find((b) => b.part === 0 && distance(b) < 0.12 ** 2);
          if (bridge) link(a, bridge);
        }
      }
    }

    function nearest(x, y, radius) {
      let best = -1, bd = radius * radius;
      nodes.forEach((n, i) => {
        const d = (n.sx - x) ** 2 + (n.sy - y) ** 2;
        if (d < bd) { bd = d; best = i; }
      });
      return best;
    }

    // Refractory nodes break feedback loops. Signals travel a roughly
    // constant distance per second even on long association fibres.
    function fire(a, energy, from) {
      a.flash = energy;
      for (const b of a.adj) {
        if (pulses.length >= 180) break;
        if (b === from || b.flash > 0.18 || (from && Math.random() > energy * 0.32)) continue;
        const dur = 0.11 + Math.hypot(a.x - b.x, a.y - b.y) * 1.7;
        pulses.push({ a, b, t: 0, dur, energy: energy * 0.79 });
      }
    }

    // ── Process regions ────────────────────────────────────────────
    // The brain is cut into one Voronoi region per busy process group
    // (10–36, whatever this machine has). Seeds come from farthest-point
    // sampling so regions are even; the biggest free region goes to the
    // busiest newcomer. Region colour = that process's CPU heat.
    let map = null, regions = [], hoverSlot = -1;
    const groups = new Map(), outline = [];
    function partition(k) {
      const seeds = [nodes.reduce((b, n) => (n.hx ** 2 + n.hy ** 2 < b.hx ** 2 + b.hy ** 2 ? n : b))];
      const dist = nodes.map((n) => (n.hx - seeds[0].hx) ** 2 + (n.hy - seeds[0].hy) ** 2);
      while (seeds.length < k) {
        let far = 0;
        for (let i = 1; i < nodes.length; i++) if (dist[i] > dist[far]) far = i;
        const f = nodes[far]; seeds.push(f);
        nodes.forEach((n, i) => { dist[i] = Math.min(dist[i], (n.hx - f.hx) ** 2 + (n.hy - f.hy) ** 2); });
      }
      regions = seeds.map(() => ({ nodes: [], r: 0, sx: 0, sy: 0, heat: 0, col: null }));
      for (const n of nodes) {
        let best = 0, bd = Infinity;
        seeds.forEach((sd, i) => { const d = (n.hx - sd.hx) ** 2 + (n.hy - sd.hy) ** 2; if (d < bd) { bd = d; best = i; } });
        n.slot = best; regions[best].nodes.push(n);
      }
      for (const r of regions) {
        r.sorted = r.nodes.slice();
        r.hx = r.nodes.reduce((a, n) => a + n.hx, 0) / r.nodes.length;
        r.hy = r.nodes.reduce((a, n) => a + n.hy, 0) / r.nodes.length;
        r.r = Math.sqrt(r.nodes.reduce((a, n) => a + (n.hx - r.hx) ** 2 + (n.hy - r.hy) ** 2, 0) / r.nodes.length);
      }
      const bySize = regions.map((r, i) => i).sort((a, b) => regions[b].nodes.length - regions[a].nodes.length);
      map = new SlotMap(k, bySize);
    }
    const slotOf = (n) => (map && n.slot != null ? map.slots[n.slot] : null);
    const colOf = (n) => map ? regions[n.slot].col : PAL.tints[n.lobe];

    // Only palette changes and heat step crossings affect edge batches.
    function groupEdges() {
      groups.clear();
      for (const e of edges) {
        const same = map && e.a.slot === e.b.slot;
        if (map && !same && !e.rim) continue;
        const key = same ? colOf(e.a) : e.rim ? PAL.ice : PAL.tints[e.a.lobe];
        let list = groups.get(key);
        if (!list) groups.set(key, (list = []));
        list.push(e);
      }
    }

    return {
      label: "NEURAL",
      enter() { procsOn(true); },
      leave() { procsOn(false); },
      init(w, h) {
        if (!nodes.length) build();
        groups.clear();
        scale = Math.min(w / 2.24, h / 1.77); cx = w / 2; cy = h / 2 - scale * 0.025;
        fluid = new Fluid(48, clamp(Math.round(48 * h / w), 20, 96));
        backdrop = document.createElement("canvas"); backdrop.width = w; backdrop.height = h;
        const b = backdrop.getContext("2d", { alpha: false });
        clear(b);
        halo(b, PAL.deep, cx, cy, scale * 1.45, 0.14);
      },
      stir(x, y, vx, vy) {
        fluid.inject(x / W, y / H, clamp(vx / W, -2, 2), clamp(vy / H, -2, 2), 0.26 * scale / W);
        hover = nearest(x, y, Math.max(24 * DPR, scale * 0.07)); focus = 1.6;
        hoverSlot = hover >= 0 && map ? nodes[hover].slot : -1;
        aimX = x / W - 0.5; aimY = y / H - 0.5;
      },
      tap(x, y) {
        const i = nearest(x, y, scale * 0.16);
        if (i < 0) { closeCard(); return; }
        // Taps only inspect — no cascade or camera lurch, so it stays calm.
        hover = i;
        const sl = slotOf(nodes[i]);
        if (sl && sl.name) openCard(sl.name); else closeCard();
      },
      frame(c, dt, t) {
        fluid.step(dt);
        if (!map && PROCS.groups.length) partition(clamp(PROCS.groups.length, 10, 36));
        if (map) map.update(dt);

        // Each region fires in proportion to its own CPU; a quiet
        // machine still ticks over so the brain never looks dead.
        let total = 0, regroup = !groups.size;
        for (let i = 0; i < regions.length; i++) {
          const r = regions[i], sl = map.slots[i];
          r.sx = r.sy = 0;
          r.heat = sl.name ? heatOf(sl.cpu) : 0;
          const col = sl.name ? HEAT[Math.round(r.heat * (HEAT_STEPS - 1))] : PAL.idle;
          if (col !== r.col) { r.col = col; regroup = true; }
          if (sl.name) total += Math.min(sl.cpu, 200) + 1.5;
        }
        if (regroup) groupEdges();
        const cpu = STATS && STATS.cpu ? STATS.cpu.avg : 15;
        spawnAcc += dt * (map ? 1.4 + total * 0.045 : 1.6 + cpu * 0.055);
        while (spawnAcc >= 1) {
          spawnAcc--;
          if (map && total > 0) {
            let r = Math.random() * total, i = 0;
            for (; i < map.slots.length; i++) { const sl = map.slots[i]; if (sl.name) { r -= Math.min(sl.cpu, 200) + 1.5; if (r <= 0) break; } }
            const pool = regions[Math.min(i, regions.length - 1)].nodes;
            fire(pool[(Math.random() * pool.length) | 0], 0.92);
          } else fire(nodes[(Math.random() * nodes.length) | 0], 0.92);
        }
        focus = Math.max(0, focus - dt);
        const f = Math.min(1, focus * 2), target = nodes[hover];
        yaw = lerp(yaw, 0.115 * Math.sin(t * 0.31) + f * aimX * 0.26, 1 - Math.exp(-dt * 3));
        tilt = lerp(tilt, 0.065 * Math.cos(t * 0.23) + f * aimY * 0.18, 1 - Math.exp(-dt * 3));

        // Spring home through the fluid, then project once per node.
        const damp = Math.exp(-dt * 4), turn = Math.cos(yaw);
        const flashDecay = Math.exp(-dt * 2.4);
        for (const n of nodes) {
          fluid.sample(n.sx / W, n.sy / H, tmp2);
          const hx = n.hx + noise3(n.hx * 2, n.hy * 2, t * 0.1) * 0.023;
          const hy = n.hy + noise3(n.hx * 2 + 9, n.hy * 2, t * 0.1) * 0.023;
          n.vx = (n.vx + ((hx - n.x) * 13 + clamp(tmp2[0] * W / scale, -4, 4) * 4) * dt) * damp;
          n.vy = (n.vy + ((hy - n.y) * 13 + clamp(tmp2[1] * H / scale, -4, 4) * 4) * dt) * damp;
          n.x += n.vx * dt; n.y += n.vy * dt;
          n.sx = cx + (n.x * turn + n.z * yaw) * scale;
          n.sy = cy + (n.y + n.z * tilt) * scale;
          n.flash *= flashDecay;
          n.near = f && target && (target === n || target.adj.includes(n)) ? f : 0;
          const region = regions[n.slot];
          if (region && region.heat > 0.05) { region.sx += n.sx; region.sy += n.sy; }
        }

        c.drawImage(backdrop, 0, 0);
        c.fillStyle = ink(PAL.ice);
        for (let i = 0; i < 180; i++) {
          const n = nodes[i];
          const x = (i * 0.618 % 1) * W + 16 * U * Math.sin(t * 0.17 + n.ph);
          const y = (i * 0.373 % 1) * H + 22 * U * Math.cos(t * 0.11 + i);
          const size = (1 + i % 4 * 0.42) * U;
          c.globalAlpha = opacity(0.17 + 0.12 * Math.sin(t + i));
          c.fillRect(x, y, size, size);
        }

        // Process sections: each region is drawn as its own filled,
        // outlined hull tinted by that process's heat. Voronoi cells are
        // convex, so hulls never overlap and the gaps read as seams.
        c.globalAlpha = 1;
        c.lineJoin = "round";
        for (let i = 0; i < regions.length; i++) {
          const sl = map.slots[i], r = regions[i], h = r.heat, col = r.col;
          const on = sl.name && (sl.name === card.name || i === hoverSlot);
          const count = hull(r.sorted, outline);
          if (count < 3) continue;
          c.beginPath(); c.moveTo(outline[0].sx, outline[0].sy);
          for (let k = 1; k < count; k++) c.lineTo(outline[k].sx, outline[k].sy);
          c.closePath();
          c.fillStyle = rgba(col, (sl.name ? 0.07 + h * 0.3 : 0.03) + (on ? 0.12 : 0)); c.fill();
          c.lineWidth = (on ? 2.2 : 1.2) * U;
          c.strokeStyle = rgba(on ? PAL.bright : col, on ? 0.85 : sl.name ? 0.28 + h * 0.4 : 0.12); c.stroke();
          if (sl.name && h > 0.05) {
            c.globalCompositeOperation = glow();
            halo(c, col, r.sx / r.nodes.length, r.sy / r.nodes.length, (r.r * 1.8 + 0.03) * scale, 0.08 + h * 0.4);
            c.globalCompositeOperation = "source-over";
          }
        }

        // Edges batched by colour: inside a region they take its heat;
        // between regions (and the cortical rim) they stay neutral.
        for (const [col, list] of groups) {
          c.beginPath();
          for (const e of list) { c.moveTo(e.a.sx, e.a.sy); c.lineTo(e.b.sx, e.b.sy); }
          const rim = col === PAL.ice;
          c.lineWidth = (rim ? 1.45 : 0.95) * U;
          c.strokeStyle = rgba(col, (rim ? (map ? 0.22 : 0.5) : 0.42) * (target ? 1 - f * 0.4 : 1));
          c.stroke();
        }
        if (target && f) {
          c.beginPath();
          for (const b of target.adj) { c.moveTo(target.sx, target.sy); c.lineTo(b.sx, b.sy); }
          c.strokeStyle = rgba(PAL.bright, 0.9 * f); c.lineWidth = 2 * U; c.stroke();
        }
        c.globalCompositeOperation = glow();
        c.lineWidth = 1.8 * U;
        for (let i = pulses.length - 1; i >= 0; i--) {
          const p = pulses[i], { a, b } = p;
          p.t += dt / p.dur;
          if (p.t >= 1) {
            pulses.splice(i, 1);
            if (b.flash < 0.2 && p.energy > 0.26) fire(b, p.energy, a);
            continue;
          }
          const x = lerp(a.sx, b.sx, p.t), y = lerp(a.sy, b.sy, p.t), col = colOf(b);
          const tail = Math.max(0, p.t - 0.62);
          c.strokeStyle = ink(col); c.globalAlpha = opacity(p.energy);
          c.beginPath(); c.moveTo(lerp(a.sx, b.sx, tail), lerp(a.sy, b.sy, tail)); c.lineTo(x, y); c.stroke();
          halo(c, col, x, y, 14 * U, p.energy); dot(c, x, y, 1.8 * U, PAL.bright, 0.95);
        }
        for (const n of nodes) {
          const col = colOf(n), light = Math.min(1, n.flash + n.near);
          const hot = map ? regions[n.slot].heat : 0;
          const r = (1.7 + 0.095 * (Math.min(n.adj.length, 10) - 2) ** 2 + light * 2 + hot * 1.2 + 0.24 * Math.sin(t * 1.4 + n.ph)) * U;
          if (light > 0.05 || r > 3 * U) halo(c, col, n.sx, n.sy, r * (5 + light * 5), 0.26 + light * 0.63);
          dot(c, n.sx, n.sy, r, col, Math.min(1, 0.76 + n.z * 0.5 + light));
          if (light > 0.1) dot(c, n.sx, n.sy, r * 0.78, PAL.bright, light);
        }
        c.globalCompositeOperation = "source-over";

      },
      hud() {
        const s = STATS;
        const up = s && s.uptime ? `${Math.floor(s.uptime / 86400)}d ${Math.floor(s.uptime % 86400 / 3600)}h` : "";
        return `${heading("NEURAL")}
          <div class="amb-sub">${s ? esc(s.host || "") : ""}${map ? ` · ${map.slots.filter((sl) => sl.name).length} sections, one per process` : " · mapping processes…"}</div>
          <div class="amb-sub">${s && s.cpu ? `CPU ${s.cpu.avg.toFixed(0)}%` : ""}${s && s.mem ? ` · MEM ${s.mem.percent.toFixed(0)}%` : ""}${s && s.load ? ` · load ${s.load[0].toFixed(2)}` : ""}${up ? ` · up ${up}` : ""}</div>
          ${heatKey(HEAT)}
          <div class="amb-hint">Tap a section to see its process · drag to stir</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // THREATS — dot-matrix world map with live attack origins.
  // Origins are real (blocklist.de reports, geolocated per city and
  // grouped into one hotspot per state / province) when the feed is
  // enabled; targets for global reports are
  // illustrative cloud regions, while local fail2ban bans land on
  // HOME. With the feed off, a labelled simulation runs instead.
  // The map zooms (pinch / wheel / double-tap, drag to pan): land dots
  // get finer in steps, borders and region names appear, and state
  // hotspots split into the cities behind them.
  // ══════════════════════════════════════════════════════════════
  const threats = (() => {
    const WORLD = window.VIGOSK_WORLD;
    const KIND = {
      ssh: { label: "SSH", col: [255, 77, 109] }, mail: { label: "MAIL", col: [255, 183, 3] },
      web: { label: "WEB", col: [76, 201, 240] }, bot: { label: "BOT", col: [179, 136, 255] },
      other: { label: "OTHER", col: [141, 153, 174] }, local: { label: "BANNED HERE", col: [255, 255, 255] },
    };
    const TARGETS = [
      ["ASHBURN", 39.0, -77.5, 5], ["FRANKFURT", 50.1, 8.7, 4], ["AMSTERDAM", 52.4, 4.9, 3], ["LONDON", 51.5, -0.1, 3],
      ["SINGAPORE", 1.35, 103.8, 3], ["TOKYO", 35.7, 139.7, 3], ["OREGON", 45.6, -121.2, 2], ["SÃO PAULO", -23.5, -46.6, 2],
      ["SYDNEY", -33.9, 151.2, 1.5], ["MUMBAI", 19.1, 72.9, 1.5], ["DALLAS", 32.8, -96.8, 2], ["PARIS", 48.9, 2.35, 2],
      ["SEOUL", 37.6, 127.0, 1.5], ["JOHANNESBURG", -26.2, 28.0, 1], ["TORONTO", 43.7, -79.4, 1.5],
    ];
    const TW = TARGETS.reduce((a, t) => a + t[3], 0);
    // Simulation-only origin weights (rough shape of public honeypot stats).
    const SIM = [["CN", 35.5, 103.6, 9], ["US", 39.5, -98.5, 8], ["RU", 61.5, 97, 5], ["IN", 22.5, 79, 5], ["BR", -10, -52, 4],
      ["VN", 16, 107, 4], ["KR", 36.4, 127.8, 3], ["SG", 1.35, 103.8, 3], ["DE", 51, 10, 3], ["NL", 52.2, 5.5, 3],
      ["ID", -2, 118, 2], ["IR", 32, 53.7, 2], ["TW", 23.7, 121, 2], ["HK", 22.3, 114.2, 2], ["FR", 46.6, 2.4, 2],
      ["GB", 52.6, -1.6, 2], ["TH", 15.1, 101, 1], ["TR", 39, 35, 1], ["JP", 36.6, 138.5, 1], ["UA", 49, 31.5, 1]];
    const SW = SIM.reduce((a, s) => a + s[3], 0);
    const SIMKINDS = [["ssh", 5], ["mail", 3], ["bot", 2], ["web", 1], ["other", 1]];

    let mapX = 0, mapY = 0, mapW = 0, mapH = 0, cell = 0, base = null;
    let labels = [], arcs = [], rings = [], queue = [], ticker = [], hot = new Map(), spots = new Map();
    let seq = 0, info = null, mode = "connecting", pollTimer = 0, rateAcc = 0, simAcc = 0, released = 0;
    // Real reports from the last hour; replayed when the live queue runs
    // dry between polls so the map never goes quiet (still real origins).
    const recent = [];

    // Dot grids, coarse → fine; each keeps its own heat so a hotspot is
    // always a few dots wide on screen, i.e. tighter the closer you look.
    const grids = [];
    function addGrid(cols, rows, mask) {
      grids.push({ cols, rows, land: mask, heat: new Float32Array(mask.length), kind: new Uint8Array(mask.length), heated: [], owed: 0 });
    }
    const unpack = (bits, n) => {
      const bin = atob(bits), m = new Uint8Array(n);
      for (let k = 0; k < n; k++) m[k] = (bin.charCodeAt(k >> 3) >> (k & 7)) & 1;
      return m;
    };

    // View: screen = map px · z + (x, y), where map px is the whole-world
    // layout. V is on screen now, G is where it's gliding to.
    const ZMAX = 16, V = { z: 1, x: 0, y: 0 }, G = { z: 1, x: 0, y: 0 };
    let vw = 0, vh = 0, drawn = "", borders = null, detail = 0;
    let dragAt = -1, dragX = 0, dragY = 0, flingX = 0, flingY = 0, movedAt = 0, touchedAt = 0, tapT = 0, tapX = 0, tapY = 0, labelAt = 0;
    const sx = (x) => x * V.z + V.x, sy = (y) => y * V.z + V.y;
    const fit = (g) => { g.x = clamp(g.x, vw - vw * g.z, 0); g.y = clamp(g.y, vh - vh * g.z, 0); };
    function zoomTo(z, x, y) {
      const z1 = clamp(z, 1, ZMAX), k = z1 / G.z;
      G.x = x - (x - G.x) * k; G.y = y - (y - G.y) * k; G.z = z1; fit(G);
    }
    function pan(dx, dy) { G.x += dx; G.y += dy; fit(G); }
    const snap = () => { V.z = G.z; V.x = G.x; V.y = G.y; };
    const touched = () => { touchedAt = performance.now(); };
    const home = () => { G.z = 1; G.x = G.y = flingX = flingY = 0; };
    const level = () => clamp(Math.round(Math.log2(V.z)), 0, grids.length - 1);

    // The fine mask is only fetched once this scene has been opened. If
    // that fails, zooming still works with the coarse dots.
    function loadDetail() {
      if (detail || !WORLD) return;
      detail = 1;
      const el = document.createElement("script");
      el.src = "static/ambient-map-detail.js";
      el.onerror = () => { detail = 0; el.remove(); };
      el.onload = () => {
        const D = window.VIGOSK_WORLD_DETAIL;
        if (!D) return;
        let cols = WORLD.cols * D.scale, rows = WORLD.rows * D.scale, m = unpack(D.bits, cols * rows);
        const fine = [[cols, rows, m]];
        for (let f = D.scale; f > 2; f /= 2) {
          const c2 = cols / 2, r2 = rows / 2, n = new Uint8Array(c2 * r2);
          for (let k = 0; k < m.length; k++) if (m[k]) n[((k / cols | 0) >> 1) * c2 + ((k % cols) >> 1)] = 1;
          cols = c2; rows = r2; m = n; fine.unshift([cols, rows, m]);
        }
        for (const g of fine) addGrid(...g);
        // Lon/lat → 0…1 across the map, with a bounding box for culling.
        borders = D.borders.map((b) => {
          const pts = new Float32Array(b.length), box = [1, 1, 0, 0];
          let lon = 0, lat = 0;
          for (let i = 0; i < b.length; i += 2) {
            lon += b[i] / 20; lat += b[i + 1] / 20;
            const x = pts[i] = (lon + 180) / 360, y = pts[i + 1] = (WORLD.latN - lat) / (WORLD.latN - WORLD.latS);
            box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
          }
          return { pts, box };
        });
        // Warm the new grids with what's already on the map.
        for (const h of spots.values()) addHeat(h.lat, h.lon, h.kind, Math.min(1, h.n * 0.25), 1);
        drawn = "";
      };
      document.head.appendChild(el);
    }

    if (WORLD) {
      addGrid(WORLD.cols, WORLD.rows, unpack(WORLD.bits, WORLD.cols * WORLD.rows));
    }
    const proj = (lat, lon) => [mapX + ((lon + 180) / 360) * mapW, mapY + ((WORLD.latN - lat) / (WORLD.latN - WORLD.latS)) * mapH];
    const pick = (list, total) => { let r = Math.random() * total; for (const x of list) { r -= x[3] !== undefined ? x[3] : x[1]; if (r <= 0) return x; } return list[0]; };

    const kinds = Object.values(KIND);
    for (const k of kinds) k.hue = k.col;

    let landBox = null;
    function layout(w, h) {
      if (!WORLD) return;
      const ratio = WORLD.cols / WORLD.rows, land = grids[0].land;
      // As large as possible without clipping any land: fit the box that
      // actually contains land (measured from the mask) edge to edge in
      // the tighter direction — full height on wide strips, full width on
      // 16:9 — and centre that box, so only empty sea can fall off-screen.
      if (!landBox) {
        let r0 = WORLD.rows, r1 = -1, c0 = WORLD.cols, c1 = -1;
        for (let k = 0; k < land.length; k++) if (land[k]) {
          const r = (k / WORLD.cols) | 0, q = k % WORLD.cols;
          if (r < r0) r0 = r; if (r > r1) r1 = r; if (q < c0) c0 = q; if (q > c1) c1 = q;
        }
        landBox = { r0, r1, c0, c1, rows: r1 - r0 + 1, cols: c1 - c0 + 1 };
      }
      const fitCell = Math.min(w / landBox.cols, h / landBox.rows);
      mapW = fitCell * WORLD.cols; mapH = mapW / ratio;
      mapX = (w - landBox.cols * fitCell) / 2 - landBox.c0 * fitCell;
      mapY = (h - landBox.rows * fitCell) / 2 - landBox.r0 * fitCell;
      cell = mapW / WORLD.cols;
      arcs.length = rings.length = 0;
      for (const k of kinds) {
        k.col = k === KIND.local ? PAL.bright : PAL.light ? mix(k.hue, PAL.fg, 0.42) : k.hue;
        k.tail = rgba(k.col, 0); k.mid = rgba(k.col, 0.58); k.track = rgba(k.col, 0.18);
      }
      base = document.createElement("canvas"); base.width = w; base.height = h;
      // Keep looking at the same place across a resize or theme change.
      if (vw) for (const g of [V, G]) { g.x *= w / vw; g.y *= h / vh; }
      vw = w; vh = h; fit(V); fit(G); drawn = "";
    }

    // Thousands of land dots change every frame of a zoom, which is slow
    // as canvas paths. Write them as pixels instead: one antialiased dot,
    // prepared at 8 × 8 sub-pixel offsets so motion stays smooth.
    let stampEl = null, stampImg = null, stampPx = null;
    function stampDots(b, { cols, land }, s, x0, y0, q0, q1, r0, r1, col, shade) {
      if (!stampEl || stampEl.width !== vw || stampEl.height !== vh) {
        stampEl = document.createElement("canvas"); stampEl.width = vw; stampEl.height = vh;
        stampImg = stampEl.getContext("2d").createImageData(vw, vh);
        stampPx = new Uint32Array(stampImg.data.buffer);
      }
      const rad = s * 0.31, N = Math.ceil(rad * 2) + 2, masks = [];
      for (let k = 0; k < 64; k++) {
        const m = new Uint8Array(N * N), cx = rad + 0.5 + (k & 7) / 8, cy = rad + 0.5 + (k >> 3) / 8;
        for (let i = 0; i < m.length; i++) m[i] = clamp(rad + 0.5 - Math.hypot(i % N + 0.5 - cx, (i / N | 0) + 0.5 - cy), 0, 1) * 255;
        masks.push(m);
      }
      const px = stampPx, rgb = (col[2] & 255) << 16 | (col[1] & 255) << 8 | col[0] & 255;
      px.fill(0);
      for (let r = r0; r <= r1; r++) {
        const top = y0 + (r + 0.5) * s - rad - 0.5, ty = Math.floor(top), my = (top - ty) * 8 | 0;
        for (let q = q0; q <= q1; q++) {
          if (!land[r * cols + q]) continue;
          const left = x0 + (q + 0.5) * s - rad - 0.5, tx = Math.floor(left);
          const m = masks[my * 8 + ((left - tx) * 8 | 0)], a = shade(q, r);
          for (let v = 0, i = 0; v < N; v++) for (let u = 0; u < N; u++, i++) {
            const x = tx + u, y = ty + v;
            if (m[i] && x >= 0 && y >= 0 && x < vw && y < vh) px[y * vw + x] = (m[i] * a | 0) << 24 | rgb;
          }
        }
      }
      stampEl.getContext("2d").putImageData(stampImg, 0, 0);
      b.drawImage(stampEl, 0, 0);
    }

    // Land, graticule and borders for the current view; redrawn only when
    // the view moves.
    function drawBase(L) {
      const key = `${L}|${V.z}|${V.x}|${V.y}`;
      if (key === drawn) return;
      drawn = key;
      const w = vw, h = vh, x0 = sx(mapX), y0 = sy(mapY), mw = mapW * V.z, mh = mapH * V.z;
      const b = base.getContext("2d", { alpha: false });
      clear(b);
      halo(b, PAL.deep, w / 2, h / 2, mapW * 0.58, 0.13);
      // Latitude / longitude lines and edge ticks behind the land.
      const fine = V.z > 3 ? 3 : 1;
      b.strokeStyle = rgba(PAL.ice, 0.115); b.lineWidth = U * 0.8;
      b.beginPath();
      for (let lon = -180; lon <= 180; lon += 30 / fine) {
        const x = sx(proj(0, lon)[0]);
        b.moveTo(x, y0); b.lineTo(x, y0 + mh);
      }
      for (let lat = -45; lat <= 75; lat += 15 / fine) {
        const y = sy(proj(lat, 0)[1]);
        b.moveTo(x0, y); b.lineTo(x0 + mw, y);
        b.fillStyle = rgba(PAL.accent, 0.52);
        b.fillRect(x0, y, 6 * U, U); b.fillRect(x0 + mw - 6 * U, y, 6 * U, U);
      }
      b.stroke();
      const { cols, rows, land } = grids[L], s = mw / cols, f = WORLD.cols / cols;
      const col = mix(PAL.ice, PAL.dim, 0.42);
      const q0 = Math.max(0, Math.floor(-x0 / s)), q1 = Math.min(cols - 1, Math.floor((w - x0) / s));
      const r0 = Math.max(0, Math.floor(-y0 / s)), r1 = Math.min(rows - 1, Math.floor((h - y0) / s));
      const shade = (q, r) => 0.4 + 0.09 * Math.cos(q * f * 0.07 + r * f * 0.13);
      if (V.z > 1) stampDots(b, grids[L], s, x0, y0, q0, q1, r0, r1, col, shade);
      else for (let r = r0; r <= r1; r++) for (let q = q0; q <= q1; q++) {
        if (!land[r * cols + q]) continue;
        dot(b, x0 + (q + 0.5) * s, y0 + (r + 0.5) * s, s * 0.31, col, shade(q, r));
      }
      const a = clamp((V.z - 1.4) / 1.6, 0, 1);
      if (borders && a) {
        b.strokeStyle = rgba(PAL.accent, 0.6 * a); b.lineWidth = 1.3 * U; b.lineJoin = "round";
        b.beginPath();
        for (const { pts, box } of borders) {
          if (x0 + box[2] * mw < 0 || x0 + box[0] * mw > w || y0 + box[3] * mh < 0 || y0 + box[1] * mh > h) continue;
          b.moveTo(x0 + pts[0] * mw, y0 + pts[1] * mh);
          for (let i = 2; i < pts.length; i += 2) b.lineTo(x0 + pts[i] * mw, y0 + pts[i + 1] * mh);
        }
        b.stroke();
      }
    }

    function addHeat(lat, lon, kind, amt, from = 0) {
      const kidx = kinds.indexOf(KIND[kind]);
      for (let L = from; L < grids.length; L++) {
        const { cols, rows, land, heat, kind: heatKind, heated } = grids[L];
        const q = Math.round(((lon + 180) / 360) * cols - 0.5), r = Math.round(((WORLD.latN - lat) / (WORLD.latN - WORLD.latS)) * rows - 0.5);
        for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
          const x = q + dx, y = r + dy;
          if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
          const k = y * cols + x;
          if (!land[k]) continue;
          const w = Math.exp(-(dx * dx + dy * dy) / 3.5) * amt;
          const cold = heat[k] < 0.02;
          heat[k] = Math.min(1.5, heat[k] + w);
          if (cold && heat[k] >= 0.02) heated.push(k);
          if (w > 0.05) heatKind[k] = kidx;
        }
      }
    }

    // Cool one grid by the time it is owed. Only land dots above the
    // visible threshold are listed, so nothing else needs touching.
    function cool(g) {
      const decay = Math.exp(-g.owed / 350), { heat, heated } = g;
      g.owed = 0;
      let count = 0;
      for (const k of heated) if ((heat[k] *= decay) >= 0.02) heated[count++] = k;
      heated.length = count;
    }

    // Halos for state (or city) hotspots, faded by `share`.
    function drawHot(c, map, share, now) {
      const grow = 1 + 0.22 * Math.log2(V.z);
      for (const h of map.values()) {
        const [bx, by] = proj(h.lat, h.lon), x = sx(bx), y = sy(by);
        const size = h.rg ? 1.8 + Math.min(4.2, Math.sqrt(h.n) * 0.5) : 4 + Math.min(6, Math.sqrt(h.n));
        const rad = cell * size * grow * (1 + 0.08 * Math.sin(now * 2 + h.lat));
        if (x < -rad || y < -rad || x > vw + rad || y > vh + rad) continue;
        halo(c, KIND[h.kind].col, x, y, rad, (0.23 + 0.5 * h.glow) * share);
      }
    }
    function age(map, dt) {
      const fade = Math.exp(-dt / 20), stale = Date.now() - 3600e3, ease = Math.exp(-dt / 3600);
      for (const [key, h] of map) {
        if (h.seen < stale) { map.delete(key); continue; }
        h.glow *= fade; h.n *= ease;   // size follows roughly the last hour
      }
    }

    // Country totals, each remembering its busiest hotspot for the label.
    function countries() {
      const byCc = new Map();
      for (const h of hot.values()) {
        const t = byCc.get(h.cc);
        if (!t) byCc.set(h.cc, { cc: h.cc, n: h.n, peak: h });
        else { t.n += h.n; if (h.n > t.peak.n) t.peak = h; }
      }
      return byCc;
    }
    const topOf = (byCc) => (mode === "live" && info.stats ? info.stats.top
      : Array.from(byCc.values()).sort((a, b) => b.n - a.n).slice(0, 6).map((h) => [h.cc, Math.max(1, Math.round(h.n))]));

    // World view names the top countries; closer in, the busiest regions
    // in sight. HOME gets first choice of position in crowded places.
    const CLOSE = 2.2;
    function placeLabels() {
      const fs = Math.max(10 * DPR, U * 14), close = V.z >= CLOSE;
      const was = new Set(labels.map((l) => l.text)), taken = [];
      labels = [];
      let want = [];
      if (close) {
        // Stay clear of the HUD text, and favour names already showing so
        // they don't swap back and forth.
        if (showInfo()) for (const el of hudEl.children) {
          const r = el.getBoundingClientRect();
          if (r.width) taken.push([r.left * DPR, r.top * DPR, r.right * DPR, r.bottom * DPR]);
        }
        const score = (h) => h.n * (was.has(h.rg || h.cc) ? 1.5 : 1);
        want = Array.from(hot.values()).sort((a, b) => score(b) - score(a));
      } else if (showInfo()) {
        const byCc = countries();
        want = topOf(byCc).slice(0, 4).map(([cc]) => byCc.get(cc)?.peak);
      } else if (!close) return;
      for (const h of [info?.home, ...want]) {
        if (!h || labels.length >= 16) continue;
        const isHome = h === info?.home, at = close && h.peak ? h.peak : h;
        const [bx, by] = proj(at.lat, at.lon), x = sx(bx), y = sy(by);
        if (x < 0 || y < 0 || x > vw || y > vh) continue;
        const text = isHome ? "HOME" : close ? h.rg || h.cc : h.cc;
        const w = fs * (0.62 * text.length + 0.9);
        for (const off of [-fs * 2.3, fs * 2.3]) {
          const box = [x - w / 2 - fs * 0.4, y + off - fs, x + w / 2 + fs * 0.4, y + off + fs];
          if (close && (box[1] < 0 || box[3] > vh)) continue;
          if (taken.some((t) => t[0] < box[2] && t[2] > box[0] && t[1] < box[3] && t[3] > box[1])) continue;
          taken.push(box);
          if (close) taken.push([x - cell, y - cell, x + cell, y + cell]);   // don't cover a named hotspot
          labels.push({ text, home: isHome, bx, by, off, w }); break;
        }
      }
    }

    const bez = (a, t, i) => lerp(lerp(a.A[i], a.C[i], t), lerp(a.C[i], a.B[i], t), t);

    function mark(ev, history, replay) {
      const kind = Object.hasOwn(KIND, ev.kind) ? ev.kind : "other";
      addHeat(ev.lat, ev.lon, kind, history ? 0.25 : ev.local ? 0.9 : 0.35);
      const add = history ? 0.1 : 0.25, near = `${ev.lat},${ev.lon}`;
      const spot = spots.get(near) || { cc: ev.cc, rg: ev.rg || "", lat: ev.lat, lon: ev.lon, n: 0, glow: 0 };
      spot.seen = Date.now(); spot.kind = kind; spot.glow = Math.min(1, spot.glow + add);
      if (!replay) spot.n++;
      spots.set(near, spot);
      // One hotspot per state / province, centred on where its reports
      // actually come from; per country when only that is known.
      const key = ev.rg ? `${ev.cc}|${ev.rg}` : ev.cc;
      const h = hot.get(key) || { cc: ev.cc, rg: ev.rg || "", lat: ev.lat, lon: ev.lon, n: 0, glow: 0 };
      h.seen = Date.now();
      // Replays only re-light a hotspot; counting them would slowly
      // swell every region until neighbours merged.
      if (!replay) {
        h.n++;
        h.lat += (ev.lat - h.lat) / h.n; h.lon += (ev.lon - h.lon) / h.n;
      }
      if (!h.peak || spot.n >= h.peak.n) h.peak = spot;   // busiest city, where the name goes
      h.glow = Math.min(1, h.glow + add); h.kind = kind;
      hot.set(key, h);
      return kind;
    }

    function launch(ev, replay = false) {
      const kind = mark(ev, false, replay);
      const spread = ev.rg ? 0.4 : 3;   // city positions are already distinct
      const jl = (Math.random() - 0.5) * spread, jo = (Math.random() - 0.5) * spread;
      const src = [ev.lat + jl, ev.lon + jo];
      let dst, dname;
      if (ev.local && info && info.home) { dst = [info.home.lat, info.home.lon]; dname = "HOME"; }
      else { const t = pick(TARGETS, TW); dst = [t[1] + (Math.random() - 0.5), t[2] + (Math.random() - 0.5)]; dname = t[0]; }
      const A = proj(src[0], src[1]), B = proj(dst[0], dst[1]);
      const d = Math.hypot(B[0] - A[0], B[1] - A[1]);
      arcs.push({ A, B, C: [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2 - Math.min(d * 0.4, mapH * 0.35)], t: 0, dur: 1.6 + d / (mapW * 0.46), kind: KIND[kind], local: ev.local });
      rings.push({ x: A[0], y: A[1], t: 0, col: KIND[kind].col, big: false });
      ticker.unshift({ kind, ip: ev.ip || "", cc: ev.cc, rg: ev.rg || "", to: dname, local: ev.local, jail: ev.jail || "" });
      ticker.length = Math.min(ticker.length, 3);
      released++;
    }

    let request;
    async function poll() {
      if (request) return;
      request = new AbortController();
      const { signal } = request;
      try {
        const r = await fetch(`api/threats?since=${seq}`, { cache: "no-store", signal });
        const d = await r.json();
        if (signal.aborted || !WORLD) return;
        if (d.enabled !== info?.enabled) {
          queue.length = recent.length = ticker.length = labels.length = arcs.length = rings.length = 0;
          hot.clear(); spots.clear(); released = seq = 0;
          for (const g of grids) { g.heated.length = 0; g.heat.fill(0); }
        }
        info = d;
        if (!d.enabled) { mode = "sim"; return; }
        mode = "live";
        const evs = Array.isArray(d.events) ? d.events : [];
        if (seq === 0) {
          // History: pre-warm the heat so the map opens "already alive",
          // then animate only the most recent handful.
          evs.slice(0, -40).forEach((e) => mark(e, true));
          queue.push(...evs.slice(-40));
        } else queue.push(...evs);
        recent.push(...evs);
        const cut = Date.now() / 1000 - 3600;
        while (recent.length && (recent[0].t < cut || recent.length > 1500)) recent.shift();
        if (queue.length > 900) queue.splice(0, queue.length - 900);
        seq = d.seq || seq;
        // The server's collector starts when this scene opens; until its
        // first batch lands, check back quickly instead of every 10 s.
        if (!seq) setTimeout(() => { if (pollTimer) poll(); }, 1500);
      } catch (e) { if (!signal.aborted && mode !== "live") mode = "offline"; }
      finally { if (!signal.aborted) request = null; }
    }

    return {
      label: "THREATS",
      init(w, h) { layout(w, h); },
      enter() { loadDetail(); poll(); clearInterval(pollTimer); pollTimer = setInterval(poll, 10000); },
      leave() { clearInterval(pollTimer); pollTimer = 0; request?.abort(); request = null; home(); snap(); },
      reset() { home(); hudAt = 0; },
      pinch(r, x, y, twist, dx = 0, dy = 0) {
        touched(); flingX = flingY = 0;
        pan(dx, dy); zoomTo(G.z * r, x, y); snap();
      },
      wheel(r, x, y) { touched(); flingX = flingY = 0; zoomTo(G.z * r, x, y); },
      // Double-tap zooms in on that spot, or back out to the world.
      tap(x, y) {
        const now = performance.now();
        touched(); flingX = flingY = 0;
        if (now - tapT < 400 && Math.hypot(x - tapX, y - tapY) < 40 * DPR) {
          tapT = 0;
          if (G.z > 1.2) home(); else zoomTo(5, x, y);
        } else { tapT = now; tapX = x; tapY = y; }
      },
      stir(x, y, vx, vy, down) {
        if (!WORLD || !base) return;
        if (down && G.z > 1.01) {
          // Zoomed in, a drag moves the map (with a little momentum).
          touched();
          if (dragAt !== press.at) { dragAt = press.at; dragX = x - vx * 0.008; dragY = y - vy * 0.008; }
          pan(x - dragX, y - dragY); snap();
          dragX = x; dragY = y; movedAt = performance.now();
          flingX = clamp(lerp(flingX, vx, 0.5), -2500, 2500); flingY = clamp(lerp(flingY, vy, 0.5), -2500, 2500);
          return;
        }
        // Brushing the map stirs a little static on the land dots.
        const { cols, rows, land, heat, kind: heatKind, heated } = grids[level()], s = mapW * V.z / cols;
        const q = Math.floor((x - sx(mapX)) / s), r = Math.floor((y - sy(mapY)) / s);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const k = (r + dy) * cols + q + dx;
          if (r + dy >= 0 && r + dy < rows && q + dx >= 0 && q + dx < cols && land[k]) {
            if (heat[k] < 0.02) heated.push(k);
            heat[k] = Math.min(1.2, heat[k] + 0.15); heatKind[k] = 2;
          }
        }
      },
      frame(c, dt, now) {
        if (!WORLD) { clear(c); return; }
        // Release queued live events evenly across the poll window.
        if (mode === "live") {
          const rate = Math.max(3.2, queue.length / 45);
          rateAcc += dt * rate;
          while (rateAcc >= 1) {
            rateAcc--;
            if (queue.length) launch(queue.shift());
            else if (recent.length) launch(recent[(Math.random() * recent.length) | 0], true);
            else { rateAcc = 0; break; }
          }
        } else if (mode === "sim") {
          simAcc += dt * 3.2;
          while (simAcc >= 1) {
            simAcc--;
            const s = pick(SIM, SW), k = pick(SIMKINDS, 12);
            launch({ cc: s[0], lat: s[1], lon: s[2], kind: k[0], ip: "", local: false });
          }
        }

        // Glide to the goal. z, x and y ease by the same share, which keeps
        // the point under the cursor still all the way through a zoom.
        const t = performance.now();
        if (press.on) { if (t - movedAt > 80) flingX = flingY = 0; }
        else if (Math.abs(flingX) + Math.abs(flingY) > 8) {
          pan(flingX * dt, flingY * dt);
          const k = Math.exp(-dt * 4.5); flingX *= k; flingY *= k;
        } else flingX = flingY = 0;
        // Left alone for three minutes, an ambient screen shows the world.
        if (G.z > 1 && t - touchedAt > 180e3) home();
        const ke = 1 - Math.exp(-dt * 10);
        V.z = lerp(V.z, G.z, ke); V.x = lerp(V.x, G.x, ke); V.y = lerp(V.y, G.y, ke);
        if (Math.abs(V.z - G.z) < 0.001 * G.z && Math.abs(V.x - G.x) + Math.abs(V.y - G.y) < 0.3) snap();

        const L = level(), grid = grids[L];
        drawBase(L);
        c.drawImage(base, 0, 0);
        c.globalCompositeOperation = glow();
        // Grids that aren't showing catch up once a second.
        for (const g of grids) { g.owed += dt; if (g === grid || g.owed > 1) cool(g); }
        const s = mapW * V.z / grid.cols, x0 = sx(mapX), y0 = sy(mapY);
        for (const k of grid.heated) {
          const x = x0 + (k % grid.cols + 0.5) * s, y = y0 + ((k / grid.cols | 0) + 0.5) * s;
          if (x < -s || y < -s || x > vw + s || y > vh + s) continue;
          const hv = grid.heat[k];
          dot(c, x, y, s * (0.31 + Math.min(0.12, hv * 0.1)), kinds[grid.kind[k]].col, Math.min(0.92, hv * 0.85));
        }
        age(hot, dt); age(spots, dt);
        const split = clamp((V.z - 2) / 2, 0, 1);
        if (split < 1) drawHot(c, hot, 1 - split, now);
        if (split > 0) drawHot(c, spots, split, now);

        // Draw the exact sub-curve between tail and head. Only the few
        // moving comets need gradients, never the dots or hotspots.
        for (let i = arcs.length - 1; i >= 0; i--) {
          const a = arcs[i], kind = a.kind;
          a.t += dt / a.dur;
          if (a.t >= 1.5) { arcs.splice(i, 1); continue; }
          const head = Math.min(1, a.t), tail = Math.max(0, a.t - 0.5);
          const x0 = sx(bez(a, tail, 0)), y0 = sy(bez(a, tail, 1));
          const x1 = sx(bez(a, head, 0)), y1 = sy(bez(a, head, 1));
          const mid = (tail + head) / 2;
          const g = c.createLinearGradient(x0, y0, x1, y1);
          g.addColorStop(0, kind.tail); g.addColorStop(0.65, kind.mid); g.addColorStop(1, ink(kind.col));
          c.globalAlpha = Math.min(1, (1.5 - a.t) * 2);
          c.strokeStyle = kind.track; c.lineWidth = U;
          c.beginPath(); c.moveTo(sx(a.A[0]), sy(a.A[1])); c.quadraticCurveTo(sx(a.C[0]), sy(a.C[1]), sx(a.B[0]), sy(a.B[1])); c.stroke();
          c.strokeStyle = g; c.lineWidth = (a.local ? 3 : 1.85) * U;
          c.beginPath(); c.moveTo(x0, y0);
          c.quadraticCurveTo(2 * sx(bez(a, mid, 0)) - (x0 + x1) / 2, 2 * sy(bez(a, mid, 1)) - (y0 + y1) / 2, x1, y1);
          c.stroke();
          c.lineWidth *= 4; c.globalAlpha *= 0.1; c.stroke(); c.globalAlpha = 1;
          if (a.t < 1) {
            halo(c, kind.col, x1, y1, 19 * U, 0.95);
            dot(c, x1, y1, (a.local ? 4 : 2.7) * U, PAL.light ? kind.col : PAL.bright, 1);
          } else if (!a.hit) {
            a.hit = true; rings.push({ x: a.B[0], y: a.B[1], t: 0, col: kind.col, big: a.local });
          }
        }
        for (let i = rings.length - 1; i >= 0; i--) {
          const r = rings[i];
          r.t += dt / (r.big ? 1.6 : 1.1);
          if (r.t >= 1) { rings.splice(i, 1); continue; }
          const radius = (r.big ? 60 : 28) * U, fade = 1 - r.t, x = sx(r.x), y = sy(r.y);
          halo(c, r.col, x, y, radius * 1.5, fade * fade);
          dot(c, x, y, 4 * U * fade, r.col, fade);
          c.strokeStyle = rgba(r.col, fade * 0.85); c.lineWidth = 1.25 * U;
          c.beginPath(); c.arc(x, y, radius * (1 - fade * fade) + 1, 0, TAU); c.stroke();
        }
        c.globalCompositeOperation = "source-over";
        const fs = Math.max(10 * DPR, U * 14);
        c.font = `bold ${fs}px ${FONT}`; c.textAlign = "center";
        if (t - labelAt > 400) { labelAt = t; placeLabels(); }
        for (const label of labels) {
          const { home, w } = label, x = sx(label.bx), y = sy(label.by), y0 = y + label.off;
          c.strokeStyle = rgba(PAL.bright, 0.7); c.lineWidth = U;
          c.beginPath(); c.moveTo(x, y); c.lineTo(x, y0); c.stroke();
          if (home) {
            c.beginPath(); c.arc(x, y, U * (7 + Math.sin(now * 3)), 0, TAU); c.stroke();
          }
          c.fillStyle = rgba(PAL.bg, 0.9); c.fillRect(x - w / 2, y0 - fs * 0.73, w, fs * 1.46);
          c.fillStyle = rgba(PAL.bright, 1); c.fillText(label.text, x, y0 + fs * 0.36);
        }
      },
      hud() {
        const live = mode === "live";
        const st = live && info.stats ? info.stats : null;
        const badge = live ? `<span class="amb-badge live">LIVE</span>`
          : mode === "sim" ? `<button class="amb-badge sim" data-amb-action="enable-threats" title="Tap to enable live feed">SIMULATED · ENABLE LIVE</button>`
          : `<span class="amb-badge">${mode.toUpperCase()}</span>`;
        const legend = Object.entries(KIND).filter(([k]) => k !== "local" || st?.kinds?.local)
          .map(([k, v]) => `<span class="amb-kind"><i style="background:${rgba(v.col, 1)}"></i>${v.label}${st?.kinds?.[k] ? " " + esc(st.kinds[k]) : ""}</span>`).join("");
        const top = topOf(countries());
        const bars = top.map(([cc, n]) => `<div class="amb-row"><span>${esc(cc)}</span><span class="amb-bar"><i style="width:${Math.round(n / top[0][1] * 100)}%"></i></span><span>${esc(n)}</span></div>`).join("");
        const tick = ticker.map((e) => `<div class="amb-tick"><b style="color:${rgba(KIND[e.kind].col, 1)}">${KIND[e.kind].label}</b> ${esc(e.ip)} <span class="amb-dim">${esc(e.cc)}${e.rg ? " " + esc(e.rg) : ""} → ${esc(e.to)}${e.jail ? " · " + esc(e.jail) : ""}</span></div>`).join("");

        const zoomed = G.z > 1.05 ? `<button class="amb-badge amb-reset" data-amb-action="scene-reset" title="Back to the whole world">${G.z.toFixed(1)}× · WORLD</button>` : "";
        return `${heading("THREAT MAP", badge)}
          <div class="amb-count"><div class="amb-cap">${live ? "REPORTS / 1H" : mode === "sim" ? "SIMULATED" : "REPORTS"}</div><b>${st ? esc(st.hour) : released}</b></div>
          <div class="amb-legend">${legend}</div>
          ${zoomed}
          ${bars ? `<div class="amb-top"><div class="amb-cap">TOP ORIGINS${live ? " / 1H" : ""}</div>${bars}</div>` : ""}
          <div class="amb-ticker"><div class="amb-cap">${live ? "RECENT REPORTS" : mode === "sim" ? "SIMULATION" : ""}</div>${tick}</div>
          <div class="amb-foot">${live ? esc(info.attribution || "") + " · Recent origins replayed · Cloud targets illustrative" : mode === "sim" ? "Illustrative traffic · No outbound requests" : "Waiting for feed…"}</div>
          <div class="amb-hint">Pinch or scroll to zoom · drag to move · double-tap to zoom in or back out</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // FLOW — a free curl-noise aurora where every ribbon belongs to a
  // process. The screen is split into organic sections, one per busy
  // process; its particles are born inside its section and then flow
  // freely, so sections read as colour regions that blend at the edges.
  // Density, speed and colour follow CPU. Press to reveal each
  // section's node and name; tap a section for its process card.
  // ══════════════════════════════════════════════════════════════
  const flow = (() => {
    let particles = [], fluid, field, buckets, scroll = 0, fadeTime = 0, map = null, cells = [], hoverCell = -1, reveal = 0;
    // Where each process's colour actually is: particles drift freely, so
    // a few times a second they're binned per section on a coarse grid.
    // Nodes chase each section's densest spot and taps read the bins, so
    // both match what's on screen rather than where particles were born.
    let dens = null, avg = null, DGX = 0, DGY = 0, densTick = 0;
    function updateDensity() {
      DGX = 40; DGY = Math.max(8, Math.round(40 * H / W));
      const n = DGX * DGY, need = cells.length * n;
      if (!dens || dens.length !== need) { dens = new Float32Array(need); avg = new Float32Array(need); }
      dens.fill(0);
      for (const p of particles) {
        if (p.cell < 0) continue;
        const gx = clamp((p.x / W * DGX) | 0, 0, DGX - 1), gy = clamp((p.y / H * DGY) | 0, 0, DGY - 1);
        dens[p.cell * n + gy * DGX + gx]++;
      }
      // Nodes read a slow running average (~3 s), so they settle on where
      // a process's colour lives rather than chasing every swirl.
      for (let k = 0; k < need; k++) avg[k] = avg[k] * 0.88 + dens[k] * 0.12;
      const bw = W / DGX, bh = H / DGY, r2 = (Math.min(W, H) * 0.25) ** 2;
      for (let i = 0; i < cells.length; i++) {
        const e = cells[i], base = i * n;
        let best = -1, bs = 0;
        for (let gy = 0; gy < DGY; gy++) for (let gx = 0; gx < DGX; gx++) {
          let v = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const x = gx + dx, y = gy + dy;
            if (x >= 0 && y >= 0 && x < DGX && y < DGY) v += avg[base + y * DGX + x];
          }
          if (!v) continue;
          // A little stickiness so a node doesn't flip between two
          // similar clusters of the same process.
          const cx = (gx + 0.5) * bw, cy = (gy + 0.5) * bh;
          const score = v * (1 + 1.4 * Math.exp(-((cx - e.nx) ** 2 + (cy - e.ny) ** 2) / r2));
          if (score > bs) { bs = score; best = gy * DGX + gx; }
        }
        if (best < 0) continue;
        // Weighted centre of the 3×3 block around the peak.
        const bx = best % DGX, by = (best / DGX) | 0;
        let sx = 0, sy = 0, sw = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const x = bx + dx, y = by + dy;
          if (x < 0 || y < 0 || x >= DGX || y >= DGY) continue;
          const w = avg[base + y * DGX + x];
          sx += (x + 0.5) * bw * w; sy += (y + 0.5) * bh * w; sw += w;
        }
        if (sw >= 3) { e.tx = sx / sw; e.ty = sy / sw; }
      }
    }
    // The section whose particles dominate around (x, y); falls back to
    // the birth map where the screen is empty.
    function sectionAt(x, y) {
      if (!dens || !DGX) return cellAt(x, y);
      const n = DGX * DGY, gx = clamp((x / W * DGX) | 0, 0, DGX - 1), gy = clamp((y / H * DGY) | 0, 0, DGY - 1);
      let best = -1, bv = 1;
      for (let i = 0; i < cells.length; i++) {
        let v = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = gx + dx, yy = gy + dy;
          if (xx >= 0 && yy >= 0 && xx < DGX && yy < DGY) v += dens[i * n + yy * DGX + xx];
        }
        if (v > bv) { bv = v; best = i; }
      }
      return best < 0 ? cellAt(x, y) : best;
    }
    const LEVELS = 8;  // heat buckets per depth layer
    // Section map: per grid point, the owning section. Points are
    // compared with the seeds in a noise-warped space so sections are
    // organic blobs; built once per placement, looked up in O(1).
    let G = 6, gw = 0, gh = 0, gid, totalWeight;
    function buildMap() {
      const m = Math.min(W, H), s = 1.7 / m, A = 0.13 * m;
      G = Math.max(5, Math.round(m / 170));
      gw = Math.ceil(W / G) + 1; gh = Math.ceil(H / G) + 1;
      gid = new Int8Array(gw * gh);
      const sx = new Float64Array(cells.length), sy = new Float64Array(cells.length), sn = new Uint32Array(cells.length);
      for (let gy = 0, k = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++, k++) {
        const x = gx * G, y = gy * G;
        const wx = x + A * noise3(x * s, y * s, 11.3), wy = y + A * noise3(x * s + 31.7, y * s, 17.9);
        let best = 0, bd = Infinity;
        for (let i = 0; i < cells.length; i++) { const d = (cells[i].x - wx) ** 2 + (cells[i].y - wy) ** 2; if (d < bd) { bd = d; best = i; } }
        gid[k] = best; sx[best] += x; sy[best] += y; sn[best]++;
      }
      // Node = the section's centre of mass (the warp moves it off the seed).
      cells.forEach((c, i) => { c.nx = c.tx = sn[i] ? sx[i] / sn[i] : c.x; c.ny = c.ty = sn[i] ? sy[i] / sn[i] : c.y; });
    }
    const cellAt = (x, y) => gid[clamp(Math.round(y / G), 0, gh - 1) * gw + clamp(Math.round(x / G), 0, gw - 1)];
    // Weights, spawn speeds and colour buckets are shared by every
    // particle in a section. Idle sections still get a little shimmer.
    function updateCells() {
      totalWeight = 0;
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i], sl = map.slots[i], heat = sl.name ? heatOf(sl.cpu) : 0;
        cell.weight = sl.name ? 1 + sl.cpu * 0.5 + sl.mem * 0.3 : 0.5;
        totalWeight += cell.weight;
        cell.speed = sl.name ? 0.8 + heat * 0.9 : 0.6;
        cell.bucket = !sl.name ? LEVELS * 2 : sl.name === card.name ? LEVELS * 2 + 2 : Math.round(heat * (LEVELS - 1));
      }
    }
    function spawn(p) {
      p.life = rand(4, 12); p.age = 0; p.layer = Math.random() < 0.23 ? 1 : 0;
      if (!cells.length) { p.cell = -1; p.x = rand(0, W); p.y = rand(0, H); p.speed = rand(0.7, 1.25); return; }
      let r = Math.random() * totalWeight, i = 0;
      for (; i < cells.length - 1; i++) if ((r -= cells[i].weight) <= 0) break;
      p.x = cells[i].nx; p.y = cells[i].ny;
      for (let t = 0; t < 40; t++) {
        const x = rand(0, W), y = rand(0, H);
        if (cellAt(x, y) === i) { p.x = x; p.y = y; break; }
      }
      p.cell = i;
      p.speed = rand(0.7, 1.25) * cells[i].speed;
    }
    // Seeds by best-candidate sampling: evenly spread, stable for the session.
    function place(k) {
      cells = [];
      for (let i = 0; i < k; i++) {
        let best = null, bd = -1;
        for (let t = 0; t < 40; t++) {
          const x = rand(0.06, 0.94) * W, y = rand(0.08, 0.92) * H;
          const d = cells.reduce((a, e) => Math.min(a, (e.x - x) ** 2 + (e.y - y) ** 2), Infinity);
          if (d > bd) { bd = d; best = { x, y }; }
        }
        cells.push(best);
      }
    }
    function ensureMap() {
      if (map || !PROCS.groups.length) return;
      const k = clamp(Math.round(W * H / (DPR * DPR * 120000)), 5, 14);
      place(Math.min(k, PROCS.groups.length));
      map = new SlotMap(cells.length);
      buildMap(); updateCells();
      for (const p of particles) spawn(p);
    }
    return {
      label: "FLOW", trails: true,
      enter() { procsOn(true); },
      leave() { procsOn(false); },
      init(w, h) {
        map = null; cells = [];
        const n = clamp(Math.round(w * h / (620 * DPR * DPR)), 1200, 3000);
        particles = Array.from({ length: n }, () => { const p = {}; spawn(p); p.age = rand(0, p.life); return p; });
        fluid = new Fluid(48, clamp(Math.round(48 * h / w), 22, 96));
        field = new Fluid(Math.ceil(w / (22 * U)), Math.ceil(h / (22 * U)));
        field.still = false;
        buckets = Array.from({ length: LEVELS * 2 + 3 }, () => []);
      },
      stir(x, y, vx, vy) {
        fluid.inject(x / W, y / H, vx / W, vy / H, 145 * U / W);
        hoverCell = cells.length ? sectionAt(x, y) : -1;
      },
      tap(x, y) {
        if (!map) return;
        const sl = map.slots[sectionAt(x, y)];
        if (sl && sl.name) openCard(sl.name); else closeCard();
      },
      frame(c, dt) {
        ensureMap();
        if (map) { map.update(dt); updateCells(); }
        fluid.step(dt); scroll += dt * 0.065;
        // Tiny alpha steps round to grey on an 8-bit paper background.
        // Accumulate a few milliseconds before applying each wash.
        fadeTime += dt;
        if (fadeTime >= 0.055) {
          c.fillStyle = rgba(PAL.bg, 1 - Math.exp(-fadeTime * (PAL.light ? 2.5 : 1.8)));
          c.fillRect(0, 0, W, H); fadeTime = 0;
        }
        // One stream function per grid point; finite differences give
        // the curl, so ribbons swirl without ever clumping.
        const { c: nx, r: ny, u, v, u2 } = field;
        for (let y = 0, k = 0; y < ny; y++) for (let x = 0; x < nx; x++, k++) u2[k] = noise3(x * 0.038, y * 0.038, scroll);
        for (let y = 0, k = 0; y < ny; y++) for (let x = 0; x < nx; x++, k++) {
          u[k] = u2[y < ny - 1 ? k + nx : k] - u2[y ? k - nx : k];
          v[k] = u2[x ? k - 1 : k] - u2[x < nx - 1 ? k + 1 : k];
        }
        for (const b of buckets) b.length = 0;
        for (const p of particles) {
          const x = p.x / W, y = p.y / H;
          const speed = 1150 * U * p.speed;
          field.sample(x, y, tmp2);
          const dx = tmp2[0] * speed, dy = tmp2[1] * speed;
          fluid.sample(x, y, tmp2);
          p.px = p.x; p.py = p.y;
          p.x += (dx + tmp2[0] * W) * dt; p.y += (dy + tmp2[1] * H) * dt;
          p.age += dt;
          if (p.age > p.life || p.x < -5 || p.y < -5 || p.x > W + 5 || p.y > H + 5) { spawn(p); p.px = p.x; p.py = p.y; continue; }
          const bucket = p.cell >= 0 && cells[p.cell] ? cells[p.cell].bucket : LEVELS * 2;
          if (bucket < LEVELS) buckets[bucket + p.layer * LEVELS].push(p);
          else if (bucket === LEVELS * 2) buckets[bucket + p.layer].push(p);
          else buckets[bucket].push(p);
        }
        c.globalCompositeOperation = glow();
        buckets.forEach((b, i) => {
          if (!b.length) return;
          const idle = i === LEVELS * 2 || i === LEVELS * 2 + 1, picked = i === LEVELS * 2 + 2;
          const front = picked || i === LEVELS * 2 + 1 || (!idle && i >= LEVELS);
          const ps = picked && map.slots[b[0].cell];
          const col = picked ? mix(HEAT[heatIdx(ps ? ps.cpu : 0)], PAL.bright, 0.45) : idle ? PAL.idle : HEAT[Math.round((i % LEVELS) / (LEVELS - 1) * (HEAT_STEPS - 1))];
          c.beginPath();
          for (const p of b) { c.moveTo(p.px, p.py); c.lineTo(p.x, p.y); }
          if (front) { c.lineWidth = 8 * U; c.strokeStyle = rgba(col, PAL.light ? 0.04 : 0.095); c.stroke(); }
          c.lineWidth = (front ? 1.85 : 1.05) * U;
          c.strokeStyle = rgba(col, (front ? 0.96 : 0.55) * (PAL.light ? 0.68 : 1)); c.stroke();
        });
        c.globalCompositeOperation = "source-over";

        // Track the live heat regions (every few frames) and glide nodes there.
        if (map && ++densTick % 6 === 0) updateDensity();
        if (map) {
          const kn = 1 - Math.exp(-dt * 0.45);   // slow, floating glide
          for (const e of cells) { e.nx = lerp(e.nx, e.tx, kn); e.ny = lerp(e.ny, e.ty, kn); }
        }
        // Section nodes + names, only while you press (eases in/out).
        // Drawn on the overlay so they glide over the trails cleanly.
        // They linger ~4 s after you lift your finger, then fade over ~1 s.
        const lingering = press.at > 0 && performance.now() - press.at < 4000;
        const showNodes = press.on || lingering || root.classList.contains("amb-awake");
        reveal = lerp(reveal, showNodes ? 1 : 0, 1 - Math.exp(-dt * (showNodes ? 8 : 2.2)));
        if (map && reveal > 0.02) {
          const c = overlay();
          c.font = `600 ${Math.round(11.5 * U)}px ${FONT}`; c.textAlign = "center"; c.lineJoin = "round";
          for (let i = 0; i < cells.length; i++) {
            const sl = map.slots[i], e = cells[i];
            if (!sl.name) continue;
            const col = HEAT[heatIdx(sl.cpu)], on = sl.name === card.name || i === hoverCell;
            c.globalAlpha = reveal;
            dot(c, e.nx, e.ny, (3 + heatOf(sl.cpu) * 3) * U, mix(col, PAL.bright, 0.45), 0.95);
            c.strokeStyle = rgba(on ? PAL.bright : col, 0.85); c.lineWidth = 1.3 * U;
            c.beginPath(); c.arc(e.nx, e.ny, (on ? 15 : 10) * U, 0, TAU); c.stroke();
            const txt = `${sl.name} ${sl.cpu >= 10 ? sl.cpu.toFixed(0) : sl.cpu.toFixed(1)}%`;
            c.lineWidth = 3.5 * U; c.strokeStyle = rgba(PAL.bg, 0.9); c.strokeText(txt, e.nx, e.ny - 16 * U);
            c.fillStyle = rgba(mix(col, PAL.bright, 0.35), 0.95); c.fillText(txt, e.nx, e.ny - 16 * U);
          }
          c.globalAlpha = 1; c.textAlign = "start";
        } else clearOverlay();
        if (hoverCell >= 0 && !press.on && Math.random() < 0.01) hoverCell = -1;
      },
      hud: () => `${heading("FLOW")}<div class="amb-sub">${map ? `${map.slots.filter((sl) => sl.name).length} sections, one per process · density + colour = CPU` : "waiting for processes…"}</div>
        ${heatKey(HEAT)}
        <div class="amb-hint">Press to see each section's process · tap one for details · drag to swirl</div>`,
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // SIGNAL — a ridgeline waterfall of this machine. The front line is
  // "now": its peaks are the CPU cores side by side, its shoulders are
  // network down (left) and up (right), and it glides toward each new
  // stats sample instead of jumping. Copies of it peel off and recede,
  // so the screen is the last ~40 s of activity. Drag to tilt.
  // ══════════════════════════════════════════════════════════════
  const signal = (() => {
    const M = 140, ROWS = 68, EVERY = 0.6;   // samples per line, history lines, s per line
    let rows = [], acc = 0, tilt = 0.5, tiltT = 0.5, weights, seen = null, lx0 = 0, lwide = 0;
    const target = new Float32Array(M), live = new Float32Array(M), tmp = new Float32Array(M);
    // Colour: each line carries a snapshot of the per-core loads and the
    // net rates, eased like the shape. Its stroke is a left→right gradient:
    // download hue · one stop per core (theme cool → amber → red by that
    // core's load) · upload hue. Far lines sink toward the dim ink.
    const MAXC = 64, cores = new Float32Array(MAXC), coresT = new Float32Array(MAXC);
    let ncores = 0, rxv = 0, txv = 0, rxT = 0, txT = 0;
    const corePos = (k, n) => 0.22 + 0.56 * (k + 0.5) / n;
    function stops(src, n, rx, tx, fade) {
      const dl = PAL.cells[2], ul = PAL.cells[6], out = [];
      const tone = (col, lvl) => rgba(mix(mix(PAL.dim, col, 0.45 + 0.55 * lvl), PAL.dim, fade), 1);
      out.push([0, tone(dl, rx)], [0.16, tone(dl, rx)]);
      for (let k = 0; k < n; k++) out.push([corePos(k, n), tone(HEAT[heatIdx(src[k])], 0.6 + 0.4 * heatOf(src[k]))]);
      out.push([0.84, tone(ul, tx)], [1, tone(ul, tx)]);
      return out;
    }
    function paint(c, list) {
      const g = c.createLinearGradient(lx0, 0, lx0 + lwide, 0);
      for (const [pos, col] of list) g.addColorStop(pos, col);
      return g;
    }
    const log01 = (b) => clamp(Math.log10(1 + b / 300) / 5.2, 0, 1);  // ~300 B/s … ~50 MB/s
    // Rebuild the target shape when a new stats sample lands (1 Hz on
    // this layout). Wide core peaks + two blur passes keep it smooth.
    function aim() {
      const st = STATS;
      const per = st && st.cpu && Array.isArray(st.cpu.per) ? st.cpu.per : [];
      const n = per.length;
      if (!weights || weights.length !== M * n) {
        weights = new Float64Array(M * n);
        for (let i = 0; i < M; i++) for (let k = 0; k < n; k++) {
          const cxk = 0.22 + 0.56 * (k + 0.5) / n, w = 0.38 / Math.max(1, n);
          weights[i * n + k] = Math.exp(-(((i / (M - 1) - cxk) / w) ** 2));
        }
      }
      const rx = st && st.net ? log01(st.net.rx || 0) : 0, tx = st && st.net ? log01(st.net.tx || 0) : 0;
      ncores = Math.min(n, MAXC); rxT = rx; txT = tx;
      for (let k = 0; k < ncores; k++) coresT[k] = per[k];
      for (let i = 0; i < M; i++) {
        const x = i / (M - 1);
        let v = 0;
        for (let k = 0; k < n; k++) v += (per[k] / 100) * weights[i * n + k];
        target[i] = v + rx * 0.55 * Math.exp(-(((x - 0.12) / 0.06) ** 2)) + tx * 0.55 * Math.exp(-(((x - 0.88) / 0.06) ** 2));
      }
      for (let pass = 0; pass < 2; pass++) {
        tmp.set(target);
        for (let i = 1; i < M - 1; i++) target[i] = (tmp[i - 1] + 2 * tmp[i] + tmp[i + 1]) / 4;
      }
    }
    function line(c, prof, d, top, bot, amp) {
      const depth = d ** 1.6;
      const y0 = lerp(top, bot, depth), wide = lerp(0.42, 0.94, depth) * W, x0 = (W - wide) / 2, a = amp * lerp(0.35, 1, depth);
      lx0 = x0; lwide = wide;
      c.beginPath(); c.moveTo(x0, y0);
      for (let i = 0; i < M; i++) c.lineTo(x0 + wide * i / (M - 1), y0 - prof[i] * a);
      c.lineTo(x0 + wide, y0);
      c.fill();
      return depth;
    }
    return {
      label: "SIGNAL",
      init() { if (!rows.length) for (let i = 0; i < ROWS; i++) rows.push({ prof: new Float32Array(M), cores: new Float32Array(MAXC), n: 0, rx: 0, tx: 0, sq: -1 }); },
      palette() { for (const r of rows) r.sq = -1; },
      stir(x, y, vx, vy, down) { if (down) tiltT = clamp(tiltT + vy / H * 0.02, 0.15, 0.95); },
      tap() {},
      frame(c, dt, t) {
        if (STATS !== seen) { seen = STATS; aim(); }
        // Ease the live line toward the target; the faint texture drifts
        // continuously so quiet stretches still breathe.
        const k = 1 - Math.exp(-dt * 2.4);
        for (let i = 0; i < M; i++) {
          const x = i / (M - 1);
          const tex = 0.035 * (noise3(i * 0.16, t * 0.22, 3) + 1) * Math.sin(Math.PI * x) ** 2;
          live[i] += (target[i] + tex - live[i]) * k;
        }
        for (let j = 0; j < ncores; j++) cores[j] += (coresT[j] - cores[j]) * k;
        rxv += (rxT - rxv) * k; txv += (txT - txv) * k;
        acc += dt;
        while (acc >= EVERY) {
          acc -= EVERY;
          const row = rows.shift();
          row.prof.set(live); row.cores.set(cores); row.n = ncores; row.rx = rxv; row.tx = txv; row.sq = -1;
          rows.push(row);
        }
        tilt = lerp(tilt, tiltT, 1 - Math.exp(-dt * 4));
        clear(c);
        const phase = acc / EVERY;                  // history slides one slot per line
        const top = H * (0.32 - tilt * 0.14), bot = H * 0.93, amp = Math.min(W, H) * (0.18 + tilt * 0.1);
        c.lineJoin = "round"; c.fillStyle = rgba(PAL.bg, 1);
        // Oldest (far, top) first; each line masks the ones behind it.
        for (let r = 0; r < ROWS; r++) {
          const d = (r + 1 - phase) / ROWS;          // 0 far … 1 near (newest copy sits on the live line)
          if (d <= 0) continue;
          const row = rows[r], depth = line(c, row.prof, d, top, bot, amp);
          // Stop colours only change in 1/24 depth steps; the gradient
          // itself is rebuilt each frame because the line keeps moving.
          const q = Math.round(depth * 24);
          if (q !== row.sq) { row.sq = q; row.stops = stops(row.cores, row.n, row.rx, row.tx, (1 - q / 24) * 0.8); }
          c.strokeStyle = row.n ? paint(c, row.stops) : rgba(PAL.dim, 1);
          // The far end fades out over a few lines instead of popping.
          c.globalAlpha = opacity(lerp(0.25, 0.9, depth) * clamp(d * ROWS / 8, 0, 1)); c.lineWidth = lerp(0.7, 1.6, depth) * U;
          c.stroke(); c.globalAlpha = 1;
        }
        line(c, live, 1, top, bot, amp);
        const front = stops(cores, ncores, rxv, txv, 0);
        c.strokeStyle = ncores ? paint(c, front) : ink(PAL.accent); c.lineWidth = 2.1 * U; c.stroke();
        if (!PAL.light) { c.globalAlpha = 0.18; c.lineWidth = 7 * U; c.globalCompositeOperation = "lighter"; c.stroke(); c.globalCompositeOperation = "source-over"; c.globalAlpha = 1; }
      },
      hud() {
        const st = STATS, fmt = (b) => (b >= 1e6 ? (b / 1e6).toFixed(1) + " MB/s" : b >= 1e3 ? (b / 1e3).toFixed(0) + " KB/s" : (b | 0) + " B/s");
        return `${heading("SIGNAL")}<div class="amb-sub">${st && st.cpu ? `${st.cpu.per.length} cores · CPU ${st.cpu.avg.toFixed(0)}%` : "waiting for stats…"}${st && st.net ? ` · ↓ ${fmt(st.net.rx || 0)} · ↑ ${fmt(st.net.tx || 0)}` : ""}</div>
          <div class="amb-sub">peaks = cores (colour = load) · <span style="color:${rgba(PAL.cells[2], 1)}">left = download</span> · <span style="color:${rgba(PAL.cells[6], 1)}">right = upload</span> · last ~40 s</div>
          <div class="amb-hint">Drag up/down to tilt</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // SONAR — radar sweep over the watched containers/hosts. Range is
  // ping latency (log scale); down hosts blink. Drag to spin it.
  // ══════════════════════════════════════════════════════════════
  const sonar = (() => {
    let ang = -0.8, spin = 0, R = 0, cx = 0, cy = 0, ghosts = [], fs = 12;
    const lit = new Map(), left = [], right = [];
    const hosts = () => STATS?.containers?.list || [];
    const rOf = (ms) => ms == null ? 1 : clamp((Math.log10(ms) + 2) / 3, 0.08, 0.96);
    function ring(c, x, y, r, col, a, width = 1) {
      c.strokeStyle = rgba(col, a); c.lineWidth = width * U;
      c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke();
    }

    let dial;
    function drawDial(c) {
      clear(c);
      halo(c, PAL.deep, cx, cy, R * 1.6, 0.22);
      dot(c, cx, cy, R, PAL.accent, 0.035);
      ring(c, cx, cy, R, PAL.accent, 0.66, 1.4);
      ring(c, cx, cy, R * 1.07, PAL.ice, 0.2);
      c.font = `${fs * 0.88}px ${FONT}`; c.textAlign = "center";
      c.fillStyle = rgba(PAL.ice, 0.72);
      for (let step = 0; step < 2; step++) {
        c.beginPath();
        for (let i = 0; i < 180; i++) {
          if ((i % 5 === 0) !== !!step) continue;
          const a = (i / 180 - 0.25) * TAU, dx = Math.cos(a) * R, dy = Math.sin(a) * R;
          c.moveTo(cx + dx * 1.015, cy + dy * 1.015);
          c.lineTo(cx + dx * (step ? 1.06 : 1.032), cy + dy * (step ? 1.06 : 1.032));
          if (i % 15 === 0) {
            c.moveTo(cx, cy); c.lineTo(cx + dx, cy + dy);
            if (W > H * 1.65 || Math.abs(dx) < R * 0.8) c.fillText(String(i * 2).padStart(3, "0") + "°", cx + dx * 1.14, cy + dy * 1.14 + fs * 0.31);
          }
        }
        c.lineWidth = U; c.strokeStyle = rgba(PAL.accent, step ? 0.24 : 0.5); c.stroke();
      }
      c.setLineDash([2 * U, 5 * U]);
      for (let i = 1; i < 6; i += 2) ring(c, cx, cy, R * i / 6, PAL.ice, 0.24);
      c.setLineDash([]);
      c.textAlign = "left";
      for (const ms of [0.01, 0.1, 1, 10]) {
        const r = rOf(ms) * R;
        ring(c, cx, cy, r, PAL.ice, 0.32);
        c.fillText(ms + " ms", cx + fs * 0.4, cy - r - fs * 0.24);
      }
    }

    // Pack labels independently on each side. If a column fills up,
    // keep the blips and show as many complete names as will fit.
    function annotate(c, side, dir) {
      const gap = fs * 1.85, bottom = cy + R;
      const top = dir < 0 && W < H * 1.95 ? Math.max(cy - R, 11.5 * fs) : cy - R;
      side.sort((a, b) => a.y - b.y);
      const n = Math.min(side.length, 1 + Math.floor((bottom - top) / gap));
      let last = top - gap;
      c.textAlign = dir > 0 ? "left" : "right";
      c.font = `${fs}px ${FONT}`;
      for (let i = 0; i < n; i++) {
        const p = side[i], h = p.host;
        if (!p.text) {
          const value = h.up === false ? "DOWN" : h.ms != null ? h.ms.toFixed(h.ms < 1 ? 2 : 0) + " ms" : "…";
          const name = String(h.name || h.host);
          const limit = Math.max(4, Math.min(22, Math.floor((cx - R * 0.24) / (fs * 0.61)) - value.length - 3));
          p.text = (name.length > limit ? name.slice(0, limit - 1) + "…" : name) + "  " + value;
          p.width = c.measureText(p.text).width;
        }
        const { text, width } = p;
        const x = cx + dir * Math.min(R * 1.24, cx - width - fs);
        const y = clamp(p.y, last + gap, bottom - (n - i - 1) * gap);
        last = y;
        c.strokeStyle = rgba(p.col, 0.32 + 0.38 * p.lit); c.lineWidth = U;
        c.beginPath(); c.moveTo(p.x, p.y);
        c.lineTo(p.x + dir * Math.min(Math.abs(y - p.y), Math.abs(x - p.x) * 0.65), y);
        c.lineTo(x - dir * fs * 0.5, y); c.stroke();
        c.fillStyle = rgba(PAL.bg, 0.86);
        c.fillRect(x - (dir > 0 ? 0 : width) - fs * 0.25, y - fs * 0.68, width + fs * 0.5, fs * 1.36);
        c.fillStyle = rgba(mix(p.col, PAL.bright, 0.32), 0.9 + p.lit * 0.1);
        c.fillText(text, x, y + fs * 0.34);
      }
    }

    return {
      label: "SONAR",
      init(w, h) {
        R = Math.min(w, h) * 0.39; cx = w / 2; cy = h / 2;
        fs = Math.max(10 * DPR, 14 * U);
        for (const p of lit.values()) p.text = null;
        dial = document.createElement("canvas"); dial.width = w; dial.height = h;
        drawDial(dial.getContext("2d", { alpha: false }));
        ghosts = Array.from({ length: 140 }, () => {
          const a = rand(0, TAU), r = Math.sqrt(Math.random());
          return { a, x: cx + Math.cos(a) * r * R, y: cy + Math.sin(a) * r * R, lit: 0 };
        });
      },
      stir(x, y, vx, vy) {
        const dx = x - cx, dy = y - cy;
        spin = clamp(spin + (dx * vy - dy * vx) / Math.max(R * R * 0.04, dx * dx + dy * dy) * 0.035, -7, 7);
      },
      tap() {},
      frame(c, dt, t) {
        spin *= Math.exp(-dt * 1.2);
        const prev = ang, delta = dt * (TAU / 6 + spin);
        ang = (ang + delta + TAU) % TAU;
        const passed = (a) => ((delta < 0 ? prev - a : a - prev) + 2 * TAU) % TAU <= Math.abs(delta);
        c.drawImage(dial, 0, 0);

        // Continuous phosphor decay behind the sweep, even in reverse.
        c.globalCompositeOperation = glow();
        const wedge = c.createConicGradient(ang, cx, cy);
        for (const k of [0, 0.08, 0.25, 0.55, 1]) {
          wedge.addColorStop(delta < 0 ? k : 1 - k, rgba(PAL.accent, 0.4 * Math.exp(-k * 8)));
        }
        c.fillStyle = wedge; c.beginPath(); c.arc(cx, cy, R, 0, TAU); c.fill();
        const x = cx + Math.cos(ang) * R, y = cy + Math.sin(ang) * R;
        c.strokeStyle = rgba(PAL.accent, 0.95); c.lineWidth = 2 * U;
        c.beginPath(); c.moveTo(cx, cy); c.lineTo(x, y); c.stroke();
        halo(c, PAL.accent, x, y, 28 * U, 0.9);
        dot(c, x, y, 3 * U, PAL.bright, 1);
        const decay = Math.exp(-dt * 0.8);
        for (const g of ghosts) {
          if (passed(g.a)) g.lit = rand(0.15, 0.55);
          g.lit *= decay;
          if (g.lit > 0.025) dot(c, g.x, g.y, U * 1.45, PAL.ice, g.lit);
        }
        const ease = 1 - Math.exp(-dt * 5), fade = Math.exp(-dt * 0.64);
        left.length = right.length = 0;
        for (const h of hosts()) {
          const key = h.name || h.host;
          let p = lit.get(key);
          if (!p) {
            p = { a: (hash(key) % 3600) / 3600 * TAU, lit: 0, r: rOf(h.ms) };
            lit.set(key, p);
          }
          if (h !== p.host) {
            p.host = h; p.range = rOf(h.ms); p.text = null;
          }
          p.r = lerp(p.r, p.range, ease);
          p.x = cx + Math.cos(p.a) * p.r * R; p.y = cy + Math.sin(p.a) * p.r * R;
          p.lit = passed(p.a) ? 1 : p.lit * fade;
          const down = h.up === false, brightness = down ? 0.68 + 0.32 * Math.sin(t * 4) : 0.76 + 0.24 * p.lit;
          p.col = down ? PAL.crit : h.up == null ? PAL.dim : PAL.good;
          halo(c, p.col, p.x, p.y, (21 + 22 * p.lit) * U, brightness * 0.76);
          if (p.lit > 0.25) ring(c, p.x, p.y, (8 + 42 * (1 - p.lit)) * U, p.col, p.lit ** 2);
          if (down) ring(c, p.x, p.y, 9 * U, p.col, brightness, 1.5);
          dot(c, p.x, p.y, 4.2 * U, p.col, brightness);
          (p.x < cx ? left : right).push(p);
        }
        c.globalCompositeOperation = "source-over";
        annotate(c, left, -1); annotate(c, right, 1);
      },
      hud() {
        const list = hosts(), down = list.filter((h) => h.up === false).length;
        return `${heading("SONAR")}<div class="amb-sub">${list.length ? `${list.length} contacts · ${down} down` : "No watched hosts"}</div>
          <div class="amb-sub">${list.length ? "range = ping latency" : "Settings → Containers"}</div>
          <div class="amb-hint">Drag around the scope to spin it</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // CIPHER — digital rain. Bright columns spell this machine: process
  // names (white when idle → red when pegging a core, busier ones fall
  // more often), watched hosts and a few live readouts.
  // ══════════════════════════════════════════════════════════════
  const cipher = (() => {
    const GLYPHS = "0123456789ABCDEFZXVYHΛΨΣΔΩπμλΓΦ:<>=+*%#?{}[]";
    let cols = [], fs = 18, wind = 0, windX = -1, rain;
    // A shared weighted pool, invalidated by the next stats or process tick.
    let pool, poolStats, poolGroups, total;
    function words() {
      const w = [], st = STATS;
      const groups = PROCS.groups.length ? PROCS.groups : (st && Array.isArray(st.procs_top) ? st.procs_top : []);
      for (const g of groups.slice(0, 32)) {
        if (!g.name) continue;
        const pct = g.cpu >= 1 ? ` ${g.cpu.toFixed(0)}%` : "";
        w.push({ text: g.name.toUpperCase() + pct, proc: g.name, w: 1 + Math.min(g.cpu, 200) * 0.12 });
      }
      if (st && st.containers && Array.isArray(st.containers.list)) for (const h of st.containers.list) {
        if (h.name) w.push({ text: h.name.toUpperCase() + (h.up === false ? " DOWN" : ""), host: h, w: 0.35 });
      }
      if (st) {
        if (st.host) w.push({ text: String(st.host).toUpperCase(), w: 0.5 });
        if (st.cpu) w.push({ text: `CPU ${st.cpu.avg.toFixed(0)}%`, w: 0.4 });
        if (st.mem) w.push({ text: `MEM ${st.mem.percent.toFixed(0)}%`, w: 0.4 });
        if (st.load) w.push({ text: `LOAD ${st.load[0].toFixed(2)}`, w: 0.3 });
        if (st.uptime) w.push({ text: `UP ${Math.floor(st.uptime / 86400)}D`, w: 0.25 });
        if (st.procs) w.push({ text: `${st.procs} PROCS`, w: 0.25 });
      }
      return w.length ? w : [{ text: "VIGOSK", w: 1 }];
    }
    function decode(col) {
      if (poolStats !== STATS || poolGroups !== PROCS.groups) {
        poolStats = STATS; poolGroups = PROCS.groups;
        pool = words(); total = pool.reduce((a, x) => a + x.w, 0);
      }
      let r = Math.random() * total, pick = pool[0];
      for (const x of pool) if ((r -= x.w) <= 0) { pick = x; break; }
      col.entry = pick; col.word = pick.text.slice(0, 28);
      col.start = Math.max(0, Math.floor(col.y));
      col.len = Math.max(col.len, col.word.length + 4);
    }
    // Live colour for a decoded word — re-read every frame so a column
    // already on screen reddens if its process spikes.
    function wordCol(e) {
      if (!e) return PAL.warn;
      if (e.proc) { const g = PROCS.byName.get(e.proc); return HEAT_WHITE[heatIdx(g ? g.cpu : 0)]; }
      if (e.host) return e.host.up === false ? PAL.hot : PAL.good;
      return PAL.accent;
    }
    function reset(col, top) {
      col.y = top ? rand(-8, 0) : rand(-3, H / col.size + 6);
      col.sp = col.far ? rand(4, 10) : rand(8, 21);
      col.len = Math.floor(rand(10, 26)); col.seed = Math.floor(rand(0, 65535));
      col.word = null; col.entry = null; col.head = null;
      if (!col.far && Math.random() < 0.38) {
        decode(col);
        if (top) col.start = Math.floor(rand(0, Math.max(1, H / fs - col.word.length)));
      }
    }
    return {
      label: "CIPHER",
      enter() { procsOn(true); },
      leave() { procsOn(false); },
      init(w) {
        fs = Math.max(Math.round(18 * U), Math.round(13 * DPR));
        // Above 1080p, copying a full second surface costs more than
        // drawing the distant glyphs directly from the atlas.
        rain = null;
        if (w * H <= 1920 * 1080) {
          const layer = document.createElement("canvas");
          layer.width = w; layer.height = H;
          rain = layer.getContext("2d", { alpha: false });
          clear(rain);
        }
        // Pre-render both sizes and their fade ramps. A stable sequence
        // per column keeps letters in place as the head descends.
        cols = [];
        for (const far of [true, false]) {
          const size = far ? Math.round(fs * 0.62) : fs;
          const width = GLYPHS.length * size, height = 24 * size;
          const sheet = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(width, height) : document.createElement("canvas");
          if (!sheet.transferToImageBitmap) { sheet.width = width; sheet.height = height; }
          const b = sheet.getContext("2d");
          b.font = `${size * 0.93}px ${FONT}`; b.textAlign = "center";
          for (let row = 0; row < 24; row++) {
            b.fillStyle = rgba(row ? PAL.accent : PAL.bright, (far ? 0.24 : 1) * (1 - row / 24) ** 1.7);
            for (let i = 0; i < GLYPHS.length; i++) b.fillText(GLYPHS[i], (i + 0.5) * size, size * (row + 0.84));
          }
          const atlas = sheet.transferToImageBitmap ? sheet.transferToImageBitmap() : sheet;
          for (let x = size / 2; x < w; x += size) {
            const col = { size, x, far, atlas };
            reset(col, false); cols.push(col);
          }
        }
      },
      stir(x, y, vx) { windX = x; wind = clamp(vx / W, -3, 3); },
      tap(x, y) {
        for (const col of cols) if (!col.far && Math.abs(col.x - x) <= fs * 0.5) {
          if (col.entry && col.entry.proc) { openCard(col.entry.proc); return; }
        }
      },
      frame(c, dt) {
        wind *= Math.exp(-dt * 2);
        // The distant layer has no glow or live text. Between gusts,
        // only repaint the columns that have advanced to a new row.
        const calm = rain && Math.abs(wind) * fs * 0.85 < 0.5;
        if (!calm) clear(c);
        c.font = `bold ${fs * 0.94}px ${FONT}`; c.textAlign = "center";
        let farLayer = calm;
        for (const col of cols) {
          if (!col.far && farLayer) {
            c.drawImage(rain.canvas, 0, 0);
            farLayer = false;
          }
          const near = windX >= 0 ? Math.exp(-(((col.x - windX) / (W * 0.12)) ** 2)) : 0;
          col.y += dt * col.sp * (1 + Math.abs(wind) * near * 2);
          const { size, far, word } = col, head = Math.floor(col.y);
          if (far && calm) {
            if (head === col.head) continue;
            col.head = head;
            rain.fillRect(col.x - size / 2, 0, size, H);
          }
          if (head > H / size + col.len) { reset(col, true); continue; }
          if (head < 0) continue;
          const dest = far && calm ? rain : c;
          const x = col.x + Math.round(wind * near * size * 0.85);
          const wc = word ? wordCol(col.entry) : null;
          if (word) c.fillStyle = ink(wc);
          if (!far && col.y * size < H + size * 2.1) {
            const decoding = word && head >= col.start && head < col.start + word.length;
            halo(c, decoding ? wc : PAL.accent, x, col.y * size, size * 2.1, 0.44);
          }
          for (let i = Math.max(0, head - Math.floor(H / size)); i < col.len && i <= head; i++) {
            const row = head - i;
            const wi = row - col.start;
            if (word && wi >= 0 && wi < word.length) {
              c.globalAlpha = Math.min(1, (col.len - i) * 0.24);
              c.fillText(word[wi], x, (row + 0.84) * size); c.globalAlpha = 1;
            } else {
              const code = Math.imul(row + col.seed, 2654435761) >>> 16;
              const shade = Math.floor(24 * i / col.len);
              dest.drawImage(col.atlas, (code % GLYPHS.length) * size, shade * size, size, size, x - size / 2, row * size, size, size);
            }
          }
        }
      },
      hud: () => `${heading("CIPHER")}<div class="amb-sub">${STATS ? esc(STATS.host || "") + " · " : ""}process names by CPU · hosts · live readouts</div>
        ${heatKey(HEAT_WHITE)}
        <div class="amb-hint">Tap a process column to inspect · drag for wind</div>`,
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // TESSERACT — a slowly turning 4D hypercube whose eight cubic cells
  // hold every running process (up to 400). Process groups are packed
  // into cells as clusters of lattice points coloured by CPU. Drag to
  // orbit, pinch / scroll to zoom, tap empty space to dive toward the
  // nearest cluster; names fade in once you're close enough to read
  // them. Tap a point for its process card.
  // ══════════════════════════════════════════════════════════════
  const tesseract = (() => {
    const V = [], E = [];
    for (let i = 0; i < 16; i++) V.push([i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1, i & 8 ? 1 : -1]);
    for (let i = 0; i < 16; i++) for (let b = 0; b < 4; b++) { const j = i ^ (1 << b); if (i < j) E.push([i, j]); }
    // Cell = the cube where coordinate `a` is pinned to side `sd`.
    const CELLS = [];
    for (let a = 0; a < 4; a++) for (const sd of [-1, 1]) CELLS.push({ a, sd, used: new Uint8Array(125), n: 0 });
    const N = 5, CAP = N * N * N;
    const pts = new Map(), groupCell = new Map();
    let ts = 0, rot = 0, yaw = 0.7, pitch = 0.32, vyaw = 0.06, vpitch = 0;
    // Fly-to camera: it orbits a target point at distance 4.4 / zoom.
    // Zooming locks onto the process nearest your fingers / cursor and
    // the target glides to it, so zooming in really moves you closer to
    // that node (and its dot grows as you approach). Two fingers slide
    // the target to roam; a reticle + HUD line show what you're closing
    // in on and how far away it is.
    let zoom = 1, zoomT = 1, hover = null, F = 1, focus = null;
    let tx = 0, ty = 0, tz = 0, mx3 = 0, my3 = 0, mz3 = 0;   // current + manual target (3D)
    // Two-finger gesture state: each gesture settles early into ZOOM
    // (spread/pinch in place — may lock onto one process, once) or ROAM
    // (fingers travel — follows them 1:1, never locks, coasts on release).
    let gest = -1, gZoom = 1, gMove = 0, gMode = 0, gX = 0, gY = 0, gT = 0, vsx = 0, vsy = 0;
    let gD0 = 0, gDR = 0, gTw = 0;   // spread at start / at roam start (px), summed twist
    let dragAt = -1, dragX = 0, dragY = 0, touchedAt = -1e9, flingYaw = 0, flingPitch = 0;
    // The ambient spin hands control to you while you interact, then
    // eases back in after ~5–9 s of no input.
    const autoK = () => { const idle = (performance.now() - touchedAt) / 1000; return clamp((idle - 5) / 4, 0, 1); };
    const groupsVis = new Map();   // name → {x, y, n, cpu} of visible points (heat clouds)
    function zoomAt(r, x, y) {
      // Stay locked on the current target while you keep zooming near it;
      // pointing somewhere clearly different picks a new one.
      const R = Math.min(W, H) * 0.22;
      const keep = focus && focus.vis && (focus.sx - x) ** 2 + (focus.sy - y) ** 2 < (R * 1.4) ** 2;
      if (r > 1 && !keep) { const n = pick(x, y, R); if (n) focus = n; }
      zoomT = clamp(zoomT * r, 0.6, 14);
    }
    // Slide the target in the camera plane by a screen delta (content
    // follows the fingers). Roaming releases the focused node.
    function slide(dx, dy) {
      if (focus) { mx3 = tx; my3 = ty; mz3 = tz; focus = null; }
      const k = (4.4 / zoom) / F;
      // Move both the goal and the live target, so the view tracks the
      // fingers directly instead of easing behind them.
      const ddx = -(cy * dx + sy * sp * dy) * k, ddy = -cp * dy * k, ddz = -(sy * dx - cy * sp * dy) * k;
      mx3 += ddx; my3 += ddy; mz3 += ddz; tx += ddx; ty += ddy; tz += ddz;
    }
    const vp = V.map(() => [0, 0, 0, 0]);

    // Sticky placement: a process keeps its lattice point for life;
    // a group's members probe outward from one start index so they sit
    // together, and a new group goes to the emptiest cell.
    function sync() {
      if (PROCS.ts === ts) return;
      ts = PROCS.ts;
      const live = new Set(), names = new Set();
      for (const r of PROCS.rows) { live.add(r.pid); names.add(r.name); }
      for (const [pid, pt] of pts) if (!live.has(pid)) { const cl = CELLS[pt.cell]; cl.used[pt.slot] = 0; cl.n--; pts.delete(pid); }
      for (const r of PROCS.rows) {
        let pt = pts.get(r.pid);
        if (!pt) {
          let ci = groupCell.get(r.name);
          if (ci == null || CELLS[ci].n >= CAP) {
            ci = 0; CELLS.forEach((cl, i) => { if (cl.n < CELLS[ci].n) ci = i; });
            if (CELLS[ci].n >= CAP) continue;
            groupCell.set(r.name, ci);
          }
          const cl = CELLS[ci];
          let slot = hash(r.name) % CAP;
          while (cl.used[slot]) slot = (slot + 1) % CAP;
          cl.used[slot] = 1; cl.n++;
          const q = [slot % N, ((slot / N) | 0) % N, (slot / (N * N)) | 0].map((k) => (k / (N - 1) * 2 - 1) * 0.68);
          const p4 = [0, 0, 0, 0]; let qi = 0;
          for (let ax = 0; ax < 4; ax++) p4[ax] = ax === cl.a ? cl.sd : q[qi++];
          pt = { pid: r.pid, cell: ci, slot, p4, sx: 0, sy: 0, z: 0, s: 0, cpu: 0, vis: false };
          pts.set(r.pid, pt);
        }
        pt.name = r.name; pt.user = r.user; pt.cpuT = r.cpu; pt.mem = r.mem;
      }
      for (const name of groupCell.keys()) if (!PROCS.byName.has(name) && !names.has(name)) groupCell.delete(name);
    }

    // 4D rotate (XW + ZW planes), perspective into 3D, orbit camera,
    // perspective onto the screen. Writes into `o` to avoid garbage.
    let ca, sa, cb, sb, cy, sy, cp, sp, distance;
    function project(p, o) {
      let x = p[0] * ca - p[3] * sa, w = p[0] * sa + p[3] * ca;
      let z = p[2] * cb - w * sb; w = p[2] * sb + w * cb;
      const k = 1.9 / (2.9 - w);
      x = x * k - tx; const y = p[1] * k - ty; z = z * k - tz;
      const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
      const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
      const d = distance + z2;
      o[3] = w;
      if (d < 0.12) { o[2] = -1; return o; }
      o[0] = W / 2 + x1 / d * F; o[1] = H / 2 + y2 / d * F; o[2] = d;
      return o;
    }
    // A point's 3D position after the 4D turn (what the camera targets).
    function world(p, o) {
      const x = p[0] * ca - p[3] * sa; let w = p[0] * sa + p[3] * ca;
      const z = p[2] * cb - w * sb; w = p[2] * sb + w * cb;
      const k = 1.9 / (2.9 - w);
      o[0] = x * k; o[1] = p[1] * k; o[2] = z * k;
      return o;
    }
    function pick(x, y, rad) {
      let best = null, bd = rad * rad;
      for (const pt of pts.values()) {
        if (!pt.vis) continue;
        const d = (pt.sx - x) ** 2 + (pt.sy - y) ** 2;
        if (d < bd) { bd = d; best = pt; }
      }
      return best;
    }
    const tmp = [0, 0, 0, 0], labels = [];
    // Equal-height labels can overlap only in neighbouring bands.
    // Link accepted boxes by band, preserving the 160-name priority cut.
    const boxes = Array.from({ length: 160 }, () => ({}));
    let bands;
    function overlaps(band, x, end, y, h) {
      for (let row = band - 1; row <= band + 1; row++) {
        for (let i = bands[row]; i >= 0; i = boxes[i].next) {
          const b = boxes[i];
          if (x < b.end && end > b.x && y - h < b.y && y > b.y - h) return true;
        }
      }
      return false;
    }
    return {
      label: "TESSERACT",
      enter() { procsOn(true, true); },
      leave() { procsOn(false); },
      init(w, h) {
        F = Math.min(w, h) * 1.25;
        bands = new Int16Array(Math.ceil((h + 80) / (13 * U)) + 3);
        for (const pt of pts.values()) pt.label = null;
      },
      reset() { zoomT = 1; focus = null; mx3 = my3 = mz3 = 0; },
      // One finger looks around (drag sideways to turn, up/down to tilt,
      // with a little momentum); mouse hover highlights a point. Two
      // fingers: pinch zooms where they are, moving them pans, twisting
      // turns. Wheel zooms toward the cursor.
      stir(x, y, vx, vy, down) {
        if (!down) { hover = pick(x, y, 18 * U); return; }
        touchedAt = performance.now();
        if (dragAt !== press.at) { dragAt = press.at; dragX = x; dragY = y; return; }
        yaw += (x - dragX) / W * Math.PI * 1.3;
        pitch = clamp(pitch + (y - dragY) / H * 1.8, -1.3, 1.3);
        flingYaw = clamp(vx / W * Math.PI * 1.3, -3, 3); flingPitch = clamp(vy / H * 1.8, -2, 2);
        dragX = x; dragY = y;
      },
      pinch(r, x, y, twist = 0, mx = 0, my = 0, d = 0) {
        const now = performance.now();
        touchedAt = now;
        if (gest !== press.at) {
          gest = press.at; gZoom = 1; gMode = 0; gX = x - mx; gY = y - my; gT = now; vsx = vsy = 0;
          gD0 = d / r; gTw = 0;
        }
        gZoom *= r; gTw += twist;
        // Decide what the gesture is by comparing, in pixels, how much the
        // finger spread changed against how far the fingers travelled
        // (net, from the start — per-finger touch events make the midpoint
        // wobble). Nothing applies until it's clear; then the backlog is
        // applied in one go so no input is lost.
        const travel = Math.hypot(x - gX, y - gY), dS = Math.abs(d - gD0), T = 24 * DPR;
        if (!gMode) {
          if (dS > T && dS > 1.4 * travel) {
            gMode = 1;
            if (gZoom > 1) { const n = pick(gX, gY, Math.min(W, H) * 0.22); if (n) focus = n; }
            zoomT = clamp(zoomT * gZoom, 0.6, 14); zoom = zoomT;
          } else if (travel > T && travel > 1.2 * dS) {
            gMode = 2; gDR = d;
            slide(x - gX, y - gY);
          }
          gT = now;
          return;
        }
        if (gMode === 1 && travel > T * 3 && travel > dS) { gMode = 2; gDR = d; }   // a zoom that becomes a drag roams
        if (gMode === 1) { zoomT = clamp(zoomT * r, 0.6, 14); zoom = zoomT; }
        else {
          // Roaming: hand wobble doesn't zoom; only a deliberate spread /
          // pinch (> 30 %) does, from then on.
          if (Math.abs(Math.log(d / gDR)) > 0.3) { zoomT = clamp(zoomT * r, 0.6, 14); zoom = zoomT; }
          if (mx || my) {
            slide(mx, my);
            const dt = Math.max(8, now - gT) / 1000;
            vsx = clamp(lerp(vsx, mx / dt, 0.5), -1600, 1600); vsy = clamp(lerp(vsy, my / dt, 0.5), -1600, 1600);
          }
        }
        gT = now;
        // Twist turns it only once it's clearly intended (> ~11°).
        if (Math.abs(gTw) > 0.2) yaw += twist;
      },
      wheel(r, x, y) { touchedAt = performance.now(); zoomAt(r, x, y); },
      tap(x, y) {
        touchedAt = performance.now();
        const hit = pick(x, y, Math.max(16 * U, (hover && hover.r ? hover.r : 0) + 8 * U));
        if (hit) {
          // Fly to the point and open its card.
          openCard(hit.name); focus = hit; zoomT = Math.max(zoomT, 4);
          return;
        }
        closeCard();
      },
      frame(c, dt) {
        sync();
        const ke = 1 - Math.exp(-dt * 3.5);
        zoom = lerp(zoom, zoomT, ke);
        const ak = autoK();
        rot += dt * 0.16 / zoom ** 1.3 * ak;     // the 4D turn pauses while you look around
        // Releasing a drag throws a little momentum, then it decays into
        // the ambient spin (or stillness while you're still interacting).
        if (dragAt === press.at && press.on) {
          // Holding still before letting go shouldn't throw the cube.
          vyaw = 0; vpitch = 0; const k = Math.exp(-dt * 8); flingYaw *= k; flingPitch *= k;
        }
        else if (flingYaw || flingPitch) { vyaw = flingYaw; vpitch = flingPitch; flingYaw = flingPitch = 0; }
        if (!press.on) { yaw += vyaw * dt; pitch = clamp(pitch + vpitch * dt, -1.3, 1.3); }
        // Two-finger roam coasts briefly after release (not if you paused first).
        if (vsx || vsy) {
          if (press.on) { const k = Math.exp(-dt * 10); vsx *= k; vsy *= k; }
          else { slide(vsx * dt, vsy * dt); const k = Math.exp(-dt * 5.5); vsx *= k; vsy *= k; }
          if (Math.abs(vsx) + Math.abs(vsy) < 2) vsx = vsy = 0;
        }
        vyaw = lerp(vyaw, 0.05 / zoom * ak, 1 - Math.exp(-dt * 1.2)); vpitch *= Math.exp(-dt * 2.5);
        ca = Math.cos(rot); sa = Math.sin(rot); cb = Math.cos(rot * 0.62); sb = Math.sin(rot * 0.62);
        cy = Math.cos(yaw); sy = Math.sin(yaw); cp = Math.cos(pitch); sp = Math.sin(pitch);
        distance = 4.4 / zoom;
        // Glide the target to the focused node (it may still drift with
        // the 4D turn), or to wherever you've slid it.
        if (focus && !pts.has(focus.pid)) focus = null;
        const goal = focus ? world(focus.p4, tmp) : [mx3, my3, mz3];
        tx = lerp(tx, goal[0], ke); ty = lerp(ty, goal[1], ke); tz = lerp(tz, goal[2], ke);

        clear(c);
        halo(c, PAL.deep, W / 2, H / 2, Math.min(W, H) * 0.7, 0.12);
        // Hypercube frame: inner (w<0) and outer cubes tinted apart.
        for (let i = 0; i < V.length; i++) project(V[i], vp[i]);
        c.lineWidth = 1.3 * U;
        for (const [i, j] of E) {
          const a = vp[i], b = vp[j];
          if (a[2] < 0 || b[2] < 0) continue;
          c.strokeStyle = rgba(mix(PAL.ice, PAL.accent, (a[3] + b[3] + 2) / 4), 0.42);
          c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
        }

        // Processes, coloured by CPU heat. Busy groups also get a soft
        // heat cloud over their cluster, so hot areas read like a heatmap.
        labels.length = 0;
        const ease = 1 - Math.exp(-dt * 2.5);
        c.globalCompositeOperation = glow();
        for (const pt of pts.values()) {
          pt.cpu = lerp(pt.cpu, pt.cpuT || 0, ease);
          project(pt.p4, tmp);
          pt.vis = tmp[2] > 0 && tmp[0] > -40 && tmp[0] < W + 40 && tmp[1] > -40 && tmp[1] < H + 40;
          if (!pt.vis) continue;
          pt.sx = tmp[0]; pt.sy = tmp[1]; pt.z = tmp[2];
          const h = heatOf(pt.cpu), col = HEAT[Math.round(h * (HEAT_STEPS - 1))];
          // Real perspective size: a node grows as you fly toward it.
          const r = clamp((0.016 + h * 0.022) * F / tmp[2], 0.9 * U, 34 * U);
          const fog = clamp(1.6 - tmp[2] / (distance + 1.5), 0.25, 1);
          if (h > 0.15 || pt === hover || (card.name && pt.name === card.name)) halo(c, col, pt.sx, pt.sy, r * 6, (0.2 + h * 0.6) * fog);
          dot(c, pt.sx, pt.sy, r, col, 0.9 * fog);
          let g = groupsVis.get(pt.name);
          if (!g) groupsVis.set(pt.name, (g = { x: 0, y: 0, n: 0, cpu: 0 }));
          g.x += pt.sx; g.y += pt.sy; g.n++; g.cpu += pt.cpu;
          pt.r = r;
          if (r > 3.4 * U) labels.push(pt);
        }
        for (const [name, g] of groupsVis) {
          if (!g.n) { groupsVis.delete(name); continue; }
          if (g.cpu >= 1) {
            const h = heatOf(g.cpu);
            halo(c, HEAT[heatIdx(g.cpu)], g.x / g.n, g.y / g.n, (55 + Math.sqrt(g.n) * 20) * U * Math.min(3, Math.sqrt(zoom)), 0.16 + h * 0.6);
          }
          g.x = g.y = g.n = g.cpu = 0;
        }
        c.globalCompositeOperation = "source-over";
        if (hover && hover.vis) { c.strokeStyle = rgba(PAL.bright, 0.8); c.lineWidth = 1.2 * U; c.beginPath(); c.arc(hover.sx, hover.sy, hover.r + 5 * U, 0, TAU); c.stroke(); }
        // Reticle on the node you're flying toward.
        if (focus && focus.vis) {
          const rr = focus.r + 10 * U, t = performance.now() / 1000;
          c.strokeStyle = rgba(PAL.bright, 0.85); c.lineWidth = 1.4 * U;
          for (let q = 0; q < 4; q++) {
            const a0 = q * TAU / 4 + t * 0.6;
            c.beginPath(); c.arc(focus.sx, focus.sy, rr, a0, a0 + 0.9); c.stroke();
          }
        }

        // Names once you're close: nearest/busiest first, no overlaps.
        if (labels.length) {
          labels.sort((a, b) => b.r - a.r || b.cpu - a.cpu);
          c.font = `600 ${Math.round(11 * U)}px ${FONT}`; c.textAlign = "left"; c.lineJoin = "round";
          const hgt = 13 * U;
          bands.fill(-1);
          let count = 0;
          c.lineWidth = 3 * U;
          for (const pt of labels) {
            // Names fade in as a dot grows past readable size.
            const alpha = clamp((pt.r - 3.4 * U) / (2.5 * U), 0, 1);
            c.strokeStyle = rgba(PAL.bg, 0.85 * alpha);
            if (count >= boxes.length) break;
            const pct = pt.cpu >= 1 ? Math.round(pt.cpu) : 0;
            if (pt.labelName !== pt.name || pt.pct !== pct || !pt.label) {
              pt.labelName = pt.name; pt.pct = pct;
              pt.label = pct ? `${pt.name} ${pct}%` : pt.name;
              pt.width = c.measureText(pt.label).width;
            }
            const x = pt.sx + pt.r + 4 * U, y = pt.sy + 4 * U;
            const band = 1 + Math.floor((pt.sy + 40) / hgt);
            if (overlaps(band, x, x + pt.width, y, hgt)) continue;
            const b = boxes[count];
            b.x = x; b.end = x + pt.width; b.y = y; b.next = bands[band]; bands[band] = count++;
            c.strokeText(pt.label, x, y);
            c.fillStyle = rgba(mix(HEAT[heatIdx(pt.cpu)], PAL.bright, 0.4), alpha); c.fillText(pt.label, x, y);
          }
        }
      },
      hud() {
        let busy = 0;
        for (const pt of pts.values()) if (pt.cpu >= 1) busy++;
        // How close you are: camera distance to the focused node, in
        // lattice steps (neighbouring processes sit ~0.34 apart).
        const near = focus && focus.vis ? `<div class="amb-sub">→ <b>${esc(focus.name)}</b> · ${(focus.z / 0.34).toFixed(1)} steps away</div>` : "";
        return `${heading("TESSERACT")}<div class="amb-sub">${pts.size} processes in 8 cells · ${busy} using CPU · zoom ${zoom.toFixed(1)}×</div>
          ${near}
          ${heatKey(HEAT)}
          ${zoomT > 1.05 || focus || Math.abs(mx3) + Math.abs(my3) + Math.abs(mz3) > 0.01 ? `<button class="amb-badge amb-reset" data-amb-action="scene-reset">RESET VIEW</button>` : ""}
          <div class="amb-hint">Drag to look around · pinch / scroll toward a process to fly to it · two fingers to roam · tap a point to inspect</div>`;
      },
    };
  })();

  // ── Scene registry + persistence ────────────────────────────────
  const store = (k, f, ok) => { try { const v = localStorage.getItem("kiosk.ambient." + k); return v != null && ok(v) ? v : f; } catch (e) { return f; } };
  const save = (k, v) => { try { localStorage.setItem("kiosk.ambient." + k, String(v)); } catch (e) {} };
  const KIT = {
    get W() { return W; }, get H() { return H; }, get U() { return U; }, get PAL() { return PAL; }, get FONT() { return FONT; },
    get HEAT() { return HEAT; }, get STATS() { return STATS; }, get q() { return LEVELS[level].q; }, get showInfo() { return info; },
    LIVE, PROCS, TAU, press, clamp, lerp, rand, mix, rgba, esc, hash, hsl, ink, halo, dot, glow, clear, heading, heatIdx, heatOf, heatKey,
    noise3, procsOn, openCard, closeCard, store, save,
  };
  const SCENES = { neural, threats, flow, signal, tesseract, sonar, cipher };
  for (const make of window.__ambientScenes || []) Object.assign(SCENES, make(KIT));
  const ORDER = Object.keys(SCENES);
  const ALIAS = { warp: "signal" };   // renamed scenes keep old links/settings working
  const AUTO_STEPS = [1, 2, 5, 10, 15, 30, 60];
  let autoMin = (() => { try { const v = +localStorage.getItem("kiosk.ambient.autoMin"); return AUTO_STEPS.includes(v) ? v : 5; } catch (e) { return 5; } })();
  let sceneId = (() => {
    try {
      let q = new URLSearchParams(location.search).get("scene");
      q = ALIAS[q] || q;
      if (ORDER.includes(q)) return q;
      let s = localStorage.getItem("kiosk.ambient.scene");
      s = ALIAS[s] || s;
      return ORDER.includes(s) ? s : "neural";
    } catch (e) { return "neural"; }
  })();
  let auto = (() => { try { return localStorage.getItem("kiosk.ambient.auto") === "1"; } catch (e) { return false; } })();
  // SCENE INFO off = art only: no title, stats, legends or hint. Cards you
  // tap open, press/zoom labels and the hold-for-scenes dock still work.
  const showInfo = () => info;
  let info = (() => { try { return localStorage.getItem("kiosk.ambient.info") !== "0"; } catch (e) { return true; } })();
  const applyInfo = () => root.classList.toggle("amb-clean", !info);
  // SMART rotation, transition length, and scenes left out of rotation.
  const SHOW_STEPS = [30, 60, 90, 180, 300, 600], FADE_STEPS = [300, 650, 1500, 3000];
  let smartOn = store("smart", "0", () => true) === "1";
  let minShow = +store("minShow", "90", (v) => SHOW_STEPS.includes(+v));
  let fadeMs = +store("fadeMs", "650", (v) => FADE_STEPS.includes(+v));
  let sense = store("sense", "normal", (v) => ["low", "normal", "high"].includes(v));
  const skipped = new Set(store("skip", "", () => true).split(",").filter((id) => ORDER.includes(id)));
  let scene = SCENES[sceneId];
  let lastHud = "";
  let active = false, raf = 0, last = 0, lastSwitch = performance.now(), hudAt = 0, dockTimer = 0;

  function sceneCall(fn, ...a) { if (scene && typeof scene[fn] === "function") return scene[fn](...a); }

  function resize() {
    const r = root.getBoundingClientRect();
    // A native 4K panel already has enough pixels for the finest lines.
    DPR = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(3840 * 2160 / (r.width * r.height)));
    W = Math.max(1, Math.round(r.width * DPR)); H = Math.max(1, Math.round(r.height * DPR));
    U = Math.max(0.7 * DPR, Math.min(W, H) / 950);
    canvas.width = W; canvas.height = H;
    overEl.width = W; overEl.height = H; overDirty = false;
    clear(ctx);
    for (const s of Object.values(SCENES)) s._sized = false;
    scene.init(W, H); scene._sized = true;
    hudAt = 0;
  }

  // Crossfade a still of the outgoing scene. Only the new scene runs,
  // and the transition never gets painted into particle trails.
  let still = null;
  function crossfade() {
    if (still) still.remove();
    const img = document.createElement("canvas");
    img.width = W; img.height = H; img.className = "amb-still";
    img.getContext("2d").drawImage(canvas, 0, 0);
    canvas.after(img); still = img;
    img.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fadeMs, easing: "ease-in-out", fill: "forwards" }).onfinish = () => {
      img.remove();
      if (still === img) still = null;
    };
  }

  // Hand back a scene's cached art; init() rebuilds it on the next visit.
  function release() { if (scene.release) { sceneCall("free"); scene._sized = false; } }

  function setScene(id, opts) {
    if (!ORDER.includes(id)) return;
    if (!opts || !opts.quiet) smart.picked = performance.now();
    if (active) { crossfade(); sceneCall("leave"); release(); }
    sceneId = id; scene = SCENES[id];
    closeCard(); clearOverlay();
    try { localStorage.setItem("kiosk.ambient.scene", id); } catch (e) {}
    if (active) {
      if (!scene._sized) { scene.init(W, H); scene._sized = true; }
      clear(ctx);
      sceneCall("enter");
      hudEl.animate([{ opacity: 0 }, { opacity: 1 }], 500);
    }
    lastSwitch = performance.now(); hudAt = 0;
    renderDock();
    if (!opts || !opts.quiet) showDock();
  }
  const step = (d, opts) => setScene(ORDER[(ORDER.indexOf(sceneId) + d + ORDER.length) % ORDER.length], opts);

  // HUD detail lines read top-to-bottom: every " · "-separated item of an
  // .amb-sub line gets its own line (applies to every scene's hud()).
  const stackSubs = (h) => h.replace(/<div class="amb-sub">([\s\S]*?)<\/div>/g, (m, inner) =>
    inner.split(/\s+·\s+/).map((t) => t.trim()).filter(Boolean).map((t) => `<div class="amb-sub">${t}</div>`).join(""));

  // ── Frame pacing and adaptive quality ───────────────────────────
  // A monitor shouldn't be the load it reports. Scenes are paced to the
  // chosen frame rate (30 by default). In AUTO quality a governor watches
  // what frames really cost, how many arrive late and how busy the machine
  // is; it steps detail (`q`, which scenes scale their counts by) and frame
  // rate down fast, and back up slowly.
  const LEVELS = [{ q: 1, fps: 60 }, { q: 0.7, fps: 30 }, { q: 0.45, fps: 20 }, { q: 0.3, fps: 12 }];
  const QUALITY = ["auto", "high", "eco"], FPS = ["15", "30", "60"];
  let quality = store("quality", "auto", (v) => QUALITY.includes(v));
  let fpsMax = +store("fps", "30", (v) => FPS.includes(v));
  let level = quality === "eco" ? 2 : 0;
  const gov = { cost: 0, late: 0, n: 0, at: 0, calm: 0 };
  const fpsNow = () => Math.min(fpsMax, scene.fps || 60, quality === "high" ? 60 : LEVELS[level].fps);
  function setQuality(v) { quality = v; level = v === "eco" ? 2 : 0; gov.calm = 0; save("quality", v); }
  function govern(now, gap, cost) {
    const budget = 1000 / fpsNow();
    gov.cost += (cost - gov.cost) * 0.1; gov.n++;
    if (gap > budget * 1.6) gov.late++;
    if (now - gov.at < 2000) return;
    const late = gov.late / gov.n, cpu = LIVE.ok ? LIVE.cpu : 0;
    gov.at = now; gov.n = gov.late = 0;
    root.dataset.detail = LEVELS[level].q;     // what the governor settled on
    if (quality !== "auto") return;
    if (cpu > 0.85 || gov.cost > budget * 0.4 || late > 0.3) { level = Math.min(LEVELS.length - 1, level + 1); gov.calm = 0; }
    else if (cpu < 0.7 && gov.cost < budget * 0.2 && late < 0.1) { if (++gov.calm >= 5 && level) { level--; gov.calm = 0; } }
    else gov.calm = 0;
  }

  let nap = 0;
  function nextFrame(now) {
    const fps = fpsNow();
    // Sleep on a timer until just before the due frame: asking for every
    // animation frame and skipping some would still wake the renderer at 60.
    if (fps >= 60) raf = requestAnimationFrame(loop);
    else nap = setTimeout(() => { raf = requestAnimationFrame(loop); }, Math.max(0, 1000 / fps - 3 - (performance.now() - now)));
  }
  function stopLoop() { cancelAnimationFrame(raf); clearTimeout(nap); raf = nap = 0; }

  function loop(now) {
    // Chromium can answer with the previous tick's frame: too early, so wait
    // for the next one instead of drawing twice as often as asked.
    if (now - last < 1000 / fpsNow() - 5) { raf = requestAnimationFrame(loop); return; }
    const gap = now - last, dt = clamp(gap / 1000, 0.001, 0.1);
    last = now;
    easeLive(dt);
    const t0 = performance.now();
    ctx.save(); scene.frame(ctx, dt, now / 1000); ctx.restore();
    govern(now, gap, performance.now() - t0);
    if (!hudAt || now - hudAt > 1000) {
      hudAt = now;
      if (info) {
        const content = stackSubs(scene.hud()) + (LIVE.ok || now - lastSwitch < 6000 ? "" : `<div class="amb-sub">waiting for telemetry…</div>`);
        if (content !== lastHud) { hudEl.innerHTML = content; lastHud = content; }
      }
      renderCard();
      if (auto) rotate(now);
    }
    nextFrame(now);
  }

  // ── Rotation: by the clock, or SMART (by what the machine is doing) ─
  // SMART keeps ~20 s rolling averages. The mood furthest over its
  // threshold wins; the current mood gets 10 points of slack so it can't
  // flap, every scene stays up for the minimum time, and picking a scene
  // by hand is left alone for ten minutes.
  const MOODS = {
    load:  ["reactor", "neural"],
    io:    ["ocean", "signal"],
    mem:   ["metropolis", "tesseract"],
    procs: ["ecosystem", "tree", "crew", "flow"],
    calm:  ["aurora", "crew", "hourglass", "life"],
  };
  const LIMITS = { load: 65, io: 60, mem: 75, procs: 45 };
  const SENSE = { low: 12, normal: 0, high: -15 };
  const smart = { avg: { load: 0, io: 0, mem: 0, procs: 0 }, mood: "calm", at: 0, count: null, picked: -1e9 };
  const included = (id) => SCENES[id] && !skipped.has(id);
  function rotate(now) {
    if (document.querySelector(".theme-modal.show, .vigosk-menu.show") || press.on) return;
    if (!smartOn) {
      if (now - lastSwitch > autoMin * 60000) {
        const list = ORDER.filter((id) => included(id) || id === sceneId);
        if (list.length > 1) setScene(list[(list.indexOf(sceneId) + 1) % list.length], { quiet: true });
      }
      return;
    }
    const dt = clamp((now - smart.at) / 1000, 0, 5), k = 1 - Math.exp(-dt / 20), n = STATS?.procs;
    smart.at = now;
    if (!LIVE.ok) return;
    const churn = smart.count == null || n == null || !dt ? 0 : Math.abs(n - smart.count) / dt;
    smart.count = n;
    const live = { load: Math.max(LIVE.cpu, LIVE.gpu) * 100, io: Math.max(LIVE.disk, LIVE.net) * 100, mem: LIVE.mem * 100, procs: clamp(churn * 10, 0, 100) };
    let best = "calm", top = 0;
    for (const m of Object.keys(LIMITS)) {
      smart.avg[m] += (live[m] - smart.avg[m]) * k;
      const over = smart.avg[m] - LIMITS[m] - SENSE[sense] + (m === smart.mood ? 10 : 0);
      if (over > top) { top = over; best = m; }
    }
    if (now - lastSwitch < minShow * 1000 || now - smart.picked < 600000) return;
    const list = MOODS[best].filter(included);
    const changed = best !== smart.mood;
    smart.mood = best;
    if (!list.length) return;
    const at = list.indexOf(sceneId);
    // Same mood: stay, but walk through its scenes every few minutes.
    if (at >= 0 && (!changed && now - lastSwitch < Math.max(5, minShow / 60) * 60000 || list.length < 2)) return;
    if (at >= 0 && changed) return;
    setScene(list[(at + 1) % list.length], { quiet: true });
  }

  function sync() {
    const want = html.getAttribute("data-layout") === "ambient" && !document.hidden;
    if (want === active) return;
    active = want;
    if (active) {
      readPalette(); resize(); sceneCall("enter"); lastSwitch = last = performance.now();
      smart.at = last; gov.at = last; stopLoop(); raf = requestAnimationFrame(loop); renderDock(); showTip();
    } else {
      stopLoop(); sceneCall("leave"); release(); clearOverlay();
      clearTimeout(dockTimer); clearTimeout(rzT); clearTimeout(holdTimer); clearTimeout(tipTimer);
      root.classList.remove("amb-awake", "amb-tipping");
      configRequest?.abort(); configRequest = null;
      still?.remove(); still = null;
      touches.clear(); ptr.down = false; ptr.pinch = ptr.t = 0; press.on = false;
    }
  }

  // ── Dock: scene chips, opened by press-and-hold ─────────────────
  // Taps, drags and pinches belong to the scene, so the dock never
  // appears on its own — hold anywhere (or use ←/→) to bring it up.
  function renderDock() {
    if (!dockEl) return;
    root.dataset.scene = sceneId;
    // Settings ride along at the end of the dock (the header is hidden in
    // this layout), so they appear with it on press-and-hold.
    dockEl.innerHTML = ORDER.map((id) => `<button class="amb-chip${id === sceneId ? " on" : ""}" data-scene="${id}">${SCENES[id].label}</button>`).join("")
      + `<button class="amb-chip amb-set" data-amb-action="settings" title="Settings" aria-label="Settings">⚙</button>`;
  }
  const dockOpen = () => root.classList.contains("amb-awake");
  function showDock(ms = 6000) {
    if (!active || !dockEl) return;
    root.classList.add("amb-awake"); root.classList.remove("amb-tipping");
    clearTimeout(dockTimer);
    dockTimer = setTimeout(hideDock, ms);
  }
  function hideDock() { clearTimeout(dockTimer); root.classList.remove("amb-awake"); }
  // One-off hint when the layout opens so the hold gesture is findable.
  let tipTimer = 0;
  function showTip() {
    root.classList.add("amb-tipping");
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => root.classList.remove("amb-tipping"), 4500);
  }
  const tipEl = document.createElement("div");
  tipEl.className = "amb-tip"; tipEl.textContent = "Press and hold anywhere for scenes and settings";
  root.appendChild(tipEl);

  // Scene rotation lives in the main Settings menu (SCENE ROTATION row);
  // app.js calls these. One control: OFF → 1 … 60 MIN → OFF.
  function saveRotation() {
    try { localStorage.setItem("kiosk.ambient.auto", auto ? "1" : "0"); localStorage.setItem("kiosk.ambient.autoMin", String(autoMin)); } catch (e) {}
    save("smart", smartOn ? 1 : 0); smart.picked = -1e9;
    lastSwitch = performance.now();
  }
  function toggleAuto() { auto = !auto; saveRotation(); }
  window.__ambientInfo = {
    label: () => (info ? "SHOWN" : "HIDDEN"),
    toggle() {
      info = !info;
      try { localStorage.setItem("kiosk.ambient.info", info ? "1" : "0"); } catch (e) {}
      applyInfo(); lastHud = ""; hudAt = 0;
      return this.label();
    },
  };
  window.__ambientRotation = {
    label: () => (!auto ? "OFF" : smartOn ? "SMART" : `EVERY ${autoMin} MIN`),
    cycle() {
      if (!auto) { auto = true; smartOn = true; }
      else if (smartOn) { smartOn = false; autoMin = AUTO_STEPS[0]; }
      else if (autoMin === AUTO_STEPS[AUTO_STEPS.length - 1]) auto = false;
      else autoMin = AUTO_STEPS[AUTO_STEPS.indexOf(autoMin) + 1];
      saveRotation();
      return this.label();
    },
  };

  // ── AMBIENT SCENES settings modal ───────────────────────────────
  const after = (list, v) => list[(list.indexOf(v) + 1) % list.length];
  const span = (sec) => (sec < 60 ? sec + " S" : sec / 60 + " MIN");
  const ROWS = [
    ["ROTATION", () => window.__ambientRotation.label(), () => window.__ambientRotation.cycle()],
    ["SMART · SHORTEST STAY", () => span(minShow), () => save("minShow", (minShow = after(SHOW_STEPS, minShow)))],
    ["SMART · SENSITIVITY", () => sense.toUpperCase(), () => save("sense", (sense = after(["low", "normal", "high"], sense)))],
    ["TRANSITION", () => fadeMs / 1000 + " S", () => save("fadeMs", (fadeMs = after(FADE_STEPS, fadeMs)))],
    ["FRAME RATE", () => "UP TO " + fpsMax, () => save("fps", (fpsMax = +after(FPS, String(fpsMax))))],
    ["QUALITY", () => quality.toUpperCase(), () => setQuality(after(QUALITY, quality))],
    ...Object.values(SCENES).flatMap((s) => s.settings || []),
  ];
  const modal = document.getElementById("ambient-modal"), rowsEl = document.getElementById("ambient-settings");
  function renderSettings() {
    rowsEl.innerHTML = `<div class="settings-section">${ROWS.map(([label, value], i) =>
      `<button class="settings-btn" data-row="${i}"><span class="settings-btn-label">${label}</span><span class="settings-btn-value">${esc(value())}</span></button>`).join("")}</div>
      <div class="settings-section"><div class="settings-section-title">SCENES IN ROTATION</div><div class="amb-picks">${ORDER.map((id) =>
      `<button class="amb-chip${skipped.has(id) ? "" : " on"}" data-pick="${id}">${SCENES[id].label}</button>`).join("")}</div></div>`;
  }
  if (modal && rowsEl) {
    window.__ambientSettings = {
      open() { renderSettings(); modal.classList.add("show"); },
      close() { modal.classList.remove("show"); },
    };
    modal.addEventListener("pointerdown", (e) => e.stopPropagation());
    modal.addEventListener("pointerup", (e) => e.stopPropagation());
    modal.addEventListener("click", (e) => {
      if (e.target === modal) { window.__ambientSettings.close(); return; }
      const b = e.target.closest("[data-row],[data-pick]");
      if (!b) return;
      e.stopPropagation();
      if (b.dataset.row) ROWS[b.dataset.row][2]();
      else {
        const id = b.dataset.pick;
        if (!skipped.delete(id)) skipped.add(id);
        save("skip", [...skipped].join(","));
      }
      renderSettings();
    });
  }

  let configRequest;
  async function enableThreatFeed() {
    if (!active || configRequest) return;
    configRequest = new AbortController();
    const { signal } = configRequest;
    try {
      const cfg = await (await fetch("api/config", { cache: "no-store", signal })).json();
      if (signal.aborted) return;
      cfg.threats = { enabled: true };
      await fetch("api/config", { signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cfg) });
      if (!signal.aborted && active && scene === threats) sceneCall("enter");
    } catch (e) { /* stays simulated */ }
    finally { if (!signal.aborted) configRequest = null; }
  }

  const stop = (e) => e.stopPropagation();
  for (const el of [dockEl, hudEl, cardEl]) {
    if (!el) continue;
    el.addEventListener("pointerdown", stop); el.addEventListener("pointerup", stop);
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      e.stopPropagation();
      if (b.dataset.ambAction === "close-card") { closeCard(); return; }
      if (b.dataset.scene) setScene(b.dataset.scene);
      else if (b.dataset.ambAction === "scene-reset") sceneCall("reset");
      else if (b.dataset.ambAction === "enable-threats") enableThreatFeed();
      else if (b.dataset.ambAction === "settings") { if (window.__kioskOpenSettings) window.__kioskOpenSettings(); }
      else if (b.dataset.ambAction) { sceneCall("action", b.dataset.ambAction); hudAt = 0; }
    });
  }

  // ── Pointer: stir on drag (touch) or hover (mouse), tap = short click.
  // pointerdown/up stop propagating so the global swipe-to-change-theme
  // gesture in app.js doesn't fire while you're playing with a scene.
  // Two fingers down = pinch (routed to scene.pinch, no stir/tap).
  const ptr = { x: 0, y: 0, t: 0, down: false, sx: 0, sy: 0, st: 0, pinch: 0 };
  // Press-and-hold (still finger, 550 ms) toggles the scene dock. A
  // tap while the dock is open just closes it.
  const HOLD_MS = 550;
  let holdTimer = 0, swallow = false;
  const still2 = () => Math.hypot(ptr.x - ptr.sx, ptr.y - ptr.sy) < 12 * DPR;
  const touches = new Map();
  const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  canvas.addEventListener("pointerdown", (e) => {
    stop(e);
    touches.set(e.pointerId, { x: e.clientX * DPR, y: e.clientY * DPR });
    press.on = true; press.at = performance.now();
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      ptr.pinch = spread(); ptr.ang = Math.atan2(b.y - a.y, b.x - a.x); ptr.mx = (a.x + b.x) / 2; ptr.my = (a.y + b.y) / 2;
      ptr.down = false; clearTimeout(holdTimer); return;
    }
    ptr.down = true; ptr.x = ptr.sx = e.clientX * DPR; ptr.y = ptr.sy = e.clientY * DPR; ptr.t = ptr.st = performance.now();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    swallow = dockOpen();
    if (swallow) hideDock();
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      if (!ptr.down || ptr.pinch || !still2()) return;
      ptr.down = false; swallow = true;
      showDock();
    }, HOLD_MS);
  });
  canvas.addEventListener("pointermove", (e) => {
    const now = performance.now(), x = e.clientX * DPR, y = e.clientY * DPR;
    if (touches.has(e.pointerId)) touches.set(e.pointerId, { x, y });
    if (touches.size === 2 && ptr.pinch) {
      // pinch(ratio, midX, midY, twist radians, midpoint dx, dy)
      const d = spread(), [a, b] = [...touches.values()];
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, ang = Math.atan2(b.y - a.y, b.x - a.x);
      let tw = ang - ptr.ang; if (tw > Math.PI) tw -= TAU; else if (tw < -Math.PI) tw += TAU;
      sceneCall("pinch", d / ptr.pinch, mx, my, tw, mx - ptr.mx, my - ptr.my, d);
      ptr.pinch = d; ptr.ang = ang; ptr.mx = mx; ptr.my = my; return;
    }
    const dt = Math.max(8, now - ptr.t) / 1000;
    if ((ptr.down || e.pointerType === "mouse") && ptr.t) sceneCall("stir", x, y, (x - ptr.x) / dt, (y - ptr.y) / dt, ptr.down);
    ptr.x = x; ptr.y = y; ptr.t = now;
    if (ptr.down && !still2()) clearTimeout(holdTimer);
  });
  const up = (e) => {
    stop(e);
    touches.delete(e.pointerId);
    clearTimeout(holdTimer);
    if (!touches.size) { press.on = false; press.at = performance.now(); }
    if (ptr.pinch) { if (!touches.size) ptr.pinch = 0; ptr.down = false; return; }
    if (swallow) { swallow = false; ptr.down = false; return; }
    if (ptr.down && performance.now() - ptr.st < 350 && Math.hypot(ptr.x - ptr.sx, ptr.y - ptr.sy) < 12 * DPR) sceneCall("tap", ptr.x, ptr.y);
    ptr.down = false;
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", (e) => { stop(e); clearTimeout(holdTimer); touches.delete(e.pointerId); ptr.down = false; if (!touches.size) { ptr.pinch = 0; press.on = false; } });
  canvas.addEventListener("wheel", (e) => {
    if (!active || !scene.wheel) return;
    e.preventDefault();
    scene.wheel(Math.exp(-e.deltaY * 0.0015), e.clientX * DPR, e.clientY * DPR);
  }, { passive: false });

  // ←/→ cycle scenes, R toggles auto-rotate. The global key router in
  // layouts.js doesn't use these in the live layer, and we bail when any
  // modal or the VIGOSK menu is open so its own navigation wins.
  window.addEventListener("keydown", (e) => {
    if (!active || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector(".theme-modal.show, .vigosk-menu.show")) return;
    if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
    else if (e.key === "r" || e.key === "R") { e.preventDefault(); toggleAuto(); }
  });

  new MutationObserver((muts) => {
    const wasActive = active;
    sync();
    if (active && wasActive && muts.some((m) => m.attributeName === "data-theme")) { readPalette(); resize(); }
  }).observe(html, { attributes: true, attributeFilter: ["data-layout", "data-theme"] });
  document.addEventListener("visibilitychange", sync);
  let rzT = 0;
  window.addEventListener("resize", () => {
    if (!active) return;
    clearTimeout(rzT); rzT = setTimeout(resize, 150);
  });

  applyInfo();
  sync();
})();
