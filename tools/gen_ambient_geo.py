#!/usr/bin/env python3
"""Regenerate the AMBIENT layout's geography assets.

  static/ambient-map.js          dot-matrix land mask for the THREATS scene
  static/ambient-map-detail.js   8× finer mask + country borders for zooming in
  assets/country-centroids.json  ISO-3166 alpha-2 → [lat, lon] label points

Both come from Natural Earth (public domain). Usage:

  curl -O https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_land.geojson
  curl -O https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson
  curl -O https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_boundary_lines_land.geojson
  python3 tools/gen_ambient_geo.py ne_50m_land.geojson ne_50m_admin_0_countries.geojson ne_50m_admin_0_boundary_lines_land.geojson

1:50m land + 3×3 sub-samples per dot keep small islands (Faroes,
Shetland) and the far north (northern Greenland, Franz Josef Land).
"""
import base64
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COLS = 200                  # 1.8° per dot
LAT_N, LAT_S = 84.6, -57.0  # everything but Antarctica (N Greenland ≈ 83.6°N, Cape Horn ≈ 56°S)
STEP = 360.0 / COLS
ROWS = round((LAT_N - LAT_S) / STEP + 0.5)  # round up: never drop the south edge
LAT_S = LAT_N - ROWS * STEP                   # exact, so the page's projection matches the grid

DETAIL = 8                                    # detail grid = this many dots per coarse dot (0.225°)


def _rings(geom):
    if geom["type"] == "Polygon":
        yield from geom["coordinates"]
    elif geom["type"] == "MultiPolygon":
        for poly in geom["coordinates"]:
            yield from poly


def _spans(path, ys):
    """Land as [(x0, x1), …] along each latitude in `ys` (descending,
    evenly spaced). Even-odd, so holes (Caspian) stay water."""
    step = ys[0] - ys[1]
    cuts = [[] for _ in ys]
    for f in json.loads(Path(path).read_text())["features"]:
        for ring in _rings(f["geometry"]):
            pts = [p[:2] for p in ring]
            for (xa, ya), (xb, yb) in zip(pts, pts[1:] + pts[:1]):
                if ya == yb:
                    continue
                r0 = max(0, int((ys[0] - max(ya, yb)) / step) - 1)
                r1 = min(len(ys) - 1, int((ys[0] - min(ya, yb)) / step) + 1)
                for r in range(r0, r1 + 1):
                    y = ys[r]
                    if (ya > y) != (yb > y):
                        cuts[r].append(xa + (xb - xa) * (y - ya) / (yb - ya))
    for xs in cuts:
        xs.sort()
    return [list(zip(xs[::2], xs[1::2])) for xs in cuts]


def land_mask(path):
    """Coarse mask: a dot is land if any of its 3×3 sub-samples is, so
    small/thin islands (Faroes, Japan, NZ) register."""
    bits = bytearray((COLS * ROWS + 7) // 8)
    for sy in (0.2, 0.5, 0.8):
        for row, spans in enumerate(_spans(path, [LAT_N - (r + sy) * STEP for r in range(ROWS)])):
            for a, b in spans:
                for col in range(max(0, int((a + 180) / STEP) - 1), min(COLS, int((b + 180) / STEP) + 2)):
                    if any(a < -180.0 + (col + sx) * STEP < b for sx in (0.2, 0.5, 0.8)):
                        k = row * COLS + col
                        bits[k >> 3] |= 1 << (k & 7)
    return bits


def detail_mask(path):
    """Fine mask, sampled at dot centres."""
    cols, rows, step = COLS * DETAIL, ROWS * DETAIL, STEP / DETAIL
    bits = bytearray((cols * rows + 7) // 8)
    for row, spans in enumerate(_spans(path, [LAT_N - (r + 0.5) * step for r in range(rows)])):
        for a, b in spans:
            for col in range(max(0, math.ceil((a + 180) / step - 0.5)), min(cols, math.ceil((b + 180) / step - 0.5))):
                k = row * cols + col
                bits[k >> 3] |= 1 << (k & 7)
    return bits


def borders(path):
    """Polylines in 0.05° steps: [lon, lat, dlon, dlat, …]."""
    out = []
    for f in json.loads(Path(path).read_text())["features"]:
        g = f["geometry"]
        for line in ([g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]):
            flat, last = [], None
            for p in line:
                q = (round(p[0] * 20), round(p[1] * 20))
                if q == last:
                    continue
                flat += q if last is None else (q[0] - last[0], q[1] - last[1])
                last = q
            if len(flat) >= 4:
                out.append(flat)
    return out


def centroids(path):
    out = {}
    for f in json.loads(Path(path).read_text())["features"]:
        p = f["properties"]
        cc = p.get("ISO_A2_EH") or p.get("ISO_A2")
        if not cc or len(cc) != 2 or cc == "-9" or cc in out:
            continue
        out[cc] = [round(p["LABEL_Y"], 2), round(p["LABEL_X"], 2)]
    return dict(sorted(out.items()))


def main():
    land, adm, lines = sys.argv[1:4]
    bits = land_mask(land)
    js = (
        "\"use strict\";\n"
        "// Generated by tools/gen_ambient_geo.py from Natural Earth 1:50m land\n"
        "// (public domain). Equirectangular dot grid, row-major, LSB-first bits.\n"
        f"window.VIGOSK_WORLD = {{ cols: {COLS}, rows: {ROWS}, latN: {LAT_N}, latS: {round(LAT_S, 4)},\n"
        f"  bits: \"{base64.b64encode(bytes(bits)).decode()}\" }};\n"
    )
    (ROOT / "static" / "ambient-map.js").write_text(js)
    (ROOT / "static" / "ambient-map-detail.js").write_text(
        "\"use strict\";\n"
        "// Generated by tools/gen_ambient_geo.py from Natural Earth 1:50m (public\n"
        "// domain). Loaded by THREATS for zooming: same grid as ambient-map.js at\n"
        f"// {DETAIL}x the resolution, plus delta-coded country borders in 0.05 degree steps.\n"
        f"window.VIGOSK_WORLD_DETAIL = {{ scale: {DETAIL},\n"
        f"  bits: \"{base64.b64encode(bytes(detail_mask(land))).decode()}\",\n"
        f"  borders: {json.dumps(borders(lines), separators=(',', ':'))} }};\n")
    c = centroids(adm)
    (ROOT / "assets" / "country-centroids.json").write_text(
        json.dumps(c, separators=(",", ":")) + "\n")
    print(f"map {COLS}x{ROWS} ({sum(bin(b).count('1') for b in bits)} land dots), {len(c)} centroids")


if __name__ == "__main__":
    main()
