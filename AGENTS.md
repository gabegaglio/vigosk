# AGENTS.md — tailoring vigosk with an AI assistant

vigosk is meant to be **molded to whoever runs it**: their machines, their
containers, their screen. The fastest way to do that is to open this repo (or
the installed copy) in an AI coding assistant such as
[Claude Code](https://claude.com/claude-code) and say something like:

> *"Make vigosk fit my system."*

This file tells the assistant how to do that well. Humans can follow it too.

---

## 1. What vigosk is (30-second map)

| Piece | File(s) | Notes |
| ----- | ------- | ----- |
| Metrics server + dashboard host | `metrics.py` | stdlib HTTP server on `127.0.0.1:8765`; samplers write a shared dict; serves `index.html` + an allowlist of `static/*` files |
| Dashboard UI | `index.html`, `static/app.js` (default layout + refresh loop), `static/layouts.js` (all other layouts, key router, widgets), `static/fleet.js` | plain JS, no build step |
| Ambient scenes | `static/ambient.js`, `static/ambient.css`, `static/ambient-map.js` | canvas scenes on the AMBIENT layout (key `0`) |
| Themes | `static/themes.css` (+ `:root` in `static/style.css`) | every colour is a CSS variable |
| Threat feed (opt-in) | `threats.py`, `assets/country-centroids.json` | blocklist.de + DB-IP Lite + local fail2ban |
| Multi-node | `fleet.py` (hub), `agent/` (agent) | see `docs/MULTINODE.md` |
| CLI / install | `bin/vigosk`, `install.sh`, `kiosk.sh` | |

HTTP API (all `GET` unless noted): `/api/stats` (fast snapshot), `/api/procs`
(per-name process groups; `?all=1` adds up to 400 individual processes),
`/api/fleet`, `/api/services`, `/api/threats`, `/api/config` (`GET` + `POST`).

## 2. The tailoring playbook

Work through these in order. **Discover first, then ask, then change.** Keep
the user in the loop for anything that sends data off the machine.

### 2.1 Discover the system (read-only)

Run what applies and note the results:

```bash
hostnamectl; uname -a; nproc; free -h; df -h
pveversion 2>/dev/null && pct list && qm list          # Proxmox guests
docker ps --format '{{.Names}}\t{{.Status}}' 2>/dev/null
systemctl list-units --type=service --state=running --no-pager | head -40
ip -br addr                                            # interfaces / LAN
command -v intel_gpu_top nvidia-smi fail2ban-client 2>/dev/null
systemctl status vigosk-metrics --no-pager 2>/dev/null # installed as a service?
curl -s 127.0.0.1:8765/api/config                      # current runtime config
DISPLAY=:0 xrandr 2>/dev/null | grep '*'               # kiosk screen size, if any
```

On Proxmox clusters, repeat `pct list` / `qm list` on the other nodes (or use
`pvesh get /cluster/resources --type vm`).

### 2.2 Ask the user (short interview)

Only ask what discovery couldn't answer:

1. **Screen** — size/orientation of the display (e.g. 1280×400 strip,
   1080p TV, portrait tablet) and whether it's touch.
2. **Look** — preferred theme (`T` cycles all ten) and default layout
   (`1`–`9`, `0` = ambient). For ambient: which scenes, and auto-rotate
   interval.
3. **What to watch** — confirm the list of hosts/guests to ping (see 2.3).
   Skip retired/stopped-on-purpose guests unless they want them.
4. **Weather** — city or lat/lon, °C/°F (opt-in, Open-Meteo, keyless).
5. **Threat map** — enable the live feed? (opt-in; outbound to blocklist.de and
   db-ip.com). Otherwise the scene runs a labelled simulation.
6. **Other machines** — add them to the fleet view? (see `docs/MULTINODE.md`).

### 2.3 Apply runtime config

Runtime settings live in a JSON file (next to `metrics.py` if writable, else
`~/.config/vigosk/config.json`, or `$VIGOSK_CONFIG`). Prefer the API — it
validates and applies instantly without a restart:

```bash
curl -s 127.0.0.1:8765/api/config > /tmp/vigosk.json   # edit, then:
curl -s -X POST -H 'Content-Type: application/json' \
     --data @/tmp/vigosk.json 127.0.0.1:8765/api/config
```

Schema (everything optional; unknown keys are dropped, bad values clamped):

```json
{
  "ping":       { "gw": "", "ext": "1.1.1.1", "dns": "example.com" },
  "containers": { "interval_s": 5, "max_per_cycle": 12,
                  "targets": [ { "name": "web",   "host": "192.0.2.10" },
                               { "name": "media", "host": "192.0.2.20" } ] },
  "weather":    { "enabled": true, "lat": 40.71, "lon": -74.0, "unit": "f", "label": "Home" },
  "threats":    { "enabled": false }
}
```

Rules for the watch list (`containers.targets`):

- **On Proxmox, name each entry exactly like the guest** (`pct list` /
  `qm list` name). vigosk then knows which node runs it, shows STOPPED instead
  of a ping failure, and follows migrations.
- Use the guest's real reachable IP (from `pct config <id>` / `qm config <id>`
  or `docker inspect`). Verify with `ping -c1 -W1 <ip>` before adding.
