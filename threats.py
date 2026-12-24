"""Live attack-origin feed for the AMBIENT layout's THREATS scene.

Two sources, both opt-in via config `threats.enabled`:

  • blocklist.de — IPs that honeypots and real servers around the world
    reported for attacks in the last few minutes, split by service
    (ssh / mail / web / bots). Keyless, polled every POLL_S.
  • fail2ban — bans on *this* machine, tailed from its log. These are
    attacks against you, so the UI draws them landing on "home".

IPs are geolocated to a city and state/province with the free DB-IP "IP
to City Lite" database (CC BY 4.0, ~85 MB download, refreshed monthly).
A child process compiles it into a compact index in the cache dir, which
is then memory-mapped so lookups cost almost no RAM. Until that index
exists (or if it can't be built) the small country database places IPs on
their country's label point instead. Only positions rounded to 0.1°, the
region name and a /24-masked address ever leave this module.

Like the fleet collector, the loop is lazy: it starts on the first
/api/threats request and parks after IDLE_S without one, so nobody who
never opens the scene pays for it (or makes any outbound request).
"""
import array
import bisect
import collections
import concurrent.futures
import csv
import gzip
import io
import ipaddress
import json
import mmap
import os
import re
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CENTROIDS = json.loads((ROOT / "assets" / "country-centroids.json").read_text())

BLOCKLIST_URL = "https://api.blocklist.de/getlast.php"
DBIP_URL = "https://download.db-ip.com/free/dbip-country-lite-{ym}.csv.gz"
DBIP_CITY_URL = "https://download.db-ip.com/free/dbip-city-lite-{ym}.csv.gz"
F2B_LOG = os.environ.get("VIGOSK_F2B_LOG", "").strip() or "/var/log/fail2ban.log"

POLL_S = 180            # blocklist.de poll period (6 small requests each)
WINDOW_S = POLL_S + 60  # overlap so nothing falls between polls
SEED_S = 900            # first poll looks further back so the map starts busy
IDLE_S = 180            # park the loop after this long without a viewer
F2B_S = 10              # fail2ban log tail period
DEDUPE_S = 1800         # same IP + kind won't repeat within this window
RING = 3000             # events kept for late joiners / since= catch-up
MAX_BYTES = 2 * 1024 * 1024        # per blocklist response
DB_MAX_BYTES = 40 * 1024 * 1024    # DB-IP gz download cap
DB_MAX_AGE = 35 * 86400
CITY_MAX_BYTES = 200 * 1024 * 1024  # DB-IP city gz download cap
CITY_RETRY_S = 6 * 3600             # wait this long after a failed city build
TIMEOUT = 15

# Service lists to pull. "all" catches whatever the named lists don't.
SERVICES = (("ssh", "ssh"), ("mail", "mail"), ("imap", "mail"),
            ("apache", "web"), ("bots", "bot"), ("all", "other"))


def _cache_dir() -> Path:
    env = os.environ.get("VIGOSK_CACHE", "").strip()
    if env:
        return Path(env)
    if os.geteuid() == 0:
        return Path("/var/cache/vigosk")
    base = os.environ.get("XDG_CACHE_HOME", "").strip() or os.path.expanduser("~/.cache")
    return Path(base) / "vigosk"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    # Same posture as the weather fetch: fixed hosts only, never follow.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_TLS = ssl.create_default_context()
_TLS.minimum_version = ssl.TLSVersion.TLSv1_2
_OPENER = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=_TLS))
_UA = {"User-Agent": "vigosk/1.0 (+https://github.com/gabegaglio/vigosk)"}


def _get(url: str, prefix: str, cap: int) -> bytes | None:
    if not url.startswith(prefix):
        return None
    try:
        with _OPENER.open(urllib.request.Request(url, headers=_UA), timeout=TIMEOUT) as r:
            if not r.geturl().startswith(prefix) or getattr(r, "status", 200) != 200:
                return None
            body = r.read(cap + 1)
            return None if len(body) > cap else body
    except Exception:
        return None


def _download(url: str, prefix: str, cap: int, dest: Path) -> bool:
    """Like _get, but streamed to disk for files too big to hold in RAM."""
    if not url.startswith(prefix):
        return False
    try:
        with _OPENER.open(urllib.request.Request(url, headers=_UA), timeout=TIMEOUT) as r, \
                open(dest, "wb") as f:
            if not r.geturl().startswith(prefix) or getattr(r, "status", 200) != 200:
                return False
            n = 0
            while chunk := r.read(256 * 1024):
                n += len(chunk)
                if n > cap:
                    return False
                f.write(chunk)
        return n > 0
    except Exception:
        return False


