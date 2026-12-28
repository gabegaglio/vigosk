#!/usr/bin/env python3
"""
vigosk — minimal HTTP server for the kiosk dashboard.
Serves index.html at / and a JSON snapshot at /api/stats.
Listens on 127.0.0.1:8765 by default; override with VIGOSK_HOST / VIGOSK_PORT.

Architecture: two daemon sampler threads write into a lock-guarded dict.
HTTP handlers just serialize the latest dict — no psutil work happens on
the request path, so /api/stats responses are always sub-millisecond and
the kiosk doesn't see freezes when something heavy (proc enumeration)
happens to coincide with a poll.
"""
import collections
import importlib.util
import ipaddress
import json
import os
import pwd
import re
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import psutil

ROOT = Path(__file__).resolve().parent
INDEX = ROOT / "index.html"
STATIC_DIR = ROOT / "static"

# Allowlist for /static/<name> — keeps the handler from doing any path
# resolution against arbitrary user input.
STATIC_FILES: dict[str, tuple[Path, str]] = {
    "/static/style.css":   (STATIC_DIR / "style.css",   "text/css; charset=utf-8"),
    "/static/themes.css":  (STATIC_DIR / "themes.css",  "text/css; charset=utf-8"),
    "/static/layouts.css": (STATIC_DIR / "layouts.css", "text/css; charset=utf-8"),
    "/static/app.js":      (STATIC_DIR / "app.js",      "application/javascript; charset=utf-8"),
    "/static/layouts.js":  (STATIC_DIR / "layouts.js",  "application/javascript; charset=utf-8"),
    "/static/fleet.css":   (STATIC_DIR / "fleet.css",   "text/css; charset=utf-8"),
    "/static/fleet.js":    (STATIC_DIR / "fleet.js",    "application/javascript; charset=utf-8"),
    "/static/ambient.css": (STATIC_DIR / "ambient.css", "text/css; charset=utf-8"),
    "/static/ambient.js":  (STATIC_DIR / "ambient.js",  "application/javascript; charset=utf-8"),
    "/static/ambient-live.js": (STATIC_DIR / "ambient-live.js", "application/javascript; charset=utf-8"),
    "/static/ambient-crew.js": (STATIC_DIR / "ambient-crew.js", "application/javascript; charset=utf-8"),
    "/static/perf.css": (STATIC_DIR / "perf.css", "text/css; charset=utf-8"),
    "/static/perf.js":  (STATIC_DIR / "perf.js",  "application/javascript; charset=utf-8"),
    "/static/ambient-map.js": (STATIC_DIR / "ambient-map.js", "application/javascript; charset=utf-8"),
    "/static/ambient-map-detail.js": (STATIC_DIR / "ambient-map-detail.js", "application/javascript; charset=utf-8"),
}

# ── Browser-facing hardening ─────────────────────────────────────────
# The dashboard API has no login (it's meant for a kiosk on loopback),
# so it must not be reachable *through* a browser by other websites:
#   • DNS rebinding — a hostile page re-points its own hostname at
#     127.0.0.1 and reads /api/* as "same origin". Rebinding always
#     arrives with the attacker's hostname in the Host header, so /api/*
#     only answers to IP-literal hosts, localhost, and any names listed
#     in VIGOSK_ALLOWED_HOSTS (e.g. "kiosk,kiosk.lan" behind nginx).
#   • CSRF — POST /api/config additionally requires a JSON content type
#     (which cross-site pages can't send without a CORS preflight we
#     never grant) and a matching Origin when one is present.
_ALLOWED_HOSTS = {h.strip().lower() for h in os.environ.get("VIGOSK_ALLOWED_HOSTS", "").split(",") if h.strip()}
_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


def _host_only(value: str) -> str:
    h = (value or "").strip().lower()
    if h.startswith("["):
        return h[1:].split("]", 1)[0]
    return h.rsplit(":", 1)[0] if h.count(":") == 1 else h


def _host_allowed(value: str) -> bool:
    host = _host_only(value)
    if not host:
        return False
    if host == "localhost" or host in _ALLOWED_HOSTS:
        return True
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False

# ── Sample on demand ─────────────────────────────────────────────────
class _Demand:
    """Lets sampler threads sleep while nobody is reading their numbers.

    /api/stats, /api/procs and /api/services call touch(); the samplers
    behind them park in wait() once DEMAND_IDLE_S pass without one. The
    PERFORMANCE view only reads /api/fleet, which has its own light
    collector, so with nothing else open this process is nearly idle.
    """

    def __init__(self):
        self._cond = threading.Condition()
        self._last = float("-inf")

    def touch(self) -> None:
        with self._cond:
            idle = not self.active()
            self._last = time.monotonic()
            if idle:
                self._cond.notify_all()

    def active(self) -> bool:
        return time.monotonic() - self._last < DEMAND_IDLE_S

    def wait(self) -> bool:
        """Block until someone is reading. True if it had to wait."""
        with self._cond:
            if self.active():
                return False
            while not self.active():
                self._cond.wait()
            return True


DEMAND_IDLE_S = 15.0      # hidden tabs poll at most once a minute, so they park too
_DEMAND = _Demand()

# ── Sampler cadence ──────────────────────────────────────────────────
FAST_PERIOD = 0.10        # 10 Hz fast metrics
PROC_PERIOD = 1.5         # ~0.67 Hz process enumeration
CPU_WINDOW  = 10          # 10 × 100ms = 1s rolling window for smoothed CPU
SENSOR_EVERY = 10         # refresh freq/temp every Nth fast sample
IFACE_REFRESH = 600       # re-resolve WAN/LAN interfaces every Nth tick (~60s)

# ── Ping sampler ─────────────────────────────────────────────────────
PING_PERIOD     = 1.0     # seconds between full ping rounds (per target)
PING_HISTORY    = 60      # ring length per target → ~60 s of samples
PING_TIMEOUT_S  = 1       # per-ping timeout (-W argument)
PING_FAIL_VALUE = 100.0   # value pushed into the ring on timeout/error
PING_SCALE_MS   = 100.0   # spark max — covers normal RTT plus a failure spike
PING_EXT_TARGET = os.environ.get("PING_EXT", "1.1.1.1").strip() or "1.1.1.1"
# A *hostname* (not an IP) on purpose: pinging it forces a DNS lookup
# first, so a failing dns slot while ext (a raw IP) still succeeds
# isolates a name-resolution problem from a connectivity one.
PING_DNS_TARGET = os.environ.get("PING_DNS", "google.com").strip() or "google.com"

# ── GPU sampler ──────────────────────────────────────────────────────
GPU_SAMPLE_MS = 1000      # intel_gpu_top sample interval
GPU_HISTORY   = 60        # ring length for the busy-% sparkline

# ── Disk listing ─────────────────────────────────────────────────────
DISK_FSTYPES  = ("ext4", "ext3", "ext2", "xfs", "btrfs", "zfs", "vfat", "ntfs")
DISK_REFRESH  = 50        # re-enumerate disks every Nth fast tick (~5 s)

# ── Container health pinger ──────────────────────────────────────────
# The kiosk can monitor a user-supplied list of container/host targets,
# reporting up/down by ICMP ping. Interval and a per-cycle cap (so the
# host isn't flooded sending pings) are both configurable from the
# Kiosk Settings UI; when the target count exceeds the cap the loop
# staggers the pings across successive cycles instead of firing them
# all at once.
CONTAINER_DEFAULT_INTERVAL = 5.0   # seconds between ping cycles
CONTAINER_DEFAULT_CAP      = 8     # max containers pinged per cycle
CONTAINER_MIN_INTERVAL     = 1.0
CONTAINER_MAX_INTERVAL     = 600.0
CONTAINER_CAP_MIN          = 1
CONTAINER_CAP_MAX          = 64
CONTAINER_MAX_TARGETS      = 128   # hard ceiling on configured targets

# ── Weather (Open-Meteo, keyless) ────────────────────────────────────
# Fetched *server-side* so the browser only ever talks to 127.0.0.1 —
# no third-party egress from the kiosk page, no CORS holes, and no API
# key to leak in a public repo. Open-Meteo needs no signup or key. The
# feature is opt-in: it stays dark until the user sets a location, so a
# fresh clone makes zero outbound requests and leaks no coordinates.
# The request URL is a fixed scheme+host; the user only supplies numeric
# lat/lon (validated + clamped) and a unit enum, so there's no SSRF
# surface — the config can't redirect the fetch at an arbitrary host.
WEATHER_URL      = "https://api.open-meteo.com/v1/forecast"
WEATHER_REFRESH  = 900.0   # seconds between successful refreshes (15 min)
WEATHER_RETRY    = 120.0   # retry sooner after a failed fetch
WEATHER_IDLE     = 30.0    # re-poll config this often while disabled
WEATHER_TIMEOUT  = 6.0     # per-request timeout
WEATHER_MAX_BYTES = 64 * 1024   # cap the response we read

