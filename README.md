<!--
  Rendered logo lives in assets/logo.txt — this fenced block is the same
  rendering, kept here so GitHub shows it without a separate image.
-->

```
██╗   ██╗ ██╗  ██████╗   ██████╗  ███████╗ ██╗  ██╗
██║   ██║ ██║ ██╔════╝  ██╔═══██╗ ██╔════╝ ██║ ██╔╝
██║   ██║ ██║ ██║  ███╗ ██║   ██║ ███████╗ █████╔╝
╚██╗ ██╔╝ ██║ ██║   ██║ ██║   ██║ ╚════██║ ██╔═██╗
 ╚████╔╝  ██║ ╚██████╔╝ ╚██████╔╝ ███████║ ██║  ██╗
  ╚═══╝   ╚═╝  ╚═════╝   ╚═════╝  ╚══════╝ ╚═╝  ╚═╝
```

# vigosk

A terminal-styled system metrics dashboard for Linux. Renders CPU, memory, GPU, disk, network and ping in a fullscreen Chromium kiosk with a `btop`-meets-`htop` aesthetic — but built on the web stack, so it's easy to theme, lay out, and remote-view.

**New in 0.2: multi-node.** Add your other machines (a second Proxmox node, a NAS, a Pi…) and see them all side by side on one screen. Pairing is one pasted command, agents never open a port, and everything is encrypted and sandboxed. → [Multi-node guide](docs/MULTINODE.md)

![fleet layout — two Proxmox nodes on one screen](docs/screenshots/fleet.png)

---

## Contents