def _db_months() -> list[str]:
    # This month's file appears a day or two in; fall back to last month's.
    t = time.gmtime()
    prev = (t.tm_year, t.tm_mon - 1) if t.tm_mon > 1 else (t.tm_year - 1, 12)
    return [f"{y}-{m:02d}" for y, m in ((t.tm_year, t.tm_mon), prev)]


# ── Geolocation ──────────────────────────────────────────────────────
class _GeoDB:
    """IPv4 → ISO country via DB-IP Lite ranges and a bisect lookup."""

    def __init__(self):
        self.starts = array.array("L")
        self.ends = array.array("L")
        self.cc = array.array("H")
        self.codes: list[str] = []
        self.ready = False

    def lookup(self, ip: str) -> str | None:
        if not self.ready:
            return None
        try:
            n = int(ipaddress.IPv4Address(ip))
        except ValueError:
            return None
        i = bisect.bisect_right(self.starts, n) - 1
        if i < 0 or n > self.ends[i]:
            return None
        return self.codes[self.cc[i]]

    def load(self, path: Path) -> bool:
        starts, ends, cc = array.array("L"), array.array("L"), array.array("H")
        idx: dict[str, int] = {}
        codes: list[str] = []
        try:
            with gzip.open(path, "rt", newline="") as f:
                for row in csv.reader(f):
                    if len(row) < 3 or ":" in row[0]:
                        continue
                    code = row[2]
                    if code not in idx:
                        idx[code] = len(codes)
                        codes.append(code)
                    starts.append(int(ipaddress.IPv4Address(row[0])))
                    ends.append(int(ipaddress.IPv4Address(row[1])))
                    cc.append(idx[code])
        except Exception as e:
            print(f"[threats] geo db unreadable: {e}", flush=True)
            return False
        if len(starts) < 1000:
            return False
        self.starts, self.ends, self.cc, self.codes = starts, ends, cc, codes
        self.ready = True
        return True

    def ensure(self) -> None:
        d = _cache_dir()
        path = d / "dbip-country-lite.csv.gz"
        fresh = path.exists() and time.time() - path.stat().st_mtime < DB_MAX_AGE
        if not fresh:
            d.mkdir(parents=True, exist_ok=True)
            for ym in _db_months():
                body = _get(DBIP_URL.format(ym=ym),
                            "https://download.db-ip.com/free/", DB_MAX_BYTES)
                if body and body[:2] == b"\x1f\x8b":
                    tmp = path.with_suffix(".tmp")
                    tmp.write_bytes(body)
                    os.replace(tmp, path)
                    self.ready = False
                    break
        if not self.ready and path.exists():
            self.load(path)


CITY_MAGIC = b"VGCITY1\0"
CITY_HEAD = struct.Struct("=8sII")   # magic, ranges, byte length of the JSON place names


def _build_city_index(src: Path, dst: Path) -> int:
    """Compile the city CSV into sorted arrays: starts, ends (u32), lat,
    lon (i16, tenths of a degree), place id (u16), then [[cc, region]…]."""
    starts, ends = array.array("I"), array.array("I")
    lats, lons, pid = array.array("h"), array.array("h"), array.array("H")
    ids: dict[tuple, int] = {}
    last = None
    with gzip.open(src, "rt", encoding="utf-8", newline="") as f:
        for row in csv.reader(f):
            if len(row) < 8 or ":" in row[0]:
                continue
            a, b = int(ipaddress.IPv4Address(row[0])), int(ipaddress.IPv4Address(row[1]))
            try:
                la, lo = round(float(row[6]) * 10), round(float(row[7]) * 10)
            except ValueError:
                continue
            if not (-900 <= la <= 900 and -1800 <= lo <= 1800):
                continue
            place = (row[3][:2], row[4][:48])
            i = ids.setdefault(place, len(ids))
            rec = (i, la, lo)
            if rec == last and a == ends[-1] + 1:   # same spot, next block
                ends[-1] = b
                continue
            last = rec
            starts.append(a); ends.append(b); lats.append(la); lons.append(lo); pid.append(i)
    if len(starts) < 10000:
        raise ValueError(f"only {len(starts)} ranges")
    if any(starts[i] <= ends[i - 1] for i in range(1, len(starts))):
        raise ValueError("ranges are not sorted")
    names = json.dumps(list(ids)).encode()
    tmp = dst.with_suffix(".tmp")
    with open(tmp, "wb") as f:
        f.write(CITY_HEAD.pack(CITY_MAGIC, len(starts), len(names)))
        for arr in (starts, ends, lats, lons, pid):
            arr.tofile(f)
        f.write(names)
    os.replace(tmp, dst)
    return len(starts)