# WMO weather-interpretation codes → (short text, emoji glyph).
# https://open-meteo.com/en/docs — condensed to the buckets we render.
_WMO_CODES = {
    0:  ("Clear", "☀️"),
    1:  ("Mostly clear", "🌤️"),
    2:  ("Partly cloudy", "⛅"),
    3:  ("Overcast", "☁️"),
    45: ("Fog", "🌫️"),
    48: ("Rime fog", "🌫️"),
    51: ("Light drizzle", "🌦️"),
    53: ("Drizzle", "🌦️"),
    55: ("Heavy drizzle", "🌦️"),
    56: ("Freezing drizzle", "🌧️"),
    57: ("Freezing drizzle", "🌧️"),
    61: ("Light rain", "🌦️"),
    63: ("Rain", "🌧️"),
    65: ("Heavy rain", "🌧️"),
    66: ("Freezing rain", "🌧️"),
    67: ("Freezing rain", "🌧️"),
    71: ("Light snow", "🌨️"),
    73: ("Snow", "🌨️"),
    75: ("Heavy snow", "❄️"),
    77: ("Snow grains", "🌨️"),
    80: ("Rain showers", "🌦️"),
    81: ("Rain showers", "🌧️"),
    82: ("Violent showers", "⛈️"),
    85: ("Snow showers", "🌨️"),
    86: ("Snow showers", "❄️"),
    95: ("Thunderstorm", "⛈️"),
    96: ("Thunderstorm", "⛈️"),
    99: ("Thunderstorm", "⛈️"),
}

# ── Runtime config (editable from the kiosk UI, persisted to disk) ────
# Settings the user can change at runtime without restarting the server:
# the gateway + external ping targets and the container watch list. The
# file lives next to metrics.py when that's writable, else under the
# user's config dir. Sampler loops re-read this every cycle so a POST to
# /api/config takes effect immediately.
def _config_path() -> Path:
    env = os.environ.get("VIGOSK_CONFIG", "").strip()
    if env:
        return Path(env)
    # Prefer alongside metrics.py (matches the source==deploy layout);
    # fall back to ~/.config/vigosk when ROOT isn't writable.
    candidate = ROOT / "vigosk-config.json"
    try:
        if os.access(ROOT, os.W_OK):
            return candidate
    except Exception:
        pass
    base = os.environ.get("XDG_CONFIG_HOME", "").strip() or os.path.expanduser("~/.config")
    return Path(base) / "vigosk" / "config.json"

CONFIG_PATH = _config_path()

# Hostname / IPv4 validation: an octet-dotted IPv4 or a DNS-style name.
# Keeps the loops from shelling out `ping` with junk and gives the UI a
# server-side check beyond the client's basic format guard.
_HOSTNAME_RE = re.compile(
    r"^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$"
)


def _valid_host(s: str) -> bool:
    s = (s or "").strip()
    if not s or len(s) > 253:
        return False
    # Reject obvious shell/argument injection; ping only needs host chars.
    if any(c in s for c in " \t\n\r;|&$`'\"\\<>"):
        return False
    try:
        socket.inet_aton(s)  # dotted IPv4 fast-path
        return True
    except OSError:
        pass
    return bool(_HOSTNAME_RE.match(s))


def _coerce_coord(v, limit: float):
    """Parse a coordinate to a float in [-limit, limit], else None.

    Rejects NaN/inf and out-of-range values so the weather fetch can
    only ever be handed a sane latitude/longitude.
    """
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f != f or f in (float("inf"), float("-inf")) or abs(f) > limit:
        return None
    return round(f, 4)


_DEFAULT_CONFIG = {
    "ping": {
        # Empty gw ⇒ auto-detect the default gateway (preserves the
        # original behavior); a literal host overrides it. ext defaults
        # to the env/compiled-in external target.
        "gw":  "",
        "ext": PING_EXT_TARGET,
        # dns tests name resolution by pinging a hostname; if this fails
        # while ext (an IP) is up, DNS is broken. Defaults to google.com.
        "dns": PING_DNS_TARGET,
    },
    "containers": {
        "interval_s":    CONTAINER_DEFAULT_INTERVAL,
        "max_per_cycle": CONTAINER_DEFAULT_CAP,
        "targets":       [],   # list of {"name": str, "host": str}
    },
    "weather": {
        # Opt-in. Ships disabled with no location so a fresh clone makes
        # no outbound requests. lat/lon are decimal degrees; unit is the
        # temperature unit; label is a free-text place name for the UI.
        "enabled": False,
        "lat":     None,
        "lon":     None,
        "unit":    "c",   # "c" | "f"
        "label":   "",
    },
    "threats": {
        # Opt-in live feed for the AMBIENT layout's THREATS scene
        # (blocklist.de + DB-IP + local fail2ban). Off ⇒ the scene runs a
        # clearly-labelled simulation and makes no outbound requests.
        "enabled": False,
    },
}

_CONFIG_LOCK = threading.Lock()
_CONFIG: dict = json.loads(json.dumps(_DEFAULT_CONFIG))  # deep copy


def _sanitize_config(raw: dict) -> dict:
    """Coerce an arbitrary parsed payload into a valid config dict.

    Unknown keys are dropped, out-of-range numbers clamped, and invalid
    hosts skipped — so a malformed POST can never wedge the samplers.
    """
    cfg = json.loads(json.dumps(_DEFAULT_CONFIG))  # fresh defaults
    if not isinstance(raw, dict):
        return cfg
    ping = raw.get("ping")
    if isinstance(ping, dict):
        gw = str(ping.get("gw", "")).strip()
        cfg["ping"]["gw"] = gw if (gw == "" or _valid_host(gw)) else ""
        ext = str(ping.get("ext", "")).strip()
        if _valid_host(ext):
            cfg["ping"]["ext"] = ext
        dns = str(ping.get("dns", "")).strip()
        if _valid_host(dns):
            cfg["ping"]["dns"] = dns
    cont = raw.get("containers")
    if isinstance(cont, dict):
        try:
            iv = float(cont.get("interval_s", CONTAINER_DEFAULT_INTERVAL))
        except (TypeError, ValueError):
            iv = CONTAINER_DEFAULT_INTERVAL
        cfg["containers"]["interval_s"] = max(
            CONTAINER_MIN_INTERVAL, min(CONTAINER_MAX_INTERVAL, iv))
        try:
            cap = int(cont.get("max_per_cycle", CONTAINER_DEFAULT_CAP))
        except (TypeError, ValueError):
            cap = CONTAINER_DEFAULT_CAP
        cfg["containers"]["max_per_cycle"] = max(
            CONTAINER_CAP_MIN, min(CONTAINER_CAP_MAX, cap))
        targets = cont.get("targets")
        clean: list[dict] = []
        seen: set[str] = set()
        if isinstance(targets, list):
            for t in targets:
                if not isinstance(t, dict):
                    continue
                host = str(t.get("host", "")).strip()
                if not _valid_host(host) or host in seen:
                    continue
                name = str(t.get("name", "")).strip()[:32] or host
                seen.add(host)
                clean.append({"name": name, "host": host})
                if len(clean) >= CONTAINER_MAX_TARGETS:
                    break
        cfg["containers"]["targets"] = clean
    wx = raw.get("weather")
    if isinstance(wx, dict):
        lat = _coerce_coord(wx.get("lat"), 90.0)
        lon = _coerce_coord(wx.get("lon"), 180.0)
        cfg["weather"]["lat"] = lat
        cfg["weather"]["lon"] = lon
        unit = str(wx.get("unit", "c")).strip().lower()
        cfg["weather"]["unit"] = "f" if unit == "f" else "c"
        cfg["weather"]["label"] = str(wx.get("label", "")).strip()[:48]
        # Can't be enabled without a valid location — prevents an
        # "enabled but nowhere" state that would just error every cycle.
        cfg["weather"]["enabled"] = bool(wx.get("enabled", False)) and lat is not None and lon is not None
    th = raw.get("threats")
    if isinstance(th, dict):
        cfg["threats"]["enabled"] = bool(th.get("enabled", False))
    return cfg


def _load_config() -> None:
    global _CONFIG
    try:
        raw = json.loads(CONFIG_PATH.read_text())
        with _CONFIG_LOCK:
            _CONFIG = _sanitize_config(raw)
    except FileNotFoundError:
        pass
    except Exception as e:
        print(f"[config] load failed: {e}", flush=True)


def _save_config(cfg: dict) -> bool:
    try:
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = CONFIG_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cfg, indent=2))
        tmp.replace(CONFIG_PATH)
        return True
    except Exception as e:
        print(f"[config] save failed: {e}", flush=True)
        return False


def _get_config() -> dict:
    with _CONFIG_LOCK:
        return json.loads(json.dumps(_CONFIG))

# ── Crew (AMBIENT → CREW) ────────────────────────────────────────────
# The little workers of each machine: which process each one looks after,
# since when, and how much it has worked. Their looks are derived from the
# machine name in the browser, so only this is stored. Lives beside the
# config; written only when a browser showing the scene sends an update.
CREW_PATH = CONFIG_PATH.with_name("vigosk-crew.json")
CREW_SIZE = 10
CREW_ROOMS_MAX = 32
_CREW_LOCK = threading.Lock()
_CREW: dict | None = None


def _crew_num(v, lo: float, hi: float) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return lo
    return min(hi, max(lo, f)) if f == f else lo


def _crew_workers(raw) -> list:
    out = []
    for i, w in enumerate(raw[:CREW_SIZE] if isinstance(raw, list) else []):
        w = w if isinstance(w, dict) else {}
        out.append({"job": str(w.get("job") or "")[:32],
                    "hired": int(_crew_num(w.get("hired"), 0, 4e9)),
                    "seen": int(_crew_num(w.get("seen"), 0, 4e9)),
                    "xp": round(_crew_num(w.get("xp"), 0, 1e9), 1)})
    return out