- [Install](#install) · [Make it yours with an AI agent](#make-it-yours-with-an-ai-agent) · [Usage](#usage) · [Keyboard](#keyboard)
- [Multi-node (FLEET)](#multi-node-fleet) — full guide in [docs/MULTINODE.md](docs/MULTINODE.md)
- [Layouts](#layouts) · [Themes](#themes) · [Graph modes](#graph-modes)
- [Running as a real kiosk](#running-as-a-real-kiosk-panel-boot) · [Architecture](#architecture) · [Security](#security)

---

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/gabegaglio/vigosk/main/install.sh | sh
```

Installs to `~/.local/share/vigosk` and drops a launcher at `~/.local/bin/vigosk`. Run with `sudo` to install system-wide under `/usr/local`. **System-wide is required if this machine will be a multi-node hub.**

> **Multi-node needs vigosk 0.2.0+.** To install the latest release system-wide, run
> `curl -fsSL https://raw.githubusercontent.com/gabegaglio/vigosk/main/install.sh | sudo sh`

Then:

```sh
vigosk
```

The launcher starts the metrics server on `127.0.0.1:8765` and opens your default browser. Use `vigosk --kiosk` for fullscreen Chromium. Press `Ctrl+C` in the launcher terminal to stop the server.

### Make it yours with an AI agent

Open the folder containing `metrics.py` in any AI coding agent (Claude Code,
Codex, Gemini CLI, Cursor, Copilot…). That's usually `~/.local/share/vigosk`,
`/usr/local/share/vigosk` for a system install, or the repo root. Ask it to
*"make vigosk fit my system"*. If it doesn't pick up the instructions, tell it
to read `AGENTS.md` first.

[AGENTS.md](./AGENTS.md) walks the assistant through checking your machine
and display, confirming what to monitor, and verifying the result. The config
API handles ping targets, the watch list, weather and the threat feed.
Theme, layout and ambient rotation live in the kiosk browser. If the
assistant can't access that screen, it can give you the URL and keys to use.
Fleet pairing has its own [setup guide](docs/MULTINODE.md).
Updating hub and nodes: [docs/UPDATING.md](docs/UPDATING.md), written for any agent to follow.

#### Example requests

- *"Watch all my Proxmox containers and VMs."*
- *"Set it up for my 1280×400 touch strip and start on the ambient layout."*
- *"Add my NAS and second node to the fleet view."*
- *"Add an ambient scene that shows my Docker containers."*

### Requirements

- Linux (X session for kiosk mode; headless works in `--server-only` mode)
- Python 3.10+ and `psutil` (the installer tries to add it)
- Chromium or Chrome for kiosk mode
- `curl` for the installer and launcher, `tar` for installation, `ping` for network and watch-list probes
- Multi-node hub only: `systemd` and `openssl`

---

## Usage

```
vigosk [OPTIONS]

  -h, --help           show help and exit
  -v, --version        print version and exit
  -p, --port PORT      bind port for the metrics server   [default: 8765]
      --host HOST      bind address                       [default: 127.0.0.1]
      --kiosk          fullscreen chromium kiosk mode
      --server-only    start the server but don't open a browser
      --no-clear       don't use the terminal alt-screen buffer
      --braille-logo   print the braille V-TERM easter-egg logo and exit

vigosk hub enable|disable|status      make this machine a multi-node hub
vigosk node add|list|remove|rekey     pair and manage other machines
```

### Environment

| Variable          | Purpose                                              |
| ----------------- | ---------------------------------------------------- |
| `VIGOSK_HOME`     | Override install location (where `metrics.py` lives) |
| `VIGOSK_BROWSER`  | Browser binary for the launcher (otherwise the default browser, or auto-detected Chromium/Chrome in kiosk mode)         |
| `VIGOSK_HOST`     | Bind address — same as `--host`                      |
| `VIGOSK_PORT`     | Bind port — same as `--port`                         |
| `VIGOSK_CONFIG` | Override the runtime JSON path. The server defaults to `vigosk-config.json` beside `metrics.py` if that directory is writable, otherwise `${XDG_CONFIG_HOME:-$HOME/.config}/vigosk/config.json` |
| `VIGOSK_F2B_LOG` | Local ban log for the live threat feed (default `/var/log/fail2ban.log`) |
| `VIGOSK_CACHE` | DB-IP cache directory (default `/var/cache/vigosk` as root, otherwise `${XDG_CACHE_HOME:-$HOME/.cache}/vigosk`) |
| `VIGOSK_ALLOWED_HOSTS` | Comma-separated hostnames allowed to use the dashboard API besides IPs and `localhost` — needed when you view it through a reverse proxy by name (see [OPTIONAL.md](./OPTIONAL.md)) |
| `VIGOSK_HUB_SOCKET` | Multi-node hub control socket (default `/run/vigosk-hub/hub.sock`) |
| `PING_EXT`        | Default external ping target (default: `1.1.1.1`); the Settings → NETWORK field overrides it at runtime |
| `PING_DNS`        | Default DNS-test ping target (default: `google.com`) |
| `WAN_IFACE`       | WAN interface for net stats (auto-detected if unset) |
| `LAN_IFACES`      | Comma-separated LAN interfaces for net stats (auto-detected if unset)|

### Runtime settings (Kiosk Settings → `S`)

The dashboard shares these settings across screens. For scripted changes, [read and edit the full config](./AGENTS.md#23-apply-runtime-config) before posting it back. Omitted fields reset to their defaults.

- **NETWORK** — use IPv4 addresses or hostnames. A blank gateway follows the default route. External and DNS-test pings run by default.
- **CONTAINERS** — watch up to 128 hosts by ping. By default vigosk checks up to eight per cycle, waits five seconds and moves through the list in turn. The widget hides when empty. On Proxmox, match each target's name to the guest (e.g. `webapp`). With guest inventory available, tap **SVC** on a hub layout to see STOPPED or NO REPLY by machine. If a guest migrates, its node updates automatically. Update its target if the IP changes.
- **WEATHER** — opt in to send latitude and longitude to [Open-Meteo](https://open-meteo.com) from the server. Choose °C or °F and an optional label for the hub layouts.
- **THREAT FEED** — tap **SIMULATED · ENABLE LIVE** in AMBIENT → THREATS or set `threats.enabled` to `true`. While active, the server polls [blocklist.de](https://www.blocklist.de) every three minutes, places IPv4 origins by city and state/province with [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite) (CC BY 4.0, ~85 MB download refreshed about monthly, compiled to a ~46 MB index in the cache directory; country positions are used until it is ready) and reads local fail2ban bans when available. The collector starts on demand and parks after about three minutes without requests. Attacker addresses have the last octet masked. The map can show HOME using stored weather coordinates rounded to 0.1° even when weather is off. Clear both coordinates to remove HOME.

---

## Keyboard

| Key       | Action                                                          |
| --------- | --------------------------------------------------------------- |
| `Esc`     | open / close the VIGOSK menu                                    |
| `S`       | settings                                                        |
| `W`       | widgets                                                         |
| `L`       | layouts                                                         |
| `G`       | open the graph style picker                                     |
| `T`       | theme picker                                                    |
| `A` · `D` | previous / next theme                                           |
| `1` – `9` | default · gauges · heatmap · flowstrip · minimal · hub · hub·cards · fleet · hub·fleet |
| `0`       | ambient scenes                                                  |
| `← →`     | AMBIENT: previous / next scene                                  |
| `R`       | AMBIENT: toggle auto-rotation (default interval 5 min)           |
| `P`       | performance mode on / off                                       |
| `V`       | FLEET layout: cycle auto / columns / list view                  |
| `↑ ↓ ← →` | navigate menu actions                                           |
| `Enter`   | activate focused action                                         |
| `?`       | show in-app help overlay                                        |

---

## Multi-node (FLEET)

Watch several machines from one screen. The machine with the screen is the **hub**; every other machine runs a tiny **agent** (one Python file, standard library only, ~0.1 % of a CPU core) that pushes its stats to the hub over TLS.

```sh
# 1 · on the hub (the machine with the screen)
sudo vigosk hub enable            # then allow TCP 8767 from your LAN in its firewall

# 2 · still on the hub — prints a one-line command for the new machine
sudo vigosk node add nas

# 3 · on "nas", as root — paste the line it printed, e.g.
curl -fsSL https://raw.githubusercontent.com/gabegaglio/vigosk/main/agent/install.sh | sh -s -- vgk1.eyJ1…
```

Press `8` on the hub (or `9` for the clock + machine-cards version). Each machine gets a column (5+ machines switch to a list), with a combined summary on top; tap any machine for cores, disks and top processes. Both layouts re-fit themselves as you add machines. Proxmox users: add `--privileged` to the agent command to also see LVM-thin (`local-lvm`) usage.

The step-by-step guide covers firewalls (Proxmox, ufw, firewalld), Tailscale, day-to-day commands, troubleshooting and the security model: **[docs/MULTINODE.md](docs/MULTINODE.md)**.

---

## Layouts

Ten built-in layouts, switch with `1`–`9`, `0` or the picker (`L`), plus **performance mode** (`P`).

**performance** — for people who want the numbers and nothing else. Every machine in the fleet with CPU and per-core load, clock, temperature, I/O wait, memory, swap, disks, network, disk I/O, guests, top processes and six minutes of history. It drops to one line per machine when there are too many for full blocks. It has one fixed look and ignores themes and widgets. `P` again (or EXIT) returns to the previous layout.

![performance mode](docs/screenshots/performance.png)

It is also the cheapest view to run: one request every two seconds and no animation. While it is the only view open, the server puts its 10 Hz sampler, pings, GPU probe, process scan and weather fetches to sleep. They resume when another layout asks for them. GPU load, ping times and the watch list are therefore not shown here.

**default** — six-row strip: CPU, MEM, GPU, DISK, NET, PING.

![default layout](docs/screenshots/default.png)

**gauges** — dial-based; foreground metric large, supporting metrics small.

![gauges layout](docs/screenshots/gauges.png)

**heatmap** — temporal density view across cores.

![heatmap layout](docs/screenshots/heatmap.png)

**flowstrip** — six-column dense row, uniformly accented.

![flowstrip layout](docs/screenshots/flowstrip.png)

**minimal** — data-first: a top row of oversized vital percentages (CPU · MEM · DISK · GPU) meant to be read across a room, over a ledger of tightly-aligned tables (processes · network · containers). No graphs, no boxes — alignment grid only. Pairs naturally with the `minimal` theme but reads cleanly under any.

**hub** — an ambient home-screen: a large centred clock and greeting, today's weather on one line under the date, a quote of the day, and a slim vitals footer (host · CPU · MEM · DISK · TEMP · uptime · services). Tap **SVC** in the footer for the up/down list of your watched containers.

**hub · cards** — the same content as two columns: the clock on the left, weather and the quote as cards on the right.

**fleet** — every paired machine on one screen: a combined summary strip over one column per machine (or a list for five or more). The list shrinks its rows as machines are added and flows into extra columns, so dozens of machines still fit without scrolling. See [Multi-node](#multi-node-fleet).

![fleet list view](docs/screenshots/fleet-list.png)

**hub · fleet** — the hub clock on the left, a card per machine on the right, and weather · quote of the day · services as a banner along the bottom. Add a machine and the cards re-tile to fit (1 → 3 across → 2×2 → 3×2 → … → 9×5), shedding detail as they shrink: graph, then disk/network rows, then down to a one-line `CPU · MEM` readout. Offline machines turn red and say so at every size.

![hub · fleet layout](docs/screenshots/hub-fleet.png)

**ambient** — full-screen generative scenes for a screen nobody is reading: press and hold anywhere for the scene bar, or use `←` `→` (taps, drags and pinches always go to the scene, so the bar never gets in the way). Drag a finger (or move the mouse) through any scene to stir it; tap a process to inspect it. Every scene draws in the active theme's colours and scales to the screen it's on.

![ambient — NEURAL: each process is a section of the brain, coloured by CPU](docs/screenshots/ambient-neural.png)

| Scene | What it is |
| ----- | ---------- |
| **NEURAL** | a brain of ~380 graph nodes cut into one region per busy process group (10–36, whatever is running on *your* machine, grouped by name). Each region glows by its CPU — theme-cool when idle, amber around half a core, red at a full core or more — and fires synapses in proportion. Tap a region for a card with CPU, memory, process count, PIDs, user and a CPU trace; drag to stir the nodes like a fluid. |
| **THREATS** | a dot-matrix world map with service-coloured arcs, a hotspot per state or province and a ticker. With the [threat feed](#runtime-settings-kiosk-settings--s) on, recent reports replay between updates without increasing the hourly total. Global targets are illustrative cloud regions. Local fail2ban bans land on HOME when configured. The simulation is clearly labelled. Pinch, scroll or double-tap to zoom up to 16× and drag to move: land gets finer, country borders and region names appear, and state hotspots split into cities. Double-tap again (or tap the zoom badge) for the whole world. It also returns there after three minutes untouched. |
| **FLOW** | a free curl-noise aurora where every ribbon belongs to a process: its particles are born in that process's section and flow freely, so each process shows up as a colour region (density, speed and colour follow CPU). Press the screen to reveal a node and name on each process's live heat region; tap a colour region for its process card; drag to swirl. |
| **SIGNAL** | a ridgeline waterfall of the last ~40 s. The front line glides with live data — peaks are your CPU cores (coloured cool → amber → red by each core's load), the left shoulder is download and the right is upload, each in its own hue — and copies of it recede into the distance. Drag up/down to tilt. |
| **TESSERACT** | a slowly turning 4D hypercube holding up to 400 running processes, grouped by name into its eight cells and coloured like a heatmap: each process by its CPU, with a soft heat cloud over busy groups. Drag to look around (the ambient spin pauses while you do). Pinch or scroll toward a process to fly to it — a reticle marks the target and the HUD shows how many steps away you are — and every dot is named once you're close. Two fingers roam; tap a point to fly to it and open its process card. |
| **SONAR** | a radar sweep over watched containers. Bearing is fixed per host, range shows ping latency and down hosts pulse. Drag to spin the sweep. |
| **CIPHER** | digital rain whose bright columns spell this machine — process names (white when idle → red when pegging a core; busier ones fall more often), watched hosts and live readouts (CPU, MEM, load, uptime). Tap a process column to inspect it. |
| **CREW** | ten little pixel-art workers who live in this machine. Every machine has its own crew, with looks and names generated from its hostname; each worker looks after one process and types faster the more CPU it uses. Quiet ones get coffee, visit each other or nap. Jobs, hire dates and experience are saved on the server. Tap a worker to meet it; **NEXT MACHINE** visits paired machines. |
| **ECOSYSTEM** | one organism per process group: size = memory, energy = CPU, colour = kind of work. They appear and fade with their process. Tap to inspect, press for names. |
| **OCEAN** | wave height = disk throughput, chop = network; received and sent traffic roll in opposite directions in their own colours. |
| **HOURGLASS** | real uptime. The sand level is how far the current 24 hours of uptime have run; the falling sparks are decoration. |
| **TREE** | real parent → child process links, branch width = CPU + memory of everything on it. The busiest branches are opened first; the rest is folded into small buds. |
| **METROPOLIS** | a building per process group: height = memory, lit windows = CPU, built-up lots = total memory in use. Heights compare groups and can count shared memory twice; the totals in the corner come from the system and don't. |
| **REACTOR** | core colour and outer gauge = CPU temperature against the chip's own limit, inner ring = each core, second ring = GPU, turbines = fans at their real speed. Missing sensors are left out. |
| **AURORA** | light = network, motion and colour shift = CPU and disk activity. |
| **LIFE** | Conway's Game of Life. Load drops in new gliders, the rules are never bent, and it reseeds when it stops changing. Draw with a finger; speed, grid and colours are in the settings. |

Process scenes read `/api/procs` (per-name groups from the same process sampler the PROCS widget uses, polled every 2 s only while one of them is on screen), so they adapt to whatever the host runs. Nothing sits on top of the art: press and hold anywhere to bring up the scene bar and the ⚙ settings button.

![ambient — THREATS: live attack origins](docs/screenshots/ambient-threats.png)

![ambient — TESSERACT: every process in a 4D hypercube](docs/screenshots/ambient-tesseract.png)

![ambient — AURORA: curtains driven by network and activity](docs/screenshots/ambient-aurora.png)

**Settings → AMBIENT SCENES** holds the rest: which scenes take part in rotation, how long transitions take, and how much work the art may cause.

- **SMART rotation** picks scenes by what the machine is doing: CPU/GPU load → REACTOR, disk/network → OCEAN, memory → METROPOLIS, processes coming and going → ECOSYSTEM, and calm ones such as AURORA or CREW when it's quiet. It uses ~20 s averages and a minimum stay, so it doesn't flap. Picking a scene by hand pauses it for ten minutes.
- **FRAME RATE** caps drawing at 15, 30 (default) or 60 fps.
- **QUALITY** AUTO lowers detail and frame rate when the machine is above 85% CPU or frames get slow, and brings them back when things calm down. HIGH and ECO are fixed.

Scenes only use resources while they're on screen. On the reference machine (integrated GPU, 1280×400, 30 fps) Chromium uses roughly 10–40% of one CPU core with a scene up, depending on the scene, and about 1% in PERFORMANCE mode.

For a pure ambient screen, set **Settings → SCENE INFO** to HIDDEN: titles, stats and legends disappear and only the art remains (tap cards and the press-and-hold scene bar still work). To rotate through all scenes, set **Settings → SCENE ROTATION** (tap to cycle OFF → SMART → every 1, 2, 5, 10, 15, 30 or 60 minutes), or press `R` to toggle it. Open a scene directly with `?layout=ambient&scene=threats`. The layout is saved. To save the scene for future visits without the query, select it in the scene bar.

Default, gauges, heatmap and flowstrip each have their own widget settings (`W`). Reset them with the `↻` on the layout swatch (`L`) or in the Widgets modal.

## Themes

Ten terminal-friendly themes (cyberpunk, wireframe, e-ink, amber, matrix, solarized, pink, purple, midnight, minimal). Cycle with `A`/`D`; pick directly via `T`, or open Settings (`S`) → `APPEARANCE` → `THEME` to cycle inline. The choice persists in `localStorage` (`kiosk.theme`).

**minimal** — a data-first theme that strips the borders, gradients, accent stripes, scanlines and bar glow in favor of whitespace and alignment. Near-monochrome by design: each widget leads with its primary metric as the large legible value, labels are muted, and a single warm accent is reserved strictly for threshold/alert states (a value crossing its warn/crit bound, a container going down) so colour carries information rather than style. Works across every layout and scales to the same screen sizes as the other themes.

## Graph modes

Press `G` to pick a graph style. The browser remembers your choice in `kiosk.graphStyle`.

- **line** — anti-aliased SVG line graphs.
- **braille** — text-cell-aligned braille-character graphs, like `btop`'s default.

---

## Architecture

```
            the machine with the screen                         other machines
  ┌─ chromium (kiosk) ─┐   ┌─ python3 metrics.py ──────┐      ┌─ vigosk-agent ──────┐
  │  index.html        │   │  127.0.0.1:8765           │      │  reads /proc, /sys  │
  │  app.js            │◄─►│  • /  /static/…           │      │  every 2 s          │
  │  layouts.js        │   │  • /api/stats  (10 Hz)    │      │  (no open ports)    │
  │  fleet.js          │   │  • /api/config            │
  │  ambient*.js       │   │  • /api/threats (opt-in)  │      └─────────┬───────────┘
  └────────────────────┘   │  • /api/fleet ─────┐      │                │ HTTPS push,
                           │  daemon samplers:  │      │                │ pinned cert
                           │  fast/proc/ping/   │      │                ▼
                           │  gpu/containers/   │ unix │   ┌─ fleet.py (vigosk-hub) ──┐
                           │  weather           │ sock │   │  0.0.0.0:8767 TLS        │
                           └────────────────────┼──────┘   │  unprivileged, sandboxed │
                                                └─────────►│  latest + 6 min history  │
                                                           └──────────────────────────┘
```

`metrics.py` is a stdlib `ThreadingHTTPServer`. Sampler threads write into a shared dict under a lock; the HTTP handlers just serialize the latest dict, so `/api/stats` is always sub-millisecond and the kiosk never freezes when something heavy (process enumeration) is in flight. The kiosk page polls `/api/stats` and re-renders client-side; nothing on the page reloads, only the data.

Multi-node adds two optional pieces: `fleet.py` (the hub, a separate unprivileged service and the only network-facing listener) and `agent/vigosk_agent.py` (the agent, one stdlib-only file). Single-machine installs never start either. Details: [docs/MULTINODE.md → Under the hood](docs/MULTINODE.md#under-the-hood).

---

## Security

- The dashboard listens on **`127.0.0.1` only** by default and has no login — it's meant for the kiosk itself. If you expose it (see [OPTIONAL.md](./OPTIONAL.md)), put authentication in front.
- The API refuses requests arriving under unknown hostnames (blocks DNS-rebinding attacks from websites open in a browser on the same machine) and refuses cross-site or non-JSON settings writes. Pages are served with a strict Content-Security-Policy.
- Multi-node: agents only dial out; the hub pins its own certificate into every single-use pairing code; secrets are stored hashed; hub and agent run sandboxed under systemd with resource caps; every value an agent sends is validated and rendered as plain text. Full model: [docs/MULTINODE.md → Security](docs/MULTINODE.md#security).
- Report vulnerabilities privately — see [SECURITY.md](./SECURITY.md).

---

## Running as a real kiosk (panel boot)

`vigosk` works fine as a CLI from your normal session, but the original use case is a dedicated panel that boots straight into the dashboard. The included `kiosk.sh` is an example for `~/.xinitrc` on `tty1`. It launches Chromium separately from the server and assumes a 1280×400 screen, a root session and local DevTools. Before using it, adapt the URL, size, log and profile paths to your panel. Run Chromium as a regular user with `--no-sandbox` removed and omit the remote debugging flags unless needed.

```sh
# ~/.xinitrc
exec /usr/local/share/vigosk/kiosk.sh
```

The installer leaves server startup to you. To run the server across reboots, save this example as `/etc/systemd/system/vigosk-metrics.service` and adjust the path for your install.

```ini
[Unit]
Description=vigosk metrics server
After=network.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 /usr/local/share/vigosk/metrics.py
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Run `sudo systemctl daemon-reload` and `sudo systemctl enable --now vigosk-metrics` with the launcher stopped so the port is free.

To turn the panel into a multi-node hub, run `sudo vigosk hub enable` — see [docs/MULTINODE.md](docs/MULTINODE.md).

See [`OPTIONAL.md`](./OPTIONAL.md) for remote-viewing via nginx and an on-demand screenshot endpoint.

---

## License

[MIT](./LICENSE) — © 2026 Gabriel Gaglio. Fork, modify, and redistribute freely; keep the copyright notice intact.
