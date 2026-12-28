"use strict";

// ══════════════════════════════════════════════════════════════════
// AMBIENT → CREW: ten little workers who live in this machine.
// ──────────────────────────────────────────────────────────────────
// Each machine has its own crew. A worker's body, face, colours and name
// are generated from the machine's name and its desk number, so they are
// the same on every screen, for good. The server stores what they do
// (/api/crew): the process each one looks after, when it was hired and its
// experience. A worker keeps its process until that has been gone for a
// while, then takes over a busy one nobody looks after.
// Working hard = the process is using CPU. Idle processes give time for
// coffee, a walk or a nap. With paired machines you can visit their rooms.
//
// Cost: the room is painted on a canvas ~100 px high and scaled up in one
// draw, at 12 fps, from sprites built once. No polling when not on screen.
// ══════════════════════════════════════════════════════════════════
(window.__ambientScenes = window.__ambientScenes || []).push((K) => {
  const { LIVE, PROCS, clamp, mix, rgba, esc, hash, ink, heading, hsl } = K;
  const CREW = 10, SW = 16, SH = 19, GONE_S = 600, SAVE_MS = 120000;
  const POSE = { idle: 0, blink: 1, walkA: 2, walkB: 3, workA: 4, workB: 5, sleep: 6 };
  const mk = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
  // Small seeded generator: same seed, same worker.
  const prng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const HEAD = ["bi", "mo", "pu", "zi", "ko", "lu", "ta", "ne", "do", "fi", "wa", "gu", "ri", "so", "ye", "ha", "pi", "cho", "nu", "ka"], TAIL = ["bo", "mi", "ko", "pip", "zu", "lo", "nu", "ri", "to", "ka", "do", "chi", "mo", "ble", "gi", "x"];
  // Kind of work (see KINDS in ambient-live.js) → what they wear.
  const GEAR = ["wrench", "headset", "book", "helmet", "headphones", "bow", "glasses", "cap"];

  function dna(room, slot) {
    const r = prng(hash(room + "#" + slot)), hue = (hash(room) % 360 + slot * 36 + r() * 24) % 360;
    const a = HEAD[r() * HEAD.length | 0], b = TAIL[r() * TAIL.length | 0];
    return {
      name: a[0].toUpperCase() + a.slice(1) + b, shape: r() * 5 | 0, top: r() * 7 | 0, eyes: r() * 4 | 0, mouth: r() * 3 | 0, belly: r() < 0.6, spots: r() < 0.35,
      col: hsl(hue, 0.5 + r() * 0.25, 0.6 + r() * 0.1), alt: hsl((hue + 150 + r() * 60) % 360, 0.6, 0.66), pace: 0.8 + r() * 0.5, lazy: r(),
    };
  }

  // ── Sprite sheet: one row of poses per worker and outfit ─────────
  function sheet(d, gear) {
    const img = mk(SW * 7, SH), c = img.getContext("2d");
    const dark = mix(d.col, [16, 12, 30], 0.72), light = mix(d.col, [255, 255, 255], 0.38), shade = mix(d.col, [20, 14, 50], 0.28);
    for (let p = 0; p < 7; p++) {
      const ox = p * SW, sleep = p === POSE.sleep, hop = p === POSE.walkB || p === POSE.workB ? 1 : 0, y0 = (sleep ? 2 : 0) - (p === POSE.walkB ? 1 : 0);
      const px = (x, y, w, h, col) => { c.fillStyle = ink(col); c.fillRect(ox + x, y + y0, w, h); };
      // Half-width of the body on each row, 5 … 15.
      const half = (y) => {
        const k = (y - 5) / 10;
        switch (d.shape) {
          case 0: return Math.round(5.4 * Math.sqrt(Math.max(0, 1 - (2 * k - 1) ** 2 * 0.86)));  // round
          case 1: return k < 0.05 || k > 0.95 ? 4 : 5;                                             // block
          case 2: return Math.round(2.2 + 3.4 * Math.sin(k * 1.75));                                // drop
          case 3: return k < 0.1 ? 3 : k < 0.2 ? 4 : 5;                                             // ghost
          default: return Math.round(3.6 + 1.3 * Math.abs(Math.cos(k * 3.4)));                      // bean
        }
      };
      // Ears, sprouts and horns sit behind the head.
      const T = d.alt;
      if (d.top === 0) { px(3, 2, 2, 4, dark); px(11, 2, 2, 4, dark); px(4, 3, 1, 3, T); px(11, 3, 1, 3, T); }           // cat ears
      else if (d.top === 1) { px(7, 1, 1, 4, dark); px(6, 0, 3, 2, T); }                                                   // antenna
      else if (d.top === 2) { px(4, 0, 2, 6, dark); px(10, 0, 2, 6, dark); px(5, 1, 1, 5, light); px(10, 1, 1, 5, light); } // bunny
      else if (d.top === 3) { px(7, 2, 1, 3, [70, 130, 60]); px(4, 1, 3, 2, [120, 200, 90]); px(8, 0, 3, 2, [150, 220, 110]); } // sprout
      else if (d.top === 4) { px(3, 3, 2, 3, [240, 230, 200]); px(11, 3, 2, 3, [240, 230, 200]); }                         // horns
      else if (d.top === 5) { px(5, 3, 1, 2, dark); px(7, 2, 2, 3, dark); px(10, 3, 1, 2, dark); }                          // tuft
      for (let y = 5; y <= 15; y++) {
        const w = half(y); if (w < 1) continue;
        const edge = y === 5 || y === 15 || half(y - 1) < w - 1;
        px(8 - w - 1, y, 2 * w + 2, 1, dark); px(8 - w, y, 2 * w, 1, edge && y !== 15 ? light : y > 13 ? shade : d.col);
        if (y > 6 && y < 13) px(8 - w, y, 1, 1, light);
      }
      px(8 - half(5), 4, 2 * half(5), 1, dark);
      if (d.shape === 3) for (let x = 3; x < 13; x += 3) px(x, 15, 1, 1, dark);
      else px(8 - half(15), 16, 2 * half(15), 1, dark);
      if (d.belly) px(6, 12, 4, 3, light);
      if (d.spots) { px(5, 6, 1, 1, d.alt); px(10, 13, 1, 1, d.alt); px(4, 11, 1, 1, d.alt); }
      // Feet
      if (!sleep) {
        const la = p === POSE.walkA ? 1 : 0, lb = p === POSE.walkB ? 1 : 0;
        px(4, 16 - la, 3, 2, dark); px(9, 16 - lb, 3, 2, dark);
      }
      // Face
      const eye = [18, 14, 30], white = [255, 255, 255];
      if (sleep || p === POSE.blink) { px(5, 10, 2, 1, eye); px(9, 10, 2, 1, eye); }
      else if (d.eyes === 0) { px(5, 9, 2, 2, eye); px(9, 9, 2, 2, eye); px(5, 9, 1, 1, white); px(9, 9, 1, 1, white); }
      else if (d.eyes === 1) { px(6, 8, 1, 3, eye); px(9, 8, 1, 3, eye); }
      else if (d.eyes === 2) { px(5, 8, 2, 3, white); px(9, 8, 2, 3, white); px(6, 9, 1, 2, eye); px(9, 9, 1, 2, eye); }
      else { px(6, 8, 4, 3, white); px(7, 9, 2, 2, eye); }                                                                  // one big eye
      px(4, 11, 1, 1, mix(d.col, [255, 110, 140], 0.6)); px(11, 11, 1, 1, mix(d.col, [255, 110, 140], 0.6));
      if (!sleep) { if (d.mouth === 0) px(7, 12, 2, 1, eye); else if (d.mouth === 1) px(7, 12, 1, 1, eye); else { px(6, 12, 1, 1, eye); px(7, 13, 2, 1, eye); px(9, 12, 1, 1, eye); } }
      // Arms: down, or up and typing
      const w = half(12);
      if (p === POSE.workA || p === POSE.workB) { px(8 - w - 2, 11 - hop, 2, 2, dark); px(8 + w, 12 - 1 + hop - 1, 2, 2, dark); }
      else { px(8 - w - 2, 12, 2, 2, dark); px(8 + w, 12, 2, 2, dark); }
      // Outfit
      const metal = [205, 212, 224];
      if (gear === "helmet") { px(4, 3, 8, 2, [250, 196, 60]); px(5, 2, 6, 1, [255, 218, 110]); px(3, 5, 10, 1, [205, 150, 30]); }
      else if (gear === "headset") { px(4, 4, 8, 1, metal); px(2, 8, 2, 3, metal); px(3, 11, 3, 1, metal); }
      else if (gear === "headphones") { px(4, 3, 8, 1, [60, 60, 80]); px(2, 7, 2, 4, [230, 90, 120]); px(12, 7, 2, 4, [230, 90, 120]); }
      else if (gear === "glasses") { px(4, 8, 3, 1, metal); px(9, 8, 3, 1, metal); px(7, 9, 2, 1, metal); px(4, 11, 3, 1, metal); px(9, 11, 3, 1, metal); }
      else if (gear === "bow") { px(6, 14, 1, 2, [240, 90, 110]); px(9, 14, 1, 2, [240, 90, 110]); px(7, 14, 2, 1, [255, 150, 160]); }
      else if (gear === "cap") { px(5, 3, 6, 2, d.alt); px(10, 4, 4, 1, d.alt); }
      else if (gear === "book" && !sleep) { px(12, 11, 3, 4, [120, 150, 240]); px(13, 11, 1, 4, white); }
      else if (gear === "wrench" && !sleep) { px(13, 9, 1, 5, metal); px(12, 8, 3, 1, metal); px(12, 7, 1, 1, metal); px(14, 7, 1, 1, metal); }
    }
    return img;
  }

  // ── State ────────────────────────────────────────────────────────
  let S = 4, VW = 0, VH = 0, low = null, back = null, desks = [], crew = [], room = "", local = "", machines = [], visit = "";
  let saved = null, loading = false, dirty = false, savedAt = 0, ts = 0, groups = new Map(), ncpu = 1, motes = [], timer = 0, abort = null, active = false, open = -1, total = 0;
  const now = () => Date.now() / 1000;
  const levelOf = (xp) => 1 + Math.floor(Math.sqrt(xp / 180));
  // Kernel workers get a new name every few seconds; treat them as one job.
  const jobName = (n) => (/^kworker/.test(n) ? "kworker" : /^(ksoftirqd|migration|rcu_|irq\/)/.test(n) ? "kernel" : n);

  async function load() {
    if (saved || loading) return;
    loading = true;
    try { saved = (await (await fetch("api/crew", { cache: "no-store" })).json()).rooms || {}; } catch (e) { saved = null; }
    loading = false;
  }
  // Only on hiring, every couple of minutes, and when you leave.
  function store() {
    if (!dirty || !room || !crew.length) return;
    dirty = false; savedAt = performance.now();
    const workers = crew.map((w) => ({ job: w.job, hired: Math.round(w.hired), seen: Math.round(w.seen), xp: Math.round(w.xp * 10) / 10 }));
    if (saved) saved[room] = workers;
    fetch("api/crew", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ room, workers }) }).catch(() => {});
  }

  function moveIn(name) {
    store(); room = name; open = -1; K.closeCard(); motes = []; groups = new Map(); ts = 0;
    const old = (saved && saved[name]) || [];
    crew = Array.from({ length: CREW }, (_, i) => {
      const o = old[i] || {}, d = dna(name, i), k = desks[i];
      return { i, d, job: o.job || "", hired: o.hired || 0, seen: o.seen || 0, xp: o.xp || 0, cpu: 0, x: k.x, y: k.y, tx: k.x, ty: k.y, mode: "desk", until: 0, quiet: 0, ph: Math.random() * 9, face: 1, hop: 0, sheet: null, gear: "" };
    });
  }

  // Match workers to what is running now.
  function assign(list) {
    groups = new Map();
    for (const g of list) { const n = jobName(g.name), o = groups.get(n); if (o) { o.cpu += g.cpu; o.mem += g.mem; o.n += g.n; } else groups.set(n, { cpu: g.cpu, mem: g.mem, n: g.n }); }
    const t = now(), held = new Set(), fresh = crew.every((w) => !w.job);
    for (const w of crew) if (w.job && groups.has(w.job)) { w.seen = t; held.add(w.job); }
    const want = [...groups].filter(([n]) => !held.has(n)).sort((a, b) => b[1].cpu + b[1].mem * 3 - a[1].cpu - a[1].mem * 3);
    for (const w of crew) {
      if (w.job && (groups.has(w.job) || t - w.seen < GONE_S)) continue;
      const next = want.shift();
      if (!next) break;
      w.job = next[0]; w.hired = w.seen = t; w.gear = ""; dirty = true;
      if (!fresh) mote("★", w);
    }
    for (const w of crew) { const gear = GEAR[K.kindOf(w.job)] || "cap"; if (!w.sheet || w.gear !== gear) { w.gear = gear; w.sheet = sheet(w.d, gear); w.src = ""; } }
    if (dirty && fresh) store();
  }

  // This machine's processes come from the shared /api/procs poll; other
  // rooms, and the list of machines, from the fleet view's endpoint.
  async function fleet() {
    if (abort) return;
    abort = new AbortController();
    try {
      const d = await (await fetch("api/fleet", { cache: "no-store", signal: abort.signal })).json(), nodes = d.nodes || [];
      machines = nodes.map((n) => ({ id: n.id, name: n.name.split(".")[0].slice(0, 32), live: n.status === "online" }));
      const n = visit && nodes.find((x) => x.id === visit);
      if (visit && !n) visit = "";
      if (n && saved) {
        const name = n.name.split(".")[0].slice(0, 32);
        if (room !== name) moveIn(name);
        const by = new Map();
        for (const p of (n.status === "online" && n.procs?.top) || []) { const g = by.get(p.name); if (g) { g.cpu += p.cpu; g.mem += p.mem; g.n++; } else by.set(p.name, { name: p.name, cpu: p.cpu, mem: p.mem, n: 1 }); }
        ncpu = n.sys?.cores || 1; total = n.m?.mem?.total || 0;
        assign([...by.values()]);
      }
    } catch (e) { /* no fleet: just this machine */ }
    abort = null;
  }
  function watch() { clearInterval(timer); timer = visit ? setInterval(fleet, 3000) : 0; fleet(); K.procsOn(!visit); }

  function mote(ch, w) { if (motes.length < 40) motes.push({ ch, x: w.x + 8, y: w.y - 2, a: 1, vx: (Math.random() - 0.5) * 5 }); }

  // ── The room ─────────────────────────────────────────────────────
  function furnish() {
    const c = back.getContext("2d"), P = K.PAL, dark = !P.light, wall = mix(P.bg, P.accent, dark ? 0.1 : 0.16), floor = mix(P.bg, P.deep, dark ? 0.17 : 0.24), wallH = wallAt();
    const px = (x, y, w, h, col) => { c.fillStyle = ink(col); c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
    px(0, 0, VW, wallH, wall); for (let y = 6; y < wallH; y += 8) px(0, y, VW, 1, mix(wall, P.bg, 0.25));
    px(0, wallH, VW, VH - wallH, floor); px(0, wallH, VW, 2, mix(P.bg, P.accent, 0.34));
    for (let y = wallH + 2, i = 0; y < VH; y += 9, i++) { px(0, y, VW, 1, mix(floor, P.bg, 0.3)); for (let x = (i % 2) * 14; x < VW; x += 28) px(x, y, 1, 9, mix(floor, P.bg, 0.22)); }
    // Windows with the real time of day
    const hr = new Date().getHours() + new Date().getMinutes() / 60, day = clamp(Math.cos((hr - 13) / 12 * Math.PI) * 1.6 + 0.35, 0, 1), sky = mix([14, 18, 46], [120, 188, 236], day);
    for (const f of VW > 170 ? [0.36, 0.66] : [0.56]) {
      const x = Math.round(VW * f), w = 34, h = wallH - 12;
      px(x - 2, 4, w + 4, h + 4, mix(P.bg, P.fg, 0.42)); px(x, 6, w, h, sky);
      if (day < 0.4) for (let i = 0; i < 9; i++) px(x + 2 + hash("s" + i + f) % (w - 4), 8 + hash("t" + i) % (h - 6), 1, 1, [230, 232, 255]); else px(x + 22, 9, 5, 5, [255, 232, 150]);
      px(x, 6 + h - 5, w, 5, mix(sky, [30, 70, 60], 0.6)); px(x + w / 2 - 1, 6, 1, h, mix(P.bg, P.fg, 0.42)); px(x - 3, 8 + h, w + 6, 2, mix(P.bg, P.fg, 0.55));
    }
    // Server rack (left), coffee corner (right), plant
    const R = rack(); px(R.x, R.y, 22, 38, [22, 24, 34]); px(R.x + 1, R.y + 1, 20, 36, [38, 42, 56]); for (let i = 0; i < 6; i++) px(R.x + 3, R.y + 3 + i * 6, 16, 4, [20, 22, 30]);
    const q = VW - 25, b = wallH + 6; px(q, b - 12, 20, 18, mix([110, 74, 52], P.bg, 0.2)); px(q, b - 13, 20, 2, [178, 128, 90]); px(q + 4, b - 23, 9, 10, [64, 66, 82]); px(q + 6, b - 18, 5, 4, [20, 20, 28]); px(q + 7, b - 16, 3, 2, [230, 230, 236]);
    if (VW > 170) { px(VW * 0.57, wallH - 5, 6, 8, [176, 104, 70]); px(VW * 0.57 - 2, wallH - 13, 4, 8, [84, 160, 90]); px(VW * 0.57 + 2, wallH - 16, 3, 11, [110, 190, 110]); px(VW * 0.57 + 5, wallH - 12, 3, 7, [84, 160, 90]); }
  }
  const wallAt = () => Math.round(Math.min(VH * 0.4, 46));
  const rack = () => ({ x: Math.round(VW > 170 ? VW * 0.2 : VW * 0.33), y: wallAt() - 32 });

  function layout() {
    S = Math.max(1, Math.round(Math.min(K.H / 100, K.W / 190))); VW = Math.ceil(K.W / S); VH = Math.ceil(K.H / S);
    low = mk(VW, VH); back = mk(VW, VH);
    // Two rows of five; more rows when the screen is narrow.
    const per = VW > 170 ? 5 : VW > 110 ? 4 : 3, rows = Math.ceil(CREW / per), top = wallAt() + 2, gap = (VH * 0.94 - top) / rows;
    desks = Array.from({ length: CREW }, (_, i) => {
      const r = Math.floor(i / per), span = VW - 62;
      return { x: Math.round(32 + span * ((i % per) + 0.5) / per + (r % 2 ? 7 : -7) - 8), y: Math.round(top + gap * (r + 1) - 17) };
    });
    for (const w of crew) { w.x = w.tx = desks[w.i].x; w.y = w.ty = desks[w.i].y; w.mode = "desk"; }
    furnish();
  }

  function think(w, dt, t) {
    const g = groups.get(w.job), cpu = g ? g.cpu : 0;
    w.cpu += (cpu - w.cpu) * (1 - Math.exp(-dt * 1.5));
    w.busy = w.cpu >= 1; w.quiet = w.busy ? 0 : w.quiet + dt;
    if (g) { const lv = levelOf(w.xp); w.xp += dt * (0.2 + clamp(cpu / 100, 0, 1)); if (levelOf(w.xp) > lv) { w.hop = 1; for (let i = 0; i < 4; i++) mote("★", w); dirty = true; } }
    const home = desks[w.i];
    if (w.busy || !g) { if (w.mode !== "desk") { w.mode = "desk"; w.tx = home.x; w.ty = home.y; } }
    else if (t > w.until) {                              // spare time
      w.until = t + 7 + Math.random() * 16;
      const r = Math.random();
      if (w.mode !== "desk" || r < 0.62 || w.quiet > 150 && w.d.lazy > 0.4) { w.mode = "desk"; w.tx = home.x; w.ty = home.y; }
      else if (r < 0.8) { w.mode = "coffee"; w.tx = VW - 40 - Math.random() * 12; w.ty = wallAt() + 1; }
      else { const o = crew[Math.random() * CREW | 0]; w.mode = "chat"; w.tx = clamp(desks[o.i].x + (o.x > w.x ? -15 : 15), 2, VW - 18); w.ty = desks[o.i].y + 1; }
    }
    const dx = w.tx - w.x, dy = w.ty - w.y, d = Math.hypot(dx, dy), v = 20 * w.d.pace * dt;
    w.moving = d > 0.6;
    if (w.moving) { const k = Math.min(1, v / d); w.x += dx * k; w.y += dy * k; if (Math.abs(dx) > 1) w.face = Math.sign(dx); }
    w.hop = Math.max(0, w.hop - dt * 1.6);
    if (w.moving) w.pose = Math.floor(t * 6 * w.d.pace + w.ph) % 2 ? POSE.walkA : POSE.walkB;
    else if (w.busy) w.pose = Math.floor(t * (2 + 7 * K.heatOf(w.cpu)) + w.ph) % 2 ? POSE.workA : POSE.workB;
    else if (!g || (w.mode === "desk" && w.quiet > 45)) w.pose = POSE.sleep;
    else w.pose = (t + w.ph) % 4 < 0.18 ? POSE.blink : POSE.idle;
    if (w.pose === POSE.sleep && Math.random() < dt * 0.35) mote("z", w);
    else if (w.cpu > 60 && Math.random() < dt * 2.2) mote("•", w);
    else if (w.mode !== "desk" && !w.moving && Math.random() < dt * 0.3) mote(w.mode === "coffee" ? "~" : "♪", w);
  }

  const scene = {
    label: "CREW", release: true, fps: 12,
    init() { layout(); if (room) furnish(); },
    enter() {
      active = true; savedAt = performance.now();
      load().then(() => { if (active) watch(); });
    },
    leave() { active = false; store(); K.procsOn(false); clearInterval(timer); timer = 0; abort?.abort(); abort = null; },
    free() { low = back = null; crew = []; room = ""; motes = []; saved = null; },
    action(name) {
      if (name !== "crew-next" || machines.length < 2) return;
      const at = machines.findIndex((m) => m.name === room), next = machines[(at + 1) % machines.length];
      visit = next.name === local ? "" : next.id; watch();
    },
    frame(c, dt, t) {
      const { U, PAL } = K;
      const host = (K.STATS?.host || "").split(".")[0].slice(0, 32);
      if (host) local = host;
      if (!visit && saved && local && room !== local) moveIn(local);
      if (!visit && room && PROCS.ts !== ts && PROCS.groups.length) { ts = PROCS.ts; ncpu = PROCS.ncpu; total = PROCS.memTotal; assign(PROCS.groups); }
      if (dt > 0 && performance.now() - savedAt > SAVE_MS && crew.length) { dirty = true; store(); furnish(); }
      const b = low.getContext("2d");
      b.drawImage(back, 0, 0);
      const px = (x, y, w, h, col) => { b.fillStyle = ink(col); b.fillRect(Math.round(x), Math.round(y), w, h); };
      const R = rack(), act = Math.max(LIVE.disk, LIVE.net);
      for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) if (Math.sin(t * (2 + (i * 7 + j * 3) % 5) + i * 9 + j * 5) < act * 2 - 0.8) px(R.x + 5 + j * 3, R.y + 4 + i * 6, 1, 2, j % 2 ? PAL.good : PAL.accent);
      for (const w of crew) think(w, dt, t);
      // Back to front: whoever stands lower on the floor is nearer.
      const order = [...crew.map((w) => ({ y: w.y, w })), ...desks.map((d, i) => ({ y: d.y + 1.5, i }))].sort((p, q) => p.y - q.y);
      for (const o of order) {
        if (o.w) {
          const w = o.w; if (!w.sheet) continue;
          const x = Math.round(w.x), y = Math.round(w.y - Math.abs(Math.sin(w.hop * 9)) * 6 * (w.hop > 0 ? 1 : 0));
          b.globalAlpha = 0.25; px(x + 3, w.y + 17, 10, 2, [0, 0, 0]); b.globalAlpha = groups.has(w.job) ? 1 : 0.6;
          if (w.face < 0 && w.moving) { b.save(); b.translate(x + SW, y); b.scale(-1, 1); b.drawImage(w.sheet, w.pose * SW, 0, SW, SH, 0, 0, SW, SH); b.restore(); }
          else b.drawImage(w.sheet, w.pose * SW, 0, SW, SH, x, y, SW, SH);
          b.globalAlpha = 1;
        } else {
          const d = desks[o.i], w = crew[o.i], e = w ? K.heatOf(w.cpu) : 0, on = w && groups.has(w.job), y = d.y + 14, x = d.x - 5;
          px(x, y, 26, 2, mix([190, 142, 100], PAL.bg, 0.12)); px(x, y + 2, 26, 1, mix([116, 80, 56], PAL.bg, 0.12)); px(x + 1, y + 3, 2, 4, [84, 58, 44]); px(x + 23, y + 3, 2, 4, [84, 58, 44]);
          px(x + 18, y - 7, 8, 6, [30, 32, 44]); px(x + 19, y - 6, 6, 4, on ? mix(PAL.bg, K.HEAT[Math.round(e * 15)], 0.35 + 0.65 * (w.busy ? 0.7 + 0.3 * Math.sin(t * 9 + o.i) : 0.4)) : [20, 22, 30]); px(x + 21, y - 1, 2, 1, [30, 32, 44]);
          if (w && w.busy && !w.moving) px(x + 4 + Math.floor(t * 12 + o.i) % 9, y - 1, 2, 1, PAL.bright);
        }
      }
      c.imageSmoothingEnabled = false; c.drawImage(low, 0, 0, VW * S, VH * S); c.imageSmoothingEnabled = true;
      // Crisp text on top of the pixels
      c.textAlign = "center"; c.lineJoin = "round";
      for (let i = motes.length - 1; i >= 0; i--) {
        const m = motes[i]; m.a -= dt * 0.55; m.y -= dt * 8; m.x += m.vx * dt;
        if (m.a <= 0) { motes.splice(i, 1); continue; }
        c.globalAlpha = Math.min(1, m.a * 1.6); c.font = `700 ${Math.round((m.ch === "z" ? 7 - 3 * m.a : 6) * S)}px ${K.FONT}`;
        c.fillStyle = ink(m.ch === "★" ? PAL.warm : m.ch === "•" ? PAL.ice : m.ch === "♥" ? PAL.hot : PAL.bright); c.fillText(m.ch, m.x * S, m.y * S);
      }
      c.globalAlpha = 1;
      if (K.showInfo) {
        const f = Math.max(9, Math.round(10 * U));
        for (const w of crew) {
          const d = desks[w.i], x = (d.x + 8) * S, y = (d.y + 14) * S + f * 2.1, on = groups.has(w.job), txt = w.job ? w.job : "looking for work";
          c.font = `600 ${f}px ${K.FONT}`; c.strokeStyle = PAL.paper; c.lineWidth = 3 * U; c.globalAlpha = 0.95;
          c.strokeText(txt, x, y); c.fillStyle = ink(!on ? PAL.dim : w.cpu >= 1 ? K.HEAT[K.heatIdx(w.cpu)] : PAL.fg); c.fillText(txt, x, y);
        }
        c.globalAlpha = 1;
      }
    },
    tap(x, y) {
      let hit = null, best = 15;
      for (const w of crew) { const q = Math.hypot(w.x + 8 - x / S, w.y + 9 - y / S); if (q < best) { best = q; hit = w; } }
      if (!hit) { K.closeCard(); return; }
      hit.hop = 1; mote("♥", hit); open = hit.i;
      K.openCard(room + "#" + hit.i, () => {
        const w = crew[open]; if (!w) return "";
        const g = groups.get(w.job), lv = levelOf(w.xp), at = (w.xp - 180 * (lv - 1) ** 2) / (180 * (2 * lv - 1)), days = Math.floor((now() - w.hired) / 86400);
        if (!w.src) { const f = mk(SW, SH); f.getContext("2d").drawImage(w.sheet, 0, 0, SW, SH, 0, 0, SW, SH); w.src = f.toDataURL(); }
        const mood = !g ? "off shift" : w.cpu > 60 ? "flat out" : w.busy ? "working" : w.pose === POSE.sleep ? "napping" : w.mode === "coffee" ? "on a coffee break" : w.mode === "chat" ? "visiting a friend" : "waiting for work";
        return `<img class="amb-face" alt="" src="${w.src}"><div class="amb-cap">${esc(room)} · DESK ${w.i + 1}</div><div class="amb-card-name" style="color:${rgba(w.d.col, 1)}">${esc(w.d.name)}</div>
          <div class="amb-sub">${mood}</div>
          <div class="amb-card-row"><span>JOB</span><b>${esc(w.job || "—")}</b><span class="amb-dim">${K.kindName(K.kindOf(w.job))}</span></div>
          <div class="amb-card-row"><span>CPU</span><b>${g ? g.cpu.toFixed(1) + "%" : "—"}</b><span class="amb-dim">${g ? (g.cpu / ncpu).toFixed(1) + "% of all" : ""}</span></div>
          <div class="amb-card-row"><span>MEM</span><b>${g ? g.mem.toFixed(1) + "%" : "—"}</b><span class="amb-dim">${g && total ? (g.mem / 100 * total / 1073741824).toFixed(1) + " GB" : ""}</span></div>
          <div class="amb-card-row"><span>LEVEL</span><b>${lv}</b><span class="amb-dim">${days < 1 ? "started today" : days + " days on the job"}</span></div>
          <div class="amb-card-meter"><i style="width:${(clamp(at, 0, 1) * 100).toFixed(0)}%;background:${rgba(w.d.col, 1)}"></i></div>`;
      });
    },
    hud() {
      const busy = crew.filter((w) => w.busy).length, nap = crew.filter((w) => w.pose === POSE.sleep).length;
      return `${heading("CREW")}<div class="amb-sub"><b>${esc(room || "…")}</b> · ${busy} working · ${nap} resting</div>
        ${machines.length > 1 ? `<button class="amb-btn" data-amb-action="crew-next">NEXT MACHINE ▸</button>` : ""}
        <div class="amb-hint">Tap a worker to say hello</div>`;
    },
  };
  return { crew: scene };
});