def _crew_load() -> dict:
    """Saved rooms (call with _CREW_LOCK held)."""
    global _CREW
    if _CREW is None:
        rooms = {}
        try:
            for name, ws in (json.loads(CREW_PATH.read_text()).get("rooms") or {}).items():
                rooms[str(name)[:32]] = _crew_workers(ws)
        except FileNotFoundError:
            pass
        except Exception as e:
            print(f"[crew] load failed: {e}", flush=True)
        _CREW = {"rooms": rooms}
    return _CREW


def _crew_save(room: str, workers: list) -> bool:
    with _CREW_LOCK:
        crew = _crew_load()
        old = crew["rooms"].get(room)
        if old is None and len(crew["rooms"]) >= CREW_ROOMS_MAX:
            return False
        # Two screens can show the same room: experience never goes back.
        for i, w in enumerate(workers):
            if old and i < len(old) and old[i]["job"] == w["job"]:
                w["xp"] = max(w["xp"], old[i]["xp"])
        crew["rooms"][room] = workers
        try:
            tmp = CREW_PATH.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(crew))
            tmp.replace(CREW_PATH)
            return True
        except Exception as e:
            print(f"[crew] save failed: {e}", flush=True)
            return False

# ── WAN/LAN classification ───────────────────────────────────────────
# Interfaces we never count as LAN even when up. Loopback, container /
# bridge backplane, tunnels, VPNs, and common virtual-network kernel ifs.
_VIRTUAL_IFACE_PREFIXES = (
    "lo", "docker", "br-", "veth", "fwbr", "fwpr", "fwln",
    "tap", "tun", "wg", "tailscale", "zt", "virbr", "vbox",
    "lxcbr", "kube", "cni", "cilium", "flannel",
)


def _is_virtual_iface(name: str) -> bool:
    return any(name == p or name.startswith(p) for p in _VIRTUAL_IFACE_PREFIXES)


def _is_bridge_member(name: str) -> bool:
    """True if `name` is a port of a bridge (its counters duplicate the bridge's)."""
    return Path(f"/sys/class/net/{name}/brport").exists()


def _detect_wan_iface() -> str | None:
    """Iface holding the IPv4 default route, or None."""
    try:
        with open("/proc/net/route") as f:
            next(f)  # header
            for line in f:
                fields = line.split()
                if len(fields) < 4:
                    continue
                iface, dest, _gw, flags = fields[0], fields[1], fields[2], fields[3]
                if dest == "00000000" and (int(flags, 16) & 0x2):
                    return iface
    except Exception:
        pass
    return None


def _detect_lan_ifaces(wan: str | None) -> list[str]:
    """Up, non-virtual interfaces other than WAN.

    Skips bridge slaves so we don't double-count packets already
    accounted for at the bridge level.
    """
    out: list[str] = []
    try:
        for name, st in psutil.net_if_stats().items():
            if not st.isup or name == wan or _is_virtual_iface(name):
                continue
            if _is_bridge_member(name):
                continue
            out.append(name)
    except Exception:
        pass
    return out


def _resolve_net_ifaces() -> tuple[str | None, list[str]]:
    """Resolve (WAN, [LAN]) honoring env overrides."""
    wan_env = os.environ.get("WAN_IFACE", "").strip()
    wan = wan_env or _detect_wan_iface()
    lan_env = os.environ.get("LAN_IFACES", "").strip()
    if lan_env:
        lan = [x.strip() for x in lan_env.split(",") if x.strip()]
    else:
        lan = _detect_lan_ifaces(wan)
    return wan, lan


def _gateway_ipv4() -> str | None:
    """IPv4 of the default gateway, parsed from /proc/net/route."""
    try:
        with open("/proc/net/route") as f:
            next(f)  # header
            for line in f:
                fields = line.split()
                if len(fields) < 4:
                    continue
                dest, gw_hex, flags = fields[1], fields[2], fields[3]
                if dest == "00000000" and (int(flags, 16) & 0x2):
                    raw = bytes.fromhex(gw_hex)
                    if len(raw) == 4:
                        return ".".join(str(b) for b in raw[::-1])
    except Exception:
        pass
    return None


_PING_TIME_RE = re.compile(r"time=([\d.]+)\s*ms")


def _ping_once(ip: str) -> float | None:
    """Single ICMP ping via the system `ping` binary; returns RTT ms or None."""
    try:
        r = subprocess.run(
            ["ping", "-c", "1", "-W", str(int(PING_TIMEOUT_S)), "-n", ip],
            capture_output=True, text=True, timeout=PING_TIMEOUT_S + 1.0,
        )
        if r.returncode != 0:
            return None
        m = _PING_TIME_RE.search(r.stdout)
        return float(m.group(1)) if m else None
    except Exception:
        return None


def _ping_loop() -> None:
    """Probe gateway + external target every PING_PERIOD; push into the rings.

    Targets come from the runtime config (re-read each cycle), so editing
    them in Kiosk Settings takes effect without a restart. An empty gw
    config means auto-detect the default gateway — the original behavior.
    """
    while True:
        _DEMAND.wait()
        try:
            cfg_ping = _get_config().get("ping", {})
            gw_cfg = (cfg_ping.get("gw") or "").strip()
            gw_ip = gw_cfg if gw_cfg else _gateway_ipv4()
            ext_ip = (cfg_ping.get("ext") or "").strip() or PING_EXT_TARGET
            dns_host = (cfg_ping.get("dns") or "").strip() or PING_DNS_TARGET
            for slot, ip in (("gw", gw_ip), ("ext", ext_ip), ("dns", dns_host)):
                ms = _ping_once(ip) if ip else None
                spark_v = min(ms if ms is not None else PING_FAIL_VALUE, PING_SCALE_MS)
                with _LOCK:
                    _PING_STATE[slot]["target"] = ip
                    _PING_STATE[slot]["ms"] = ms
                    _PING_STATE[slot]["hist"].append(spark_v)
        except Exception as e:
            print(f"[ping_loop] {e}", flush=True)
        time.sleep(PING_PERIOD)


def _container_loop() -> None:
    """Ping the configured container targets, reporting up/down per host.

    Respects the per-cycle cap: at most `max_per_cycle` hosts are pinged
    each cycle. When the watch list is longer than the cap the start
    offset advances each cycle so the pings are staggered across cycles
    rather than fired all at once — keeping the host from being flooded.
    State for hosts that drop out of the config is pruned; hosts not yet
    reached in the current sweep keep their last known (or unknown) state.
    """
    offset = 0
    while True:
        _DEMAND.wait()
        interval = CONTAINER_DEFAULT_INTERVAL
        try:
            cont = _get_config().get("containers", {})
            targets = cont.get("targets", []) or []
            interval = float(cont.get("interval_s", CONTAINER_DEFAULT_INTERVAL))
            cap = int(cont.get("max_per_cycle", CONTAINER_DEFAULT_CAP))
            cap = max(CONTAINER_CAP_MIN, cap)

            wanted = {t["host"] for t in targets}
            with _LOCK:
                for host in list(_CONTAINER_STATE.keys()):
                    if host not in wanted:
                        _CONTAINER_STATE.pop(host, None)
                for t in targets:
                    st = _CONTAINER_STATE.get(t["host"])
                    if st is None:
                        _CONTAINER_STATE[t["host"]] = {
                            "name": t["name"], "host": t["host"],
                            "up": None, "ms": None, "ts": 0.0,
                        }
                    else:
                        st["name"] = t["name"]  # keep label in sync

            n = len(targets)
            if n:
                if offset >= n:
                    offset = 0
                batch = [targets[(offset + i) % n] for i in range(min(cap, n))]
                offset = (offset + len(batch)) % n
                for t in batch:
                    ms = _ping_once(t["host"])
                    with _LOCK:
                        st = _CONTAINER_STATE.get(t["host"])
                        if st is not None:
                            st["up"] = ms is not None
                            st["ms"] = ms
                            st["ts"] = time.time()
            else:
                offset = 0
        except Exception as e:
            print(f"[container_loop] {e}", flush=True)
        time.sleep(max(CONTAINER_MIN_INTERVAL, interval))


def _gpu_model() -> str | None:
    """Best-effort GPU model name from `lspci`. None if not detectable."""
    try:
        r = subprocess.run(["lspci"], capture_output=True, text=True, timeout=2)
        for line in r.stdout.splitlines():
            low = line.lower()
            if "vga compatible controller" in low or "3d controller" in low or "display controller" in low:
                # Trim "00:02.0 VGA compatible controller: " prefix.
                _, _, rest = line.partition(":")
                _, _, name = rest.partition(":")
                name = name.strip()
                # Strip vendor prefix and trailing "(rev ..)" silicon revision.
                for prefix in ("Intel Corporation ", "Advanced Micro Devices, Inc. ", "NVIDIA Corporation "):
                    if name.startswith(prefix):
                        name = name[len(prefix):]
                        break
                name = re.sub(r"\s*\(rev [0-9a-f]+\)\s*$", "", name, flags=re.IGNORECASE)
                return name[:40] or None
    except Exception:
        pass
    return None


