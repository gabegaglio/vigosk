"use strict";

// ══════════════════════════════════════════════════════════════════
// AMBIENT layout (key 0) — full-screen generative scenes.
// ──────────────────────────────────────────────────────────────────
// One canvas, several scenes. Each scene is a plain object:
//   init(w, h)            build geometry for the current size
//   frame(ctx, dt, t)     draw one frame (dt seconds, t = clock seconds)
//   stir(x, y, vx, vy)    pointer moved through the scene (px, px/s)
//   tap(x, y)             short tap / click
//   hud()                 refresh the DOM overlay (called ~1 Hz)
//   enter() / leave()     optional lifecycle hooks
//   trails                true ⇒ the canvas is faded, not cleared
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

  function dot(c, x, y, r, col, alpha) {
    c.fillStyle = rgba(col, alpha);
    c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  }

  function clear(c) {
    c.fillStyle = rgba(PAL.bg, 1); c.fillRect(0, 0, W, H);
  }

  function heading(name, badge = "") {
    return `<div class="amb-title">${name} ${badge}</div>`;
  }

  // Live stats from the shared /api/stats tick.
  let STATS = null;
  const _prevTick = window.layoutOnTick;
  window.layoutOnTick = function (s, sm) {
    if (typeof _prevTick === "function") _prevTick(s, sm);
    if (s && !s.loading) STATS = s;
  };

  // ── Live process groups (/api/procs) ────────────────────────────
  // Per-name groups ranked by usage on the server (all "chromium"
  // workers are one row). Polled only while a process-driven scene is
  // on screen; `hist` keeps a short CPU trace per name for the card.
  const PROCS = { groups: [], byName: new Map(), ncpu: 1, memTotal: 0, ts: 0, hist: new Map() };
  let procTimer = 0;
  async function pollProcs() {
    try {
      const d = await (await fetch("api/procs", { cache: "no-store" })).json();
      if (!d || !Array.isArray(d.groups)) return;
      PROCS.groups = d.groups; PROCS.ncpu = d.ncpu || 1; PROCS.memTotal = d.mem_total || 0; PROCS.ts = d.ts || Date.now();
      PROCS.byName = new Map(d.groups.map((g) => [g.name, g]));
      for (const g of d.groups) {
        let h = PROCS.hist.get(g.name);
        if (!h) PROCS.hist.set(g.name, (h = []));
        h.push(g.cpu); if (h.length > 60) h.shift();
      }
      if (PROCS.hist.size > 160) for (const k of PROCS.hist.keys()) if (!PROCS.byName.has(k)) PROCS.hist.delete(k);
    } catch (e) { /* keep the last good list */ }
  }
  function procsOn(on) {
    clearInterval(procTimer); procTimer = 0;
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
  const card = { name: null, at: 0 };
  const cardEl = document.createElement("div");
  cardEl.className = "amb-card"; cardEl.hidden = true;
  root.appendChild(cardEl);
  function openCard(name) { card.name = name; card.at = performance.now(); renderCard(); }
  function closeCard() { card.name = null; cardEl.hidden = true; }
  function renderCard() {
    if (!card.name) return;
    if (performance.now() - card.at > 20000) { closeCard(); return; }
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
      this.c = cols; this.r = rows;
      const n = cols * rows;
      this.u = new Float32Array(n); this.v = new Float32Array(n);
      this.u2 = new Float32Array(n); this.v2 = new Float32Array(n);
    }
    inject(nx, ny, vx, vy, rad) {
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
    _sample(a, fx, fy) {
      const { c, r } = this;
      fx = clamp(fx, 0, c - 1.001); fy = clamp(fy, 0, r - 1.001);
      const x = fx | 0, y = fy | 0, tx = fx - x, ty = fy - y, k = y * c + x;
      return lerp(lerp(a[k], a[k + 1], tx), lerp(a[k + c], a[k + c + 1], tx), ty);
    }
    sample(nx, ny, out) {
      const fx = nx * (this.c - 1), fy = ny * (this.r - 1);
      out[0] = this._sample(this.u, fx, fy); out[1] = this._sample(this.v, fx, fy);
      return out;
    }
    step(dt) {
      const { c, r, u, v, u2, v2 } = this;
      for (let y = 0; y < r; y++) for (let x = 0; x < c; x++) {
        const k = y * c + x;
        const bx = x - u[k] * dt * (c - 1), by = y - v[k] * dt * (r - 1);
        u2[k] = this._sample(u, bx, by); v2[k] = this._sample(v, bx, by);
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
    function partition(k) {
      const seeds = [nodes.reduce((b, n) => (n.hx ** 2 + n.hy ** 2 < b.hx ** 2 + b.hy ** 2 ? n : b))];
      const dist = nodes.map((n) => (n.hx - seeds[0].hx) ** 2 + (n.hy - seeds[0].hy) ** 2);
      while (seeds.length < k) {
        let far = 0;
        for (let i = 1; i < nodes.length; i++) if (dist[i] > dist[far]) far = i;
        const f = nodes[far]; seeds.push(f);
        nodes.forEach((n, i) => { dist[i] = Math.min(dist[i], (n.hx - f.hx) ** 2 + (n.hy - f.hy) ** 2); });
      }
      regions = seeds.map(() => ({ nodes: [], hx: 0, hy: 0, r: 0, sx: 0, sy: 0 }));
      for (const n of nodes) {
        let best = 0, bd = Infinity;
        seeds.forEach((sd, i) => { const d = (n.hx - sd.hx) ** 2 + (n.hy - sd.hy) ** 2; if (d < bd) { bd = d; best = i; } });
        n.slot = best; regions[best].nodes.push(n);
      }
      for (const r of regions) {
        r.hx = r.nodes.reduce((a, n) => a + n.hx, 0) / r.nodes.length;
        r.hy = r.nodes.reduce((a, n) => a + n.hy, 0) / r.nodes.length;
        r.r = Math.sqrt(r.nodes.reduce((a, n) => a + (n.hx - r.hx) ** 2 + (n.hy - r.hy) ** 2, 0) / r.nodes.length);
      }
      const bySize = regions.map((r, i) => i).sort((a, b) => regions[b].nodes.length - regions[a].nodes.length);
      map = new SlotMap(k, bySize);
    }
    const slotOf = (n) => (map && n.slot != null ? map.slots[n.slot] : null);
    const colOf = (n) => {
      const sl = slotOf(n);
      if (!sl) return PAL.tints[n.lobe];
      return sl.name ? HEAT[heatIdx(sl.cpu)] : PAL.idle;
    };

    return {
      label: "NEURAL",
      enter() { procsOn(true); },
      leave() { procsOn(false); },
      init(w, h) {
        if (!nodes.length) build();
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
        hover = i; focus = 1.2; fire(nodes[i], 1.35);
        const sl = slotOf(nodes[i]);
        if (sl && sl.name) openCard(sl.name); else closeCard();
      },
      frame(c, dt, t) {
        fluid.step(dt);
        if (!map && PROCS.groups.length) partition(clamp(PROCS.groups.length, 10, 36));
        if (map) map.update(dt);

        // Each region fires in proportion to its own CPU; a quiet
        // machine still ticks over so the brain never looks dead.
        let total = 0;
        if (map) for (const sl of map.slots) total += sl.name ? Math.min(sl.cpu, 200) + 1.5 : 0;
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
        for (const r of regions) { r.sx = 0; r.sy = 0; }
        for (const n of nodes) {
          fluid.sample(n.sx / W, n.sy / H, tmp2);
          const hx = n.hx + noise3(n.hx * 2, n.hy * 2, t * 0.1) * 0.023;
          const hy = n.hy + noise3(n.hx * 2 + 9, n.hy * 2, t * 0.1) * 0.023;
          n.vx = (n.vx + ((hx - n.x) * 13 + clamp(tmp2[0] * W / scale, -4, 4) * 4) * dt) * damp;
          n.vy = (n.vy + ((hy - n.y) * 13 + clamp(tmp2[1] * H / scale, -4, 4) * 4) * dt) * damp;
          n.x += n.vx * dt; n.y += n.vy * dt;
          n.sx = cx + (n.x * turn + n.z * yaw) * scale;
          n.sy = cy + (n.y + n.z * tilt) * scale;
          n.flash *= Math.exp(-dt * 2.4);
          n.near = target && (target === n || target.adj.includes(n)) ? f : 0;
          if (map) { const r = regions[n.slot]; r.sx += n.sx; r.sy += n.sy; }
        }
        for (const r of regions) { r.sx /= r.nodes.length; r.sy /= r.nodes.length; }

        c.drawImage(backdrop, 0, 0);
        for (let i = 0; i < 180; i++) {
          const n = nodes[i];
          const x = (i * 0.618 % 1) * W + 16 * U * Math.sin(t * 0.17 + n.ph);
          const y = (i * 0.373 % 1) * H + 22 * U * Math.cos(t * 0.11 + i);
          const size = (1 + i % 4 * 0.42) * U;
          c.fillStyle = rgba(PAL.ice, 0.17 + 0.12 * Math.sin(t + i));
          c.fillRect(x, y, size, size);
        }

        // Heat clouds under the wiring — the "heatmap" read of the brain.
        const sel = card.name;
        if (map) {
          c.globalCompositeOperation = glow();
          map.slots.forEach((sl, i) => {
            if (!sl.name) return;
            const r = regions[i], h = heatOf(sl.cpu), on = sl.name === sel || i === hoverSlot;
            halo(c, HEAT[heatIdx(sl.cpu)], r.sx, r.sy, (r.r * 2.4 + 0.05) * scale, 0.1 + h * 0.5 + (on ? 0.25 : 0));
          });
          c.globalCompositeOperation = "source-over";
        }

        // Edges batched by colour: inside a region they take its heat;
        // between regions (and the cortical rim) they stay neutral.
        const groups = new Map();
        for (const e of edges) {
          const same = map && e.a.slot === e.b.slot;
          const key = same ? colOf(e.a) : e.rim ? PAL.ice : map ? PAL.dim : PAL.tints[e.a.lobe];
          let list = groups.get(key); if (!list) groups.set(key, (list = []));
          list.push(e);
        }
        for (const [col, list] of groups) {
          c.beginPath();
          for (const e of list) { c.moveTo(e.a.sx, e.a.sy); c.lineTo(e.b.sx, e.b.sy); }
          const rim = col === PAL.ice;
          c.lineWidth = (rim ? 1.45 : 0.95) * U;
          c.strokeStyle = rgba(col, (rim ? 0.5 : col === PAL.dim ? 0.2 : 0.42) * (target ? 1 - f * 0.4 : 1));
          c.stroke();
        }
        // Selected / hovered region gets a bright outline of its wiring.
        if (map) {
          const hi = map.slots.findIndex((sl) => sl.name && sl.name === sel);
          for (const idx of new Set([hi, hoverSlot])) {
            if (idx < 0) continue;
            c.beginPath();
            for (const e of edges) if (e.a.slot === idx && e.b.slot === idx) { c.moveTo(e.a.sx, e.a.sy); c.lineTo(e.b.sx, e.b.sy); }
            c.strokeStyle = rgba(PAL.bright, idx === hi ? 0.75 : 0.45); c.lineWidth = 1.6 * U; c.stroke();
          }
        }
        if (target && f) {
          c.beginPath();
          for (const b of target.adj) { c.moveTo(target.sx, target.sy); c.lineTo(b.sx, b.sy); }
          c.strokeStyle = rgba(PAL.bright, 0.9 * f); c.lineWidth = 2 * U; c.stroke();
        }
        c.globalCompositeOperation = glow();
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
          c.strokeStyle = rgba(col, p.energy); c.lineWidth = 1.8 * U;
          c.beginPath(); c.moveTo(lerp(a.sx, b.sx, tail), lerp(a.sy, b.sy, tail)); c.lineTo(x, y); c.stroke();
          halo(c, col, x, y, 14 * U, p.energy); dot(c, x, y, 1.8 * U, PAL.bright, 0.95);
        }
        for (const n of nodes) {
          const col = colOf(n), light = Math.min(1, n.flash + n.near);
          const sl = slotOf(n), hot = sl && sl.name ? heatOf(sl.cpu) : 0;
          const r = (1.7 + 0.095 * (Math.min(n.adj.length, 10) - 2) ** 2 + light * 2 + hot * 1.2 + 0.24 * Math.sin(t * 1.4 + n.ph)) * U;
          if (light > 0.05 || r > 3 * U) halo(c, col, n.sx, n.sy, r * (5 + light * 5), 0.26 + light * 0.63);
          dot(c, n.sx, n.sy, r, col, Math.min(1, 0.76 + n.z * 0.5 + light));
          if (light > 0.1) dot(c, n.sx, n.sy, r * 0.78, PAL.bright, light);
        }
        c.globalCompositeOperation = "source-over";

        // Labels: the busiest few regions, plus whatever is hovered/open.
        if (map) {
          const ranked = map.slots.map((sl, i) => [sl, i]).filter(([sl]) => sl.name).sort((a, b) => b[0].cpu - a[0].cpu);
          const show = new Set(ranked.slice(0, W / U > 1100 ? 6 : 4).map(([, i]) => i));
          ranked.forEach(([sl, i]) => { if (sl.name === sel || i === hoverSlot) show.add(i); });
          c.font = `600 ${Math.round(11.5 * U)}px ${FONT}`; c.textAlign = "center"; c.lineJoin = "round";
          for (const i of show) {
            const sl = map.slots[i], r = regions[i];
            const txt = `${sl.name} ${sl.cpu >= 10 ? sl.cpu.toFixed(0) : sl.cpu.toFixed(1)}%`;
            c.lineWidth = 3.5 * U; c.strokeStyle = rgba(PAL.bg, 0.85); c.strokeText(txt, r.sx, r.sy - 6 * U);
            c.fillStyle = rgba(mix(HEAT[heatIdx(sl.cpu)], PAL.bright, 0.35), 0.95); c.fillText(txt, r.sx, r.sy - 6 * U);
          }
          c.textAlign = "start";
        }
      },
      hud() {
        const s = STATS;
        const up = s && s.uptime ? `${Math.floor(s.uptime / 86400)}d ${Math.floor(s.uptime % 86400 / 3600)}h` : "";
        const busiest = map ? map.slots.filter((sl) => sl.name).sort((a, b) => b.cpu - a.cpu)[0] : null;
        return `${heading("NEURAL")}
          <div class="amb-sub">${s ? esc(s.host || "") : ""}${map ? ` · ${map.slots.filter((sl) => sl.name).length} processes mapped` : " · mapping processes…"}</div>
          <div class="amb-sub">${s && s.cpu ? `CPU ${s.cpu.avg.toFixed(0)}%` : ""}${s && s.mem ? ` · MEM ${s.mem.percent.toFixed(0)}%` : ""}${s && s.load ? ` · load ${s.load[0].toFixed(2)}` : ""}${up ? ` · up ${up}` : ""}</div>
          ${busiest ? `<div class="amb-sub">busiest: <b style="color:${rgba(HEAT[heatIdx(busiest.cpu)], 1)}">${esc(busiest.name)}</b> ${busiest.cpu.toFixed(1)}%</div>` : ""}
          ${heatKey(HEAT)}
          <div class="amb-hint">Tap a region to inspect · drag to stir</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // THREATS — dot-matrix world map with live attack origins.
  // Origins are real (blocklist.de reports, geolocated per country)
  // when the feed is enabled; targets for global reports are
  // illustrative cloud regions, while local fail2ban bans land on
  // HOME. With the feed off, a labelled simulation runs instead.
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

    let land = null, mapX = 0, mapY = 0, mapW = 0, mapH = 0, cell = 0, base = null;
    let labels = [], arcs = [], rings = [], queue = [], ticker = [], hot = new Map(), heat = null, heatKind = null;
    let seq = 0, info = null, mode = "connecting", pollTimer = 0, rateAcc = 0, simAcc = 0, released = 0;
    // Real reports from the last hour; replayed when the live queue runs
    // dry between polls so the map never goes quiet (still real origins).
    const recent = [];

    if (WORLD) {
      const bin = atob(WORLD.bits);
      land = new Uint8Array(WORLD.cols * WORLD.rows);
      for (let k = 0; k < land.length; k++) land[k] = (bin.charCodeAt(k >> 3) >> (k & 7)) & 1;
      heat = new Float32Array(land.length); heatKind = new Uint8Array(land.length);
    }
    const proj = (lat, lon) => [mapX + ((lon + 180) / 360) * mapW, mapY + ((WORLD.latN - lat) / (WORLD.latN - WORLD.latS)) * mapH];
    const pick = (list, total) => { let r = Math.random() * total; for (const x of list) { r -= x[3] !== undefined ? x[3] : x[1]; if (r <= 0) return x; } return list[0]; };

    const kinds = Object.values(KIND);
    for (const k of kinds) k.hue = k.col;

    function layout(w, h) {
      if (!WORLD) return;
      const ratio = WORLD.cols / WORLD.rows;
      mapW = Math.min(w * 0.96, h * 0.64 * ratio); mapH = mapW / ratio;
      mapX = (w - mapW) / 2; mapY = (h - mapH) / 2;
      cell = mapW / WORLD.cols;
      arcs.length = rings.length = 0;
      for (const k of kinds) k.col = PAL.light ? mix(k.hue, PAL.fg, 0.42) : k.hue;
      KIND.local.col = PAL.bright;
      base = document.createElement("canvas"); base.width = w; base.height = h;
      const b = base.getContext("2d", { alpha: false });
      clear(b);
      halo(b, PAL.deep, w / 2, h / 2, mapW * 0.58, 0.13);
      // Latitude / longitude lines and edge ticks behind the land.
      b.strokeStyle = rgba(PAL.ice, 0.115); b.lineWidth = U * 0.8;
      b.beginPath();
      for (let lon = -180; lon <= 180; lon += 30) {
        const [x] = proj(0, lon);
        b.moveTo(x, mapY); b.lineTo(x, mapY + mapH);
      }
      for (let lat = -45; lat <= 75; lat += 15) {
        const [, y] = proj(lat, 0);
        b.moveTo(mapX, y); b.lineTo(mapX + mapW, y);
        b.fillStyle = rgba(PAL.accent, 0.52);
        b.fillRect(mapX, y, 6 * U, U); b.fillRect(mapX + mapW - 6 * U, y, 6 * U, U);
      }
      b.stroke();
      const ink = mix(PAL.ice, PAL.dim, 0.42);
      for (let r = 0; r < WORLD.rows; r++) for (let q = 0; q < WORLD.cols; q++) {
        if (!land[r * WORLD.cols + q]) continue;
        dot(b, mapX + (q + 0.5) * cell, mapY + (r + 0.5) * cell, cell * 0.31, ink, 0.4 + 0.09 * Math.cos(q * 0.07 + r * 0.13));
      }
    }

    function addHeat(lat, lon, kind, amt) {
      const q = Math.round(((lon + 180) / 360) * WORLD.cols - 0.5), r = Math.round(((WORLD.latN - lat) / (WORLD.latN - WORLD.latS)) * WORLD.rows - 0.5);
      const kidx = kinds.indexOf(KIND[kind]);
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        const x = q + dx, y = r + dy;
        if (x < 0 || y < 0 || x >= WORLD.cols || y >= WORLD.rows) continue;
        const k = y * WORLD.cols + x;
        if (!land[k]) continue;
        const w = Math.exp(-(dx * dx + dy * dy) / 3.5) * amt;
        heat[k] = Math.min(1.5, heat[k] + w);
        if (w > 0.05) heatKind[k] = kidx;
      }
    }

    const bez = (a, t, i) => lerp(lerp(a.A[i], a.C[i], t), lerp(a.C[i], a.B[i], t), t);

    function mark(ev, history) {
      const kind = Object.hasOwn(KIND, ev.kind) ? ev.kind : "other";
      addHeat(ev.lat, ev.lon, kind, history ? 0.25 : ev.local ? 0.9 : 0.35);
      const h = hot.get(ev.cc) || { cc: ev.cc, lat: ev.lat, lon: ev.lon, n: 0, glow: 0 };
      h.n++; h.glow = Math.min(1, h.glow + (history ? 0.1 : 0.25)); h.kind = kind;
      hot.set(ev.cc, h);
      return kind;
    }

    function launch(ev) {
      const kind = mark(ev, false);
      const jl = (Math.random() - 0.5) * 3, jo = (Math.random() - 0.5) * 3;
      const src = [ev.lat + jl, ev.lon + jo];
      let dst, dname;
      if (ev.local && info && info.home) { dst = [info.home.lat, info.home.lon]; dname = "HOME"; }
      else { const t = pick(TARGETS, TW); dst = [t[1] + (Math.random() - 0.5), t[2] + (Math.random() - 0.5)]; dname = t[0]; }
      const A = proj(src[0], src[1]), B = proj(dst[0], dst[1]);
      const d = Math.hypot(B[0] - A[0], B[1] - A[1]);
      arcs.push({ A, B, C: [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2 - Math.min(d * 0.4, mapH * 0.35)], t: 0, dur: 1.6 + d / (mapW * 0.46), col: KIND[kind].col, local: ev.local });
      rings.push({ x: A[0], y: A[1], t: 0, col: KIND[kind].col, big: false });
      ticker.unshift({ kind, ip: ev.ip || "", cc: ev.cc, to: dname, local: ev.local, jail: ev.jail || "" });
      ticker.length = Math.min(ticker.length, 3);
      released++;
    }

    async function poll() {
      try {
        const r = await fetch(`api/threats?since=${seq}`, { cache: "no-store" });
        const d = await r.json();
        if (!WORLD) return;
        if (d.enabled !== info?.enabled) {
          queue.length = recent.length = ticker.length = labels.length = arcs.length = rings.length = 0;
          hot.clear(); heat?.fill(0); released = seq = 0;
        }
        info = d;
        if (active && scene === threats) hudAt = 0;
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
      } catch (e) { mode = mode === "live" ? "live" : "offline"; }
    }

    return {
      label: "THREATS",
      init(w, h) { layout(w, h); },
      enter() { poll(); clearInterval(pollTimer); pollTimer = setInterval(poll, 10000); },
      leave() { clearInterval(pollTimer); pollTimer = 0; },
      stir(x, y, vx, vy) {
        if (!WORLD || !land) return;
        // Brushing the map stirs a little static on the land dots.
        const q = Math.floor((x - mapX) / cell), r = Math.floor((y - mapY) / cell);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const k = (r + dy) * WORLD.cols + q + dx;
          if (r + dy >= 0 && r + dy < WORLD.rows && q + dx >= 0 && q + dx < WORLD.cols && land[k]) { heat[k] = Math.min(1.2, heat[k] + 0.15); heatKind[k] = 2; }
        }
      },
      tap(x, y) { rings.push({ x, y, t: 0, col: PAL.accent, big: true }); },
      frame(c, dt, now) {
        if (!WORLD) { c.fillStyle = rgba(PAL.bg, 1); c.fillRect(0, 0, W, H); return; }
        // Release queued live events evenly across the poll window.
        if (mode === "live") {
          const rate = Math.max(3.2, queue.length / 45);
          rateAcc += dt * rate;
          while (rateAcc >= 1) {
            rateAcc--;
            if (queue.length) launch(queue.shift());
            else if (recent.length) launch(recent[(Math.random() * recent.length) | 0]);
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

        c.drawImage(base, 0, 0);
        const decay = Math.exp(-dt / 350);
        c.globalCompositeOperation = glow();
        for (let k = 0; k < heat.length; k++) {
          const hv = heat[k];
          if (hv < 0.02) continue;
          heat[k] = hv * decay;
          const q = k % WORLD.cols, r = (k / WORLD.cols) | 0;
          dot(c, mapX + (q + 0.5) * cell, mapY + (r + 0.5) * cell, cell * (0.31 + Math.min(0.12, hv * 0.1)),
            kinds[heatKind[k]].col, Math.min(0.92, hv * 0.85));
        }
        for (const h of hot.values()) {
          h.glow *= Math.exp(-dt / 20);
          const [x, y] = proj(h.lat, h.lon);
          const rad = cell * (4 + Math.min(6, Math.sqrt(h.n))) * (1 + 0.08 * Math.sin(now * 2 + h.lat));
          halo(c, KIND[h.kind].col, x, y, rad, 0.23 + 0.5 * h.glow);
        }

        // Draw the exact sub-curve between tail and head. Only the few
        // moving comets need gradients, never the dots or hotspots.
        for (let i = arcs.length - 1; i >= 0; i--) {
          const a = arcs[i];
          a.t += dt / a.dur;
          if (a.t >= 1.5) { arcs.splice(i, 1); continue; }
          const head = Math.min(1, a.t), tail = Math.max(0, a.t - 0.5);
          const x0 = bez(a, tail, 0), y0 = bez(a, tail, 1);
          const x1 = bez(a, head, 0), y1 = bez(a, head, 1);
          const mid = (tail + head) / 2;
          const g = c.createLinearGradient(x0, y0, x1, y1);
          g.addColorStop(0, rgba(a.col, 0)); g.addColorStop(0.65, rgba(a.col, 0.58)); g.addColorStop(1, rgba(a.col, 1));
          c.globalAlpha = Math.min(1, (1.5 - a.t) * 2);
          c.strokeStyle = rgba(a.col, 0.18); c.lineWidth = U;
          c.beginPath(); c.moveTo(...a.A); c.quadraticCurveTo(...a.C, ...a.B); c.stroke();
          c.strokeStyle = g; c.lineWidth = (a.local ? 3 : 1.85) * U;
          c.beginPath(); c.moveTo(x0, y0);
          c.quadraticCurveTo(2 * bez(a, mid, 0) - (x0 + x1) / 2, 2 * bez(a, mid, 1) - (y0 + y1) / 2, x1, y1);
          c.stroke();
          c.lineWidth *= 4; c.globalAlpha *= 0.1; c.stroke(); c.globalAlpha = 1;
          if (a.t < 1) {
            halo(c, a.col, x1, y1, 19 * U, 0.95);
            dot(c, x1, y1, (a.local ? 4 : 2.7) * U, PAL.light ? a.col : PAL.bright, 1);
          } else if (!a.hit) {
            a.hit = true; rings.push({ x: x1, y: y1, t: 0, col: a.col, big: a.local });
          }
        }
        for (let i = rings.length - 1; i >= 0; i--) {
          const r = rings[i];
          r.t += dt / (r.big ? 1.6 : 1.1);
          if (r.t >= 1) { rings.splice(i, 1); continue; }
          const radius = (r.big ? 60 : 28) * U, fade = 1 - r.t;
          halo(c, r.col, r.x, r.y, radius * 1.5, fade * fade);
          dot(c, r.x, r.y, 4 * U * fade, r.col, fade);
          c.strokeStyle = rgba(r.col, fade * 0.85); c.lineWidth = 1.25 * U;
          c.beginPath(); c.arc(r.x, r.y, radius * (1 - fade * fade) + 1, 0, TAU); c.stroke();
        }
        c.globalCompositeOperation = "source-over";
        const fs = Math.max(10 * DPR, U * 14);
        c.font = `bold ${fs}px ${FONT}`; c.textAlign = "center";
        for (const label of labels) {
          const { x, y, home, y0 } = label;
          const w = fs * (home ? 3.3 : 2.2);
          c.strokeStyle = rgba(PAL.bright, 0.7); c.lineWidth = U;
          c.beginPath(); c.moveTo(x, y); c.lineTo(x, y0); c.stroke();
          if (home) {
            c.beginPath(); c.arc(x, y, U * (7 + Math.sin(now * 3)), 0, TAU); c.stroke();
          }
          c.fillStyle = rgba(PAL.bg, 0.9); c.fillRect(x - w / 2, y0 - fs * 0.73, w, fs * 1.46);
          c.fillStyle = rgba(PAL.bright, 1); c.fillText(home ? "HOME" : label.cc, x, y0 + fs * 0.36);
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
        const top = st ? st.top : Array.from(hot.values()).sort((a, b) => b.n - a.n).slice(0, 6).map((h) => [h.cc, h.n]);
        const bars = top.map(([cc, n]) => `<div class="amb-row"><span>${esc(cc)}</span><span class="amb-bar"><i style="width:${Math.round(n / top[0][1] * 100)}%"></i></span><span>${esc(n)}</span></div>`).join("");
        const tick = ticker.map((e) => `<div class="amb-tick"><b style="color:${rgba(KIND[e.kind].col, 1)}">${KIND[e.kind].label}</b> ${esc(e.ip)} <span class="amb-dim">${esc(e.cc)} → ${esc(e.to)}${e.jail ? " · " + esc(e.jail) : ""}</span></div>`).join("");

        // Give HOME first choice of label position in crowded regions.
        labels = [];
        const fs = Math.max(10 * DPR, U * 14);
        for (const h of [info?.home, ...top.slice(0, 4).map(([cc]) => hot.get(cc))]) {
          if (!h || !WORLD) continue;
          const [x, y] = proj(h.lat, h.lon);
          for (const offset of [-fs * 2.3, fs * 2.3]) {
            if (labels.some((l) => Math.abs(l.x - x) < fs * 3.5 && Math.abs(l.y0 - y - offset) < fs * 1.8)) continue;
            labels.push({ cc: h.cc, home: h === info.home, x, y, y0: y + offset }); break;
          }
        }
        return `${heading("THREAT MAP", badge)}
          <div class="amb-count"><div class="amb-cap">${live ? "REPORTS / 1H" : mode === "sim" ? "SIMULATED" : "REPORTS"}</div><b>${st ? esc(st.hour) : released}</b></div>
          <div class="amb-legend">${legend}</div>
          ${bars ? `<div class="amb-top"><div class="amb-cap">TOP ORIGINS${live ? " / 1H" : ""}</div>${bars}</div>` : ""}
          <div class="amb-ticker"><div class="amb-cap">${live ? "RECENT REPORTS" : mode === "sim" ? "SIMULATION" : ""}</div>${tick}</div>
          <div class="amb-foot">${live ? esc(info.attribution || "") + " · Recent origins replayed · Cloud targets illustrative" : mode === "sim" ? "Illustrative traffic · No outbound requests" : "Waiting for feed…"}</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // FLOW — curl-noise aurora where every ribbon belongs to a process:
  // busy processes emit more, faster, redder particles. Drag to swirl.
  // ══════════════════════════════════════════════════════════════
  const flow = (() => {
    let particles = [], fluid, field, buckets, scroll = 0, fadeTime = 0, map = null, ems = [], hoverEm = -1;
    const LEVELS = 8;  // heat buckets per depth layer
    // Spawn at a process's emitter, weighted by its CPU (memory adds a
    // little so big idle daemons still trickle). Before the first
    // /api/procs answer everything spawns at random, uncoloured.
    function spawn(p) {
      p.life = rand(4, 12); p.age = 0; p.layer = Math.random() < 0.23 ? 1 : 0; p.slot = -1;
      let total = 0;
      if (map) for (const sl of map.slots) if (sl.name) total += sl.cpu + 1.2 + sl.mem * 0.4;
      // ~30 % stay ambient (uncoloured, anywhere) so the whole screen flows.
      if (total > 0 && Math.random() > 0.3) {
        let r = Math.random() * total, i = 0;
        for (; i < map.slots.length; i++) { const sl = map.slots[i]; if (sl.name && (r -= sl.cpu + 1.2 + sl.mem * 0.4) <= 0) break; }
        i = Math.min(i, map.slots.length - 1);
        const e = ems[i], a = rand(0, TAU), d = Math.sqrt(Math.random()) * e.spread;
        p.x = e.x + Math.cos(a) * d; p.y = e.y + Math.sin(a) * d; p.slot = i;
        p.speed = rand(0.7, 1.15) * (1 + heatOf(map.slots[i].cpu) * 0.9);
      } else { p.x = rand(0, W); p.y = rand(0, H); p.speed = rand(0.7, 1.25); }
    }
    // Emitter sites by best-candidate sampling: evenly spread, never on
    // the HUD corner, stable for the session.
    function place(k) {
      ems = [];
      const m = Math.min(W, H);
      for (let i = 0; i < k; i++) {
        let best = null, bd = -1;
        for (let t = 0; t < 30; t++) {
          const x = rand(0.08, 0.92) * W, y = rand(0.16, 0.86) * H;
          if (x < W * 0.3 && y < H * 0.32) continue;
          const d = ems.reduce((a, e) => Math.min(a, (e.x - x) ** 2 + (e.y - y) ** 2), Infinity);
          if (d > bd) { bd = d; best = { x, y }; }
        }
        best.spread = m * 0.07; ems.push(best);
      }
    }
    function ensureMap() {
      if (map || !PROCS.groups.length) return;
      const k = clamp(Math.round(W * H / (DPR * DPR * 95000)), 6, 18);
      place(Math.min(k, PROCS.groups.length));
      map = new SlotMap(ems.length);
    }
    function nearestEm(x, y, rad) {
      let best = -1, bd = rad * rad;
      ems.forEach((e, i) => { const d = (e.x - x) ** 2 + (e.y - y) ** 2; if (d < bd && map.slots[i].name) { bd = d; best = i; } });
      return best;
    }
    return {
      label: "FLOW", trails: true,
      enter() { procsOn(true); },
      leave() { procsOn(false); },
      init(w, h) {
        map = null; ems = [];
        const n = clamp(Math.round(w * h / (620 * DPR * DPR)), 1200, 3000);
        particles = Array.from({ length: n }, () => { const p = {}; spawn(p); p.age = rand(0, p.life); return p; });
        fluid = new Fluid(48, clamp(Math.round(48 * h / w), 22, 96));
        field = new Fluid(Math.ceil(w / (22 * U)), Math.ceil(h / (22 * U)));
        buckets = Array.from({ length: LEVELS * 2 + 2 }, () => []);
      },
      stir(x, y, vx, vy) {
        fluid.inject(x / W, y / H, vx / W, vy / H, 145 * U / W);
        hoverEm = map ? nearestEm(x, y, Math.min(W, H) * 0.08) : -1;
      },
      tap(x, y) {
        const i = map ? nearestEm(x, y, Math.min(W, H) * 0.12) : -1;
        if (i >= 0) { openCard(map.slots[i].name); return; }
        closeCard();
        // Offset the impulses from the centre so they don't cancel.
        for (let a = 0; a < TAU; a += TAU / 16) {
          const dx = Math.cos(a) * U / W, dy = Math.sin(a) * U / H;
          fluid.inject(x / W + dx * 55, y / H + dy * 55, dx * 850, dy * 850, 92 * U / W);
        }
      },
      frame(c, dt) {
        ensureMap();
        if (map) map.update(dt);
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
          const sl = map && p.slot >= 0 ? map.slots[p.slot] : null;
          const lvl = sl ? (sl.name ? Math.round(heatOf(sl.cpu) * (LEVELS - 1)) : -1) : 0;
          buckets[lvl < 0 ? LEVELS * 2 + p.layer : lvl + p.layer * LEVELS].push(p);
        }
        c.globalCompositeOperation = glow();
        buckets.forEach((b, i) => {
          if (!b.length) return;
          const idle = i >= LEVELS * 2, front = idle ? i === LEVELS * 2 + 1 : i >= LEVELS;
          const col = idle ? PAL.idle : HEAT[Math.round((i % LEVELS) / (LEVELS - 1) * (HEAT_STEPS - 1))];
          c.beginPath();
          for (const p of b) { c.moveTo(p.px, p.py); c.lineTo(p.x, p.y); }
          if (front) { c.lineWidth = 8 * U; c.strokeStyle = rgba(col, PAL.light ? 0.04 : 0.095); c.stroke(); }
          c.lineWidth = (front ? 1.85 : 1.05) * U;
          c.strokeStyle = rgba(col, (front ? 0.96 : 0.55) * (PAL.light ? 0.68 : 1)); c.stroke();
        });
        c.globalCompositeOperation = "source-over";

        // Emitters: a core per process, labelled for the busiest few.
        if (map) {
          const ranked = map.slots.map((sl, i) => [sl, i]).filter(([sl]) => sl.name).sort((a, b) => b[0].cpu - a[0].cpu);
          const labelled = new Set(ranked.slice(0, W / U > 1100 ? 7 : 4).map(([, i]) => i));
          c.font = `600 ${Math.round(11 * U)}px ${FONT}`; c.textAlign = "center"; c.lineJoin = "round";
          for (const [sl, i] of ranked) {
            const e = ems[i], col = HEAT[heatIdx(sl.cpu)], on = sl.name === card.name || i === hoverEm;
            dot(c, e.x, e.y, (2.2 + heatOf(sl.cpu) * 2.5) * U, mix(col, PAL.bright, 0.4), 0.9);
            if (on) { c.strokeStyle = rgba(PAL.bright, 0.8); c.lineWidth = 1.4 * U; c.beginPath(); c.arc(e.x, e.y, 14 * U, 0, TAU); c.stroke(); }
            if (!labelled.has(i) && !on) continue;
            const txt = `${sl.name} ${sl.cpu >= 10 ? sl.cpu.toFixed(0) : sl.cpu.toFixed(1)}%`;
            c.lineWidth = 3.5 * U; c.strokeStyle = rgba(PAL.bg, 0.9); c.strokeText(txt, e.x, e.y - 10 * U);
            c.fillStyle = rgba(mix(col, PAL.bright, 0.35), 0.95); c.fillText(txt, e.x, e.y - 10 * U);
          }
          c.textAlign = "start";
        }
      },
      hud: () => `${heading("FLOW")}<div class="amb-sub">${map ? `${map.slots.filter((sl) => sl.name).length} process streams · flow share = CPU` : "waiting for processes…"}</div>
        ${heatKey(HEAT)}
        <div class="amb-hint">Tap a stream to inspect · drag to swirl</div>`,
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // WARP — starfield whose speed is this host's network throughput.
  // Drag to steer the vanishing point.
  // ══════════════════════════════════════════════════════════════
  const warp = (() => {
    let stars = [], sky, vx = 0, vy = 0, tx = 0, ty = 0, speed = 0.3, held = 0;
    const fmt = (b) => (b >= 1e6 ? (b / 1e6).toFixed(1) + " MB/s" : b >= 1e3 ? (b / 1e3).toFixed(0) + " KB/s" : (b | 0) + " B/s");
    const streaks = Array.from({ length: 24 }, () => []);
    function reset(s, far) {
      const a = rand(0, TAU), r = Math.pow(Math.random(), 1.6) * 0.42 + 0.009;
      s.x = Math.cos(a) * r; s.y = Math.sin(a) * r;
      s.z = far ? 1 : rand(0.08, 1); s.tint = Math.random(); s.size = rand(0.45, 1.65);
    }

    // Bake a low-resolution, twisted band of dust and emission clouds.
    // Steering moves this much more slowly than the near stars.
    function nebula() {
      const cloud = document.createElement("canvas");
      cloud.width = Math.round(440 * W / Math.max(W, H)); cloud.height = Math.round(440 * H / Math.max(W, H));
      const b = cloud.getContext("2d"), img = b.createImageData(cloud.width, cloud.height);
      const seed = rand(0, 50);
      for (let j = 0, k = 0; j < cloud.height; j++) for (let i = 0; i < cloud.width; i++) {
        const x = (i - cloud.width / 2) / 125, y = (j - cloud.height / 2) / 125;
        const r = Math.hypot(x, y), offset = noise3(x, y, seed) * 0.21;
        const band = y + 0.38 * x + 0.16 * Math.sin(x * 4) + offset;
        let fog = 0;
        for (let f = 2; f <= 32; f *= 2) fog += Math.abs(noise3(x * f, band * f, seed + 5)) / Math.sqrt(f);
        const density = Math.exp(-band * band * 4 - r * 0.65) * (0.08 + 0.58 * fog ** 2);
        const col = mix(PAL.accent, PAL.crit, clamp(0.46 + x * 0.65 + offset * 1.8, 0, 1));
        const ink = mix(PAL.bg, col, Math.min(0.65, density * (PAL.light ? 0.5 : 1)));
        for (let ch = 0; ch < 3; ch++) img.data[k++] = ink[ch];
        img.data[k++] = 255;
      }
      b.putImageData(img, 0, 0);
      sky = document.createElement("canvas");
      sky.width = Math.ceil(W * 1.22); sky.height = Math.ceil(H * 1.22);
      sky.getContext("2d", { alpha: false }).drawImage(cloud, 0, 0, sky.width, sky.height);
    }

    return {
      label: "WARP",
      init() {
        nebula();
        stars = Array.from({ length: 1150 }, () => { const s = {}; reset(s, false); return s; });
      },
      stir(x, y) { tx = (x / W - 0.5) * 0.85; ty = (y / H - 0.5) * 0.85; held = 1.5; },
      tap() { speed = Math.min(6, speed + 3); },
      frame(c, dt, t) {
        const n = STATS && STATS.net ? (STATS.net.rx || 0) + (STATS.net.tx || 0) : 0;
        const want = 0.24 + 2.55 * clamp(Math.log10(1 + n / 500) / 5, 0, 1);
        speed = lerp(speed, want, 1 - Math.exp(-dt * 1.5));
        held -= dt;
        if (held <= 0) { tx *= Math.exp(-dt); ty *= Math.exp(-dt); }
        vx = lerp(vx, tx, 1 - Math.exp(-dt * 3)); vy = lerp(vy, ty, 1 - Math.exp(-dt * 3));
        const cx = W * (0.5 + vx), cy = H * (0.5 + vy), f = Math.max(W, H);
        c.drawImage(sky, Math.round(W * (-0.11 + vx * 0.21)), Math.round(H * (-0.11 + vy * 0.21)));
        c.globalCompositeOperation = glow();
        halo(c, PAL.accent, cx, cy, 220 * U, 0.28 + 0.05 * Math.sin(t));
        halo(c, PAL.ice, cx, cy, (28 + 16 * speed) * U, 0.55);
        c.globalCompositeOperation = "source-over";
        c.lineCap = "round";
        for (const b of streaks) b.length = 0;
        for (const s of stars) {
          s.z -= dt * speed * 0.34;
          if (s.z <= 0.01) { reset(s, true); continue; }
          const x = cx + s.x * f / s.z, y = cy + s.y * f / s.z;
          if (x < -50 || y < -50 || x > W + 50 || y > H + 50) { reset(s, true); continue; }
          // Constant shutter time, independent of the display refresh rate.
          const trail = s.z / (s.z + speed * 0.031);
          s.sx = x; s.sy = y; s.px = lerp(cx, x, trail); s.py = lerp(cy, y, trail);
          const depth = Math.min(7, Math.floor((1 - s.z) * 7 * s.size));
          streaks[depth + (s.tint < 0.3 ? 0 : s.tint < 0.45 ? 8 : 16)].push(s);
        }
        for (let i = 0; i < streaks.length; i++) {
          const col = i < 8 ? PAL.accent : i < 16 ? PAL.warn : PAL.bright;
          const b = (i % 8 + 0.5) / 8;
          c.lineWidth = U * (0.5 + b * b * 2);
          c.strokeStyle = rgba(col, Math.min(1, b * 1.25));
          c.beginPath();
          for (const s of streaks[i]) {
            c.moveTo(s.px, s.py); c.lineTo(s.sx, s.sy);
            if (b > 0.76) halo(c, col, s.sx, s.sy, 9 * U * b, 0.47 * b);
          }
          c.stroke();
        }
      },
      hud() {
        const net = STATS && STATS.net;
        return `${heading("WARP")}<div class="amb-sub">${net ? `↓ ${fmt(net.rx || 0)} · ↑ ${fmt(net.tx || 0)}` : "Waiting for stats…"}</div>
          <div class="amb-hint">Drag to steer · Tap to boost</div>`;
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
        const value = h.up === false ? "DOWN" : h.ms != null ? h.ms.toFixed(h.ms < 1 ? 2 : 0) + " ms" : "…";
        const name = String(h.name || h.host);
        const limit = Math.max(4, Math.min(22, Math.floor((cx - R * 0.24) / (fs * 0.61)) - value.length - 3));
        const text = (name.length > limit ? name.slice(0, limit - 1) + "…" : name) + "  " + value;
        const width = c.measureText(text).width;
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
        ghosts = Array.from({ length: 140 }, () => ({ a: rand(0, TAU), r: Math.sqrt(Math.random()), lit: 0 }));
      },
      stir(x, y, vx, vy) {
        const dx = x - cx, dy = y - cy;
        spin = clamp(spin + (dx * vy - dy * vx) / Math.max(R * R * 0.04, dx * dx + dy * dy) * 0.035, -7, 7);
      },
      tap() { spin = Math.min(8, spin + 4); },
      frame(c, dt, t) {
        spin *= Math.exp(-dt * 1.2);
        const prev = ang, delta = dt * (TAU / 6 + spin);
        ang = (ang + delta + TAU) % TAU;
        const passed = (a) => ((delta < 0 ? prev - a : a - prev) + 2 * TAU) % TAU <= Math.abs(delta);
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
        for (const g of ghosts) {
          if (passed(g.a)) g.lit = rand(0.15, 0.55);
          g.lit *= Math.exp(-dt * 0.8);
          if (g.lit > 0.025) dot(c, cx + Math.cos(g.a) * g.r * R, cy + Math.sin(g.a) * g.r * R, U * 1.45, PAL.ice, g.lit);
        }
        left.length = right.length = 0;
        for (const h of hosts()) {
          const key = h.name || h.host;
          let p = lit.get(key);
          if (!p) {
            p = { a: (hash(key) % 3600) / 3600 * TAU, lit: 0, r: rOf(h.ms) };
            lit.set(key, p);
          }
          p.host = h;
          p.r = lerp(p.r, rOf(h.ms), 1 - Math.exp(-dt * 5));
          p.x = cx + Math.cos(p.a) * p.r * R; p.y = cy + Math.sin(p.a) * p.r * R;
          p.lit = passed(p.a) ? 1 : p.lit * Math.exp(-dt * 0.64);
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
          <div class="amb-sub">${list.length ? "Range · Ping latency" : "Settings → Containers"}</div>
          <div class="amb-hint">Drag to spin · Tap to accelerate</div>`;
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
    let cols = [], fs = 18, wind = 0, windX = -1;
    // Weighted pool: {text, proc?, host?, w}. Rebuilt per pick; tiny.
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
    function decode(col, only) {
      const pool = only ? [only] : words();
      let r = Math.random() * pool.reduce((a, x) => a + x.w, 0), pick = pool[0];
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
      col.word = null; col.entry = null;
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
        // Pre-render both sizes and their fade ramps. A stable sequence
        // per column keeps letters in place as the head descends.
        cols = [];
        for (const far of [true, false]) {
          const size = far ? Math.round(fs * 0.62) : fs;
          const atlas = document.createElement("canvas");
          atlas.width = GLYPHS.length * size; atlas.height = 24 * size;
          const b = atlas.getContext("2d");
          b.font = `${size * 0.93}px ${FONT}`; b.textAlign = "center";
          for (let row = 0; row < 24; row++) {
            b.fillStyle = rgba(row ? PAL.accent : PAL.bright, (far ? 0.24 : 1) * (1 - row / 24) ** 1.7);
            for (let i = 0; i < GLYPHS.length; i++) b.fillText(GLYPHS[i], (i + 0.5) * size, size * (row + 0.84));
          }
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
          col.y = y / fs; decode(col); col.sp = 14;
          if (col.entry && col.entry.proc) openCard(col.entry.proc);
        }
      },
      frame(c, dt) {
        clear(c);
        wind *= Math.exp(-dt * 2);
        c.font = `bold ${fs * 0.94}px ${FONT}`; c.textAlign = "center";
        for (const col of cols) {
          const near = windX >= 0 ? Math.exp(-(((col.x - windX) / (W * 0.12)) ** 2)) : 0;
          col.y += dt * col.sp * (1 + Math.abs(wind) * near * 2);
          const { size, far, word } = col, head = Math.floor(col.y);
          if (head > H / size + col.len) { reset(col, true); continue; }
          const x = col.x + Math.round(wind * near * size * 0.85);
          const wc = word ? wordCol(col.entry) : null;
          if (word) c.fillStyle = rgba(wc, 1);
          if (!far && head >= 0) {
            const decoding = word && head >= col.start && head < col.start + word.length;
            halo(c, decoding ? wc : PAL.accent, x, col.y * size, size * 2.1, 0.44);
          }
          for (let i = 0; i < col.len; i++) {
            const row = head - i;
            if (row < 0) break;
            if (row * size > H) continue;
            const wi = row - col.start;
            if (word && wi >= 0 && wi < word.length) {
              c.globalAlpha = Math.min(1, (col.len - i) * 0.24);
              c.fillText(word[wi], x, (row + 0.84) * size); c.globalAlpha = 1;
            } else {
              const code = Math.imul(row + col.seed, 2654435761) >>> 16;
              const shade = Math.floor(24 * i / col.len);
              c.drawImage(col.atlas, (code % GLYPHS.length) * size, shade * size, size, size, x - size / 2, row * size, size, size);
            }
          }
        }
      },
      hud: () => `${heading("CIPHER")}<div class="amb-sub">${STATS ? esc(STATS.host || "") + " · " : ""}process names by CPU · hosts · live readouts</div>
        ${heatKey(HEAT_WHITE)}
        <div class="amb-hint">Tap a process column to inspect · drag for wind</div>`,
    };
  })();

  // ── Scene registry + persistence ────────────────────────────────
  const SCENES = { neural, threats, flow, warp, sonar, cipher };
  const ORDER = Object.keys(SCENES);
  const AUTO_MS = 5 * 60 * 1000;
  let sceneId = (() => {
    try {
      const q = new URLSearchParams(location.search).get("scene");
      if (ORDER.includes(q)) return q;
      const s = localStorage.getItem("kiosk.ambient.scene");
      return ORDER.includes(s) ? s : "neural";
    } catch (e) { return "neural"; }
  })();
  let auto = (() => { try { return localStorage.getItem("kiosk.ambient.auto") === "1"; } catch (e) { return false; } })();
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
    img.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 650, easing: "ease-in-out", fill: "forwards" }).onfinish = () => {
      img.remove();
      if (still === img) still = null;
    };
  }

  function setScene(id, opts) {
    if (!ORDER.includes(id)) return;
    if (active) { crossfade(); sceneCall("leave"); }
    sceneId = id; scene = SCENES[id];
    closeCard();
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
  const step = (d) => setScene(ORDER[(ORDER.indexOf(sceneId) + d + ORDER.length) % ORDER.length]);

  function loop(now) {
    raf = requestAnimationFrame(loop);
    const dt = clamp((now - last) / 1000, 0.001, 0.05);
    last = now;
    if (auto && now - lastSwitch > AUTO_MS) step(1);
    ctx.save(); scene.frame(ctx, dt, now / 1000); ctx.restore();
    if (!hudAt || now - hudAt > 1000) {
      hudAt = now;
      const content = scene.hud();
      if (content !== lastHud) { hudEl.innerHTML = content; lastHud = content; }
      renderCard();
    }
  }

  function sync() {
    const want = html.getAttribute("data-layout") === "ambient" && !document.hidden;
    if (want === active) return;
    active = want;
    if (active) {
      readPalette(); resize(); sceneCall("enter"); lastSwitch = last = performance.now();
      raf = requestAnimationFrame(loop); renderDock(); showDock();
    } else {
      cancelAnimationFrame(raf); raf = 0; sceneCall("leave");
    }
  }

  // ── Dock: scene chips that fade out when idle ───────────────────
  function renderDock() {
    if (!dockEl) return;
    root.dataset.scene = sceneId;
    dockEl.innerHTML = ORDER.map((id) => `<button class="amb-chip${id === sceneId ? " on" : ""}" data-scene="${id}">${SCENES[id].label}</button>`).join("")
      + `<button class="amb-chip amb-auto${auto ? " on" : ""}" data-amb-action="auto" title="Rotate scenes every 5 minutes">↻ AUTO</button>`;
  }
  function showDock() {
    if (!dockEl) return;
    root.classList.add("amb-awake");
    clearTimeout(dockTimer);
    dockTimer = setTimeout(() => root.classList.remove("amb-awake"), 3500);
  }
  function toggleAuto() {
    auto = !auto;
    try { localStorage.setItem("kiosk.ambient.auto", auto ? "1" : "0"); } catch (e) {}
    lastSwitch = performance.now(); renderDock(); showDock();
  }

  async function enableThreatFeed() {
    try {
      const cfg = await (await fetch("api/config", { cache: "no-store" })).json();
      cfg.threats = { enabled: true };
      await fetch("api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cfg) });
      if (active && scene === threats) sceneCall("enter");
    } catch (e) { /* stays simulated */ }
  }

  // Settings live in a large top-right button (the header is hidden in
  // this layout and a dock chip was too small to hit on a panel).
  const gearEl = document.createElement("button");
  gearEl.className = "amb-gear"; gearEl.dataset.ambAction = "settings";
  gearEl.setAttribute("aria-label", "Settings"); gearEl.title = "Settings"; gearEl.textContent = "⚙";
  root.appendChild(gearEl);

  const stop = (e) => e.stopPropagation();
  for (const el of [dockEl, hudEl, cardEl, gearEl]) {
    if (!el) continue;
    el.addEventListener("pointerdown", stop); el.addEventListener("pointerup", stop);
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      e.stopPropagation();
      if (b.dataset.ambAction === "close-card") { closeCard(); return; }
      if (b.dataset.scene) setScene(b.dataset.scene);
      else if (b.dataset.ambAction === "auto") toggleAuto();
      else if (b.dataset.ambAction === "enable-threats") enableThreatFeed();
      else if (b.dataset.ambAction === "settings" && window.__kioskOpenSettings) window.__kioskOpenSettings();
    });
  }

  // ── Pointer: stir on drag (touch) or hover (mouse), tap = short click.
  // pointerdown/up stop propagating so the global swipe-to-change-theme
  // gesture in app.js doesn't fire while you're playing with a scene.
  const ptr = { x: 0, y: 0, t: 0, down: false, sx: 0, sy: 0, st: 0 };
  canvas.addEventListener("pointerdown", (e) => {
    stop(e);
    ptr.down = true; ptr.x = ptr.sx = e.clientX * DPR; ptr.y = ptr.sy = e.clientY * DPR; ptr.t = ptr.st = performance.now();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    showDock();
  });
  canvas.addEventListener("pointermove", (e) => {
    const now = performance.now(), x = e.clientX * DPR, y = e.clientY * DPR;
    const dt = Math.max(8, now - ptr.t) / 1000;
    if ((ptr.down || e.pointerType === "mouse") && ptr.t) sceneCall("stir", x, y, (x - ptr.x) / dt, (y - ptr.y) / dt);
    ptr.x = x; ptr.y = y; ptr.t = now;
    if (e.pointerType === "mouse") showDock();
  });
  const up = (e) => {
    stop(e);
    if (ptr.down && performance.now() - ptr.st < 350 && Math.hypot(ptr.x - ptr.sx, ptr.y - ptr.sy) < 12 * DPR) sceneCall("tap", ptr.x, ptr.y);
    ptr.down = false;
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", (e) => { stop(e); ptr.down = false; });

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
    if (muts.some((m) => m.attributeName === "data-theme") && active) { readPalette(); resize(); }
    sync();
  }).observe(html, { attributes: true, attributeFilter: ["data-layout", "data-theme"] });
  document.addEventListener("visibilitychange", sync);
  let rzT = 0;
  window.addEventListener("resize", () => { clearTimeout(rzT); rzT = setTimeout(() => { if (active) resize(); }, 150); });

  readPalette();
  renderDock();
  sync();
})();
