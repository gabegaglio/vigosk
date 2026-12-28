"use strict";

// ══════════════════════════════════════════════════════════════════
// AMBIENT scenes driven by live telemetry: ECOSYSTEM, OCEAN, HOURGLASS,
// TREE, METROPOLIS, REACTOR, AURORA, LIFE.
// ──────────────────────────────────────────────────────────────────
// Loaded before ambient.js, which calls the factory below with its KIT
// (drawing helpers, theme palette, eased telemetry). The scene contract
// is documented at the top of ambient.js. House rules here:
//   • nothing runs, polls or holds pixels unless its scene is on screen
//     (`release` + free() drop the caches when you leave)
//   • counts scale with K.q, the governor's detail level (1 … 0.3)
//   • anything that doesn't move is drawn once into a cached layer
//   • sensors that don't exist are left out, never invented
// ══════════════════════════════════════════════════════════════════
(window.__ambientScenes = window.__ambientScenes || []).push((K) => {
  const { LIVE, PROCS, TAU, press, clamp, lerp, rand, mix, rgba, esc, hash, ink, halo, dot, heading } = K;
  const layer = (w, h) => { const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  const ease = (dt, rate) => 1 - Math.exp(-dt * rate);
  const gb = (b) => (b / 1073741824).toFixed(1) + " GB";
  const pct = (v) => Math.round(v * 100) + "%";
  const rate = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB/s" : ((n || 0) / 1024).toFixed(0) + " KB/s");
  const pick = (list, v) => list[(list.indexOf(v) + 1) % list.length];

  // What kind of work a process does, guessed from its name.
  const KINDS = [
    ["system",     /^(systemd|init|kworker|kthread|ksoft|rcu|cron|dbus|udev|agetty|login|journal|rsyslog|polkit|migration|irq)/i],
    ["network",    /nginx|tailscale|sshd|cloudflared|dns|pihole|dhcp|wireguard|wg-|openvpn|postfix|syncthing|haproxy|caddy|traefik|squid|httpd|apache/i],
    ["database",   /maria|mysql|postgres|redis|mongo|sqlite|influx|elastic|opensearch|valkey|memcache/i],
    ["containers", /docker|containerd|podman|lxc|kvm|qemu|pve|proxmox|corosync|pmxcfs|kube|runc|libvirt|spice/i],
    ["media",      /jellyfin|plex|immich|ffmpeg|sonarr|radarr|prowlarr|qbit|gluetun|pipewire|pulse|vlc|emby/i],
    ["desktop",    /chrom|firefox|xorg|wayland|gnome|kwin|plasma|openbox|electron|xrdp/i],
    ["code",       /python|node|claude|codex|java|ruby|php|perl|cargo|rustc|gcc|clang|git|bash|zsh|sh$|vim|code|npm|dotnet|\bgo\b/i],
  ];
  const kindMemo = new Map();
  function kindOf(name) {
    let k = kindMemo.get(name);
    if (k === undefined) {
      if (kindMemo.size > 1000) kindMemo.clear();
      k = KINDS.findIndex((x) => x[1].test(name));
      kindMemo.set(name, (k = k < 0 ? KINDS.length : k));
    }
    return k;
  }
  const kindName = (i) => (KINDS[i] ? KINDS[i][0] : "other");
  const kindCol = (i) => K.PAL.cells[i % 8];
  K.kindOf = kindOf; K.kindName = kindName; K.kindCol = kindCol;

  // ── ECOSYSTEM ───────────────────────────────────────────────────
  // One organism per process group: size = memory, energy = CPU, colour =
  // kind of work. Groups beyond the visible few drift by as plankton.
  const ecosystem = (() => {
    let orgs = new Map(), plankton = [], ts = 0, back = null;
    const size = (mem) => clamp(9 + Math.sqrt(mem) * 13, 10, 58) * K.U;
    function take() {
      ts = PROCS.ts;
      const keep = new Set(), n = Math.round(20 * K.q) + 4;
      for (const g of PROCS.groups.slice(0, n)) {
        keep.add(g.name);
        let o = orgs.get(g.name);
        if (!o) {
          const h = hash(g.name);
          o = { name: g.name, x: rand(0.08, 0.92) * K.W, y: rand(0.15, 0.85) * K.H, a: rand(0, TAU), v: 0, ph: (h % 628) / 100, lobes: 3 + h % 4,
                kind: kindOf(g.name), r: 0, cpu: 0, life: 0, tail: Array.from({ length: 5 }, () => ({ x: 0, y: 0 })) };
          for (const p of o.tail) { p.x = o.x; p.y = o.y; }
          orgs.set(g.name, o);
        }
        o.g = g; o.dying = false;
      }
      for (const o of orgs.values()) if (!keep.has(o.name)) o.dying = true;
      const rest = clamp(PROCS.groups.length - n + 24, 12, 50) * K.q | 0;
      while (plankton.length < rest) plankton.push({ x: rand(0, K.W), y: rand(0, K.H), s: rand(0.6, 1.8), p: rand(0, TAU) });
      plankton.length = rest;
    }
    return {
      label: "ECOSYSTEM", release: true, fps: 20,
      init(w, h) {
        back = layer(w / 4, h / 4);
        const c = back.getContext("2d"), P = K.PAL, g = c.createLinearGradient(0, 0, 0, h / 4);
        g.addColorStop(0, rgba(mix(P.bg, P.accent, 0.13), 1)); g.addColorStop(0.55, rgba(mix(P.bg, P.deep, 0.05), 1)); g.addColorStop(1, rgba(P.bg, 1));
        c.fillStyle = g; c.fillRect(0, 0, w, h);
        ts = 0;
      },
      enter() { K.procsOn(true); }, leave() { K.procsOn(false); },
      free() { orgs.clear(); plankton = []; back = null; },
      frame(c, dt, t) {
        const { W, H, U, PAL } = K;
        if (PROCS.ts !== ts) take();
        c.drawImage(back, 0, 0, W, H);
        c.fillStyle = ink(PAL.dim); c.globalAlpha = 0.45; c.beginPath();
        for (const p of plankton) {
          p.x = (p.x + dt * (6 + 40 * LIVE.net) * U * p.s + W) % W; p.y = (p.y + Math.sin(t * 0.5 + p.p) * dt * 5 * U + H) % H;
          c.rect(p.x, p.y, p.s * U * 1.3, p.s * U * 1.3);
        }
        c.fill(); c.globalAlpha = 1;
        const list = [...orgs.values()];
        for (const o of list) {
          const e = o.dying ? 0 : K.heatOf(o.g.cpu);
          o.cpu += (e - o.cpu) * ease(dt, 1.2);
          o.r += (size(o.g.mem) - o.r) * ease(dt, 0.8);
          o.life += ((o.dying ? 0 : 1) - o.life) * ease(dt, o.dying ? 1.1 : 0.9);
          if (o.dying && o.life < 0.03) { orgs.delete(o.name); continue; }
          // Wander on smooth noise, avoid neighbours and the edges.
          let ax = Math.cos(o.a), ay = Math.sin(o.a) * 0.6;
          for (const q of list) {
            if (q === o) continue;
            const dx = o.x - q.x, dy = o.y - q.y, d2 = dx * dx + dy * dy, m = (o.r + q.r) * 1.7;
            if (d2 < m * m && d2 > 1) { const f = (1 - Math.sqrt(d2) / m) * 3 / Math.sqrt(d2); ax += dx * f; ay += dy * f; }
          }
          const mx = W * 0.05 + o.r, my = H * 0.06 + o.r;
          if (o.x < mx) ax += 2; else if (o.x > W - mx) ax -= 2;
          if (o.y < my) ay += 2; else if (o.y > H - my) ay -= 2;
          const want = Math.atan2(ay, ax) + K.noise3(o.ph * 9, t * 0.12, 1) * 0.9;
          let turn = want - o.a; turn = Math.atan2(Math.sin(turn), Math.cos(turn));
          o.a += turn * ease(dt, 0.7 + o.cpu * 2);
          o.v = (7 + 75 * o.cpu) * U * (0.75 + 0.25 * Math.sin(t * (1 + o.cpu * 5) + o.ph));
          o.x += Math.cos(o.a) * o.v * dt; o.y += Math.sin(o.a) * o.v * dt;
          const col = kindCol(o.kind), r = o.r * (0.55 + 0.45 * o.life), beat = 1 + 0.06 * Math.sin(t * (1.5 + 6 * o.cpu) + o.ph);
          let px = o.x - Math.cos(o.a) * r * 0.8, py = o.y - Math.sin(o.a) * r * 0.8;
          if (o.cpu > 0.06) halo(c, col, o.x, o.y, r * 2.3, (0.16 + 0.4 * o.cpu) * o.life);
          if (K.q > 0.4) {
            const gap = r * 0.42;
            c.fillStyle = ink(col); c.globalAlpha = 0.4 * o.life; c.beginPath();
            o.tail.forEach((p, i) => {
              const dx = p.x - px, dy = p.y - py, d = Math.hypot(dx, dy) || 1;
              p.x = px + dx / d * gap; p.y = py + dy / d * gap + Math.sin(t * 3 + i + o.ph) * 0.4 * U;
              px = p.x; py = p.y;
              const s = r * (0.3 - i * 0.05); c.moveTo(p.x + s, p.y); c.arc(p.x, p.y, s, 0, TAU);
            });
            c.fill();
          }
          c.beginPath();
          const n = 12;
          let qx = 0, qy = 0;                            // curves through the midpoints of 12 points
          for (let i = 0; i <= n + 1; i++) {
            const th = i / n * TAU, rr = r * beat * (1 + (0.07 + 0.07 * o.cpu) * Math.sin(o.lobes * th + t * (1 + 3 * o.cpu) + o.ph));
            const x = o.x + Math.cos(th + o.a) * rr, y = o.y + Math.sin(th + o.a) * rr * 0.92;
            if (i === 1) c.moveTo((qx + x) / 2, (qy + y) / 2); else if (i) c.quadraticCurveTo(qx, qy, (qx + x) / 2, (qy + y) / 2);
            qx = x; qy = y;
          }
          c.closePath(); c.fillStyle = ink(mix(PAL.bg, col, 0.32)); c.globalAlpha = 0.85 * o.life; c.fill();
          c.strokeStyle = ink(col); c.lineWidth = 1.5 * U; c.stroke(); c.globalAlpha = 1;
          dot(c, o.x + Math.cos(o.a) * r * 0.25, o.y + Math.sin(o.a) * r * 0.25, r * 0.26 * beat, K.HEAT[Math.round(o.cpu * 15)], 0.9 * o.life);
          if (press.on && o.life > 0.5) { c.fillStyle = ink(PAL.bright); c.font = `600 ${Math.round(11 * U)}px ${K.FONT}`; c.textAlign = "center"; c.fillText(o.name, o.x, o.y - r - 6 * U); }
        }
      },
      tap(x, y) {
        let best = null, d = Infinity;
        for (const o of orgs.values()) { const q = Math.hypot(o.x - x, o.y - y) - o.r; if (q < d) { d = q; best = o; } }
        if (best && d < 24 * K.U) K.openCard(best.name); else K.closeCard();
      },
      stir(x, y, vx, vy, down) {
        if (!down) return;
        for (const o of orgs.values()) { const d = Math.hypot(o.x - x, o.y - y); if (d < 120 * K.U) o.a = Math.atan2(o.y - y, o.x - x); }
      },
      hud() {
        const kinds = [...new Set([...orgs.values()].filter((o) => !o.dying).map((o) => o.kind))].sort();
        return `${heading("ECOSYSTEM")}<div class="amb-sub">${orgs.size} organisms · size = memory · energy = CPU</div>
          <div class="amb-cells">${kinds.map((i) => `<span class="amb-cellkey"><i style="background:${rgba(kindCol(i), 1)}"></i>${kindName(i)}</span>`).join("")}</div>
          <div class="amb-hint">Tap an organism to inspect it · press for names · drag to startle them</div>`;
      },
    };
  })();

  // ── OCEAN ───────────────────────────────────────────────────────
  // Swell height = disk throughput, chop = network. Bright waves roll in
  // with received traffic, the second colour rolls out with sent traffic.
  const ocean = (() => {
    let sky = null, layers = [], glints = [];
    return {
      label: "OCEAN", release: true, fps: 20,
      init(w, h) {
        const P = K.PAL;
        sky = layer(w / 3, h / 3);
        const c = sky.getContext("2d"), g = c.createLinearGradient(0, 0, 0, h / 3);
        g.addColorStop(0, rgba(P.bg, 1)); g.addColorStop(0.5, rgba(mix(P.bg, P.accent, 0.16), 1)); g.addColorStop(1, rgba(P.bg, 1));
        c.fillStyle = g; c.fillRect(0, 0, w, h);
        halo(c, P.fg, w * 0.26, h * 0.1, Math.min(h * 0.09, w * 0.06), 0.5); dot(c, w * 0.26, h * 0.1, Math.min(h * 0.022, w * 0.02), P.bright, 0.85);
        layers = Array.from({ length: 6 }, (_, i) => ({ in: i % 2 === 0, z: i / 5, p1: rand(0, TAU), p2: rand(0, TAU), p3: rand(0, TAU) }));
        glints = Array.from({ length: 40 }, () => ({ x: Math.random(), y: Math.random(), p: rand(0, TAU) }));
      },
      free() { sky = null; layers = []; glints = []; },
      frame(c, dt, t) {
        const { W, H, U, PAL } = K;
        c.drawImage(sky, 0, 0, W, H);
        const swell = 0.12 + 0.88 * LIVE.disk, stepX = Math.max(6, 9 * U / Math.max(0.5, K.q)), n = Math.ceil(W / stepX);
        for (const l of layers) {
          const net = l.in ? LIVE.rx : LIVE.tx, dir = l.in ? 1 : -1, near = 0.45 + 0.55 * l.z;
          // Chop fades in as an extra wave: stretching one wave's length
          // with traffic would make the whole sea slide sideways.
          l.p1 += dt * dir * (0.25 + 0.35 * net) * near; l.p2 += dt * dir * (0.5 + 1.5 * net); l.p3 += dt * dir * (0.8 + 3 * net);
          const base = H * (0.44 + 0.42 * l.z), a = H * 0.085 * near * swell, chop = H * 0.03 * near * net;
          const k1 = TAU / (W * 0.42) / near, k2 = TAU / (190 * U) / near, k3 = TAU / (104 * U) / near;
          const col = l.in ? PAL.accent : PAL.cells[1];
          c.beginPath();
          for (let i = 0; i <= n; i++) {
            const x = i * stepX, y = base + a * (Math.sin(x * k1 - l.p1) + 0.4 * Math.sin(x * k1 * 2.3 - l.p2 * 0.7 + l.z)) + chop * (Math.sin(x * k2 - l.p2) + 0.6 * Math.sin(x * k3 - l.p3));
            i ? c.lineTo(x, y) : c.moveTo(x, y);
          }
          c.strokeStyle = rgba(mix(col, PAL.bright, 0.25), 0.35 + 0.5 * net); c.lineWidth = (0.9 + 1.4 * l.z) * U; c.stroke();
          c.lineTo(W + 9, H + 9); c.lineTo(-9, H + 9); c.closePath();
          c.fillStyle = rgba(mix(PAL.bg, col, 0.17 + 0.16 * net + 0.05 * l.z), 0.74); c.fill();
        }
        c.fillStyle = ink(PAL.bright);
        const m = glints.length * K.q | 0;
        for (let i = 0; i < m; i++) {
          const g = glints[i], a = Math.sin(t * 0.8 + g.p);
          if (a <= 0) continue;
          c.globalAlpha = a * (0.12 + 0.5 * LIVE.net); c.fillRect(((g.x + t * 0.004) % 1) * W, H * (0.5 + 0.46 * g.y), (3 + 7 * g.y) * U, U);
        }
        c.globalAlpha = 1;
      },
      hud() {
        const s = K.STATS, P = K.PAL;
        if (!s) return heading("OCEAN");
        const out = P.cells[1];
        return `${heading("OCEAN")}<div class="amb-sub">swell · disk ${rate((s.disk?.read_rate || 0) + (s.disk?.write_rate || 0))}</div>
          <div class="amb-sub"><span style="color:${rgba(P.accent, 1)}">▼</span> in ${rate(s.net?.rx)} · <span style="color:${rgba(out, 1)}">▲</span> out ${rate(s.net?.tx)}</div>`;
      },
    };
  })();

  // ── HOURGLASS ───────────────────────────────────────────────────
  // The sand level is real: it runs out over each full day of uptime.
  // The falling sparks are decoration, livelier when the machine is.
  const hourglass = (() => {
    let grains = [], bed = [], glass = null, geo = {};
    const half = (v) => geo.neck + (geo.R - geo.neck) * Math.sin(clamp(v, 0, 1) * Math.PI / 2) ** 0.75;   // v: 0 neck … 1 rim
    function outline(c) {
      const { x, y, B } = geo;
      c.beginPath();
      for (let s = -1; s <= 1; s += 2) for (let i = 0; i <= 40; i++) {
        const v = (i - 20) / 20 * s, px = x + s * half(Math.abs(v)), py = y + v * B;
        i || s > 0 ? c.lineTo(px, py) : c.moveTo(px, py);
      }
      c.closePath();
    }
    let up = 0, upAt = 0;
    const uptime = () => { const s = K.STATS; if (s && s.uptime !== up) { up = s.uptime; upAt = performance.now(); } return up + (up ? (performance.now() - upAt) / 1000 : 0); };
    return {
      label: "HOURGLASS", release: true,
      init(w, h) {
        const wide = w > h * 1.5, P = K.PAL;
        geo = { x: w * (wide ? 0.44 : 0.5), y: h * (wide ? 0.5 : 0.44), B: h * (wide ? 0.4 : 0.3), R: Math.min(h * 0.27, w * 0.3), neck: Math.max(2, 3 * K.U), wide };
        grains = Array.from({ length: 70 }, () => ({ p: Math.random(), dx: rand(-1, 1), s: rand(0.7, 1.4) }));
        bed = Array.from({ length: 190 }, () => ({ u: rand(-1, 1), v: Math.random(), p: rand(0, TAU) }));
        glass = layer(w, h);
        const c = glass.getContext("2d");
        halo(c, P.accent, geo.x, geo.y, geo.B * 1.7, 0.16);
        outline(c); c.fillStyle = rgba(P.accent, 0.045); c.fill();
        c.strokeStyle = rgba(P.accent, 0.8); c.lineWidth = 1.7 * K.U; c.stroke();
        c.strokeStyle = rgba(P.fg, 0.75); c.lineWidth = 3 * K.U; c.lineCap = "round"; c.beginPath();
        for (const s of [-1, 1]) { c.moveTo(geo.x - geo.R * 1.1, geo.y + s * (geo.B + 3 * K.U)); c.lineTo(geo.x + geo.R * 1.1, geo.y + s * (geo.B + 3 * K.U)); }
        c.stroke();
      },
      free() { grains = []; bed = []; glass = null; },
      frame(c, dt, t) {
        const { U, PAL } = K, { x, y, B } = geo, sec = uptime(), gone = up ? (sec % 86400) / 86400 : 0, left = 1 - gone;
        const act = Math.max(LIVE.cpu, LIVE.net * 0.7), col = K.HEAT[Math.round(LIVE.cpu * 9)];
        K.clear(c); c.drawImage(glass, 0, 0);
        // Upper sand from the neck up to `left`; lower from the base up to `gone`.
        const body = (dir, from, to) => {
          c.beginPath();
          for (let i = 0; i <= 14; i++) { const v = lerp(from, to, i / 14); c.lineTo(x - half(v) * 0.94, y + dir * v * B); }
          for (let i = 14; i >= 0; i--) { const v = lerp(from, to, i / 14); c.lineTo(x + half(v) * 0.94, y + dir * v * B); }
          c.closePath(); c.fillStyle = rgba(col, 0.2); c.fill();
        };
        if (left > 0.003) body(-1, 0, left);
        if (gone > 0.003) body(1, 1 - gone, 1);
        c.fillStyle = ink(col);
        for (let i = 0, m = bed.length * K.q; i < m; i++) {
          const b = bed[i], top = i % 2 && left > 0.01, v = top ? b.v * left : 1 - b.v * gone;
          if (!top && gone < 0.004) continue;
          c.globalAlpha = 0.25 + 0.45 * (0.5 + 0.5 * Math.sin(t * (0.6 + 2 * act) + b.p));
          c.fillRect(x + b.u * half(v) * 0.9, y + (top ? -v : v) * B, 1.6 * U, 1.6 * U);
        }
        const floor = Math.max(0.06, 1 - gone);
        for (let i = 0, m = grains.length * K.q; i < m; i++) {
          const g = grains[i];
          g.p += dt * (0.32 + 0.35 * act) * g.s; if (g.p > 1) { g.p -= 1; g.dx = rand(-1, 1); }
          c.globalAlpha = (0.55 + 0.45 * act) * (1 - g.p * 0.35);
          c.fillRect(x + g.dx * (1 + g.p * 5 * (0.5 + act)) * U, y + g.p * g.p * floor * B, 1.8 * U, (1.8 + 3 * g.p) * U);
        }
        c.globalAlpha = 1; halo(c, col, x, y, 26 * U * (1 + 0.15 * Math.sin(t * 2)), 0.5);
        if (!K.showInfo || !up) return;
        const s = Math.floor(sec), d = Math.floor(s / 86400), two = (n) => String(Math.floor(n)).padStart(2, "0");
        const big = `${two(s / 3600 % 24)}:${two(s / 60 % 60)}:${two(s % 60)}`, tx = geo.wide ? x + geo.R * 1.6 : x, ty = geo.wide ? y : y + B * 1.35;
        c.textAlign = geo.wide ? "left" : "center"; c.fillStyle = ink(PAL.bright); c.font = `300 ${Math.round(46 * U)}px ${K.FONT}`;
        c.fillText(d ? `${d}d ${big}` : big, tx, ty);
        c.fillStyle = ink(PAL.dim); c.font = `600 ${Math.round(12 * U)}px ${K.FONT}`;
        c.fillText(`UPTIME · day ${d + 1} is ${Math.floor(gone * 100)}% through`, tx, ty + 26 * U);
      },
      hud: () => `${heading("HOURGLASS")}<div class="amb-sub">sand level = this day of uptime · sparks are decorative</div>`,
    };
  })();

  // ── TREE ────────────────────────────────────────────────────────
  // Real parent → child links from /api/procs?all=1. The busiest branches
  // are opened first; whatever doesn't fit is folded into "+n" buds.
  const tree = (() => {
    let nodes = new Map(), ts = 0, wide = true, shown = 0, folded = 0;
    const DEPTH = 5;
    function build() {
      ts = PROCS.ts;
      const all = new Map(), rows = PROCS.rows;
      for (const r of rows) all.set(r.pid, { pid: r.pid, pp: r.ppid || 0, name: r.name, cpu: r.cpu, mem: r.mem, w: 0, kids: [] });
      if (!all.size) return;
      const host = (K.STATS?.host || "system").split(".")[0], root = { pid: 0, name: host, cpu: 0, mem: 0, w: 0, kids: [], depth: 0 };
      for (const n of all.values()) (n.pp !== n.pid && all.get(n.pp) || root).kids.push(n);
      const weigh = (n, d) => { n.w = n.cpu + n.mem * 4 + 0.4; n.sum = n.cpu; if (d < 40) for (const k of n.kids) { weigh(k, d + 1); n.w += k.w; n.sum += k.sum; } };
      weigh(root, 0);
      // Best-first: always open the heaviest branch still closed.
      const max = Math.round((K.H > 600 || !wide ? 110 : 66) * K.q) + 10, open = [root], keep = [];
      while (open.length && keep.length < max) {
        let b = 0; for (let i = 1; i < open.length; i++) if (open[i].w > open[b].w) b = i;
        const n = open.splice(b, 1)[0]; keep.push(n); n.on = true;
        if (n.depth >= DEPTH) continue;
        n.kids.sort((a, z) => z.w - a.w);
        for (const k of n.kids.slice(0, n.depth ? 7 : 12)) { k.depth = n.depth + 1; k.up = n; open.push(k); }
      }
      folded = all.size - keep.length + 1; shown = keep.length - 1;
      let leaf = 0;
      const place = (n) => {
        const ks = n.kids.filter((k) => k.on).sort((a, z) => a.pid - z.pid), rest = n.kids.length - ks.length;
        if (rest && n.depth < DEPTH) ks.push({ pid: "+" + n.pid, name: "+" + rest, bud: true, cpu: 0, mem: 0, w: 0.3, sum: 0, kids: [], depth: n.depth + 1, up: n });
        if (!ks.length) { n.at = leaf++; return; }
        ks.forEach(place); n.show = ks; n.at = (ks[0].at + ks[ks.length - 1].at) / 2;
      };
      place(root);
      const seen = new Set();
      const put = (n, parent) => {
        seen.add(n.pid);
        const along = 0.05 + 0.88 * n.depth / DEPTH + ((hash(String(n.pid)) % 100) / 100 - 0.5) * (n.depth ? 0.07 : 0), across = leaf > 1 ? 0.06 + 0.88 * n.at / (leaf - 1) : 0.5;
        const tx = wide ? lerp(K.W * 0.17, K.W, along) : across * K.W, ty = wide ? across * K.H : K.H * (1 - along);
        let v = nodes.get(n.pid);
        if (!v || v.name !== n.name && !n.bud) { v = { x: parent ? parent.x : tx, y: parent ? parent.y : ty, g: 0, cpu: 0, w: 0, flash: 1, ph: rand(0, TAU) }; nodes.set(n.pid, v); }
        Object.assign(v, { name: n.name, tx, ty, parent, bud: !!n.bud, depth: n.depth, wt: clamp(0.8 + Math.sqrt(n.w) * 0.75, 0.8, 9), own: n.cpu, cput: n.bud ? 0 : n.sum, dead: false });
        for (const k of n.show || []) put(k, v);
      };
      put(root, null);
      for (const [k, v] of nodes) if (!seen.has(k)) v.dead = true;
    }
    return {
      label: "TREE", release: true, fps: 15,
      init(w, h) { wide = w > h * 1.3; ts = 0; },
      enter() { ts = 0; K.procsOn(true, true); }, leave() { K.procsOn(false); },
      free() { nodes.clear(); },
      frame(c, dt, t) {
        const { U, PAL, HEAT } = K;
        if (PROCS.ts !== ts && PROCS.rows.length) build();
        K.clear(c); c.lineCap = "round";
        const k = ease(dt, 1.8);
        for (const [id, v] of nodes) {
          v.g += ((v.dead ? 0 : 1) - v.g) * ease(dt, v.dead ? 1.3 : 1.6);
          if (v.dead && v.g < 0.03) { nodes.delete(id); continue; }
          v.x += (v.tx - v.x) * k; v.y += (v.ty - v.y) * k; v.w += (v.wt - v.w) * k; v.cpu += (v.cput - v.cpu) * k;
          if (v.own > 3 && v.was <= 3) v.flash = 1;
          v.was = v.own; v.flash *= Math.exp(-dt * 1.5);
          const sway = Math.sin(t * 0.5 + v.ph) * 2.2 * U * v.depth / DEPTH;
          v.sx = v.x + (wide ? 0 : sway); v.sy = v.y + (wide ? sway : 0);
        }
        for (const v of nodes.values()) {
          const p = v.parent;
          if (!p || p.sx == null) continue;
          const g = clamp(v.g, 0, 1), x = lerp(p.sx, v.sx, g), y = lerp(p.sy, v.sy, g);
          c.strokeStyle = ink(v.bud ? PAL.idle : HEAT[K.heatIdx(v.cpu)]); c.globalAlpha = (v.bud ? 0.4 : 0.38 + 0.5 * K.heatOf(v.cpu)) * (v.dead ? v.g : 1);
          c.lineWidth = v.w * U * g; c.beginPath(); c.moveTo(p.sx, p.sy);
          if (wide) c.bezierCurveTo(lerp(p.sx, x, 0.5), p.sy, lerp(p.sx, x, 0.5), y, x, y); else c.bezierCurveTo(p.sx, lerp(p.sy, y, 0.5), x, lerp(p.sy, y, 0.5), x, y);
          c.stroke();
        }
        c.globalAlpha = 1; c.textAlign = "left"; c.font = `600 ${Math.round(10.5 * U)}px ${K.FONT}`;
        const used = [];
        for (const v of nodes.values()) {
          if (v.sx == null) continue;
          const e = K.heatOf(v.own || 0), r = (v.bud ? 1.8 : 2.4 + v.w * 0.35) * U * (1 + e * 0.35 * Math.sin(t * (2 + 5 * e) + v.ph)), col = v.bud ? PAL.dim : HEAT[K.heatIdx(v.own)];
          if (!v.bud && (e > 0.08 || v.flash > 0.05)) halo(c, col, v.sx, v.sy, r * (3 + 3 * v.flash), (0.25 + 0.6 * Math.max(e, v.flash)) * v.g);
          dot(c, v.sx, v.sy, r, col, v.g);
          if (K.showInfo && (v.depth < 2 && !v.bud || e > 0.12 || press.on) && !used.some((u) => Math.abs(u.sy - v.sy) < 10 * U && Math.abs(u.sx - v.sx) < 90 * U)) {
            used.push(v); c.globalAlpha = v.g * (e > 0.12 || !v.depth ? 0.95 : 0.6); c.fillStyle = ink(e > 0.12 ? PAL.bright : PAL.fg);
            c.fillText(v.name, v.sx + r + 4 * U, v.sy + 3.5 * U); c.globalAlpha = 1;
          }
        }
      },
      tap(x, y) {
        let best = null, d = 26 * K.U;
        for (const v of nodes.values()) { const q = Math.hypot(v.sx - x, v.sy - y); if (!v.bud && v.depth && q < d) { d = q; best = v; } }
        if (best) K.openCard(best.name); else K.closeCard();
      },
      hud: () => `${heading("TREE")}<div class="amb-sub">${shown} processes · ${folded} folded into buds · width = CPU + memory of the branch</div>
        <div class="amb-hint">Tap a node to inspect it · press for every name</div>`,
    };
  })();

  // ── METROPOLIS ──────────────────────────────────────────────────
  // A building per process group: height = memory, lit windows = CPU. Low
  // blocks fill the empty lots until the share of built lots equals total
  // memory use. The city is a cached picture, redrawn only as it changes.
  const metropolis = (() => {
    let city = null, lots = [], owners = new Map(), cars = [], ts = 0, dirty = true, drawnAt = 0, seed = 7, biggest = 1;
    const rnd = () => { seed = Math.imul(seed ^ seed >>> 15, 2246822519) + 1 | 0; return (seed >>> 0) / 4294967296; };
    const tall = (mem) => (0.1 + 0.9 * (mem / biggest) ** 0.6) * K.H * 0.56;
    function take() {
      ts = PROCS.ts;
      const list = PROCS.groups.slice().sort((a, b) => b.mem - a.mem).slice(0, Math.round(lots.length * 0.5));
      biggest = Math.max(0.5, list[0]?.mem || 0.5);
      const keep = new Map(list.map((g) => [g.name, g]));
      for (const [name, l] of owners) if (!keep.has(name)) { l.name = null; l.want = 0; owners.delete(name); }
      const free = lots.filter((l) => !l.name).sort((a, b) => a.rank - b.rank);
      for (const g of list) {
        let l = owners.get(g.name);
        if (!l) { l = free.shift(); if (!l) break; l.name = g.name; l.kind = kindOf(g.name); owners.set(g.name, l); }
        l.want = tall(g.mem); l.lit = K.heatOf(g.cpu); l.cpu = g.cpu;
      }
      const built = Math.max(0, Math.round((K.STATS?.mem?.percent || 0) / 100 * lots.length) - owners.size);
      lots.filter((l) => !l.name).sort((a, b) => a.rank - b.rank).forEach((l, i) => { l.want = i < built ? K.H * (0.03 + 0.05 * l.r) : 0; l.lit = 0.1; });
      dirty = true;
    }
    function draw() {
      const { W, H, U, PAL } = K, c = city.getContext("2d"), g = c.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, rgba(PAL.bg, 1)); g.addColorStop(0.7, rgba(mix(PAL.bg, PAL.accent, 0.12), 1)); g.addColorStop(1, rgba(mix(PAL.bg, PAL.deep, 0.05), 1));
      c.fillStyle = g; c.fillRect(0, 0, W, H);
      const side = 9 * U, win = Math.max(2, Math.round(2.6 * U)), gap = win * 2;
      for (const l of lots) {
        if (l.h < 2) continue;
        const { x, w } = l, y = l.y - l.h, fog = 0.35 + 0.65 * l.z, col = l.name ? kindCol(l.kind) : PAL.dim, tone = (k) => rgba(mix(PAL.bg, col, k * fog), 1);
        c.fillStyle = tone(0.2); c.fillRect(x, y, w, l.h);
        c.fillStyle = tone(0.1); c.beginPath(); c.moveTo(x + w, y); c.lineTo(x + w + side, y - side * 0.6); c.lineTo(x + w + side, l.y - side * 0.6); c.lineTo(x + w, l.y); c.fill();
        c.fillStyle = tone(0.42); c.beginPath(); c.moveTo(x, y); c.lineTo(x + side, y - side * 0.6); c.lineTo(x + w + side, y - side * 0.6); c.lineTo(x + w, y); c.fill();
        if (!l.name) continue;
        // Same window pattern every redraw; more of it is lit with CPU.
        seed = hash(l.name); const lit = 0.1 + 0.85 * l.lit, warm = rgba(mix(PAL.bg, mix(PAL.warm, K.HEAT[Math.round(l.lit * 15)], l.lit), 0.4 + 0.55 * fog), 1), off = tone(0.3);
        for (let wy = y + gap; wy < l.y - gap; wy += gap) for (let wx = x + win; wx < x + w - win; wx += gap) { c.fillStyle = rnd() < lit ? warm : off; c.fillRect(wx, wy, win, win); }
      }
      if (K.showInfo) {
        c.font = `600 ${Math.round(10.5 * U)}px ${K.FONT}`; c.textAlign = "center"; c.fillStyle = rgba(PAL.fg, 0.8);
        const used = [];
        for (const l of [...owners.values()].sort((a, b) => b.want - a.want).slice(0, 9)) {
          const y = l.y - l.h - 11 * U, x = l.x + l.w / 2;
          if (used.some((u) => Math.abs(u.x - x) < 84 * U && Math.abs(u.y - y) < 14 * U)) continue;
          used.push({ x, y }); c.fillText(l.name, x, y);
        }
      }
    }
    return {
      label: "METROPOLIS", release: true, fps: 20,
      init(w, h) {
        city = layer(w, h); owners.clear(); ts = 0; dirty = true;
        const rows = 4, step = 46 * K.U, cols = clamp(Math.floor(w / step), 6, 26); lots = [];
        for (let r = 0; r < rows; r++) for (let i = 0; i < cols; i++) {
          const z = r / (rows - 1), j = (hash(r + "," + i) % 1000) / 1000, s = w / cols;
          lots.push({ x: (i + 0.1 + (r % 2) * 0.35) * s, y: h * (0.66 + 0.085 * r), w: s * (0.5 + 0.16 * j), z, r: j, h: 0, want: 0, lit: 0, name: null,
                      rank: Math.abs(i / (cols - 1) - 0.55) + j * 0.35 + (1 - z) * 0.05 });
        }
        cars = Array.from({ length: 34 }, (_, i) => ({ r: rows - 1, x: Math.random(), v: rand(0.02, 0.05) * (i % 2 ? 1 : -1) }));
      },
      enter() { K.procsOn(true); }, leave() { K.procsOn(false); },
      free() { city = null; lots = []; owners.clear(); cars = []; },
      frame(c, dt, t) {
        const { W, H, U, PAL } = K;
        if (PROCS.ts !== ts) take();
        let moving = false;
        for (const l of lots) { const d = l.want - l.h; if (Math.abs(d) > 0.6) { l.h += d * ease(dt, 1.4); moving = true; } }
        if ((dirty || moving) && t - drawnAt > 0.12) { draw(); drawnAt = t; dirty = false; }
        c.drawImage(city, 0, 0);
        for (let i = 0, m = cars.length * K.q; i < m; i++) {
          const k = cars[i]; k.x = (k.x + dt * k.v * (0.4 + 2.5 * LIVE.net) + 1) % 1;
          const y = H * (0.66 + 0.085 * k.r) + (k.v > 0 ? 7 : 11) * U;
          c.fillStyle = ink(k.v > 0 ? PAL.bright : PAL.hot); c.globalAlpha = 0.75; c.fillRect(k.x * W, y, 5 * U, 1.6 * U);
        }
        const blink = Math.sin(t * 2.4) > 0.2;
        c.globalAlpha = 1;
        if (blink) for (const l of owners.values()) if (l.h > H * 0.3) dot(c, l.x + l.w / 2, l.y - l.h - 6 * U, 1.8 * U, PAL.hot, 0.9);
      },
      tap(x, y) {
        let hit = null;
        for (const l of owners.values()) if (x > l.x - 4 && x < l.x + l.w + 9 * K.U && y < l.y && y > l.y - l.h - 8 * K.U && (!hit || l.y > hit.y)) hit = l;
        if (hit) K.openCard(hit.name); else K.closeCard();
      },
      hud() {
        const m = K.STATS?.mem;
        return `${heading("METROPOLIS")}${m ? `<div class="amb-sub"><b>${gb(m.used)}</b> used of ${gb(m.total)} · ${gb(m.available)} available</div>` : ""}
          <div class="amb-sub">height = memory · lit windows = CPU</div><div class="amb-hint">Tap a building to inspect it</div>`;
      },
    };
  })();

  // ── REACTOR ─────────────────────────────────────────────────────
  // Core colour = CPU temperature against the chip's own limit, second
  // shell = GPU temperature, rings = utilisation, turbines = fans.
  const reactor = (() => {
    let spin = 0, spin2 = 0, beat = 0, fanA = [], sparks = [], heat = 0, heat2 = 0, back = null;
    const limit = () => K.STATS?.cpu?.temp_max || 85;
    const level = (temp, top) => clamp((temp - 35) / (top - 35), 0, 1);
    // Fixed steps, because halo() keeps one sprite per colour object.
    let tones = [];
    const tone = (v) => tones[Math.round(clamp(v, 0, 1) * 31)];
    const temper = (v) => { const P = K.PAL; return v < 0.3 ? mix(P.accent, P.good, v / 0.3) : v < 0.6 ? mix(P.good, P.warm, (v - 0.3) / 0.3) : mix(P.warm, P.hot, (v - 0.6) / 0.4); };
    return {
      label: "REACTOR", release: true,
      init(w, h) {
        tones = Array.from({ length: 32 }, (_, i) => temper(i / 31));
        sparks = Array.from({ length: 60 }, () => ({ p: Math.random(), s: rand(0.6, 1.3), o: rand(-1, 1), f: 0 }));
        back = layer(w, h); const c = back.getContext("2d"), P = K.PAL, R = Math.min(h, w) * 0.44;
        c.fillStyle = P.paper; c.fillRect(0, 0, w, h);
        c.strokeStyle = rgba(P.fg, 0.1); c.lineWidth = K.U;
        for (let i = 1; i <= 3; i++) { c.beginPath(); c.arc(w / 2, h / 2, R * (0.42 + i * 0.19), 0, TAU); c.stroke(); }
        c.beginPath();
        for (let i = 0; i < 72; i++) { const a = i / 72 * TAU, r = R * 1.04, q = i % 6 ? 1.02 : 1.06; c.moveTo(w / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r); c.lineTo(w / 2 + Math.cos(a) * r * q, h / 2 + Math.sin(a) * r * q); }
        c.strokeStyle = rgba(P.fg, 0.28); c.stroke();
      },
      free() { back = null; sparks = []; },
      frame(c, dt, t) {
        const { W, H, U, PAL } = K, s = K.STATS, x = W / 2, y = H / 2, R = Math.min(W, H) * 0.44, k = ease(dt, 1);
        const temp = LIVE.ok ? s.cpu?.temp_c : null, gt = LIVE.ok ? s.gpu?.temp_c : null, load = Math.max(LIVE.cpu, LIVE.gpu);
        heat += ((temp == null ? 0 : level(temp, limit())) - heat) * k; heat2 += ((gt == null ? 0 : level(gt, 90)) - heat2) * k;
        const col = temp == null ? PAL.dim : tone(heat);
        c.drawImage(back, 0, 0);
        beat += dt * (0.8 + 4.5 * load); spin += dt * (0.12 + 1.9 * LIVE.cpu); spin2 -= dt * (0.1 + 1.9 * LIVE.gpu);
        const pulse = 1 + (0.03 + 0.11 * load) * Math.sin(beat);
        halo(c, col, x, y, R * (0.95 + 0.4 * load) * pulse, 0.45 + 0.4 * load); halo(c, col, x, y, R * 0.5 * pulse, 0.9);
        dot(c, x, y, R * 0.15 * pulse, mix(col, PAL.light ? PAL.fg : PAL.bright, 0.6), 0.95);
        c.lineCap = "butt";
        // Ring 1: one segment per core, as bright as that core is busy.
        const per = (LIVE.ok && s.cpu?.per) || [], n = per.length;
        for (let i = 0; i < n; i++) {
          const a = spin + i / n * TAU, v = clamp(per[i] / 100, 0, 1);
          c.strokeStyle = ink(K.HEAT[K.heatIdx(per[i])]); c.globalAlpha = 0.3 + 0.7 * v; c.lineWidth = (3 + 9 * v) * U;
          c.beginPath(); c.arc(x, y, R * 0.61, a, a + TAU / n * 0.82); c.stroke();
        }
        // Ring 2: GPU use (only with a GPU to read).
        if (s?.gpu?.available) {
          c.strokeStyle = ink(gt == null ? PAL.ice : tone(heat2)); c.globalAlpha = 0.35 + 0.6 * LIVE.gpu; c.lineWidth = (2 + 6 * LIVE.gpu) * U;
          for (let i = 0; i < 3; i++) { c.beginPath(); c.arc(x, y, R * 0.8, spin2 + i * TAU / 3, spin2 + i * TAU / 3 + 0.5 + 1.4 * LIVE.gpu); c.stroke(); }
        }
        // Outer gauge: temperature against the limit.
        if (temp != null) { c.strokeStyle = ink(col); c.globalAlpha = 0.9; c.lineWidth = 3.5 * U; c.beginPath(); c.arc(x, y, R * 0.99, -Math.PI / 2, -Math.PI / 2 + TAU * heat); c.stroke(); }
        // Turbines and the coolant they push, one per real fan.
        const fans = ((LIVE.ok && s.fans) || []).slice(0, 4), wide = W > H * 1.6;
        if (wide) fans.forEach((f, i) => {
          const sd = i % 2 ? 1 : -1, fx = x + sd * W * 0.3, fy = y + (fans.length > 2 ? (i < 2 ? -1 : 1) * H * 0.22 : 0), fr = H * (fans.length > 2 ? 0.13 : 0.17), v = clamp(f.rpm / 3000, 0, 1);
          fanA[i] = (fanA[i] || 0) + dt * sd * (f.rpm ? 0.8 + 9 * v : 0);
          c.globalAlpha = 0.75; c.strokeStyle = ink(PAL.ice); c.lineWidth = 1.4 * U; c.beginPath(); c.arc(fx, fy, fr, 0, TAU); c.stroke();
          c.fillStyle = ink(PAL.ice); c.globalAlpha = 0.32; c.beginPath();
          for (let b = 0; b < 5; b++) { const a = fanA[i] + b * TAU / 5; c.moveTo(fx, fy); c.arc(fx, fy, fr * 0.88, a, a + 0.62); }
          c.fill(); c.globalAlpha = 1;
          if (K.showInfo) { c.fillStyle = ink(PAL.dim); c.font = `600 ${Math.round(11 * U)}px ${K.FONT}`; c.textAlign = "center"; c.fillText(`${f.label.toUpperCase()} · ${f.rpm} RPM`, fx, fy + fr + 16 * U); }
        });
        const live = wide ? fans.filter((f) => f.rpm > 0).length : 0;
        if (live) {
          c.fillStyle = ink(PAL.ice);
          for (let i = 0, m = sparks.length * K.q; i < m; i++) {
            const p = sparks[i], f = i % fans.length, rpm = fans[f].rpm;
            if (!rpm) continue;
            p.p += dt * p.s * (0.12 + 0.4 * clamp(rpm / 3000, 0, 1)); if (p.p > 1) p.p -= 1;
            const sd = f % 2 ? 1 : -1, fy = y + (fans.length > 2 ? (f < 2 ? -1 : 1) * H * 0.22 : 0), q = p.p;
            c.globalAlpha = 0.6 * Math.sin(Math.PI * q);
            c.fillRect(lerp(x + sd * (W * 0.3 - H * 0.18), x + sd * R * 0.3, q), lerp(fy + p.o * H * 0.1, y + p.o * R * 0.2, q) + Math.sin(q * 9 + p.o * 5) * 3 * U, 5 * U, 1.5 * U);
          }
        }
        c.globalAlpha = 1;
        if (K.showInfo && temp != null) {
          c.textAlign = "center"; c.fillStyle = ink(PAL.light ? PAL.bg : [8, 8, 12]); c.font = `700 ${Math.round(R * 0.1)}px ${K.FONT}`;
          c.fillText(window.__kioskFmtTemp ? window.__kioskFmtTemp(temp, { compact: true }) : Math.round(temp) + "°", x, y + R * 0.035);
        }
      },
      hud() {
        const s = K.STATS, f = window.__kioskFmtTemp || ((v) => Math.round(v) + " °C");
        if (!s) return heading("REACTOR");
        const g = s.gpu?.available ? ` · GPU ${pct(LIVE.gpu)}${s.gpu.temp_c != null ? " " + f(s.gpu.temp_c) : ""}` : "";
        return `${heading("REACTOR")}<div class="amb-sub">CPU ${pct(LIVE.cpu)}${s.cpu?.temp_c != null ? ` ${f(s.cpu.temp_c)} of ${f(limit())}` : " · no temperature sensor"}${g}</div>`;
      },
    };
  })();

  // ── AURORA ──────────────────────────────────────────────────────
  // Curtains are stretched copies of one gradient strip, painted into a
  // small canvas; scaling that up gives the soft edges a blur would.
  const aurora = (() => {
    const S = 5;
    let small = null, stars = null, strips = [], drift = 0;
    function strip(col) {
      const g = layer(1, 64), c = g.getContext("2d"), f = c.createLinearGradient(0, 0, 0, 64);
      f.addColorStop(0, rgba(col, 0)); f.addColorStop(0.55, rgba(col, 0.35)); f.addColorStop(0.88, rgba(mix(col, K.PAL.light ? col : [255, 255, 255], 0.25), 0.95)); f.addColorStop(1, rgba(col, 0));
      c.fillStyle = f; c.fillRect(0, 0, 1, 64); return g;
    }
    return {
      label: "AURORA", release: true,
      init(w, h) {
        const P = K.PAL; small = layer(w / S, h / S); stars = layer(w, h);
        const c = stars.getContext("2d"), g = c.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, rgba(P.bg, 1)); g.addColorStop(1, rgba(mix(P.bg, P.accent, 0.1), 1)); c.fillStyle = g; c.fillRect(0, 0, w, h);
        for (let i = 0; i < 150; i++) dot(c, Math.random() * w, Math.random() ** 1.5 * h * 0.85, rand(0.4, 1.2) * K.U, P.fg, rand(0.15, 0.7));
        // Cool, green and violet curtains, each with a warm twin that
        // fades in as the machine works harder.
        strips = [P.accent, P.good, P.cells[1]].map((col) => [strip(col), strip(mix(col, P.hot, 0.65))]);
        c.fillStyle = rgba(mix(P.bg, P.fg, 0.05), 1); c.beginPath(); c.moveTo(0, h);
        for (let x = 0; x <= w; x += w / 60) c.lineTo(x, h * (0.93 - 0.05 * Math.abs(K.noise3(x / w * 5, 3, 1))));
        c.lineTo(w, h); c.fill();
      },
      free() { small = stars = null; strips = []; },
      frame(c, dt) {
        const { W, H, PAL } = K, w = small.width, h = small.height, b = small.getContext("2d"), act = Math.max(LIVE.cpu, LIVE.disk * 0.6);
        drift += dt * (0.035 + 0.16 * act);
        b.clearRect(0, 0, w, h); b.globalCompositeOperation = K.glow();
        const step = K.q > 0.6 ? 2 : 4, hot = clamp((act - 0.35) / 0.5, 0, 1), bright = 0.34 + 0.5 * LIVE.net;
        for (let r = 0; r < (K.q > 0.4 ? 3 : 2); r++) for (let x = 0; x < w; x += step) {
          const u = x / w, bend = K.noise3(u * 1.7 + r * 7, drift, r * 3), fold = K.noise3(u * 7 + r * 3, drift * 2.6, r + 9);
          const foot = h * (0.62 + 0.09 * r + 0.2 * bend + 0.02 * fold), tall = h * (0.42 + 0.16 * fold + 0.1 * bend), a = clamp(bright * (0.55 + 0.75 * fold + 0.3 * bend), 0, 1);
          if (a < 0.02) continue;
          if (hot < 1) { b.globalAlpha = a * (1 - hot); b.drawImage(strips[r][0], x, foot - tall, step, tall); }
          if (hot > 0) { b.globalAlpha = a * hot; b.drawImage(strips[r][1], x, foot - tall, step, tall); }
        }
        b.globalAlpha = 1; b.globalCompositeOperation = "source-over";
        c.drawImage(stars, 0, 0); c.globalCompositeOperation = K.glow(); c.imageSmoothingQuality = "medium"; c.drawImage(small, 0, 0, W, H);
      },
      hud: () => `${heading("AURORA")}<div class="amb-sub">light = network · motion = activity · CPU ${pct(LIVE.cpu)}</div>`,
    };
  })();

  // ── LIFE ────────────────────────────────────────────────────────
  // Conway's rules (B3/S23) on a wrapped grid, painted one pixel per cell
  // and scaled up. Load only seeds known patterns now and then; the rules
  // themselves are never bent.
  const life = (() => {
    const SPEEDS = { slow: 4, normal: 8, fast: 15 }, GRIDS = { coarse: 13, normal: 9, fine: 6 }, INKS = ["theme", "ember", "ocean", "mono"];
    let speed = K.store("lifeSpeed", "normal", (v) => v in SPEEDS), grid = K.store("lifeGrid", "normal", (v) => v in GRIDS), inks = K.store("lifeInk", "theme", (v) => INKS.includes(v));
    let w = 0, h = 0, a, b, age, img, small, shade, lut, gen = 0, alive = 0, marks = [], still = 0, feed = 0;
    const GLIDER = [[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]], PENTO = [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]], SHIP = [[1, 0], [4, 0], [0, 1], [0, 2], [4, 2], [0, 3], [1, 3], [2, 3], [3, 3]];
    function stamp(p, x, y, fx, fy) { for (const [i, j] of p) a[((y + (fy ? 3 - j : j) + h) % h) * w + (x + (fx ? 4 - i : i) + w) % w] = 1; }
    const drop = (p) => stamp(p, Math.random() * w | 0, Math.random() * h | 0, Math.random() < 0.5, Math.random() < 0.5);
    function sow() { for (let i = 0; i < a.length; i++) a[i] = Math.random() < 0.24 ? 1 : 0; age.fill(0); gen = still = 0; marks = []; }
    function colours() {
      const P = K.PAL, bg = P.bg, ramp = { theme: [P.bright, P.accent, P.deep], ember: [[255, 236, 170], [255, 128, 40], [130, 24, 30]], ocean: [[200, 255, 245], [40, 170, 220], [24, 60, 140]], mono: [P.bright, P.fg, P.dim] }[inks];
      lut = new Uint32Array(256); const px = (c) => (255 << 24 | c[2] << 16 | c[1] << 8 | c[0]) >>> 0;
      for (let i = 0; i < 128; i++) {                   // 0..127 dying embers → background, 128.. alive by age
        lut[i] = px(mix(bg, ramp[2], (i / 127) ** 1.5 * 0.75));
        const t = i / 127; lut[128 + i] = px(t < 0.25 ? mix(ramp[0], ramp[1], t * 4) : mix(ramp[1], ramp[2], (t - 0.25) / 0.75 * 0.7));
      }
    }
    function step() {
      alive = 0;
      let mark = 0;
      for (let y = 0; y < h; y++) {
        const up = (y ? y - 1 : h - 1) * w, at = y * w, dn = (y < h - 1 ? y + 1 : 0) * w;
        for (let x = 0; x < w; x++) {
          const l = x ? x - 1 : w - 1, r = x < w - 1 ? x + 1 : 0, i = at + x;
          const n = a[up + l] + a[up + x] + a[up + r] + a[at + l] + a[at + r] + a[dn + l] + a[dn + x] + a[dn + r], v = n === 3 || (n === 2 && a[i]) ? 1 : 0;
          b[i] = v;
          if (v) { alive++; mark = Math.imul(mark ^ i, 16777619); age[i] = age[i] < 128 ? 128 : Math.min(255, age[i] + 2); }
          else if (age[i]) age[i] = age[i] >= 128 ? 110 : Math.max(0, age[i] - 9);
        }
      }
      [a, b] = [b, a]; gen++;
      // Still lifes and short oscillators repeat a recent state exactly.
      still = marks.includes(mark) ? still + 1 : 0;
      marks.push(mark); if (marks.length > 12) marks.shift();
      if (still > 24 || alive < w * h * 0.004) sow();
    }
    function paint() {
      const d = new Uint32Array(img.data.buffer);
      for (let i = 0; i < d.length; i++) d[i] = lut[age[i]];
      small.getContext("2d").putImageData(img, 0, 0);
    }
    const set = (k, fn) => () => { fn(); K.save(k, { lifeSpeed: speed, lifeGrid: grid, lifeInk: inks }[k]); if (small) life.init(K.W, K.H); };
    const life = {
      label: "LIFE", release: true,
      settings: [
        ["LIFE · SPEED", () => speed.toUpperCase(), set("lifeSpeed", () => { speed = pick(Object.keys(SPEEDS), speed); })],
        ["LIFE · GRID", () => grid.toUpperCase(), set("lifeGrid", () => { grid = pick(Object.keys(GRIDS), grid); })],
        ["LIFE · COLOURS", () => inks.toUpperCase(), set("lifeInk", () => { inks = pick(INKS, inks); })],
      ],
      get fps() { return SPEEDS[speed]; },              // nothing moves between generations
      init(W, H) {
        const cell = Math.max(GRIDS[grid] * K.U, Math.sqrt(W * H / 24000));
        w = Math.max(16, Math.round(W / cell)); h = Math.max(12, Math.round(H / cell));
        a = new Uint8Array(w * h); b = new Uint8Array(w * h); age = new Uint8Array(w * h);
        small = layer(w, h); img = new ImageData(w, h); colours(); sow();
        // Soft backdrop so the heading stays readable over live cells.
        shade = layer(64, 40); const s = shade.getContext("2d"), g = s.createRadialGradient(0, 0, 4, 0, 0, 40);
        g.addColorStop(0, rgba(K.PAL.bg, 0.92)); g.addColorStop(0.6, rgba(K.PAL.bg, 0.8)); g.addColorStop(1, rgba(K.PAL.bg, 0));
        s.setTransform(1.6, 0, 0, 1, 0, 0); s.fillStyle = g; s.fillRect(0, 0, 40, 40);
      },
      free() { a = b = age = img = small = shade = null; },
      frame(c) {
        feed += LIVE.cpu * 0.06 + LIVE.net * 0.03;
        if (feed > 1) { feed = 0; drop(LIVE.cpu > 0.6 ? PENTO : Math.random() < 0.3 ? SHIP : GLIDER); }
        step(); paint();                   // one generation per frame, see fps
        c.imageSmoothingEnabled = false; c.drawImage(small, 0, 0, K.W, K.H);
        if (K.showInfo) { c.imageSmoothingEnabled = true; c.drawImage(shade, 0, 0, 340 * K.U, 215 * K.U); }
      },
      tap(x, y) { stamp(Math.random() < 0.5 ? PENTO : GLIDER, x / K.W * w | 0, y / K.H * h | 0); },
      stir(x, y, vx, vy, down) { if (down) { const i = (clamp(y / K.H * h | 0, 0, h - 1)) * w + clamp(x / K.W * w | 0, 0, w - 1); a[i] = 1; age[i] = 128; } },
      action(name) { if (name === "life-reseed") sow(); },
      hud: () => `${heading("LIFE")}<div class="amb-sub">generation ${gen} · ${alive} alive · load drops in new gliders</div>
        <button class="amb-btn" data-amb-action="life-reseed">RESEED</button><div class="amb-hint">Draw with a finger · tap to drop a pattern</div>`,
    };
    return life;
  })();

  return { ecosystem, ocean, hourglass, tree, metropolis, reactor, aurora, life };
});