def _gpu_dedicated_temp() -> float | None:
    """GPU die temp from a *dedicated* sensor — None for integrated GPUs.

    Returning None is the contract the client uses to fall back to displaying
    GPU power instead of duplicating the CPU package temperature.
    """
    # AMD/discrete GPUs and some discrete Intel parts expose a hwmon node
    # under the drm card; the i915 integrated driver does not.
    try:
        import glob as _glob
        for path in _glob.glob("/sys/class/drm/card*/device/hwmon/hwmon*/temp1_input"):
            try:
                with open(path) as f:
                    raw = int(f.read().strip())
                if raw > 0:
                    return raw / 1000.0
            except Exception:
                continue
    except Exception:
        pass
    # NVIDIA: nvidia-smi reports per-GPU temp directly.
    if shutil.which("nvidia-smi"):
        try:
            r = subprocess.run(
                ["nvidia-smi", "--query-gpu=temperature.gpu",
                 "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=2,
            )
            if r.returncode == 0 and r.stdout.strip():
                return float(r.stdout.strip().splitlines()[0])
        except Exception:
            pass
    return None


def _gpu_loop() -> None:
    """Stream `intel_gpu_top -J` and update _GPU_STATE."""
    if subprocess.run(["which", "intel_gpu_top"], capture_output=True).returncode != 0:
        return  # No tool, no panel.
    model = _gpu_model() or "GPU"
    decoder = json.JSONDecoder()
    while True:
        _DEMAND.wait()
        proc = None
        try:
            proc = subprocess.Popen(
                ["intel_gpu_top", "-J", "-s", str(GPU_SAMPLE_MS)],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, bufsize=1,
            )
            buf = ""
            for line in proc.stdout:
                if not _DEMAND.active():
                    break                        # stop the probe while unwatched
                buf += line
                # intel_gpu_top wraps frames in [ {...}, {...}, ... ] — strip
                # array and separator chrome before each parse attempt.
                buf = buf.lstrip(" \t\n[,")
                while buf:
                    try:
                        obj, idx = decoder.raw_decode(buf)
                    except json.JSONDecodeError:
                        break
                    _ingest_gpu_sample(model, obj)
                    buf = buf[idx:].lstrip(" \t\n[,")
        except Exception as e:
            print(f"[gpu_loop] {e}", flush=True)
        finally:
            if proc is not None:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except Exception: pass
        time.sleep(2)  # back off before respawn


def _ingest_gpu_sample(model: str, obj: dict) -> None:
    """Translate one intel_gpu_top frame into the shared GPU state."""
    try:
        engines = {}
        for name, e in (obj.get("engines") or {}).items():
            if isinstance(e, dict) and "busy" in e:
                engines[name] = float(e["busy"])
        busy = max(engines.values()) if engines else 0.0
        freq = float((obj.get("frequency") or {}).get("actual") or 0.0)
        power = obj.get("power") or {}
        temp_c = _gpu_dedicated_temp()
        with _LOCK:
            _GPU_STATE["available"] = True
            _GPU_STATE["model"] = model
            _GPU_STATE["freq_mhz"] = freq
            _GPU_STATE["engines"] = engines
            _GPU_STATE["busy"] = busy
            _GPU_STATE["power_w"] = float(power["GPU"]) if "GPU" in power else None
            _GPU_STATE["temp_c"] = temp_c
    except Exception as e:
        print(f"[gpu_ingest] {e}", flush=True)


def _parse_lvs_size(s: str) -> int:
    """`lvs` size strings like '<931.28g' or '8.00g' → bytes."""
    s = (s or "").lstrip("<")
    units = {"k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}
    if not s:
        return 0
    suffix = s[-1].lower()
    if suffix in units:
        try:
            return int(float(s[:-1]) * units[suffix])
        except ValueError:
            return 0
    try:
        return int(float(s))
    except ValueError:
        return 0


def _lvm_thin_pools() -> list[dict]:
    """LVM thin-pool usage as pseudo-disk entries; empty if `lvs` not available."""
    if not shutil.which("lvs"):
        return []
    try:
        r = subprocess.run(
            ["lvs", "--reportformat", "json", "-o",
             "vg_name,lv_name,lv_size,data_percent,lv_attr"],
            capture_output=True, text=True, timeout=2,
        )
        if r.returncode != 0:
            return []
        report = json.loads(r.stdout).get("report", [])
        if not report:
            return []
        out = []
        for lv in report[0].get("lv", []):
            attr = lv.get("lv_attr", "")
            # lv_attr[0] == 't' marks a thin pool. Skip per-volume thin LVs.
            if not attr or attr[0] != "t":
                continue
            pct_raw = lv.get("data_percent", "")
            if not pct_raw:
                continue
            pct = float(pct_raw)
            size = _parse_lvs_size(lv.get("lv_size", "0"))
            out.append({
                "label": f"{lv['vg_name']}/{lv['lv_name']}",
                "total": size,
                "used": int(size * pct / 100.0),
                "percent": pct,
                "kind": "thin",
            })
        return out
    except Exception:
        return []


def _disk_label(device: str, mount: str) -> str:
    """Friendly name for a mounted block device.

    `/dev/mapper/<vg-lv>` → `vg/lv` (matching the thin-pool labels), with the
    standard dm `--` escaping handled. Plain block devices fall back to their
    basename. The mountpoint is appended only when the derived name doesn't
    already convey it (so rootfs reads `pve/root /` instead of just `/`).
    """
    name = ""
    if device.startswith("/dev/mapper/"):
        # In dm names, '--' escapes a literal '-'; a single '-' separates VG
        # from LV. Swap '--' for a sentinel before splitting, then restore.
        token = device[len("/dev/mapper/"):].replace("--", "\x00")
        vg, sep, lv = token.partition("-")
        if sep:
            name = f"{vg.replace(chr(0), '-')}/{lv.replace(chr(0), '-')}"
        else:
            name = token.replace("\x00", "-")
    elif device.startswith("/dev/"):
        name = device[len("/dev/"):]
    if not name:
        return mount or device
    if mount and mount != "/" + name and mount != name:
        return f"{name} {mount}"
    return name


def _enumerate_disks() -> list[dict]:
    """Mounted real filesystems plus optional LVM thin-pool stats."""
    out: list[dict] = []
    seen: set[str] = set()
    try:
        for p in psutil.disk_partitions(all=False):
            if p.fstype not in DISK_FSTYPES or p.mountpoint in seen:
                continue
            try:
                u = psutil.disk_usage(p.mountpoint)
            except Exception:
                continue
            seen.add(p.mountpoint)
            out.append({
                "label": _disk_label(p.device, p.mountpoint),
                "total": u.total,
                "used": u.used,
                "percent": u.percent,
                "kind": "fs",
            })
    except Exception:
        pass
    out.extend(_lvm_thin_pools())
    return out


def _iface_ipv4s(names: list) -> list:
    """First IPv4 of each interface (None where there isn't one)."""
    try:
        addrs = psutil.net_if_addrs()
    except Exception:
        addrs = {}
    return [next((a.address for a in addrs.get(n, []) if a.family == socket.AF_INET), None)
            if n else None for n in names]


def _disk_io_totals() -> tuple[int, int] | None:
    """(read, written) bytes over all block devices, partitions excluded.

    Same total as psutil.disk_io_counters(perdisk=False), which probes
    sysfs once per device and partition; one directory listing will do.
    """
    per = psutil.disk_io_counters(perdisk=True)
    if not per:
        return None
    whole = {d.replace("!", "/") for d in os.listdir("/sys/block")}
    rd = wr = 0
    for name, c in per.items():
        if name in whole:
            rd += c.read_bytes
            wr += c.write_bytes
    return rd, wr


def _net_io() -> tuple[int, int, dict]:
    """(received, sent, per-interface counters) from a single read."""
    per = psutil.net_io_counters(pernic=True)
    return sum(c.bytes_recv for c in per.values()), sum(c.bytes_sent for c in per.values()), per

# ── Shared state ─────────────────────────────────────────────────────
_LOCK = threading.Lock()
_LATEST_FAST: dict | None = None
_LATEST_PROCS: list = []
# Same enumeration, grouped by process name (all "chromium" workers
# become one row). Feeds the AMBIENT scenes via /api/procs.
_LATEST_PROC_GROUPS: list = []
PROC_GROUPS_MAX = 48
# Individual rows for scenes that show every process (TESSERACT).
_LATEST_PROC_ROWS: list = []
PROC_ROWS_MAX = 400
_PING_STATE: dict[str, dict] = {
    "gw":  {"target": None, "ms": None,
            "hist": collections.deque([0.0] * PING_HISTORY, maxlen=PING_HISTORY)},
    "ext": {"target": PING_EXT_TARGET, "ms": None,
            "hist": collections.deque([0.0] * PING_HISTORY, maxlen=PING_HISTORY)},
    "dns": {"target": PING_DNS_TARGET, "ms": None,
            "hist": collections.deque([0.0] * PING_HISTORY, maxlen=PING_HISTORY)},
}
_GPU_STATE: dict = {
    "available": False,
    "model": None,
    "freq_mhz": 0.0,
    "engines": {},          # {name: busy_pct}
    "busy": 0.0,            # max engine busy
    "power_w": None,
    "temp_c": None,         # only set when a *dedicated* sensor exists; the
                            # client uses None as the signal to display watts
                            # instead of duplicating the CPU package temp.
}
_DISK_LIST: list[dict] = []  # populated by fast loop, list of {label, total, used, percent, kind}
# Container watch state: host -> {name, host, up(bool|None), ms, ts}. None
# `up` means "not yet probed this run" (rendered neutral/pending by the UI).
_CONTAINER_STATE: dict[str, dict] = {}

# Latest weather reading, populated by _weather_loop. `ok` flips false on
# a failed fetch so the UI can show a stale/offline hint. Guarded by _LOCK.
_WEATHER_STATE: dict = {
    "ok": False, "ts": 0.0,
    "temp": None, "feels": None, "hi": None, "lo": None,
    "humidity": None, "wind": None,
    "code": None, "text": None, "icon": None,
}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse HTTP redirects on the weather fetch.

    The request always targets one fixed, trusted host. Following a 3xx
    could steer the fetch at an attacker-chosen URL (including a
    link-local/internal address) if Open-Meteo were ever spoofed or
    compromised — a classic SSRF pivot. Fail closed instead.
    """
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# Dedicated opener: TLS ≥1.2 with the default verified context (checks
# cert chain + hostname) and no redirect following. Built once, reused.
_WEATHER_TLS = ssl.create_default_context()
_WEATHER_TLS.minimum_version = ssl.TLSVersion.TLSv1_2
_WEATHER_OPENER = urllib.request.build_opener(
    _NoRedirect,
    urllib.request.HTTPSHandler(context=_WEATHER_TLS),
)


def _fetch_weather(lat: float, lon: float, unit: str) -> dict | None:
    """One keyless Open-Meteo current-conditions fetch. None on any error.

    The URL is built from a fixed constant base plus urlencoded numeric
    params, so the caller-supplied coordinates can't alter the host.
    """
    params = {
        "latitude":  f"{lat:.4f}",
        "longitude": f"{lon:.4f}",
        "current":   "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m",
        "daily":     "temperature_2m_max,temperature_2m_min",
        "temperature_unit": "fahrenheit" if unit == "f" else "celsius",
        "wind_speed_unit":  "kmh",
        "timezone":  "auto",
        "forecast_days": 1,
    }
    url = WEATHER_URL + "?" + urlencode(params)
    # Belt-and-suspenders: never dispatch a request that isn't our host.
    if not url.startswith(WEATHER_URL + "?"):
        return None
    req = urllib.request.Request(url, headers={
        "User-Agent": "vigosk/1.0 (+https://github.com/gabegaglio/vigosk)",
        "Accept": "application/json",
    })
    # Fail closed: only accept a clean 200 from our exact HTTPS host with a
    # JSON body, no redirects. Read is capped to WEATHER_MAX_BYTES so a
    # hostile/oversized response can't exhaust memory.
    try:
        with _WEATHER_OPENER.open(req, timeout=WEATHER_TIMEOUT) as r:
            if not r.geturl().startswith(WEATHER_URL + "?"):
                return None                       # redirected / not our host
            if getattr(r, "status", 200) != 200:
                return None
            if "json" not in (r.headers.get("Content-Type") or "").lower():
                return None
            raw = r.read(WEATHER_MAX_BYTES)
    except Exception:
        return None
    try:
        obj = json.loads(raw)
    except (ValueError, TypeError):
        return None

    def _num(v):
        try:
            return round(float(v), 1)
        except (TypeError, ValueError):
            return None

    cur = obj.get("current") or {}
    daily = obj.get("daily") or {}
    code = cur.get("weather_code")
    try:
        code = int(code)
    except (TypeError, ValueError):
        code = None
    text, icon = _WMO_CODES.get(code, ("—", "🌡️"))

    def _first(seq):
        return seq[0] if isinstance(seq, list) and seq else None

    return {
        "temp":     _num(cur.get("temperature_2m")),
        "feels":    _num(cur.get("apparent_temperature")),
        "humidity": _num(cur.get("relative_humidity_2m")),
        "wind":     _num(cur.get("wind_speed_10m")),
        "hi":       _num(_first(daily.get("temperature_2m_max"))),
        "lo":       _num(_first(daily.get("temperature_2m_min"))),
        "code":     code,
        "text":     text,
        "icon":     icon,
    }


def _weather_loop() -> None:
    """Refresh weather when enabled; otherwise idle-poll the config.

    Sleeps WEATHER_REFRESH between good fetches, WEATHER_RETRY after a
    failure, and WEATHER_IDLE while the feature is off — so toggling it
    on from the UI takes effect within ~30 s without a restart.
    """
    while True:
        if _DEMAND.wait():
            with _LOCK:
                age = time.time() - (_WEATHER_STATE.get("ts") or 0)
                fresh = _WEATHER_STATE.get("ok") and age < WEATHER_REFRESH
            if fresh:                            # just woken, still current
                time.sleep(WEATHER_IDLE)
                continue
        wait = WEATHER_IDLE
        try:
            wx = _get_config().get("weather", {})
            if wx.get("enabled") and wx.get("lat") is not None and wx.get("lon") is not None:
                data = _fetch_weather(wx["lat"], wx["lon"], wx.get("unit", "c"))
                with _LOCK:
                    if data is not None:
                        _WEATHER_STATE.update(data)
                        _WEATHER_STATE["ok"] = True
                        _WEATHER_STATE["ts"] = time.time()
                        wait = WEATHER_REFRESH
                    else:
                        _WEATHER_STATE["ok"] = False
                        wait = WEATHER_RETRY
        except Exception as e:
            print(f"[weather_loop] {e}", flush=True)
            wait = WEATHER_RETRY
        time.sleep(wait)


# ── Multi-node fleet (optional) ──────────────────────────────────────
# /api/fleet merges this machine with the nodes the vigosk hub (fleet.py,
# a separate unprivileged service) has received from remote agents.
# This machine's row is measured by the *same* Collector class the
# agents run, so every row on the fleet view means exactly the same
# thing. The local collector is lazy: it starts on the first /api/fleet
# request and parks itself after FLEET_IDLE_S without one, so users who
# never open the fleet layout pay nothing for it.
FLEET_INTERVAL = 2.0
FLEET_HIST = 180
FLEET_IDLE_S = 60.0
HUB_SOCKET = os.environ.get("VIGOSK_HUB_SOCKET", "").strip() or "/run/vigosk-hub/hub.sock"


def _load_module(name: str, path: Path):
    try:
        spec = importlib.util.spec_from_file_location(name, path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    except Exception as e:
        print(f"[fleet] {path.name} unavailable: {e}", flush=True)
        return None


_agent_mod = _load_module("vigosk_agent", ROOT / "agent" / "vigosk_agent.py")
_fleet_mod = _load_module("vigosk_fleet", ROOT / "fleet.py")
_threats_mod = _load_module("vigosk_threats", ROOT / "threats.py")

_FLEET_LOCK = threading.Lock()
_FLEET_LOCAL: dict = {
    "m": None, "sys": None, "procs": None, "guests": None, "seq": 0, "seen": None,
    "hist": {k: collections.deque(maxlen=FLEET_HIST) for k in ("t", "cpu", "mem", "rx", "tx")},
}
_FLEET_STATE = {"last_req": 0.0, "running": False}


def _threats_payload(query: str) -> dict:
    cfg = _get_config()
    wx = cfg.get("weather", {})
    # "Home" for local fail2ban arcs = the weather location, coarsened.
    home = None
    if wx.get("lat") is not None and wx.get("lon") is not None:
        home = {"lat": round(wx["lat"], 1), "lon": round(wx["lon"], 1)}
    if _threats_mod is None:
        return {"enabled": False, "home": home, "error": "threats module unavailable"}
    since = 0
    for part in query.split("&"):
        if part.startswith("since="):
            try:
                since = max(0, int(part[6:]))
            except ValueError:
                pass
    return _threats_mod.payload(bool(cfg.get("threats", {}).get("enabled")), since, home)


def _fleet_local_loop() -> None:
    col = _agent_mod.Collector()
    col.sample()                                    # prime delta counters
    with _FLEET_LOCK:
        _FLEET_LOCAL["sys"] = col.sysinfo()
    while True:
        time.sleep(FLEET_INTERVAL)
        with _FLEET_LOCK:
            if time.monotonic() - _FLEET_STATE["last_req"] > FLEET_IDLE_S:
                _FLEET_STATE["running"] = False     # park until someone looks again
                return
        try:
            s = col.sample()
            with _FLEET_LOCK:
                for k in ("procs", "guests"):
                    if k in s:
                        _FLEET_LOCAL[k] = s.pop(k)
                _FLEET_LOCAL["m"] = s
                _FLEET_LOCAL["seq"] += 1
                _FLEET_LOCAL["seen"] = time.time()
                h = _FLEET_LOCAL["hist"]
                h["t"].append(round(_FLEET_LOCAL["seen"], 2))
                h["cpu"].append(round(s["cpu"]["pct"], 1))
                h["mem"].append(round(s["mem"]["pct"], 1))
                h["rx"].append(s["net"]["rx"])
                h["tx"].append(s["net"]["tx"])
        except Exception as e:
            print(f"[fleet_local] {e}", flush=True)


def _fleet_payload(with_hist: bool) -> dict:
    local = None
    if _agent_mod is not None:
        with _FLEET_LOCK:
            _FLEET_STATE["last_req"] = time.monotonic()
            if not _FLEET_STATE["running"]:
                _FLEET_STATE["running"] = True
                threading.Thread(target=_fleet_local_loop, name="fleet-local", daemon=True).start()
            local = {k: _FLEET_LOCAL[k] for k in ("m", "sys", "procs", "guests", "seq", "seen")}
            if with_hist:
                local["hist"] = {k: list(d) for k, d in _FLEET_LOCAL["hist"].items()}
        local.update(id="local", name=os.uname().nodename[:32], role="hub", addr="",
                     age=0.0, status="online" if local["m"] else "pending")
    hub = {"enabled": False, "error": None}
    remote: list = []
    if _fleet_mod is not None and os.path.exists(HUB_SOCKET):
        try:
            st, r = _fleet_mod.control("GET", "/v1/fleet?hist=1" if with_hist else "/v1/fleet",
                                       sock=HUB_SOCKET, timeout=1.0)
            if st == 200:
                hub.update(r.get("hub") or {}, enabled=True)
                remote = r.get("nodes") or []
            else:
                hub["error"] = f"hub returned {st}"
        except Exception as e:
            hub["error"] = f"hub unreachable: {e.__class__.__name__}"
    # "now" lets the browser line its clock up with sample timestamps
    # (all of them come from this machine's clock: local samples and the
    # hub's receive times), which is what makes the graphs scroll smoothly.
    return {"hub": hub, "interval": FLEET_INTERVAL, "now": round(time.time(), 3),
            "nodes": ([local] if local else []) + remote}


# ── Services across nodes ────────────────────────────────────────────
# The container watch-list is pinged from this machine, but on a
# multi-node Proxmox setup the guests behind it live on different nodes
# and move between them. Every SERVICES_PERIOD this loop collects each
# node's guest inventory (this node directly, the others from their
# agents via the hub), and indexes it by guest name. The watch-list then
# matches entries *by name* to the node that actually runs that guest,
# so a migrated container follows its new node automatically instead of
# going stale. Off Proxmox and without a hub this is a cheap no-op.
SERVICES_PERIOD = 10.0
_SVC_LOCK = threading.Lock()
_SVC_STATE: dict = {"nodes": [], "index": {}, "ts": 0.0}
_PVE_NODE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$")


def _pve_name_from_cluster(node: str, kind: str, gid: int) -> str:
    """A cluster peer's guest name, read from the shared /etc/pve (root only)."""
    if not _PVE_NODE_RE.match(node or ""):
        return ""
    sub, key = ("lxc", "hostname") if kind == "ct" else ("qemu-server", "name")
    try:
        with open(f"/etc/pve/nodes/{node}/{sub}/{int(gid)}.conf") as f:
            for line in f.read(65536).splitlines():
                if line.startswith("["):
                    break
                if line.startswith(key + ":"):
                    return line.split(":", 1)[1].strip()[:64]
    except (OSError, ValueError):
        pass
    return ""


def _services_loop() -> None:
    while True:
        _DEMAND.wait()
        try:
            nodes = []
            local = _agent_mod.pve_guests() if _agent_mod is not None else None
            if local is not None:
                nodes.append({"name": os.uname().nodename.split(".")[0][:32], "role": "hub",
                              "status": "online", "guests": local})
            if _fleet_mod is not None and os.path.exists(HUB_SOCKET):
                try:
                    st, r = _fleet_mod.control("GET", "/v1/fleet", sock=HUB_SOCKET, timeout=1.0)
                except Exception:
                    st, r = 0, {}
                for n in (r.get("nodes") or []) if st == 200 else []:
                    inv = (n.get("guests") or {}).get("list")
                    if inv is None:
                        continue
                    peer = ((n.get("sys") or {}).get("host") or n.get("name") or "").split(".")[0]
                    for g in inv:
                        if not g.get("n"):
                            g["n"] = _pve_name_from_cluster(peer, g.get("t"), g.get("id"))
                    nodes.append({"name": n.get("name", "?"), "role": "agent",
                                  "status": n.get("status", "offline"), "guests": inv})
            index: dict = {}
            for nd in nodes:
                live = nd["status"] in ("online", "stale")
                for g in nd["guests"]:
                    if g.get("tpl") or not g.get("n"):
                        continue
                    cand = {"node": nd["name"], "vmid": g["id"], "gtype": g["t"],
                            "state": g["s"] if live else "unknown"}
                    cur = index.get(g["n"].lower())
                    # Prefer the running copy: a migration leaves a stopped one behind.
                    if cur is None or (cur["state"] != "running" and cand["state"] == "running"):
                        index[g["n"].lower()] = cand
            with _SVC_LOCK:
                _SVC_STATE.update(nodes=nodes, index=index, ts=time.time())
        except Exception as e:
            print(f"[services_loop] {e}", flush=True)
        time.sleep(SERVICES_PERIOD)


def _procs_payload(all_rows: bool = False) -> dict:
    _DEMAND.touch()
    with _LOCK:
        groups = list(_LATEST_PROC_GROUPS)
        rows = list(_LATEST_PROC_ROWS) if all_rows else None
    out = {
        "ts": time.time(),
        "ncpu": psutil.cpu_count(logical=True) or 1,
        "mem_total": psutil.virtual_memory().total,
        "groups": groups,
    }
    if rows is not None:
        out["procs"] = rows
    return out


def _services_payload() -> dict:
    _DEMAND.touch()
    with _SVC_LOCK:
        return {"ts": _SVC_STATE["ts"], "nodes": json.loads(json.dumps(_SVC_STATE["nodes"]))}


def _clean_cpu_name(raw: str) -> str:
    """Sanitize a /proc/cpuinfo model string for compact display.

    Works for x86 ("Intel(R) Core(TM) i7-6700 CPU @ 3.40GHz"), AMD
    ("AMD Ryzen 5 5600X 6-Core Processor"), and ARM ("ARMv8 Processor")
    by stripping vendor noise rather than pattern-matching specific families.
    """
    s = raw
    s = s.split("@")[0]                              # drop frequency suffix
    for noise in ("(R)", "(TM)", "(r)", "(tm)"):
        s = s.replace(noise, "")
    # Drop common trailing words.
    s = re.sub(r"\b(CPU|Processor|with Radeon Graphics|\d+-Core)\b", "", s, flags=re.IGNORECASE)
    s = " ".join(s.split())                          # collapse whitespace
    return s[:32] or "CPU"


def _detect_cpu_model() -> str:
    try:
        with open("/proc/cpuinfo") as f:
            txt = f.read()
        # x86 uses "model name"; ARM uses "Hardware"/"Model"/"Processor".
        for key in ("model name", "Hardware", "Model", "Processor"):
            for line in txt.splitlines():
                if line.startswith(key + "\t") or line.startswith(key + " "):
                    raw = line.split(":", 1)[1].strip()
                    if raw:
                        return _clean_cpu_name(raw)
    except Exception:
        pass
    return "CPU"


CPU_MODEL = _detect_cpu_model()


# ── Process sampler (slow path) ──────────────────────────────────────
_PROC_CACHE: dict[int, psutil.Process] = {}


def _group_procs(rows: list) -> list:
    """Collapse per-PID rows into per-name groups ranked by usage."""
    groups: dict[str, dict] = {}
    for r in rows:
        g = groups.get(r["name"])
        if g is None:
            g = groups[r["name"]] = {"name": r["name"], "cpu": 0.0, "mem": 0.0, "n": 0, "pids": [], "users": []}
        g["cpu"] += r["cpu"]; g["mem"] += r["mem"]; g["n"] += 1
        g["pids"].append((r["cpu"], r["pid"]))
        if r["user"] and r["user"] not in g["users"] and len(g["users"]) < 3:
            g["users"].append(r["user"])
    out = []
    for g in groups.values():
        g["pids"] = [pid for _, pid in sorted(g["pids"], reverse=True)[:4]]
        g["cpu"] = round(g["cpu"], 1); g["mem"] = round(g["mem"], 2)
        out.append(g)
    # CPU dominates; memory breaks ties on an idle box so the list still
    # means "what this machine is busy with" rather than PID order.
    out.sort(key=lambda g: g["cpu"] + g["mem"] * 0.6, reverse=True)
    return out[:PROC_GROUPS_MAX]


# uid -> name. UIDs without an account (every unprivileged container has
# them) cost a slow NSS miss each, so look names up once and start over
# every UID_NAMES_TTL_S to notice new or renamed accounts.
UID_NAMES_TTL_S = 300.0
_UID_NAMES: dict[int, str] = {}
_UID_NAMES_AT = 0.0


def _uid_name(uid: int) -> str:
    name = _UID_NAMES.get(uid)
    if name is None:
        try:
            name = pwd.getpwuid(uid).pw_name
        except KeyError:
            name = str(uid)
        _UID_NAMES[uid] = name
    return name


def _compute_top_procs(limit: int = 20) -> list:
    global _UID_NAMES_AT
    if time.monotonic() - _UID_NAMES_AT > UID_NAMES_TTL_S:
        _UID_NAMES.clear()
        _UID_NAMES_AT = time.monotonic()
    seen: set[int] = set()
    rows: list[dict] = []
    for p in psutil.process_iter():
        pid = p.pid
        seen.add(pid)
        try:
            # process_iter() hands back the same object while a process
            # lives, so its CPU delta carries over. oneshot() lets name and
            # CPU time share one read of /proc/<pid>/stat.
            with p.oneshot():
                if _PROC_CACHE.get(pid) is not p:
                    p.cpu_percent(interval=None)  # prime; first read is 0
                    _PROC_CACHE[pid] = p
                    continue
                cpu = p.cpu_percent(interval=None)
                mem = p.memory_percent()
                try:
                    name = p.name()
                except (psutil.AccessDenied, psutil.ZombieProcess):
                    name = ""
                ppid = p.ppid()
                try:
                    user = _uid_name(p.uids().real)
                except (psutil.AccessDenied, psutil.ZombieProcess):
                    user = ""
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            _PROC_CACHE.pop(pid, None)
            continue
        rows.append({
            "pid": pid,
            "ppid": ppid,
            "name": (name or "")[:24],
            "user": user[:10],
            "cpu": cpu,
            "mem": mem,
        })
    for pid in list(_PROC_CACHE.keys()):
        if pid not in seen:
            _PROC_CACHE.pop(pid, None)
    global _LATEST_PROC_GROUPS, _LATEST_PROC_ROWS
    groups = _group_procs(rows)
    rows.sort(key=lambda r: (r["cpu"], r["mem"]), reverse=True)
    with _LOCK:
        _LATEST_PROC_GROUPS = groups
        _LATEST_PROC_ROWS = [{**r, "cpu": round(r["cpu"], 1), "mem": round(r["mem"], 2)} for r in rows[:PROC_ROWS_MAX]]
    return rows[:limit]


def _proc_loop() -> None:
    global _LATEST_PROCS
    while True:
        try:
            if _DEMAND.wait():
                # CPU% is a delta: take a fresh baseline so the first
                # reading isn't an average over the time spent asleep.
                _PROC_CACHE.clear()
                for p in psutil.process_iter():
                    try:
                        p.cpu_percent(interval=None)
                        _PROC_CACHE[p.pid] = p
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        pass
                time.sleep(0.5)
            top = _compute_top_procs()
            with _LOCK:
                _LATEST_PROCS = top
        except Exception as e:
            print(f"[proc_loop] {e}", flush=True)
        time.sleep(PROC_PERIOD)


# ── Fast sampler (CPU/mem/disk/net every 100ms) ──────────────────────
def _fast_loop() -> None:
    global _LATEST_FAST

    psutil.cpu_percent(interval=None, percpu=True)  # prime
    cpu_count = psutil.cpu_count(logical=True) or 1

    cpu_avg_win = collections.deque(maxlen=CPU_WINDOW)
    cpu_per_win = [collections.deque(maxlen=CPU_WINDOW) for _ in range(cpu_count)]

    last_t = time.monotonic()
    last_rx, last_tx, last_io_per = _net_io()
    try:
        last_dio = _disk_io_totals()
    except Exception:
        last_dio = None

    freq_mhz = 0.0
    cpu_temp: float | None = None
    temp_max: float | None = None
    fans: list = []
    wan_ip: str | None = None
    lan_ips: list = []
    tick = 0

    nodename = os.uname().nodename
    boot_t = psutil.boot_time()
    wan_iface, lan_ifaces = _resolve_net_ifaces()
    global _DISK_LIST
    _DISK_LIST = _enumerate_disks()

    while True:
        if _DEMAND.wait():
            # Rates are deltas: restart every baseline after a sleep, and
            # refresh disks and sensors on the very first sample.
            psutil.cpu_percent(interval=None, percpu=True)
            cpu_avg_win.clear()
            for w in cpu_per_win:
                w.clear()
            try:
                last_rx, last_tx, last_io_per = _net_io()
                last_dio = _disk_io_totals()
            except Exception as e:
                print(f"[fast_loop] {e}", flush=True)
            last_t = time.monotonic()
            tick = 0
            time.sleep(FAST_PERIOD)
        now = time.monotonic()
        try:
            cpu_per_raw = psutil.cpu_percent(interval=None, percpu=True)
            cpu_avg_raw = sum(cpu_per_raw) / len(cpu_per_raw) if cpu_per_raw else 0.0
            cpu_avg_win.append(cpu_avg_raw)
            for i, v in enumerate(cpu_per_raw):
                if i < len(cpu_per_win):
                    cpu_per_win[i].append(v)
            cpu_avg_smooth = sum(cpu_avg_win) / len(cpu_avg_win)
            cpu_per_smooth = [
                (sum(w) / len(w)) if w else 0.0 for w in cpu_per_win
            ]

            mem = psutil.virtual_memory()
            swap = psutil.swap_memory()
            disk = psutil.disk_usage("/")
            load1, load5, load15 = os.getloadavg()

            io_rx, io_tx, io_per = _net_io()
            dt = max(now - last_t, 1e-3)
            rx_rate = (io_rx - last_rx) / dt
            tx_rate = (io_tx - last_tx) / dt
            if rx_rate < 0 or rx_rate > 10 * 1024**3: rx_rate = 0
            if tx_rate < 0 or tx_rate > 10 * 1024**3: tx_rate = 0

            # Per-iface deltas for WAN/LAN split.
            def _iface_rate(name: str) -> tuple[float, float]:
                cur = io_per.get(name) if io_per else None
                prev = last_io_per.get(name) if last_io_per else None
                if cur is None or prev is None:
                    return (0.0, 0.0)
                rx = (cur.bytes_recv - prev.bytes_recv) / dt
                tx = (cur.bytes_sent - prev.bytes_sent) / dt
                if rx < 0 or rx > 10 * 1024**3: rx = 0.0
                if tx < 0 or tx > 10 * 1024**3: tx = 0.0
                return (rx, tx)

            wan_rx = wan_tx = 0.0
            if wan_iface:
                wan_rx, wan_tx = _iface_rate(wan_iface)
            lan_rx = lan_tx = 0.0
            for nm in lan_ifaces:
                rxv, txv = _iface_rate(nm)
                lan_rx += rxv
                lan_tx += txv

            # Aggregate disk I/O across physical disks.
            disk_read_rate = 0.0
            disk_write_rate = 0.0
            try:
                dio = _disk_io_totals()
                if last_dio is not None and dio is not None:
                    disk_read_rate = (dio[0] - last_dio[0]) / dt
                    disk_write_rate = (dio[1] - last_dio[1]) / dt
                    if disk_read_rate < 0 or disk_read_rate > 10 * 1024**3:
                        disk_read_rate = 0
                    if disk_write_rate < 0 or disk_write_rate > 10 * 1024**3:
                        disk_write_rate = 0
                last_dio = dio
            except Exception:
                pass

            last_t = now
            last_rx, last_tx = io_rx, io_tx
            last_io_per = io_per

            # Periodically re-resolve interfaces so a new NIC plugged in
            # (or `WAN_IFACE` override after a config change + restart) is
            # picked up without stopping the service.
            if tick % IFACE_REFRESH == 0 and tick > 0:
                wan_iface, lan_ifaces = _resolve_net_ifaces()
            if tick % SENSOR_EVERY == 0:         # addresses: once a second
                wan_ip, *lan_ips = _iface_ipv4s([wan_iface, *lan_ifaces])

            # Re-poll disk usage (cheap) every DISK_REFRESH ticks.
            if tick % DISK_REFRESH == 0:
                _DISK_LIST = _enumerate_disks()

            # Sensors: refresh every Nth tick — they're a touch slow.
            if tick % SENSOR_EVERY == 0:
                try:
                    freq_mhz = psutil.cpu_freq().current or 0.0
                except Exception:
                    freq_mhz = 0.0
                try:
                    temps = psutil.sensors_temperatures()
                    cpu_temp = temp_max = None
                    for label in ("coretemp", "k10temp", "cpu_thermal", "acpitz"):
                        if label in temps and temps[label]:
                            cpu_temp = temps[label][0].current
                            # The chip's own limit; bogus values (0, 65261) dropped.
                            for lim in (temps[label][0].high, temps[label][0].critical):
                                if lim and 40 < lim < 130:
                                    temp_max = lim
                                    break
                            break
                except Exception:
                    cpu_temp = temp_max = None
                try:
                    fans = [{"label": (f.label or chip)[:24], "rpm": int(f.current)}
                            for chip, fs in psutil.sensors_fans().items() for f in fs][:8]
                except Exception:
                    fans = []             # no sensor support on this machine
            tick += 1

            snap = {
                "ts": time.time(),
                "host": nodename,
                "uptime": time.time() - boot_t,
                "cpu": {
                    "avg": cpu_avg_smooth,
                    "per": cpu_per_smooth,
                    "raw": cpu_avg_raw,
                    "per_raw": list(cpu_per_raw),
                    "freq_mhz": freq_mhz,
                    "temp_c": cpu_temp,
                    "temp_max": temp_max,
                    "count": cpu_count,
                    "model": CPU_MODEL,
                },
                "fans": fans,
                "load": [load1, load5, load15],
                "mem": {
                    "total": mem.total,
                    "used": mem.used,
                    "available": mem.available,
                    "buffers": getattr(mem, "buffers", 0),
                    "cached": getattr(mem, "cached", 0),
                    "percent": mem.percent,
                },
                "swap": {
                    "total": swap.total,
                    "used": swap.used,
                    "percent": swap.percent,
                },
                "disk": {
                    "total": disk.total,
                    "used": disk.used,
                    "free": disk.free,
                    "percent": disk.percent,
                    "read_rate":  disk_read_rate,
                    "write_rate": disk_write_rate,
                },
                "net": {
                    "rx": rx_rate,
                    "tx": tx_rate,
                    "wan": {
                        "iface": wan_iface,
                        "ip": wan_ip,
                        "rx": wan_rx, "tx": wan_tx,
                    },
                    "lan": {
                        "ifaces": lan_ifaces,
                        "ips": list(lan_ips),
                        "rx": lan_rx, "tx": lan_tx,
                    },
                },
                "procs": len(psutil.pids()),
            }
            with _LOCK:
                _LATEST_FAST = snap
        except Exception as e:
            print(f"[fast_loop] {e}", flush=True)

        # Stable cadence: sleep the remainder of the period.
        elapsed = time.monotonic() - now
        time.sleep(max(0.0, FAST_PERIOD - elapsed))


def snapshot() -> dict:
    _DEMAND.touch()
    # If the samplers were asleep, wait briefly for a current sample
    # rather than answer with one from before the nap.
    for _ in range(40):
        with _LOCK:
            fast = _LATEST_FAST
        if fast is not None and time.time() - fast["ts"] < 3.0:
            break
        time.sleep(0.05)
    with _LOCK:
        procs = _LATEST_PROCS
        ping = {
            slot: {
                "target": st["target"],
                "ms": st["ms"],
                "hist": list(st["hist"]),
                "scale_ms": PING_SCALE_MS,
            }
            for slot, st in _PING_STATE.items()
        }
        gpu = {
            "available": _GPU_STATE["available"],
            "model": _GPU_STATE["model"],
            "freq_mhz": _GPU_STATE["freq_mhz"],
            "engines": dict(_GPU_STATE["engines"]),
            "busy": _GPU_STATE["busy"],
            "power_w": _GPU_STATE["power_w"],
            "temp_c": _GPU_STATE["temp_c"],   # None ⇒ no dedicated sensor
        }
        disks = list(_DISK_LIST)
    # _CONFIG is replaced as a whole, never edited in place, so reading
    # one reference is safe and skips the deep copies of _get_config().
    cfg = _CONFIG
    cont_cfg = cfg.get("containers", {})
    with _LOCK:
        # Emit in configured order so the UI list is stable; fall back to
        # whatever state exists for hosts mid-prune.
        order = [t["host"] for t in cont_cfg.get("targets", [])]
        cont_list = []
        for host in order:
            st = _CONTAINER_STATE.get(host)
            if st is not None:
                cont_list.append(dict(st))
    # Tag each watched service with the node / guest it matches by name.
    with _SVC_LOCK:
        svc_index = _SVC_STATE["index"]
    for c in cont_list:
        m = svc_index.get((c.get("name") or "").lower())
        if m:
            c.update(m)
    containers = {
        "interval_s":    cont_cfg.get("interval_s", CONTAINER_DEFAULT_INTERVAL),
        "max_per_cycle": cont_cfg.get("max_per_cycle", CONTAINER_DEFAULT_CAP),
        "list":          cont_list,
    }
    wx_cfg = cfg.get("weather", {})
    with _LOCK:
        wx = dict(_WEATHER_STATE)
    weather = {
        "enabled": bool(wx_cfg.get("enabled")),
        "unit":    wx_cfg.get("unit", "c"),
        "label":   wx_cfg.get("label", ""),
        "ok":      wx.get("ok", False),
        "temp":    wx.get("temp"),
        "feels":   wx.get("feels"),
        "hi":      wx.get("hi"),
        "lo":      wx.get("lo"),
        "humidity": wx.get("humidity"),
        "wind":    wx.get("wind"),
        "code":    wx.get("code"),
        "text":    wx.get("text"),
        "icon":    wx.get("icon"),
        "ts":      wx.get("ts"),
    }
    if fast is None:
        return {"loading": True, "containers": containers, "weather": weather}
    out = dict(fast)
    out["procs_top"] = procs
    out["net"] = {**out["net"], "ping": ping}
    out["gpu"] = gpu
    out["disks"] = disks
    out["containers"] = containers
    out["weather"] = weather
    return out


# ── HTTP ─────────────────────────────────────────────────────────────
class Server(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        # A browser cancelling a request mid-reply is normal, not an error.
        if not isinstance(sys.exc_info()[1], ConnectionError):
            super().handle_error(request, client_address)


class Handler(BaseHTTPRequestHandler):
    # Keep connections open: the dashboard polls up to 10 times a second,
    # and HTTP/1.0 costs a new socket and a new thread for every poll.
    protocol_version = "HTTP/1.1"
    timeout = 65                         # drop idle connections
    wbufsize = -1                        # headers + body leave in one write
    disable_nagle_algorithm = True

    def log_message(self, *_):
        pass

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if self.close_connection:
            self.send_header("Connection", "close")
        super().end_headers()

    def _api_guard(self) -> bool:
        """Refuse /api/* for hostnames we don't know (DNS-rebinding defence)."""
        if _host_allowed(self.headers.get("Host", "")):
            return True
        self._send_json(403, {"error": "vigosk: this hostname is not allowed. Browse via an IP address, "
                                       "or add the name to VIGOSK_ALLOWED_HOSTS."})
        return False

    def do_GET(self):
        if self.headers.get("Content-Length") or self.headers.get("Transfer-Encoding"):
            self.close_connection = True     # we never read a GET body
        u = urlsplit(self.path)
        path = u.path
        if path in ("/", "/index.html"):
            try:
                body = INDEX.read_bytes()
            except FileNotFoundError:
                self.send_error(404, "index.html missing")
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", _CSP)
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path.startswith("/api/") and not self._api_guard():
            return
        if path == "/api/fleet":
            self._send_json(200, _fleet_payload("hist=1" in (u.query or "")))
            return
        if path == "/api/procs":
            self._send_json(200, _procs_payload("all=1" in (u.query or "")))
            return
        if path == "/api/threats":
            self._send_json(200, _threats_payload(u.query or ""))
            return
        if path == "/api/crew":
            with _CREW_LOCK:
                self._send_json(200, _crew_load())
            return
        if path == "/api/services":
            self._send_json(200, _services_payload())
            return
        if path == "/api/stats":
            body = json.dumps(snapshot()).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/api/config":
            self._send_json(200, _get_config())
            return
        static = STATIC_FILES.get(path)
        if static is not None:
            fs_path, ctype = static
            try:
                body = fs_path.read_bytes()
            except FileNotFoundError:
                self.send_error(404, f"{path} missing")
                return
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_error(404)

    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        # Some refusals below leave the body unread, and leftover bytes would
        # be parsed as the next request. Writes are rare: always close.
        self.close_connection = True
        path = urlsplit(self.path).path
        if path not in ("/api/config", "/api/crew"):
            self.send_error(404)
            return
        if not self._api_guard():
            return
        # CSRF: only same-origin JSON writes. Cross-site pages can't send
        # application/json without a CORS preflight, which we never grant.
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        origin = self.headers.get("Origin")
        if ctype != "application/json" or (
                origin and _host_only(urlsplit(origin).netloc) != _host_only(self.headers.get("Host", ""))):
            self._send_json(403, {"error": "cross-origin or non-JSON config writes are refused"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length > 64 * 1024:           # guard against oversized bodies
                self._send_json(413, {"error": "payload too large"})
                return
            raw = self.rfile.read(length) if length else b"{}"
            parsed = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            self._send_json(400, {"error": "invalid JSON"})
            return
        if path == "/api/crew":
            room = str(parsed.get("room") or "").strip()[:32] if isinstance(parsed, dict) else ""
            workers = _crew_workers(parsed.get("workers")) if room else []
            if not workers:
                self._send_json(400, {"error": "room and workers required"})
            else:
                self._send_json(200, {"saved": _crew_save(room, workers)})
            return
        global _CONFIG
        clean = _sanitize_config(parsed)
        with _CONFIG_LOCK:
            _CONFIG = clean
        if not _save_config(clean):
            # Applied for this run, but it won't survive a restart — say so.
            self._send_json(500, {"error": "config applied but could not be saved to disk", **clean})
            return
        # Echo back the sanitized config so the UI can reconcile (e.g. an
        # invalid host the user typed was dropped server-side).
        self._send_json(200, clean)


def main():
    _load_config()
    threading.Thread(target=_fast_loop, name="fast-sampler", daemon=True).start()
    threading.Thread(target=_proc_loop, name="proc-sampler", daemon=True).start()
    threading.Thread(target=_ping_loop, name="ping-sampler", daemon=True).start()
    threading.Thread(target=_gpu_loop,  name="gpu-sampler",  daemon=True).start()
    threading.Thread(target=_container_loop, name="container-sampler", daemon=True).start()
    threading.Thread(target=_weather_loop, name="weather-sampler", daemon=True).start()
    threading.Thread(target=_services_loop, name="services-sampler", daemon=True).start()
    host = os.environ.get("VIGOSK_HOST", "127.0.0.1").strip() or "127.0.0.1"
    try:
        port = int(os.environ.get("VIGOSK_PORT", "8765"))
    except ValueError:
        port = 8765
    addr = (host, port)
    srv = Server(addr, Handler)
    print(f"vigosk metrics server listening on http://{addr[0]}:{addr[1]}")
    srv.serve_forever()


if __name__ == "__main__":
    main()