class _CityDB:
    """IPv4 → (country, region, lat, lon) from the memory-mapped index."""

    def __init__(self):
        self.idx = None        # (starts, ends, lats, lons, pid, places)
        self.next_try = 0.0

    def lookup(self, ip: str) -> tuple | None:
        idx = self.idx
        if idx is None:
            return None
        try:
            n = int(ipaddress.IPv4Address(ip))
        except ValueError:
            return None
        starts, ends, lats, lons, pid, places = idx
        i = bisect.bisect_right(starts, n) - 1
        if i < 0 or n > ends[i]:
            return None
        cc, region = places[pid[i]]
        lat, lon = lats[i] / 10, lons[i] / 10
        if cc not in CENTROIDS or (lat == 0 and lon == 0):
            return None
        return cc, region, lat, lon

    def load(self, path: Path) -> bool:
        try:
            with open(path, "rb") as f:
                mm = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
            magic, n, nlen = CITY_HEAD.unpack_from(mm)
            if magic != CITY_MAGIC or len(mm) != CITY_HEAD.size + n * 14 + nlen:
                raise ValueError("bad index")
            view, pos, cols = memoryview(mm), CITY_HEAD.size, []
            for code, size in (("I", 4), ("I", 4), ("h", 2), ("h", 2), ("H", 2)):
                cols.append(view[pos:pos + n * size].cast(code))
                pos += n * size
            self.idx = (*cols, json.loads(mm[pos:]))
            return True
        except Exception as e:
            print(f"[threats] city index unreadable: {e}", flush=True)
            return False

    def ensure(self) -> None:
        """Load the index; (re)build it in the background when missing or old."""
        path = _cache_dir() / "dbip-city-lite.idx"
        exists = path.exists()
        if self.idx is None and exists:
            exists = self.load(path)
        fresh = exists and time.time() - path.stat().st_mtime < DB_MAX_AGE
        if not fresh and time.time() >= self.next_try:
            self.next_try = time.time() + CITY_RETRY_S
            threading.Thread(target=self._refresh, args=(path,), name="threat-geo", daemon=True).start()

    def _refresh(self, path: Path) -> None:
        gz = path.with_suffix(".csv.gz")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            if not any(_download(DBIP_CITY_URL.format(ym=ym), "https://download.db-ip.com/free/",
                                 CITY_MAX_BYTES, gz) for ym in _db_months()):
                print("[threats] city database download failed; using countries", flush=True)
                return
            # Parsing millions of rows would stall the samplers (GIL), so
            # it happens in a low-priority child.
            r = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--build-city", str(gz), str(path)],
                               preexec_fn=lambda: os.nice(15), timeout=900, capture_output=True, text=True)
            if r.returncode:
                print(f"[threats] city index build failed: {r.stderr.strip()[-300:]}", flush=True)
                return
            self.load(path)
        except Exception as e:
            print(f"[threats] city index: {e}", flush=True)
        finally:
            gz.unlink(missing_ok=True)


# ── Feed state ───────────────────────────────────────────────────────
_LOCK = threading.Lock()
_STATE = {
    "running": False, "last_req": 0.0, "seq": 0,
    "events": collections.deque(maxlen=RING),
    "sources": {
        "blocklist": {"ok": None, "ts": 0.0, "n": 0},
        "fail2ban": {"ok": None, "ts": 0.0, "n": 0},
        "geo": {"ok": None, "ts": 0.0},
    },
}
_GEO = _GeoDB()
_CITY = _CityDB()
_SEEN: dict[tuple, float] = {}
_IP_RE = re.compile(r"^[0-9]{1,3}(\.[0-9]{1,3}){3}$")
_F2B_RE = re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d).*\[([\w.-]+)\]\s+Ban\s+([0-9.]+)\s*$")


def _mask(ip: str) -> str:
    return ip.rsplit(".", 1)[0] + ".x"


def _push(ip: str, kind: str, local: bool, jail: str = "", ts: float | None = None) -> bool:
    now = time.time()
    key = (ip, kind)
    if _SEEN.get(key, 0) > now - DEDUPE_S:
        return False
    hit = _CITY.lookup(ip)
    if hit:
        cc, region, *pos = hit
    else:
        cc, region = _GEO.lookup(ip), ""
        pos = CENTROIDS.get(cc or "")
        if not pos:
            return False
    _SEEN[key] = now
    with _LOCK:
        _STATE["seq"] += 1
        _STATE["events"].append({
            "id": _STATE["seq"], "t": round(ts or now, 1), "ip": _mask(ip), "cc": cc,
            "rg": region, "lat": pos[0], "lon": pos[1], "kind": kind, "local": local, "jail": jail,
        })
    return True