- Set `max_per_cycle` ≥ the number of targets if they should all refresh every
  interval.

### 2.4 Defaults on the screen itself

Per-screen choices live in the browser's `localStorage` (keys `kiosk.layout`,
`kiosk.theme`, `kiosk.ambient.scene`, `kiosk.ambient.auto`,
`kiosk.ambient.autoMin`). To set them without touching the screen:

- open the kiosk URL with `?layout=<name>` (and `&scene=<id>` for ambient) —
  `default gauges heatmap flowstrip minimal hub hubcards fleet hubfleet ambient`;
  scenes `neural threats flow signal tesseract sonar cipher`;
- or, if Chromium runs with `--remote-debugging-port`, drive it via the
  DevTools protocol (`Page.reload`, `Runtime.evaluate`).

Kiosk window size, URL and flags are in `kiosk.sh` (`--window-size`, `--kiosk`).

### 2.5 Verify

```bash
curl -s 127.0.0.1:8765/api/stats | head -c 300
curl -s 127.0.0.1:8765/api/config
```

…and look at the screen (or a headless Chromium screenshot at the panel's
resolution). Report what changed and how to undo it.

## 3. Changing the code

Ground rules — these keep vigosk fast, safe and portable:

- **Only the visible layout does work.** Renderers bail unless their layout is
  active (`currentLayout` in `layouts.js`); ambient scenes poll only while on
  screen. Don't add always-on timers or fetches.
- **Theme-aware everywhere.** Use CSS variables (`--bg --fg --dim --accent
  --warn --crit --good …`); in canvas code read them via `PAL` in `ambient.js`.
  Check a light theme (`eink`) and a monochrome one (`wireframe`).
- **Any screen size.** Scale with `clamp()`/`vmin` in CSS and `U`/`DPR` in
  canvas; test 800×480, a wide strip (e.g. 1280×400) and 1080p.
- **Security.** Strict CSP: no inline scripts, no CDNs, `connect-src 'self'`.
  Escape server strings before `innerHTML` (`esc()` in `ambient.js`). New
  static files must be added to `STATIC_FILES` in `metrics.py`. Outbound
  fetches belong server-side, fixed host, no redirects, size-capped, opt-in.
- **Generic, not personal.** Never hard-code a hostname, IP, container name or
  location from the machine you're on — read it from the API or config.
- Match the surrounding style (comment density, naming). No build step.

Adding an **ambient scene**: write an object `{ label, init(w,h), frame(ctx,dt,t),
stir(x,y,vx,vy,down), tap(x,y), hud(), enter(), leave() }` in `ambient.js`
(see the header comment), register it in `SCENES`, and add a row to the README
table. Adding a **layout**: a container in `index.html`, CSS in
`static/layouts.css`, a renderer chained onto `window.layoutOnTick` that checks
`currentLayout`, and entries in `LAYOUTS` / `LAYOUT_LABELS` / `LAYOUT_CHIP`.

Checks before you finish: `node --check static/*.js`,
`python3 -m py_compile metrics.py threats.py fleet.py`, and a look at the
result in a browser. Static files are re-read on every request; Python
changes need `systemctl restart vigosk-metrics` (or re-run `vigosk`).

## 4. Privacy

`vigosk-config.json` holds the user's hosts, IPs and location — it is
git-ignored; keep it that way. Don't commit screenshots of a real system
without anonymising host names, IPs and guest names. The threat feed only ever
exposes country-level positions and /24-masked attacker addresses to the page.

## 5. Example requests

- "Make vigosk fit my homelab — watch all my Proxmox containers."
- "Set it up for my 1280×400 touch strip and start on the ambient layout."
- "Turn on weather for Lisbon in °C and the live threat map."
- "Add my NAS and second node to the fleet view."
- "Add an ambient scene that shows my Docker containers as …"
- "Only rotate NEURAL, FLOW and CIPHER every 10 minutes."
