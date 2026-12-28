# AGENTS.md — instructions for AI agents

For any AI coding agent, whatever the vendor. Humans can follow it too. Open
the repo or installed copy in your agent and ask it to *"Make vigosk fit my
system."* If it doesn't load this file by itself, tell it to read `AGENTS.md`.

**Pick the guide for the task and read all of it before acting:**

| The user wants to | Read |
| ----------------- | ---- |
| fit vigosk to their machine, screen or guests | section 2 below |
| add machines, or fix pairing | `docs/MULTINODE.md` |
| update a hub or its nodes | `docs/UPDATING.md` |
| change the code | section 3 below |

**Working rules, for every guide:**

- Confirm which copy serves the dashboard and which browser drives the screen.
- Preserve existing settings, verify the result and explain how to undo it.
- The guides need only a shell, no special tools. Each command may run in a
  fresh shell, so set variables such as `SHARE` again in every command that
  uses them, and use absolute paths.
- Commands marked root need `sudo` or a root shell. If you can't enter a
  password, reach a machine or see the screen, give the user the exact command
  or keys, wait for the output and continue from it. Never guess a result.
- No shell at all? Walk the user through the same steps, one at a time.

## 1. What vigosk is (30-second map)

| Piece | File(s) | Notes |
| ----- | ------- | ----- |
| Server | `metrics.py` | Python + psutil, background samplers, HTTP on `127.0.0.1:8765` by default, serves `index.html` and allowlisted static files |
| Dashboard | `static/app.js`, `static/layouts.js`, `static/fleet.js` | default layout + refresh, layout picker + keys + widgets, fleet views |
| Ambient | `static/ambient.js` (engine + first scenes), `static/ambient-live.js` (telemetry scenes), `static/ambient-crew.js` (CREW), `static/ambient.css`, `static/ambient-map.js`, `static/ambient-map-detail.js` | canvas scenes and map data (key `0`) |
| Performance | `static/perf.js`, `static/perf.css` | lean fleet view (key `P`), reads only `/api/fleet`, ignores themes |
| Themes | `static/style.css`, `static/themes.css` | base variables and overrides |
| Threat feed | `threats.py`, `assets/country-centroids.json` | opt-in, with local fail2ban bans if readable |
| Multi-node | `fleet.py`, `agent/vigosk_agent.py` | hub and agent — see `docs/MULTINODE.md` |
| Launch | `install.sh`, `bin/vigosk`, `kiosk.sh` | installer, CLI, separate X kiosk example |

GET `/api/stats` for a snapshot, `/api/procs` for up to 48 process groups
(`?all=1` adds up to 400 individual processes), `/api/fleet` for nodes
(`?hist=1` adds history), `/api/services` for guest inventories and
`/api/threats` for the map (`?since=<seq>` for updates, starts the collector
if enabled). `/api/config` accepts GET and POST.

## 2. The tailoring playbook

**Discover first, then ask, then change.** Prefer settings over source edits.
Explain outbound traffic before enabling it.

### 2.1 Discover the system (read-only)

Run what applies. Identify the running copy, account and port first.

```bash
hostnamectl; uname -a; nproc; free -h; df -h
ip -br addr; ip route
command -v ping intel_gpu_top nvidia-smi fail2ban-client
pct list; qm list                              # Proxmox
pvesh get /cluster/resources --type vm         # whole cluster
docker ps --format '{{.Names}}\t{{.Status}}'
xrandr --current | grep '\*'                   # in the kiosk X session
ps -eo user,args | grep '[m]etrics.py'
systemctl status vigosk-metrics --no-pager     # optional panel service
base=http://127.0.0.1:8765                     # adjust throughout
curl -fsS "$base/api/config"
```

If no server is running, check Python 3.10+, psutil and `ping`. After
confirming probes and checking any saved settings, run the installed
`vigosk --server-only` or start the checkout with `python3 metrics.py`.
Keep the unauthenticated API on loopback. Check the server's `VIGOSK_HOST`,
`VIGOSK_PORT`, `WAN_IFACE` and comma-separated `LAN_IFACES` overrides.
For a named reverse proxy see `VIGOSK_ALLOWED_HOSTS` in `OPTIONAL.md`.

### 2.2 Ask only what discovery couldn't answer

1. **Screen** — resolution, orientation and touch?
2. **Look** — theme (`T` opens the picker, `A`/`D` cycle), layout (`L`),
   ambient scene and rotation interval?
3. **Probes** — which reachable hosts and guests? Skip templates and intentionally
   stopped guests unless requested. By default vigosk pings the gateway,
   `1.1.1.1` and `google.com` (`PING_EXT` and `PING_DNS` set the latter defaults).