def _poll_blocklist(window: int) -> None:
    seen_ip: set[str] = set()
    n = ok = 0
    batch: list[tuple[str, str]] = []
    # The six small lists are fetched together (one round-trip of wait
    # instead of six, so the map fills within a couple of seconds), then
    # read in SERVICES order so "all" only adds what the named lists missed.
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(SERVICES)) as pool:
        bodies = list(pool.map(lambda sv: _get(f"{BLOCKLIST_URL}?time={int(window)}&service={sv[0]}",
                                               BLOCKLIST_URL + "?", MAX_BYTES), SERVICES))
    for (svc, kind), body in zip(SERVICES, bodies):
        if body is None:
            continue
        ok += 1
        for line in body.decode("ascii", "ignore").splitlines():
            ip = line.strip()
            if not _IP_RE.match(ip) or ip in seen_ip:
                continue
            seen_ip.add(ip)
            batch.append((ip, kind))
    # Interleave kinds so the UI's drip-feed doesn't play one colour at a time.
    batch.sort(key=lambda b: hash(b[0]))
    for ip, kind in batch:
        n += _push(ip, kind, False)
    with _LOCK:
        s = _STATE["sources"]["blocklist"]
        s["ok"] = ok > 0
        if ok:
            s["ts"] = time.time()
            s["n"] = n


class _F2BTail:
    def __init__(self):
        self.ino = None
        self.pos = 0

    def poll(self, first: bool) -> None:
        try:
            st = os.stat(F2B_LOG)
        except OSError:
            with _LOCK:
                _STATE["sources"]["fail2ban"]["ok"] = False
            return
        if st.st_ino != self.ino or st.st_size < self.pos:
            self.ino, self.pos = st.st_ino, 0           # new / rotated log
        if first:
            self.pos = max(0, st.st_size - 64 * 1024)   # recent history only
        n = 0
        with open(F2B_LOG, "rb") as f:
            f.seek(self.pos)
            chunk = f.read(512 * 1024)
            self.pos += len(chunk)
        for line in chunk.decode("utf-8", "ignore").splitlines():
            m = _F2B_RE.match(line)
            if not m:
                continue
            try:
                ts = time.mktime(time.strptime(m.group(1), "%Y-%m-%d %H:%M:%S"))
            except ValueError:
                ts = None
            n += _push(m.group(3), "local", True, m.group(2)[:24], ts)
        with _LOCK:
            s = _STATE["sources"]["fail2ban"]
            s["ok"] = True
            s["ts"] = time.time()
            s["n"] += n


def _loop() -> None:
    tail = _F2BTail()
    next_bl = 0.0
    first = True
    while True:
        with _LOCK:
            if time.time() - _STATE["last_req"] > IDLE_S:
                _STATE["running"] = False
                return
        try:
            _CITY.ensure()
            if not _GEO.ready or first:
                _GEO.ensure()
                with _LOCK:
                    _STATE["sources"]["geo"] = {"ok": _GEO.ready, "ts": time.time()}
            if _GEO.ready:
                if time.time() >= next_bl:
                    _poll_blocklist(SEED_S if first else WINDOW_S)
                    next_bl = time.time() + POLL_S
                tail.poll(first)
                first = False
                cutoff = time.time() - DEDUPE_S
                for k in [k for k, v in _SEEN.items() if v < cutoff]:
                    del _SEEN[k]
        except Exception as e:
            print(f"[threats] {e}", flush=True)
        time.sleep(F2B_S if _GEO.ready else 60)


def payload(enabled: bool, since: int, home: dict | None) -> dict:
    """Body for GET /api/threats. Starts the collector on demand."""
    if not enabled:
        return {"enabled": False, "home": home}
    now = time.time()
    with _LOCK:
        _STATE["last_req"] = now
        if not _STATE["running"]:
            _STATE["running"] = True
            threading.Thread(target=_loop, name="threat-feed", daemon=True).start()
        evs = _STATE["events"]
        if since <= 0 or since > _STATE["seq"]:
            new = list(evs)[-150:]
        else:
            new = [e for e in evs if e["id"] > since][-600:]
        hour = [e for e in evs if e["t"] > now - 3600]
        by_cc = collections.Counter(e["cc"] for e in hour)
        by_kind = collections.Counter(e["kind"] for e in hour)
        return {
            "enabled": True,
            "seq": _STATE["seq"],
            "events": new,
            "poll_s": POLL_S,
            "home": home,
            "stats": {
                "hour": len(hour),
                "top": by_cc.most_common(6),
                "kinds": dict(by_kind),
            },
            "sources": json.loads(json.dumps(_STATE["sources"])),
            "attribution": "IP geolocation by DB-IP · reports by blocklist.de",
        }


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--build-city":
        print(_build_city_index(Path(sys.argv[2]), Path(sys.argv[3])), "ranges")
    else:
        sys.exit("usage: threats.py --build-city SRC.csv.gz DST.idx")
