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
    // Monochrome themes (wireframe, e-ink) collapse accent/warn/good;
    // give scenes a few hue-shifted variants so groups stay readable.
    PAL.tints = [PAL.accent, PAL.warn, PAL.good, PAL.crit, mix(PAL.accent, PAL.fg, 0.5), mix(PAL.warn, PAL.accent, 0.5)];
    FONT = getComputedStyle(document.body).fontFamily || "monospace";
    // Every sized scene rebuilds its cached art, not just the visible one.
    if (typeof SCENES !== "undefined") for (const s of Object.values(SCENES)) if (s._sized && s.palette) s.palette();
  }
  const glow = () => (PAL.light ? "source-over" : "lighter");

  // Live stats from the shared /api/stats tick.
  let STATS = null;
  const _prevTick = window.layoutOnTick;
  window.layoutOnTick = function (s, sm) {
    if (typeof _prevTick === "function") _prevTick(s, sm);
    if (s && !s.loading) STATS = s;
  };

  // ── 3D simplex noise (Gustavson), seeded once ───────────────────
  const noise3 = (() => {
    const g = [[1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],[1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],[0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1]];
    const p = new Uint8Array(512);
    const base = Array.from({ length: 256 }, (_, i) => i).sort(() => Math.random() - 0.5);
    for (let i = 0; i < 512; i++) p[i] = base[i & 255];
    const F3 = 1 / 3, G3 = 1 / 6;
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
      const xs = [x0, x0 - i1 + G3, x0 - i2 + 2 * G3, x0 - 1 + 3 * G3];
      const ys = [y0, y0 - j1 + G3, y0 - j2 + 2 * G3, y0 - 1 + 3 * G3];
      const zs = [z0, z0 - k1 + G3, z0 - k2 + 2 * G3, z0 - 1 + 3 * G3];
      const ii = i & 255, jj = j & 255, kk = k & 255;
      const gi = [
        p[ii + p[jj + p[kk]]] % 12,
        p[ii + i1 + p[jj + j1 + p[kk + k1]]] % 12,
        p[ii + i2 + p[jj + j2 + p[kk + k2]]] % 12,
        p[ii + 1 + p[jj + 1 + p[kk + 1]]] % 12,
      ];
      let n = 0;
      for (let c = 0; c < 4; c++) {
        let tt = 0.6 - xs[c] * xs[c] - ys[c] * ys[c] - zs[c] * zs[c];
        if (tt > 0) { tt *= tt; const gg = g[gi[c]]; n += tt * tt * (gg[0] * xs[c] + gg[1] * ys[c] + gg[2] * zs[c]); }
      }
      return 32 * n;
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

  let W = 0, H = 0, DPR = 1;
  const tmp2 = [0, 0];

  // ══════════════════════════════════════════════════════════════
  // NEURAL — a brain made of graph nodes. Synapses fire along the
  // edges (rate follows CPU load); drag to push the nodes around.
  // ══════════════════════════════════════════════════════════════
  const neural = (() => {
    let nodes = [], edges = [], adj = [], pulses = [], fluid, scale = 1, cx = 0, cy = 0, spawnAcc = 0, hover = -1;
    // Side-view brain silhouette in unit space (x ∈ [-1,1], y down).
    const ell = (x, y, ex, ey, rx, ry) => ((x - ex) / rx) ** 2 + ((y - ey) / ry) ** 2 <= 1;
    const inBrain = (x, y) =>
      (ell(x, y, 0.02, -0.1, 0.95, 0.6) && y < 0.3) ||
      ell(x, y, 0.12, 0.2, 0.6, 0.24) ||                // temporal lobe
      ell(x, y, -0.6, 0.36, 0.3, 0.19) ||               // cerebellum
      (ell(x, y, -0.22, 0.52, 0.09, 0.28) && y > 0.2);  // brainstem
    const lobeOf = (x, y) => {
      if (y > 0.36 && x > -0.36 && x < -0.08) return 5;          // stem
      if (x < -0.32 && y > 0.2) return 4;                         // cerebellum
      if (y > 0.06 && x > -0.4) return 3;                         // temporal
      if (x > 0.32) return 0;                                     // frontal
      if (x < -0.42) return 2;                                    // occipital
      return 1;                                                   // parietal
    };

    function build() {
      nodes = []; edges = []; pulses = [];
      const target = 300, minD = 0.052;
      let tries = 0;
      while (nodes.length < target && tries++ < 40000) {
        const x = rand(-1, 1), y = rand(-0.72, 0.82);
        if (!inBrain(x, y)) continue;
        if (nodes.some((n) => (n.hx - x) ** 2 + (n.hy - y) ** 2 < minD * minD)) continue;
        nodes.push({ hx: x, hy: y, x, y, vx: 0, vy: 0, lobe: lobeOf(x, y), flash: 0, deg: 0, ph: rand(0, TAU) });
      }
      const seen = new Set();
      const link = (a, b) => {
        const k = a < b ? a * 4096 + b : b * 4096 + a;
        if (a === b || seen.has(k)) return;
        seen.add(k); edges.push([a, b]); nodes[a].deg++; nodes[b].deg++;
      };
      nodes.forEach((n, i) => {
        const near = nodes.map((m, j) => [j, (m.hx - n.hx) ** 2 + (m.hy - n.hy) ** 2])
          .filter(([j]) => j !== i).sort((a, b) => a[1] - b[1]);
        near.slice(0, 3).forEach(([j]) => link(i, j));
        // One longer "association fibre" for a third of the nodes.
        if (Math.random() < 0.33) link(i, near[6 + ((Math.random() * 18) | 0)][0]);
      });
      adj = nodes.map(() => []);
      edges.forEach(([a, b], e) => { adj[a].push(e); adj[b].push(e); });
      fluid = new Fluid(48, 28);
    }

    const toScreen = (n) => [cx + n.x * scale, cy + n.y * scale];

    function fire(nodeIdx, energy) {
      for (const e of adj[nodeIdx]) {
        if (pulses.length > 320) return;
        if (Math.random() < energy) {
          const [a, b] = edges[e];
          pulses.push({ e, from: nodeIdx, to: a === nodeIdx ? b : a, t: 0, sp: rand(1.1, 2.2), en: energy * 0.82 });
        }
      }
    }

    return {
      label: "NEURAL",
      init(w, h) { if (!nodes.length) build(); scale = Math.min(w / 2.35, h / 1.75); cx = w / 2; cy = h / 2 - scale * 0.05; },
      stir(x, y, vx, vy) {
        fluid.inject(x / W, y / H, (vx / W) * 0.9, (vy / H) * 0.9, 0.07);
        let best = -1, bd = (34 * DPR) ** 2;
        nodes.forEach((n, i) => { const [sx, sy] = toScreen(n); const d = (sx - x) ** 2 + (sy - y) ** 2; if (d < bd) { bd = d; best = i; } });
        hover = best;
      },
      tap(x, y) {
        let best = 0, bd = Infinity;
        nodes.forEach((n, i) => { const [sx, sy] = toScreen(n); const d = (sx - x) ** 2 + (sy - y) ** 2; if (d < bd) { bd = d; best = i; } });
        nodes[best].flash = 1.6; fire(best, 1);
      },
      frame(c, dt, t) {
        fluid.step(dt);
        const cpu = STATS && STATS.cpu ? STATS.cpu.avg : 15;
        spawnAcc += dt * (1.2 + cpu * 0.12);
        while (spawnAcc > 1) { spawnAcc--; const i = (Math.random() * nodes.length) | 0; nodes[i].flash = 1; fire(i, 0.85); }

        // Physics: spring home (homes breathe with noise) + fluid push.
        for (const n of nodes) {
          const hx = n.hx + noise3(n.hx * 1.7, n.hy * 1.7, t * 0.07) * 0.025;
          const hy = n.hy + noise3(n.hx * 1.7 + 9, n.hy * 1.7, t * 0.07) * 0.025;
          const [sx, sy] = toScreen(n);
          fluid.sample(sx / W, sy / H, tmp2);
          n.vx += ((hx - n.x) * 9 + tmp2[0] * W / scale * 6) * dt;
          n.vy += ((hy - n.y) * 9 + tmp2[1] * H / scale * 6) * dt;
          const damp = Math.exp(-dt * 3.2);
          n.vx *= damp; n.vy *= damp;
          n.x += n.vx * dt; n.y += n.vy * dt;
          n.flash = Math.max(0, n.flash - dt * 1.6);
        }

        c.fillStyle = rgba(PAL.bg, 1); c.fillRect(0, 0, W, H);
        const g = c.createRadialGradient(cx, cy, 0, cx, cy, scale * 1.3);
        g.addColorStop(0, rgba(PAL.accent, PAL.light ? 0.06 : 0.07)); g.addColorStop(1, rgba(PAL.bg, 0));
        c.fillStyle = g; c.fillRect(0, 0, W, H);

        // Edges, batched per lobe colour. Stretched edges glow brighter.
        c.lineWidth = Math.max(0.6, DPR * 0.7);
        const hoverSet = new Set(hover >= 0 ? adj[hover].map((e) => e) : []);
        for (let L = 0; L < 6; L++) {
          c.beginPath();
          for (let e = 0; e < edges.length; e++) {
            const [a, b] = edges[e];
            if (nodes[a].lobe !== L || hoverSet.has(e)) continue;
            const [ax, ay] = toScreen(nodes[a]), [bx, by] = toScreen(nodes[b]);
            c.moveTo(ax, ay); c.lineTo(bx, by);
          }
          c.strokeStyle = rgba(mix(PAL.tints[L], PAL.dim, 0.55), PAL.light ? 0.4 : 0.26);
          c.stroke();
        }
        if (hover >= 0) {
          c.beginPath();
          for (const e of hoverSet) { const [a, b] = edges[e]; const [ax, ay] = toScreen(nodes[a]), [bx, by] = toScreen(nodes[b]); c.moveTo(ax, ay); c.lineTo(bx, by); }
          c.strokeStyle = rgba(PAL.bright, 0.8); c.lineWidth = 1.4 * DPR; c.stroke();
        }

        // Pulses travel along edges; arrival lights the node and may cascade.
        c.globalCompositeOperation = glow();
        for (let i = pulses.length - 1; i >= 0; i--) {
          const p = pulses[i];
          p.t += dt * p.sp;
          const A = toScreen(nodes[p.from]), B = toScreen(nodes[p.to]);
          const col = PAL.tints[nodes[p.to].lobe];
          if (p.t >= 1) { pulses.splice(i, 1); nodes[p.to].flash = Math.min(1.4, nodes[p.to].flash + 0.7); if (p.en > 0.25) fire(p.to, p.en); continue; }
          const t0 = Math.max(0, p.t - 0.35);
          c.strokeStyle = rgba(col, 0.55); c.lineWidth = 1.6 * DPR;
          c.beginPath(); c.moveTo(lerp(A[0], B[0], t0), lerp(A[1], B[1], t0)); c.lineTo(lerp(A[0], B[0], p.t), lerp(A[1], B[1], p.t)); c.stroke();
          c.fillStyle = rgba(PAL.bright, 0.9);
          c.beginPath(); c.arc(lerp(A[0], B[0], p.t), lerp(A[1], B[1], p.t), 1.6 * DPR, 0, TAU); c.fill();
        }

        // Nodes: size by degree (Obsidian-style hubs), halo when firing.
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          const [x, y] = toScreen(n);
          const col = PAL.tints[n.lobe];
          const r = (1.2 + Math.min(n.deg, 9) * 0.32) * DPR * (1 + 0.15 * Math.sin(t * 1.3 + n.ph));
          if (n.flash > 0.02) {
            c.fillStyle = rgba(col, (PAL.light ? 0.1 : 0.22) * n.flash);
            c.beginPath(); c.arc(x, y, r * (3 + n.flash * 3), 0, TAU); c.fill();
          }
          c.fillStyle = rgba(mix(col, PAL.bright, Math.min(1, n.flash * 0.7)), 0.75 + 0.25 * Math.min(1, n.flash));
          c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
        }
        c.globalCompositeOperation = "source-over";
        if (hover >= 0 && Math.random() < 0.01) hover = -1;
      },
      hud() {
        const cpu = STATS && STATS.cpu ? STATS.cpu.avg : null;
        return `<div class="amb-title">NEURAL</div>
          <div class="amb-sub">${nodes.length} nodes · ${edges.length} synapses · ${pulses.length} in flight</div>
          <div class="amb-sub">firing rate follows CPU${cpu != null ? ` · ${cpu.toFixed(0)}%` : ""} · drag to disturb · tap to fire</div>`;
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
    let arcs = [], rings = [], queue = [], ticker = [], hot = new Map(), heat = null, heatKind = null;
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

    function layout(w, h) {
      if (!WORLD) return;
      const ratio = WORLD.cols / WORLD.rows;
      mapW = Math.min(w * 0.97, h * 0.8 * ratio); mapH = mapW / ratio;
      mapX = (w - mapW) / 2; mapY = (h - mapH) / 2 + h * 0.03;
      cell = mapW / WORLD.cols;
      base = document.createElement("canvas"); base.width = w; base.height = h;
      const b = base.getContext("2d");
      b.fillStyle = rgba(mix(PAL.dim, PAL.bg, 0.35), PAL.light ? 0.6 : 0.42);
      for (let r = 0; r < WORLD.rows; r++) for (let q = 0; q < WORLD.cols; q++) {
        if (!land[r * WORLD.cols + q]) continue;
        b.beginPath(); b.arc(mapX + (q + 0.5) * cell, mapY + (r + 0.5) * cell, cell * 0.26, 0, TAU); b.fill();
      }
    }

    function addHeat(lat, lon, kind, amt) {
      const q = Math.round(((lon + 180) / 360) * WORLD.cols - 0.5), r = Math.round(((WORLD.latN - lat) / (WORLD.latN - WORLD.latS)) * WORLD.rows - 0.5);
      const kidx = Object.keys(KIND).indexOf(kind);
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

    function launch(ev) {
      const kind = KIND[ev.kind] ? ev.kind : "other";
      const jl = (Math.random() - 0.5) * 3, jo = (Math.random() - 0.5) * 3;
      const src = [ev.lat + jl, ev.lon + jo];
      let dst, dname;
      if (ev.local && info && info.home) { dst = [info.home.lat, info.home.lon]; dname = "HOME"; }
      else { const t = pick(TARGETS, TW); dst = [t[1] + (Math.random() - 0.5), t[2] + (Math.random() - 0.5)]; dname = t[0]; }
      const A = proj(src[0], src[1]), B = proj(dst[0], dst[1]);
      const d = Math.hypot(B[0] - A[0], B[1] - A[1]);
      arcs.push({ A, B, C: [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2 - d * 0.38], t: 0, dur: 1.2 + d / (mapW * 0.55), col: KIND[kind].col, local: ev.local });
      rings.push({ x: A[0], y: A[1], t: 0, col: KIND[kind].col, big: false });
      addHeat(ev.lat, ev.lon, kind, ev.local ? 0.9 : 0.35);
      const h = hot.get(ev.cc) || { cc: ev.cc, lat: ev.lat, lon: ev.lon, n: 0, glow: 0, kind };
      h.n++; h.glow = Math.min(1, h.glow + 0.25); h.kind = kind; hot.set(ev.cc, h);
      ticker.unshift({ kind, ip: ev.ip || "", cc: ev.cc, to: dname, local: ev.local, jail: ev.jail || "" });
      ticker.length = Math.min(ticker.length, 7);
      released++;
    }

    async function poll() {
      try {
        const r = await fetch(`api/threats?since=${seq}`, { cache: "no-store" });
        const d = await r.json();
        info = d;
        if (!d.enabled) { mode = "sim"; return; }
        mode = "live";
        const evs = Array.isArray(d.events) ? d.events : [];
        if (seq === 0) {
          // History: pre-warm the heat so the map opens "already alive",
          // then animate only the most recent handful.
          evs.slice(0, -40).forEach((e) => { addHeat(e.lat, e.lon, e.kind, 0.25); const h = hot.get(e.cc) || { cc: e.cc, lat: e.lat, lon: e.lon, n: 0, glow: 0, kind: e.kind }; h.n++; h.glow = Math.min(1, h.glow + 0.1); hot.set(e.cc, h); });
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
      palette() { if (W) layout(W, H); },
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
      frame(c, dt) {
        if (!WORLD) { c.fillStyle = rgba(PAL.bg, 1); c.fillRect(0, 0, W, H); return; }
        // Release queued live events evenly across the poll window.
        if (mode === "live") {
          const rate = Math.max(1.6, queue.length / 45);
          rateAcc += dt * rate;
          while (rateAcc >= 1) {
            rateAcc--;
            if (queue.length) launch(queue.shift());
            else if (recent.length) launch(Object.assign({}, recent[(Math.random() * recent.length) | 0], { replay: true }));
            else { rateAcc = 0; break; }
          }
        } else if (mode === "sim") {
          simAcc += dt * 2.2;
          while (simAcc >= 1) {
            simAcc--;
            const s = pick(SIM, SW), k = pick(SIMKINDS.map(([n, w]) => [n, w]), 12);
            launch({ cc: s[0], lat: s[1], lon: s[2], kind: k[0], ip: "", local: false });
          }
        }

        c.fillStyle = rgba(PAL.bg, 1); c.fillRect(0, 0, W, H);
        c.drawImage(base, 0, 0);

        // Heat on land dots (decays with ~4 min half-life).
        const decay = Math.exp(-dt / 350);
        const kinds = Object.values(KIND);
        c.globalCompositeOperation = glow();
        for (let k = 0; k < heat.length; k++) {
          const hv = heat[k];
          if (hv < 0.02) continue;
          heat[k] = hv * decay;
          const q = k % WORLD.cols, r = (k / WORLD.cols) | 0;
          c.fillStyle = rgba(kinds[heatKind[k]].col, Math.min(0.85, hv * 0.7));
          c.beginPath(); c.arc(mapX + (q + 0.5) * cell, mapY + (r + 0.5) * cell, cell * (0.26 + Math.min(0.12, hv * 0.1)), 0, TAU); c.fill();
        }
        // Country hotspots — soft pulsing glow sized by report count.
        const now = performance.now() / 1000;
        for (const h of hot.values()) {
          h.glow *= Math.exp(-dt / 20);
          const [x, y] = proj(h.lat, h.lon);
          const rad = cell * (2 + Math.sqrt(h.n) * 0.9) * (1 + 0.08 * Math.sin(now * 2 + h.lat));
          const g = c.createRadialGradient(x, y, 0, x, y, rad);
          g.addColorStop(0, rgba(KIND[h.kind] ? KIND[h.kind].col : PAL.warn, 0.18 + 0.35 * h.glow)); g.addColorStop(1, rgba(PAL.bg, 0));
          c.fillStyle = g; c.beginPath(); c.arc(x, y, rad, 0, TAU); c.fill();
        }
        // Arcs: comet head along a quadratic bezier with a fading tail.
        const bz = (a, t) => [(1 - t) ** 2 * a.A[0] + 2 * (1 - t) * t * a.C[0] + t * t * a.B[0], (1 - t) ** 2 * a.A[1] + 2 * (1 - t) * t * a.C[1] + t * t * a.B[1]];
        for (let i = arcs.length - 1; i >= 0; i--) {
          const a = arcs[i];
          a.t += dt / a.dur;
          if (a.t >= 1.35) { arcs.splice(i, 1); continue; }
          const head = Math.min(1, a.t), tail = Math.max(0, a.t - 0.45);
          const steps = 14;
          for (let s = 0; s < steps; s++) {
            const t0 = lerp(tail, head, s / steps), t1 = lerp(tail, head, (s + 1) / steps);
            const p0 = bz(a, t0), p1 = bz(a, t1);
            const fade = a.t > 1 ? 1 - (a.t - 1) / 0.35 : 1;
            c.strokeStyle = rgba(a.col, (s / steps) * 0.85 * fade);
            c.lineWidth = (a.local ? 2.4 : 1.4) * DPR * (0.4 + s / steps);
            c.beginPath(); c.moveTo(p0[0], p0[1]); c.lineTo(p1[0], p1[1]); c.stroke();
          }
          if (a.t < 1) {
            const p = bz(a, head);
            c.fillStyle = rgba(PAL.light ? a.col : mix(a.col, [255, 255, 255], 0.6), 0.95);
            c.beginPath(); c.arc(p[0], p[1], (a.local ? 3 : 2) * DPR, 0, TAU); c.fill();
          } else if (!a.hit) { a.hit = true; rings.push({ x: a.B[0], y: a.B[1], t: 0, col: a.col, big: a.local }); }
        }
        for (let i = rings.length - 1; i >= 0; i--) {
          const r = rings[i];
          r.t += dt / (r.big ? 1.6 : 0.9);
          if (r.t >= 1) { rings.splice(i, 1); continue; }
          c.strokeStyle = rgba(r.col, (1 - r.t) * 0.8); c.lineWidth = 1.2 * DPR;
          c.beginPath(); c.arc(r.x, r.y, (r.big ? 40 : 12) * DPR * r.t + 1, 0, TAU); c.stroke();
        }
        if (info && info.home) {
          const [x, y] = proj(info.home.lat, info.home.lon);
          c.strokeStyle = rgba(PAL.bright, 0.5 + 0.3 * Math.sin(now * 3)); c.lineWidth = 1.2 * DPR;
          c.beginPath(); c.arc(x, y, 4 * DPR, 0, TAU); c.stroke();
        }
        c.globalCompositeOperation = "source-over";
        if (arcs.length > 220) arcs.splice(0, arcs.length - 220);
      },
      hud() {
        const live = mode === "live";
        const st = live && info.stats ? info.stats : null;
        const badge = live ? `<span class="amb-badge live">● LIVE</span>`
          : mode === "sim" ? `<button class="amb-badge sim" data-amb-action="enable-threats">SIMULATED · TAP TO ENABLE LIVE FEED</button>`
          : `<span class="amb-badge">${mode.toUpperCase()}</span>`;
        const legend = Object.entries(KIND).filter(([k]) => k !== "local" || (st && st.kinds && st.kinds.local))
          .map(([k, v]) => `<span class="amb-kind"><i style="background:${rgba(v.col, 1)}"></i>${v.label}${st && st.kinds && st.kinds[k] ? ` ${st.kinds[k]}` : ""}</span>`).join("");
        const top = st && st.top ? st.top.map(([cc, n]) => `<div class="amb-row"><span>${esc(cc)}</span><span class="amb-bar"><i style="width:${Math.round((n / st.top[0][1]) * 100)}%"></i></span><span>${n}</span></div>`).join("") : "";
        const tick = ticker.map((e) => `<div class="amb-tick"><b style="color:${rgba(KIND[e.kind].col, 1)}">${KIND[e.kind].label}</b> ${esc(e.ip)} <span class="amb-dim">${esc(e.cc)} → ${esc(e.to)}${e.jail ? ` · ${esc(e.jail)}` : ""}</span></div>`).join("");
        return `<div class="amb-title">THREAT MAP ${badge}</div>
          <div class="amb-sub">${live ? `${st ? st.hour : 0} attack reports in the last hour · ${released} drawn` : mode === "sim" ? "illustrative traffic — no outbound requests" : "waiting for feed…"}</div>
          <div class="amb-legend">${legend}</div>
          ${top ? `<div class="amb-top"><div class="amb-dim">TOP ORIGINS · 1H</div>${top}</div>` : ""}
          <div class="amb-ticker">${tick}</div>
          <div class="amb-foot">${live ? esc(info.attribution || "") + " · origins real, cloud targets illustrative, BANNED HERE = this host's fail2ban" : ""}</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // FLOW — curl-noise aurora of particle trails. Drag to swirl.
  // ══════════════════════════════════════════════════════════════
  const flow = (() => {
    let P = [], fluid, n = 0;
    const spawn = (p) => { p.x = Math.random() * W; p.y = Math.random() * H; p.px = p.x; p.py = p.y; p.life = rand(3, 9); p.age = 0; };
    return {
      label: "FLOW", trails: true,
      init(w, h) {
        n = clamp(Math.round((w * h) / (650 * DPR * DPR)), 900, 3200);
        P = Array.from({ length: n }, () => { const p = {}; spawn(p); p.age = rand(0, p.life); return p; });
        fluid = new Fluid(40, 24);
      },
      stir(x, y, vx, vy) { fluid.inject(x / W, y / H, (vx / W) * 1.4, (vy / H) * 1.4, 0.09); },
      tap(x, y) { for (let a = 0; a < TAU; a += TAU / 12) fluid.inject(x / W, y / H, Math.cos(a) * 0.5, Math.sin(a) * 0.5, 0.05); },
      frame(c, dt, t) {
        fluid.step(dt);
        c.fillStyle = rgba(PAL.bg, PAL.light ? 0.12 : 0.075); c.fillRect(0, 0, W, H);
        const sc = 0.0016 / DPR, sp = 70 * DPR, e = 0.5;
        const buckets = [[], [], [], []];
        for (const p of P) {
          const nx = p.x * sc, ny = p.y * sc, z = t * 0.04;
          // Curl of the noise field ⇒ divergence-free, so trails never clump.
          const dx = (noise3(nx, ny + e * sc * 100, z) - noise3(nx, ny - e * sc * 100, z));
          const dy = (noise3(nx + e * sc * 100, ny, z) - noise3(nx - e * sc * 100, ny, z));
          fluid.sample(p.x / W, p.y / H, tmp2);
          p.px = p.x; p.py = p.y;
          p.x += (dx * sp + tmp2[0] * W * 0.9) * dt;
          p.y += (-dy * sp + tmp2[1] * H * 0.9) * dt;
          p.age += dt;
          if (p.age > p.life || p.x < -5 || p.y < -5 || p.x > W + 5 || p.y > H + 5) { spawn(p); continue; }
          const hue = noise3(p.x * sc * 0.5, p.y * sc * 0.5, t * 0.02);
          buckets[clamp(Math.floor((hue + 1) * 2), 0, 3)].push(p);
        }
        const cols = [PAL.accent, mix(PAL.accent, PAL.good, 0.6), PAL.warn, mix(PAL.warn, PAL.crit, 0.5)];
        c.globalCompositeOperation = glow();
        c.lineWidth = 1.3 * DPR;
        buckets.forEach((b, i) => {
          c.beginPath();
          for (const p of b) { c.moveTo(p.px, p.py); c.lineTo(p.x, p.y); }
          c.strokeStyle = rgba(cols[i], PAL.light ? 0.55 : 0.75); c.stroke();
        });
        c.globalCompositeOperation = "source-over";
      },
      hud: () => `<div class="amb-title">FLOW</div><div class="amb-sub">curl-noise field · drag to swirl · tap to burst</div>`,
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // WARP — starfield whose speed is this host's network throughput.
  // Drag to steer the vanishing point.
  // ══════════════════════════════════════════════════════════════
  const warp = (() => {
    let S = [], vx = 0, vy = 0, tx = 0, ty = 0, speed = 0.3, held = 0;
    const reset = (s, far) => { s.x = rand(-1, 1); s.y = rand(-1, 1); s.z = far ? rand(0.6, 1) : rand(0.05, 1); s.pz = s.z; s.tint = Math.random(); };
    const fmt = (b) => (b >= 1e6 ? (b / 1e6).toFixed(1) + " MB/s" : b >= 1e3 ? (b / 1e3).toFixed(0) + " KB/s" : (b | 0) + " B/s");
    return {
      label: "WARP", trails: true,
      init() { S = Array.from({ length: 700 }, () => { const s = {}; reset(s, false); return s; }); },
      stir(x, y) { tx = (x / W - 0.5) * 0.9; ty = (y / H - 0.5) * 0.9; held = 1.5; },
      tap() { speed += 2.5; },
      frame(c, dt) {
        const n = STATS && STATS.net ? (STATS.net.rx || 0) + (STATS.net.tx || 0) : 0;
        const want = 0.18 + 2.6 * clamp(Math.log10(1 + n / 500) / 5, 0, 1);
        speed = lerp(speed, want, 1 - Math.exp(-dt * 1.5));
        held -= dt; if (held <= 0) { tx = lerp(tx, 0, 1 - Math.exp(-dt)); ty = lerp(ty, 0, 1 - Math.exp(-dt)); }
        vx = lerp(vx, tx, 1 - Math.exp(-dt * 3)); vy = lerp(vy, ty, 1 - Math.exp(-dt * 3));
        c.fillStyle = rgba(PAL.bg, PAL.light ? 0.4 : 0.32); c.fillRect(0, 0, W, H);
        const cx = W * (0.5 - vx), cy = H * (0.5 - vy), f = Math.max(W, H) * 0.5;
        c.globalCompositeOperation = glow();
        c.lineCap = "round";
        for (const s of S) {
          s.pz = s.z; s.z -= dt * speed * 0.35;
          if (s.z <= 0.02) { reset(s, true); continue; }
          const x = cx + (s.x / s.z) * f, y = cy + (s.y / s.z) * f;
          const px = cx + (s.x / s.pz) * f, py = cy + (s.y / s.pz) * f;
          if (x < -50 || y < -50 || x > W + 50 || y > H + 50) { reset(s, true); continue; }
          const b = clamp(1 - s.z, 0, 1);
          const col = s.tint < 0.12 ? PAL.accent : s.tint < 0.2 ? PAL.warn : PAL.fg;
          c.strokeStyle = rgba(col, b); c.lineWidth = (0.5 + b * 2.2) * DPR;
          c.beginPath(); c.moveTo(px, py); c.lineTo(x, y); c.stroke();
        }
        c.globalCompositeOperation = "source-over";
        this._n = n;
      },
      hud() {
        const net = STATS && STATS.net ? STATS.net : null;
        return `<div class="amb-title">WARP</div><div class="amb-sub">${net ? `↓ ${fmt(net.rx || 0)} · ↑ ${fmt(net.tx || 0)}` : "waiting for stats…"} · speed follows throughput</div><div class="amb-sub">drag to steer · tap to boost</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // SONAR — radar sweep over the watched containers/hosts. Range is
  // ping latency (log scale); down hosts blink. Drag to spin it.
  // ══════════════════════════════════════════════════════════════
  const sonar = (() => {
    let ang = 0, spin = 0, R = 0, cx = 0, cy = 0, ghosts = [];
    const lit = new Map();
    const rOf = (ms) => (ms == null ? 1 : clamp((Math.log10(ms) + 2) / 3, 0.08, 0.96)); // 0.01 ms … 10 ms (LAN scale)
    return {
      label: "SONAR",
      init(w, h) { R = Math.min(w, h) * 0.42; cx = w / 2; cy = h / 2 + h * 0.02; ghosts = Array.from({ length: 26 }, () => ({ a: rand(0, TAU), r: rand(0.1, 1), lit: 0 })); },
      stir(x, y, vx, vy) {
        const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1;
        spin += ((dx * vy - dy * vx) / (d * d)) * 0.02;
      },
      tap() { spin += 4; },
      frame(c, dt, t) {
        spin *= Math.exp(-dt * 1.2);
        const prev = ang;
        ang = (ang + dt * (TAU / 6 + spin)) % TAU;
        const passed = (a) => { const d0 = ((a - prev) % TAU + TAU) % TAU, d1 = ((ang - prev) % TAU + TAU) % TAU; return d0 <= d1; };
        c.fillStyle = rgba(PAL.bg, 1); c.fillRect(0, 0, W, H);
        const line = rgba(PAL.dim, PAL.light ? 0.5 : 0.3);
        c.strokeStyle = line; c.lineWidth = 1 * DPR;
        c.font = `${11 * DPR}px ${FONT}`; c.fillStyle = rgba(PAL.dim, 0.8);
        [0.01, 0.1, 1, 10].forEach((ms) => { const r = rOf(ms) * R; c.beginPath(); c.arc(cx, cy, r, 0, TAU); c.stroke(); c.fillText(`${ms} ms`, cx + 4 * DPR, cy - r - 3 * DPR); });
        c.beginPath(); c.moveTo(cx - R, cy); c.lineTo(cx + R, cy); c.moveTo(cx, cy - R); c.lineTo(cx, cy + R); c.stroke();
        // Sweep wedge.
        c.globalCompositeOperation = glow();
        for (let i = 0; i < 24; i++) {
          const a0 = ang - (i + 1) * 0.035, a1 = ang - i * 0.035;
          c.fillStyle = rgba(PAL.accent, 0.16 * (1 - i / 24));
          c.beginPath(); c.moveTo(cx, cy); c.arc(cx, cy, R, a0, a1); c.closePath(); c.fill();
        }
        c.strokeStyle = rgba(PAL.accent, 0.9); c.lineWidth = 1.5 * DPR;
        c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R); c.stroke();
        for (const g of ghosts) {
          if (passed(g.a)) g.lit = Math.random() < 0.35 ? rand(0.2, 0.5) : 0;
          g.lit *= Math.exp(-dt * 0.9);
          if (g.lit > 0.02) { c.fillStyle = rgba(PAL.dim, g.lit); c.beginPath(); c.arc(cx + Math.cos(g.a) * g.r * R, cy + Math.sin(g.a) * g.r * R, 1.5 * DPR, 0, TAU); c.fill(); }
        }
        const list = STATS && STATS.containers && Array.isArray(STATS.containers.list) ? STATS.containers.list : [];
        c.font = `${12 * DPR}px ${FONT}`;
        for (const h of list) {
          const a = (hash(h.name || h.host || "") % 3600) / 3600 * TAU;
          const r = rOf(h.ms) * R;
          const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
          const key = h.host || h.name;
          let L = lit.get(key) || 0;
          if (passed(a)) L = 1;
          L *= Math.exp(-dt * 0.45); lit.set(key, L);
          const down = h.up === false;
          const col = down ? PAL.crit : h.up == null ? PAL.dim : PAL.good;
          const b = down ? 0.5 + 0.5 * Math.abs(Math.sin(t * 4)) : 0.25 + 0.75 * L;
          c.fillStyle = rgba(col, 0.25 * b); c.beginPath(); c.arc(x, y, 10 * DPR * (0.6 + L), 0, TAU); c.fill();
          c.fillStyle = rgba(col, b); c.beginPath(); c.arc(x, y, 3.2 * DPR, 0, TAU); c.fill();
          c.fillStyle = rgba(mix(col, PAL.fg, 0.4), 0.35 + 0.65 * b);
          c.fillText(`${h.name}${h.ms != null ? ` ${h.ms < 1 ? h.ms.toFixed(2) : h.ms.toFixed(0)}ms` : down ? " DOWN" : ""}`, x + 8 * DPR, y + 4 * DPR);
        }
        c.globalCompositeOperation = "source-over";
      },
      hud() {
        const list = STATS && STATS.containers && Array.isArray(STATS.containers.list) ? STATS.containers.list : [];
        const down = list.filter((h) => h.up === false).length;
        return `<div class="amb-title">SONAR</div><div class="amb-sub">${list.length ? `${list.length} contacts · ${down ? `${down} DOWN` : "all responding"} · range = ping latency` : "no watched hosts — add some under Settings → Containers"}</div><div class="amb-sub">drag around the scope to spin it</div>`;
      },
    };
  })();

  // ══════════════════════════════════════════════════════════════
  // CIPHER — digital rain. Some columns spell live data: top process
  // names and watched host names, so the noise is this machine.
  // ══════════════════════════════════════════════════════════════
  const cipher = (() => {
    const GLYPHS = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789ABCDEF:<>=+*";
    let cols = [], fs = 18, wind = 0, windX = -1;
    const words = () => {
      const w = [];
      if (STATS && Array.isArray(STATS.procs_top)) STATS.procs_top.forEach((p) => p.name && w.push(p.name.toUpperCase()));
      if (STATS && STATS.containers && Array.isArray(STATS.containers.list)) STATS.containers.list.forEach((h) => h.name && w.push(h.name.toUpperCase()));
      if (STATS && STATS.host) w.push(String(STATS.host).toUpperCase());
      return w.length ? w : ["VIGOSK"];
    };
    const reset = (col, top) => {
      col.y = top ? rand(-H, 0) : rand(-H * 0.5, H); col.sp = rand(8, 22); col.acc = 0;
      col.word = Math.random() < 0.14 ? (() => { const w = words(); return w[(Math.random() * w.length) | 0]; })() : null; col.wi = 0;
    };
    return {
      label: "CIPHER", trails: true,
      init(w) {
        fs = Math.round(17 * DPR);
        cols = Array.from({ length: Math.ceil(w / fs) }, () => { const c = {}; reset(c, false); return c; });
      },
      stir(x, y, vx) { windX = x; wind = clamp(vx / W, -3, 3); },
      tap(x) { const i = Math.floor(x / fs); if (cols[i]) { cols[i].word = (() => { const w = words(); return w[(Math.random() * w.length) | 0]; })(); cols[i].wi = 0; cols[i].sp = 30; } },
      frame(c, dt) {
        wind *= Math.exp(-dt * 2);
        c.fillStyle = rgba(PAL.bg, PAL.light ? 0.07 : 0.04); c.fillRect(0, 0, W, H);
        c.font = `${fs}px ${FONT}`; c.textAlign = "center";
        cols.forEach((col, i) => {
          const near = windX >= 0 ? Math.exp(-((((i + 0.5) * fs - windX) / (W * 0.12)) ** 2)) : 0;
          col.acc += dt * col.sp * (1 + Math.abs(wind) * near * 3);
          while (col.acc >= 1) {
            col.acc--;
            col.y += fs;
            const isWord = col.word && col.wi < col.word.length;
            const ch = isWord ? col.word[col.wi++] : GLYPHS[(Math.random() * GLYPHS.length) | 0];
            const x = (i + 0.5) * fs + wind * near * fs * 0.6;
            c.fillStyle = rgba(isWord ? PAL.warn : PAL.bright, 0.95);
            c.fillText(ch, x, col.y);
            // Re-tint the previous glyph so only the head stays white.
            if (!isWord) { c.fillStyle = rgba(PAL.bg, 0.7); c.fillRect(x - fs / 2, col.y - fs * 1.85, fs, fs * 1.1); c.fillStyle = rgba(PAL.accent, 0.95); c.fillText(GLYPHS[(Math.random() * GLYPHS.length) | 0], x, col.y - fs); }
            if (col.y > H + fs * 4 && Math.random() < 0.08) reset(col, true);
          }
        });
        c.textAlign = "start";
      },
      hud: () => `<div class="amb-title">CIPHER</div><div class="amb-sub">gold columns spell live process + host names · drag for wind · tap to decode</div>`,
    };
  })();

  // ── Scene registry + persistence ────────────────────────────────
  const SCENES = { neural, threats, flow, warp, sonar, cipher };
  const ORDER = Object.keys(SCENES);
  const AUTO_MS = 5 * 60 * 1000;
  let sceneId = (() => {
    try {
      const q = new URLSearchParams(location.search).get("scene");
      if (q && SCENES[q]) return q;
      const s = localStorage.getItem("kiosk.ambient.scene");
      return SCENES[s] ? s : "neural";
    } catch (e) { return "neural"; }
  })();
  let auto = (() => { try { return localStorage.getItem("kiosk.ambient.auto") === "1"; } catch (e) { return false; } })();
  let scene = SCENES[sceneId];
  let active = false, raf = 0, last = 0, fade = 1, lastSwitch = performance.now(), hudAt = 0, dockTimer = 0;

  function sceneCall(fn, ...a) { if (scene && typeof scene[fn] === "function") return scene[fn](...a); }

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 1.5);
    const r = root.getBoundingClientRect();
    W = Math.max(1, Math.round(r.width * DPR)); H = Math.max(1, Math.round(r.height * DPR));
    canvas.width = W; canvas.height = H;
    ctx.fillStyle = rgba(PAL.bg || [0, 0, 0], 1); ctx.fillRect(0, 0, W, H);
    for (const s of Object.values(SCENES)) s._sized = false;
    scene.init(W, H); scene._sized = true;
  }

  function setScene(id, opts) {
    if (!SCENES[id]) return;
    if (active) sceneCall("leave");
    sceneId = id; scene = SCENES[id];
    try { localStorage.setItem("kiosk.ambient.scene", id); } catch (e) {}
    if (active) {
      if (!scene._sized) { scene.init(W, H); scene._sized = true; }
      ctx.fillStyle = rgba(PAL.bg, 1); ctx.fillRect(0, 0, W, H);
      sceneCall("enter");
    }
    fade = 1; lastSwitch = performance.now(); hudAt = 0;
    renderDock();
    if (!opts || !opts.quiet) showDock();
  }
  const step = (d) => setScene(ORDER[(ORDER.indexOf(sceneId) + d + ORDER.length) % ORDER.length]);

  function loop(now) {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    if (auto && now - lastSwitch > AUTO_MS) step(1);
    scene.frame(ctx, dt, now / 1000);
    if (fade > 0) { fade = Math.max(0, fade - dt * 1.6); ctx.fillStyle = rgba(PAL.bg, fade); ctx.fillRect(0, 0, W, H); }
    if (now - hudAt > 1000 && hudEl) { hudAt = now; hudEl.innerHTML = scene.hud ? scene.hud() : ""; }
  }

  function sync() {
    const want = html.getAttribute("data-layout") === "ambient" && !document.hidden;
    if (want === active) return;
    active = want;
    if (active) {
      readPalette(); resize(); sceneCall("enter"); fade = 1; last = performance.now();
      raf = requestAnimationFrame(loop); renderDock(); showDock();
    } else {
      cancelAnimationFrame(raf); raf = 0; sceneCall("leave");
    }
  }

  // ── Dock: scene chips that fade out when idle ───────────────────
  function renderDock() {
    if (!dockEl) return;
    dockEl.innerHTML = ORDER.map((id) => `<button class="amb-chip${id === sceneId ? " on" : ""}" data-scene="${id}">${SCENES[id].label}</button>`).join("")
      + `<button class="amb-chip amb-auto${auto ? " on" : ""}" data-amb-action="auto" title="Rotate scenes every 5 minutes">↻ AUTO</button>`
      + `<button class="amb-chip" data-amb-action="settings" title="Settings">⚙</button>`;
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
      sceneCall("enter");
    } catch (e) { /* stays simulated */ }
  }

  const stop = (e) => e.stopPropagation();
  for (const el of [dockEl, hudEl]) {
    if (!el) continue;
    el.addEventListener("pointerdown", stop); el.addEventListener("pointerup", stop);
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      e.stopPropagation();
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
    if (muts.some((m) => m.attributeName === "data-theme") && active) { readPalette(); fade = 0.6; }
    sync();
  }).observe(html, { attributes: true, attributeFilter: ["data-layout", "data-theme"] });
  document.addEventListener("visibilitychange", sync);
  let rzT = 0;
  window.addEventListener("resize", () => { clearTimeout(rzT); rzT = setTimeout(() => { if (active) resize(); }, 150); });

  readPalette();
  renderDock();
  sync();
})();