4. **Weather** — send coordinates to Open-Meteo? Confirm location and °C/°F.
5. **Threat map** — simulated, or live via blocklist.de and DB-IP Lite?
6. **Other machines** — pair agents for full metrics? Follow `docs/MULTINODE.md`.

### 2.3 Apply runtime config

The server reads `VIGOSK_CONFIG` first, else `vigosk-config.json` beside
`metrics.py` if that directory is writable, else
`${XDG_CONFIG_HOME:-$HOME/.config}/vigosk/config.json` for its account.
It loads the file at startup. Use the API for live changes.

**POST replaces the whole config.** Omitted fields revert to defaults and
unknown keys disappear. Keep a private backup, edit a copy and send the
complete JSON (64 KiB max). Stop if the GET fails.

```bash
work=$(mktemp -d) && curl -fsS "$base/api/config" -o "$work/before.json" &&
  cp "$work/before.json" "$work/next.json"
# Edit next.json, then check and submit it
python3 -m json.tool "$work/next.json" >/dev/null &&
  curl -fsS -H 'Content-Type: application/json' \
    --data-binary @"$work/next.json" "$base/api/config"
```

This example keeps weather and the live threat feed off.

```json
{
  "ping": {"gw": "", "ext": "1.1.1.1", "dns": "google.com"},
  "containers": {"interval_s": 5, "max_per_cycle": 8,
                 "targets": [{"name": "webapp", "host": "192.0.2.10"}]},
  "weather": {"enabled": false, "lat": null, "lon": null, "unit": "c", "label": ""},
  "threats": {"enabled": false}
}
```

- Use IPv4 or DNS names. Empty `gw` auto-detects. Invalid ping targets fall
  back to defaults. Check `pct config <id>`, `qm config <id>`, DHCP or
  `docker inspect`. Test from the dashboard host with `ping -c 1 -W 1 <address>`.
  ICMP can be blocked.
- The watch list keeps the first 128 valid distinct hosts. Names trim to
  32 characters and default to the host. Use unique Proxmox guest names
  (case-insensitive) so SVC can show STOPPED or NO REPLY when inventory is
  available. Check for names in `/api/services` — reading guest configs can
  require extra permissions. Migration updates node attribution only. Recheck the IP.
- Interval clamps to 1–600 seconds, cap to 1–64 per cycle. Larger lists rotate.
- Use JSON booleans. Weather requires latitude ±90 and longitude ±180
  (rounded to four decimals). Invalid coordinates become null and disable
  weather. Use `f` for Fahrenheit, otherwise Celsius. Labels trim to 48 characters.
  Clear both coordinates to remove HOME from the map.

### 2.4 Defaults on the screen itself

Use the kiosk's browser profile and exact origin. Save the previous values
before changing `localStorage`. Set keys there and reload, or use the UI.

- `kiosk.layout` (keys `1`–`9`, `0` in order) —
  `default gauges heatmap flowstrip minimal hub hubcards fleet hubfleet ambient`,
  plus `perf` (key `P`; `kiosk.perfReturn` is the layout it goes back to).
- `kiosk.theme` — see `THEMES` in `static/app.js` (e-ink is `eink`).
  `kiosk.tempUnit` (`C`/`F`) controls hardware temperatures separately.
- `kiosk.ambient.scene` — `neural threats flow signal tesseract sonar
  cipher ecosystem ocean hourglass tree metropolis reactor aurora life crew`.
  `←`/`→` or the scene bar (press and hold the screen) save a choice. `?layout=ambient&scene=sonar` saves
  the layout but only overrides the scene on load. Remove query overrides
  when testing saved defaults.
- `kiosk.ambient.info` (`"0"` = Settings → SCENE INFO HIDDEN: art only, no titles/stats).
- `R` toggles rotation through all scenes (`kiosk.ambient.auto`, `"1"` on, `"0"` off).
  Settings → SCENE ROTATION sets `kiosk.ambient.autoMin` (1, 2, 5, 10, 15, 30 or 60,
  default 5). `kiosk.ambient.skip` lists scenes left out (comma-separated).
- `kiosk.ambient.smart` (`"1"` = rotate by activity instead of by the clock),
  `.minShow` (seconds: 30 60 90 180 300 600), `.sense` (`low normal high`),
  `.fadeMs` (300 650 1500 3000), `.fps` (15 30 60, default 30), `.quality`
  (`auto high eco`), `.lifeSpeed` (`slow normal fast`), `.lifeGrid` (`coarse
  normal fine`), `.lifeInk` (`theme ember ocean mono`). All are rows in
  Settings → AMBIENT SCENES. SMART thresholds are `LIMITS` in `ambient.js`.
- CREW jobs and experience live in `vigosk-crew.json` beside the config
  (GET/POST `/api/crew`, same guards as `/api/config`). It names processes:
  never commit it. Deleting it hires a new crew.

`vigosk --kiosk` uses `${TMPDIR:-/tmp}/vigosk-kiosk-profile`, which can be
cleared at reboot. The separate `kiosk.sh` runs Chromium with `--kiosk`,
`--window-size=1280,400`, a fixed URL and a persistent profile. Adjust
`--window-size` to the panel. Starting it with `VIGOSK_KIOSK_DEVTOOLS=1` opens
local DevTools on `127.0.0.1:9222` (off by default) so you can apply changes
without touching the screen (`Runtime.evaluate`, then `Page.reload`).
Without browser access, give the user the exact URL and keystrokes.

### 2.5 Verify

Compare the sanitized POST reply with `curl -fsS "$base/api/config"`.
Check the saved file too — a write failure is logged even when POST returns
200. Allow a sampling cycle, then inspect `curl -fsS "$base/api/stats"`
for `net.ping` and `containers.list`. Check the actual screen after reload
or preview at its resolution. Report changes and how to undo them (POST
`before.json` and restore the browser keys).

### 2.6 Update an existing install or fleet

Follow `docs/UPDATING.md`: plan first, hub before nodes, one node at a time.

## 3. Changing the code

- **Performance is a feature. Nothing may use resources unless it is on
  screen.** Only render the active layout; no timers, polling, listeners or
  caches may outlive a scene or layout. A monitor must not be the load it
  shows, so measure Chromium's CPU before and after a visual change
  (`/proc/<pid>/stat` of the browser, GPU and renderer processes): most of
  the cost is the GPU process, which JS profiling doesn't show.
- Match the surrounding style. Read machine details from config or the API.
- Use CSS variables and canvas `PAL`. Scale with `clamp()`/`vmin` or `U`/`DPR`.
  Check `eink` and `wireframe`, 800×480, 1280×400 and 1080p.
- Keep CSP tight (`connect-src 'self'`, no inline scripts or CDNs). Use
  `textContent` or escape server data (`esc()` in `ambient.js`). Add assets
  to `STATIC_FILES` in `metrics.py`. Keep outbound feeds server-side,
  opt-in, fixed-host, size-capped and redirect-free.

For an **ambient scene**, register `label`, `init(w,h)`, `frame(ctx,dt,t)`
(times in seconds, clear or fade each frame yourself) and `hud()` (HTML,
~1 Hz) in `SCENES` in `static/ambient.js`. Optional hooks include
`action(name)` (HUD buttons with `data-amb-action`),
`enter()`, `leave()`, `stir(x,y,vx,vy,down)`, `tap(x,y)`, `pinch(factor,x,y)`,
`wheel(factor,x,y)` and `reset()`. Add a README row.

New scenes go in their own file: push a factory onto `window.__ambientScenes`
(see `ambient-live.js`) and use the KIT it receives. Keep them cheap:
- read `K.LIVE` (eased 0–1 telemetry) and `K.STATS`; don't fetch your own
- set `fps` to the least that looks right, scale counts with `K.q` (1 → 0.3)
- set `release: true` and drop canvases in `free()`; start polling
  (`K.procsOn(true)`) in `enter()` and stop it in `leave()`
- draw what doesn't move once into a cached canvas; draw soft things small
  and scale them up; avoid blur filters and many separate glows
- reuse colour arrays: `halo()` keeps one sprite per colour object
- omit missing sensors, never invent values; label what is decorative

For a **layout**, add markup to `index.html`, visibility rules to
`static/layouts.css` and a `currentLayout`-guarded renderer chained onto
`window.layoutOnTick`. Update `LAYOUTS`, `LAYOUT_LABELS`, `LAYOUT_CHIP` and
the picker preview in `static/layouts.js`.

```bash
for f in static/*.js; do node --check "$f" || exit 1; done
python3 -m py_compile metrics.py threats.py fleet.py agent/vigosk_agent.py
```

Reload for static edits (no build). Restart the affected process for Python
changes. Check the result in a browser.

Samplers in `metrics.py` sleep until `/api/stats`, `/api/procs` or
`/api/services` is read (`_DEMAND`). Start any new sampler loop with
`_DEMAND.wait()`, and never call those endpoints from the performance view.

## 4. Privacy

Keep `vigosk-config.json` ignored and machine details out of source and
screenshots. Redact hosts, guests, IPs, users and locations. Threat origins
use city positions rounded to 0.1°, region names and /24-masked IPv4 addresses. Stored weather coordinates
also supply HOME rounded to 0.1° even with weather disabled.

## 5. Example requests

- "Watch my running Proxmox guests."
- "Start my 1280×400 touch strip on SONAR."
- "Show Lisbon weather in °C and rotate scenes every ten minutes."
