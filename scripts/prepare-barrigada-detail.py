#!/usr/bin/env python3
"""
Offline preparation for the Barrigada Heights street view (p1.03).

Reads four public inputs and the verified p1.09 survey surfaces. See
docs/DETAIL_DATA.md for the exact URLs and queries. Writes:

  public/data/barrigada-detail.json   roads, building solids, junctions, metadata
  public/data/barrigada-ground.bin    Uint16 ground heights (centimetres above a base)

Everything stays in EPSG:8693 (NAD83(MA11) / UTM zone 55N) metres. The NOAA DEM and
both query results are already in EPSG:8693, so no horizontal reprojection happens.
Heights are GUVD04 (Geoid12B) metres from the NOAA DEM.

Only the Python 3.10+ standard library is used. Raw inputs are never committed.

Usage:
  python3 scripts/prepare-barrigada-detail.py DEM.tif roads6.json roads8.json structures.json [survey-surfaces.json]
"""

from __future__ import annotations

from collections import Counter
import base64
import hashlib
import json
import math
import pathlib
import struct
import sys
import zlib

# Approved sample: Barrigada Heights 500 m x 750 m area (EPSG:8693),
# extending 250 m south of NOAA lidar tile 20200123_264000e_1492500n.
MIN_E, MAX_E = 264000.0, 264500.0
MIN_N, MAX_N = 1491750.0, 1492500.0
ORIGIN_E, ORIGIN_N = 264250.0, 1492125.0

# Detail ground: 1 m posts at integer coordinates, 501 x 751.
DETAIL_STEP = 1.0
DETAIL_COLS = 501
DETAIL_ROWS = 751
# Backdrop ground: 10 m posts over a 1.5 km x 1.75 km area centred on the sample (500 m margin).
BACK_MIN_E, BACK_MIN_N = 263500.0, 1491250.0
BACK_STEP = 10.0
BACK_COLS = 151
BACK_ROWS = 176

NODATA = -999999.0

# Plain solids. Heights are estimates: the sources give no building heights.
STOREY_M = 3.2
PARAPET_M = 0.4
LARGE_FOOTPRINT_M2 = 600.0
# Buildings sink below the lowest ground under them so none float on a slope.
FOUNDATION_M = 0.6

# Walker clearance used for the road corridor check (matches src/detail/walkModel.ts).
WALKER_RADIUS_M = 0.35
MIN_CORRIDOR_CLEARANCE_M = 1.0

ROAD_WIDTHS = {"S1200": 7.2, "S1400": 5.6}


# --------------------------------------------------------------------------------------
# GeoTIFF (LZW, float32, tiled, PixelIsPoint) reader using only the standard library.
# --------------------------------------------------------------------------------------


def lzw_decode(data: bytes) -> bytes:
    out = bytearray()
    table: list[bytes] = []

    def reset() -> None:
        table.clear()
        table.extend(bytes([i]) for i in range(256))
        table.append(b"")  # 256 clear
        table.append(b"")  # 257 end of information

    reset()
    bit_pos = 0
    n_bits = 9
    total_bits = len(data) * 8
    prev: bytes | None = None
    while bit_pos + n_bits <= total_bits:
        byte_index = bit_pos >> 3
        chunk = int.from_bytes(data[byte_index:byte_index + 3].ljust(3, b"\0"), "big")
        code = (chunk >> (24 - (bit_pos & 7) - n_bits)) & ((1 << n_bits) - 1)
        bit_pos += n_bits
        if code == 256:
            reset()
            n_bits = 9
            prev = None
            continue
        if code == 257:
            break
        if prev is None:
            entry = table[code]
            out += entry
            prev = entry
            continue
        if code < len(table):
            entry = table[code]
            table.append(prev + entry[:1])
        else:
            entry = prev + prev[:1]
            table.append(entry)
        out += entry
        prev = entry
        # TIFF LZW uses "early change": widen one code before the table fills.
        if len(table) + 1 >= (1 << n_bits) and n_bits < 12:
            n_bits += 1
    return bytes(out)


class GeoTiff:
    def __init__(self, path: pathlib.Path):
        self.f = path.open("rb")
        head = self.f.read(8)
        if head[:2] != b"II" or struct.unpack("<H", head[2:4])[0] != 42:
            raise ValueError("Expected a little-endian classic TIFF")
        (ifd,) = struct.unpack("<I", head[4:8])
        self.tags = self._read_ifd(ifd)
        self.width = self._scalar(256)
        self.height = self._scalar(257)
        if self._scalar(258) != 32 or self._scalar(339) != 3:
            raise ValueError("Expected float32 samples")
        if self._scalar(259) != 5:
            raise ValueError("Expected LZW compression")
        if 317 in self.tags and self._scalar(317) != 1:
            raise ValueError("Predictor is not supported")
        self.tile_w = self._scalar(322)
        self.tile_h = self._scalar(323)
        self.offsets = self._values(324)
        self.counts = self._values(325)
        scale = self._doubles(33550)
        tie = self._doubles(33922)
        keys = self._values(34735)
        if scale[0] != 1.0 or scale[1] != 1.0:
            raise ValueError("Expected 1 m pixels")
        geokeys = {keys[i]: keys[i + 3] for i in range(4, len(keys), 4)}
        if geokeys.get(3072) != 8693:
            raise ValueError("Expected EPSG:8693 projected CRS")
        if geokeys.get(1025) != 2:
            raise ValueError("Expected PixelIsPoint raster type")
        # Pixel (col, row) centre = (tie_e + col, tie_n - row).
        self.tie_e = tie[3] - tie[0]
        self.tie_n = tie[4] + tie[1]
        self.tiles_across = math.ceil(self.width / self.tile_w)
        self._cache: dict[int, tuple[float, ...]] = {}

    def _read_ifd(self, offset: int) -> dict[int, tuple[int, int, bytes]]:
        self.f.seek(offset)
        (count,) = struct.unpack("<H", self.f.read(2))
        tags = {}
        for _ in range(count):
            tag, typ, n = struct.unpack("<HHI", self.f.read(8))
            raw = self.f.read(4)
            tags[tag] = (typ, n, raw)
        return tags

    def _payload(self, tag: int) -> tuple[int, int, bytes]:
        typ, n, raw = self.tags[tag]
        size = {2: 1, 3: 2, 4: 4, 5: 8, 12: 8}[typ] * n
        if size <= 4:
            return typ, n, raw[:size]
        (off,) = struct.unpack("<I", raw)
        here = self.f.tell()
        self.f.seek(off)
        data = self.f.read(size)
        self.f.seek(here)
        return typ, n, data

    def _values(self, tag: int) -> tuple[int, ...]:
        typ, n, data = self._payload(tag)
        fmt = {3: "H", 4: "I"}[typ]
        return struct.unpack(f"<{n}{fmt}", data)

    def _scalar(self, tag: int) -> int:
        return self._values(tag)[0]

    def _doubles(self, tag: int) -> tuple[float, ...]:
        _, n, data = self._payload(tag)
        return struct.unpack(f"<{n}d", data)

    def _tile(self, index: int) -> tuple[float, ...]:
        if index not in self._cache:
            self.f.seek(self.offsets[index])
            raw = lzw_decode(self.f.read(self.counts[index]))
            expected = self.tile_w * self.tile_h * 4
            if len(raw) < expected:
                raise ValueError(f"Tile {index} decoded to {len(raw)} bytes, expected {expected}")
            self._cache[index] = struct.unpack(f"<{self.tile_w * self.tile_h}f", raw[:expected])
        return self._cache[index]

    def pixel(self, col: int, row: int) -> float:
        col = min(max(col, 0), self.width - 1)
        row = min(max(row, 0), self.height - 1)
        tile = self._tile((row // self.tile_h) * self.tiles_across + col // self.tile_w)
        return tile[(row % self.tile_h) * self.tile_w + (col % self.tile_w)]

    def sample(self, e: float, n: float) -> float:
        """Bilinear ground height at (e, n); nodata neighbours are skipped."""
        fx = e - self.tie_e
        fy = self.tie_n - n
        c0 = math.floor(fx)
        r0 = math.floor(fy)
        tx = fx - c0
        ty = fy - r0
        total = 0.0
        weight = 0.0
        for dc, dr, w in ((0, 0, (1 - tx) * (1 - ty)), (1, 0, tx * (1 - ty)),
                          (0, 1, (1 - tx) * ty), (1, 1, tx * ty)):
            v = self.pixel(c0 + dc, r0 + dr)
            if v > NODATA / 2 and w > 0:
                total += v * w
                weight += w
        if weight == 0:
            raise ValueError(f"No ground at {e}, {n}")
        return total / weight


# --------------------------------------------------------------------------------------
# Geometry helpers
# --------------------------------------------------------------------------------------


def r1(v: float) -> float:
    return round(v * 10) / 10


def clip_segment(p, q, bounds=(MIN_E, MAX_E, MIN_N, MAX_N)):
    """Liang-Barsky clip of segment p-q to a rectangle."""
    west, east, south, north = bounds
    x0, y0 = p
    dx, dy = q[0] - x0, q[1] - y0
    t0, t1 = 0.0, 1.0
    for pp, qq in ((-dx, x0 - west), (dx, east - x0), (-dy, y0 - south), (dy, north - y0)):
        if pp == 0:
            if qq < 0:
                return None
            continue
        t = qq / pp
        if pp < 0:
            t0 = max(t0, t)
        else:
            t1 = min(t1, t)
        if t0 > t1:
            return None
    return (x0 + t0 * dx, y0 + t0 * dy), (x0 + t1 * dx, y0 + t1 * dy), t0 > 0, t1 < 1


def clip_path(path):
    """Clip a polyline to the square; returns list of pieces."""
    pieces = []
    current = []
    for p, q in zip(path, path[1:]):
        res = clip_segment(p, q)
        if res is None:
            if current:
                pieces.append(current)
                current = []
            continue
        a, b, entered, exited = res
        if not current or entered:
            if current:
                pieces.append(current)
            current = [a]
        current.append(b)
        if exited:
            pieces.append(current)
            current = []
    if current:
        pieces.append(current)
    out = []
    for piece in pieces:
        rounded = []
        for x, y in piece:
            pt = (r1(x), r1(y))
            if not rounded or rounded[-1] != pt:
                rounded.append(pt)
        if len(rounded) >= 2:
            out.append(rounded)
    return out


def path_length(path) -> float:
    return sum(math.dist(a, b) for a, b in zip(path, path[1:]))


def seg_dist(p, a, b) -> float:
    ax, ay = a
    bx, by = b
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2))
    return math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy)


def point_in_ring(p, ring) -> bool:
    x, y = p
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def ring_area(ring) -> float:
    s = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        s += x1 * y2 - x2 * y1
    return s / 2


def path_ring_distance(path, ring) -> float:
    best = math.inf
    for p in path:
        if point_in_ring(p, ring):
            return 0.0
    for a, b in zip(path, path[1:]):
        # Sample the centreline every 0.5 m against every edge.
        steps = max(1, int(math.dist(a, b) / 0.5))
        for k in range(steps + 1):
            t = k / steps
            p = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            if point_in_ring(p, ring):
                return 0.0
            for c, d in zip(ring, ring[1:] + ring[:1]):
                best = min(best, seg_dist(p, c, d))
    return best


# --------------------------------------------------------------------------------------
# Roads
# --------------------------------------------------------------------------------------


def display_name(raw: str | None) -> str | None:
    if raw is None:
        return None
    replacements = {
        "N Sabana Barrigada Dr": "N Sabana Barrigada Drive",
        "S Sabana Barrigada Dr": "S Sabana Barrigada Drive",
        "Lirio Ave": "Lirio Avenue",
        "Calachucha Ave": "Calachucha Avenue",
        "Old Coral Pit Rd": "Old Coral Pit Road",
        "Daua Ct": "Daua Court",
        "Puti Tai Nobio St": "Puti Tai Nobio Street",
        "US Army Jose S Perez St": "US Army Jose S Perez Street",
    }
    return replacements.get(raw, raw)


def prepare_roads(layer6: dict, layer8: dict):
    candidates = []
    for layer, data in ((6, layer6), (8, layer8)):
        wkid = data.get("spatialReference", {}).get("latestWkid")
        if wkid != 8693:
            raise ValueError(f"Layer {layer} is not EPSG:8693")
        for feature in data["features"]:
            attrs = feature["attributes"]
            for path in feature["geometry"]["paths"]:
                for piece in clip_path([tuple(p) for p in path]):
                    candidates.append({"layer": layer, "name": attrs.get("NAME"),
                                       "mtfcc": attrs.get("MTFCC"), "path": piece})

    # Represent each physical segment once: identical paths in either direction merge
    # and keep every source name as an alias.
    merged: dict[tuple, dict] = {}
    for cand in candidates:
        fwd = tuple(cand["path"])
        key = min(fwd, tuple(reversed(fwd)))
        entry = merged.setdefault(key, {"path": list(fwd), "names": [], "layers": set(), "mtfcc": cand["mtfcc"]})
        if cand["name"] and cand["name"] not in entry["names"]:
            entry["names"].append(cand["name"])
        entry["layers"].add(cand["layer"])
    duplicates_removed = len(candidates) - len(merged)

    # Snap endpoints that stop just short of another road (broken joins).
    snapped = 0
    for entry in merged.values():
        for idx in (0, -1):
            p = tuple(entry["path"][idx])
            if p[0] in (MIN_E, MAX_E) or p[1] in (MIN_N, MAX_N):
                continue
            others = [v for other in merged.values() if other is not entry for v in other["path"]]
            nearest = min(others, key=lambda v: math.dist(v, p))
            gap = math.dist(nearest, p)
            if 0 < gap <= 1.5:
                entry["path"][idx] = tuple(nearest)
                snapped += 1

    roads = []
    for i, entry in enumerate(sorted(merged.values(), key=lambda e: (-len(e["names"]), e["names"], e["path"][0]))):
        names = entry["names"]
        if "Rte 16" in names:
            label = "Route 16 (Army Drive)"
        elif names:
            label = display_name(sorted(names, key=lambda n: (n.endswith("Ave"), n))[0])
            if label in ("Carinoso St", "Carinoso Ave"):
                label = "Carinoso"
            if label in ("Asusena Ave", "Asucena Ave"):
                label = "Asusena Avenue"
        else:
            label = "Unnamed local road"
        roads.append({
            "id": f"road-{i + 1:02d}",
            "label": label,
            "sourceNames": names,
            "layer": sorted(entry["layers"]),
            "class": "secondary" if entry["mtfcc"] == "S1200" else "local",
            "width": ROAD_WIDTHS.get(entry["mtfcc"], 5.6),
            "length": round(path_length(entry["path"]), 1),
            "path": [[r1(x), r1(y)] for x, y in entry["path"]],
        })
    return roads, len(candidates), duplicates_removed, snapped


# --------------------------------------------------------------------------------------
# Buildings
# --------------------------------------------------------------------------------------


def canonical_ring(raw_ring) -> list[tuple[float, float]]:
    """Canonical exterior ring: rounded to 0.1 m, deduped closure and consecutive
    duplicates, oriented counter-clockwise, rotated to lexicographically smallest vertex."""
    ring: list[tuple[float, float]] = []
    for x, y in raw_ring:
        pt = (r1(x), r1(y))
        if not ring or ring[-1] != pt:
            ring.append(pt)
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring.pop()
    if len(ring) < 3:
        raise ValueError("Degenerate footprint: fewer than 3 unique vertices")
    if ring_area(ring) < 0:
        ring = list(reversed(ring))  # counter-clockwise in E/N
    area = ring_area(ring)
    if area <= 1:
        raise ValueError("Degenerate footprint: area <= 1 m^2")
    min_pt = min(ring)
    if ring.count(min_pt) != 1:
        raise ValueError(f"Ambiguous footprint ring: duplicate minimum vertex {min_pt}")
    min_idx = ring.index(min_pt)
    return ring[min_idx:] + ring[:min_idx]


def prepare_buildings(structures: dict, dem: GeoTiff, roads):
    wkid = structures.get("spatialReference", {}).get("latestWkid")
    if wkid != 8693:
        raise ValueError("Structures are not EPSG:8693")
    buildings = []
    seen_rings: set[tuple[tuple[float, float], ...]] = set()
    min_clearance = {}
    for feature in structures["features"]:
        rings = feature["geometry"]["rings"]
        # Exterior ring only (geometry only; every attribute is discarded).
        ring = canonical_ring(rings[0])
        ring_key = tuple(ring)
        if ring_key in seen_rings:
            raise ValueError(f"Ambiguous duplicate footprint ring starting at {ring[0]}")
        seen_rings.add(ring_key)
        area = ring_area(ring)
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        samples = list(ring)
        cx, cy = sum(xs) / len(xs), sum(ys) / len(ys)
        samples.append((cx, cy))
        gx = min(xs)
        while gx <= max(xs):
            gy = min(ys)
            while gy <= max(ys):
                if point_in_ring((gx, gy), ring):
                    samples.append((gx, gy))
                gy += 2.0
            gx += 2.0
        grounds = [dem.sample(e, n) for e, n in samples]
        storeys = 2 if area >= LARGE_FOOTPRINT_M2 else 1
        base = min(grounds) - FOUNDATION_M
        top = max(grounds) + storeys * STOREY_M + PARAPET_M
        buildings.append({
            "ring": [[x, y] for x, y in ring],
            "base": round(base, 2),
            "top": round(top, 2),
            "storeys": storeys,
            "area": round(area, 1),
            "centreInside": MIN_E <= cx <= MAX_E and MIN_N <= cy <= MAX_N,
        })
        for road in roads:
            d = path_ring_distance([tuple(p) for p in road["path"]], ring)
            key = road["id"]
            min_clearance[key] = min(min_clearance.get(key, math.inf), d)
    buildings.sort(key=lambda b: (b["ring"][0][0], b["ring"][0][1], b["ring"]))
    for i, b in enumerate(buildings):
        b["id"] = f"bldg-{i + 1:03d}"
    return buildings, min_clearance


def _rle_decode(pairs: list[int], expected: int) -> list[int]:
    if len(pairs) % 2 != 0:
        raise ValueError("Malformed RLE label list: odd length")
    out: list[int] = []
    for i in range(0, len(pairs), 2):
        label, run = pairs[i], pairs[i + 1]
        if type(label) is not int or type(run) is not int or not 0 < run <= expected - len(out):
            raise ValueError("Malformed RLE label pair")
        out.extend([label] * run)
    if len(out) != expected:
        raise ValueError(f"Decoded {len(out)} labels, expected {expected}")
    return out


def _measured_roof_bounds(ring: list[list[float]], origin: list[float], facets: list[list[float]], grid: dict) -> tuple[float, float]:
    """Exact min and max height of a piecewise-planar measured roof over the footprint polygon."""
    e0, n0, cell = float(grid["e0"]), float(grid["n0"]), float(grid["cell"])
    cols, rows = grid["cols"], grid["rows"]
    if any(type(size) is not int or not 1 <= size <= 512 for size in (cols, rows)) or not 0 < cell <= 5:
        raise ValueError("Invalid roof grid dimensions")
    if not 1 <= len(facets) <= 16:
        raise ValueError("Invalid roof plane count")
    for a, b, c in facets:
        if not all(map(math.isfinite, (a, b, c))) or math.hypot(a, b) > 2:
            raise ValueError("Invalid roof plane or slope")
    labels = _rle_decode(grid["labels"], cols * rows)
    if any(not 0 <= label < len(facets) for label in labels):
        raise ValueError("Roof plane index out of range")

    # Mirror roofGrid.ts. Only the original neighbours vote, never earlier replacements.
    rendered = labels.copy()
    for row in range(1, rows - 1):
        for col in range(1, cols - 1):
            i = row * cols + col
            votes = Counter(labels[i + dy * cols + dx] for dy in (-1, 0, 1)
                            for dx in (-1, 0, 1) if dx or dy)
            label, count = votes.most_common(1)[0]
            if count >= 6:
                rendered[i] = label
    ox, oy = float(origin[0]), float(origin[1])
    ring_t = [(p[0], p[1]) for p in ring]
    xs = [p[0] for p in ring_t]
    ys = [p[1] for p in ring_t]
    if min(xs) < e0 - 1e-9 or max(xs) > e0 + cols * cell + 1e-9 or min(ys) < n0 - 1e-9 or max(ys) > n0 + rows * cell + 1e-9:
        raise ValueError("Measured roof grid does not cover the building outline")

    zmin = math.inf
    zmax = -math.inf

    def include_vertex(col: int, row: int, e: float, n: float) -> None:
        nonlocal zmin, zmax
        i = row * cols + col
        for label in {labels[i], rendered[i]}:
            a, b, c = facets[label]
            z = a * (e - ox) + b * (n - oy) + c
            if not math.isfinite(z):
                raise ValueError("Non-finite roof height")
            zmin = min(zmin, z)
            zmax = max(zmax, z)

    # 1. Cell corners inside ring
    for row in range(rows):
        y0, y1 = n0 + row * cell, n0 + (row + 1) * cell
        if y1 < min(ys) or y0 > max(ys):
            continue
        for col in range(cols):
            x0, x1 = e0 + col * cell, e0 + (col + 1) * cell
            if x1 < min(xs) or x0 > max(xs):
                continue
            for cx, cy in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)):
                if point_in_ring((cx, cy), ring_t):
                    include_vertex(col, row, cx, cy)

    # 2. Ring vertices and edge-grid intersections (evaluated on inward side)
    for i in range(len(ring_t)):
        a = ring_t[i]
        b = ring_t[(i + 1) % len(ring_t)]
        de, dn = b[0] - a[0], b[1] - a[1]
        seg_len = math.hypot(de, dn)
        if seg_len < 1e-9:
            continue
        # Ring is CCW, so inward normal is (-dn/L, de/L)
        in_e, in_n = -dn / seg_len, de / seg_len
        ts = {0.0, 1.0}
        if abs(de) > 1e-9:
            c_lo = max(0, math.floor((min(a[0], b[0]) - e0) / cell))
            c_hi = min(cols, math.ceil((max(a[0], b[0]) - e0) / cell))
            for col in range(c_lo, c_hi + 1):
                t = (e0 + col * cell - a[0]) / de
                if 0.0 < t < 1.0:
                    ts.add(t)
        if abs(dn) > 1e-9:
            r_lo = max(0, math.floor((min(a[1], b[1]) - n0) / cell))
            r_hi = min(rows, math.ceil((max(a[1], b[1]) - n0) / cell))
            for row in range(r_lo, r_hi + 1):
                t = (n0 + row * cell - a[1]) / dn
                if 0.0 < t < 1.0:
                    ts.add(t)
        st = sorted(ts)
        for t0, t1 in zip(st, st[1:]):
            tm = 0.5 * (t0 + t1)
            em = a[0] + de * tm + in_e * 1e-5
            nm = a[1] + dn * tm + in_n * 1e-5
            col = max(0, min(cols - 1, math.floor((em - e0) / cell)))
            row = max(0, min(rows - 1, math.floor((nm - n0) / cell)))
            for t in (t0, t1):
                include_vertex(col, row, a[0] + de * t, a[1] + dn * t)

    if not math.isfinite(zmin) or not math.isfinite(zmax):
        raise ValueError("Measured roof produced no valid heights")
    return zmin, zmax


def attach_survey_roofs(buildings: list[dict], survey_path: pathlib.Path) -> dict:
    """Join p1.09 corridor roof surfaces by canonical ring, keeping estimates unchanged."""
    source = survey_path.read_bytes()
    digest = hashlib.sha256(source).hexdigest()
    # A partial file can still have valid individual roofs. Pin the whole verified set.
    if digest != "ed60082e5d8676e2abbd153cdb0e50e6337408e8db42f1362e2786ef7e897e60":
        raise ValueError("Survey surfaces differ from the verified p1.09 release")
    survey = json.loads(source)
    if survey.get("schemaVersion") != 1 or survey.get("crs") != "EPSG:8693":
        raise ValueError("Incompatible survey surfaces schema or CRS")
    roofs = survey.get("roofs")
    if not isinstance(roofs, list) or not roofs:
        raise ValueError("Survey surfaces missing roofs list")

    by_ring: dict[tuple[tuple[float, float], ...], dict] = {}
    for b in buildings:
        rk = tuple((p[0], p[1]) for p in b["ring"])
        if rk in by_ring:
            raise ValueError(f"Duplicate building canonical ring at {rk[0]}")
        by_ring[rk] = b

    seen_survey: set[tuple[tuple[float, float], ...]] = set()
    measured_count = 0
    estimated_count = 0
    for r in roofs:
        rk = tuple(canonical_ring(r["ring"]))
        if rk in seen_survey:
            raise ValueError(f"Duplicate survey roof canonical ring at {rk[0]}")
        seen_survey.add(rk)
        if rk not in by_ring:
            raise ValueError(f"Survey roof ring has no match in detail buildings at {rk[0]}")
        b = by_ring[rk]
        status = r.get("status")
        if status == "measured":
            origin = r["origin"]
            facets = r["facets"]
            grid = r["grid"]
            pitched = bool(r.get("pitched", False))
            zmin, zmax = _measured_roof_bounds(b["ring"], origin, facets, grid)
            if zmin <= b["base"] + 1.0:
                raise ValueError(f"Measured roof {b['id']} height {zmin:.2f} m too close to base {b['base']:.2f} m")
            b["top"] = math.ceil(zmax * 100) / 100
            b["roof"] = {
                "status": "measured",
                "origin": origin,
                "facets": facets,
                "grid": grid,
                "pitched": pitched,
            }
            measured_count += 1
        elif status == "estimate":
            est_top = float(r["estimatedTop"])
            if abs(est_top - b["top"]) > 0.01:
                raise ValueError(f"Estimated roof {b['id']} top {est_top} differs from map top {b['top']}")
            b["roof"] = {
                "status": "estimate",
                "reason": str(r.get("reason", "insufficient roof returns")),
            }
            estimated_count += 1
        else:
            raise ValueError(f"Unknown survey roof status: {status!r}")

    return {
        "total": len(roofs),
        "measured": measured_count,
        "estimated": estimated_count,
        "surveySurfacesSha256": digest,
    }


SURVEY_SURFACES_SHA256 = "ed60082e5d8676e2abbd153cdb0e50e6337408e8db42f1362e2786ef7e897e60"
CANOPY_CORRIDOR_BLDG_MARGIN_M = 0.25
CANOPY_OUTSIDE_BLDG_MARGIN_M = 0.75
CANOPY_ROAD_KERB_MARGIN_M = 0.25
CANOPY_JUNCTION_CLEAR_M = 6.0


def _kerb_radius(road: dict) -> float:
    half = road["width"] / 2.0
    return half + max(0.0, min(0.5, road["minBuildingClearance"] - half - 0.05))


def _cell_distance(point, bounds):
    x, y = point
    west, east, south, north = bounds
    return math.hypot(max(west - x, 0, x - east), max(south - y, 0, y - north))


def _near_cell(path, bounds, margin):
    """Disjoint segments are closest at an endpoint of one or the other."""
    west, east, south, north = bounds
    corners = ((west, south), (east, south), (east, north), (west, north))
    if any(_cell_distance(p, bounds) < margin for p in path):
        return True
    for a, b in zip(path, path[1:]):
        if (min(a[0], b[0]) >= east + margin or max(a[0], b[0]) <= west - margin
                or min(a[1], b[1]) >= north + margin or max(a[1], b[1]) <= south - margin):
            continue
        if clip_segment(a, b, bounds) or any(seg_dist(p, a, b) < margin for p in corners):
            return True
    return False


def _rle_encode(values: bytes | bytearray) -> list[int]:
    if not values:
        return []
    out: list[int] = []
    cur = values[0]
    run = 1
    for v in values[1:]:
        if v == cur:
            run += 1
        else:
            out.extend([cur, run])
            cur = v
            run = 1
    out.extend([cur, run])
    return out


def _canopy_gaps(grid, path, e0, n0, cols):
    """Same 1 m stations and signed nearest-segment projection as survey_check.py."""
    segments = []
    length = 0.0
    for a, b in zip(path, path[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        size = math.hypot(dx, dy)
        if size:
            segments.append((*a, dx, dy, size, length))
            length += size
    count = math.ceil(length)
    occupied = {"east": set(), "west": set()}
    for i, height in enumerate(grid):
        if not height:
            continue
        x, y = e0 + i % cols + 0.5, n0 + i // cols + 0.5
        best = math.inf
        for ax, ay, dx, dy, size, start in segments:
            t = min(1, max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
            distance = math.hypot(x - (ax + t * dx), y - (ay + t * dy))
            if distance < best:
                best = distance
                station = min(count - 1, math.floor(start + t * size))
                side = "east" if dx * (y - ay) >= dy * (x - ax) else "west"
        if 0 < best <= 12:
            occupied[side].add(station)
    gaps = []
    for side, stations in occupied.items():
        start = 0
        for i in sorted(stations | {count}):
            if i - start >= 5:
                gaps.append({"side": side, "from": start, "to": i})
            start = i + 1
    return gaps


def attach_survey_canopy(
    roads: list[dict],
    buildings: list[dict],
    junctions: list[dict],
    survey_path: pathlib.Path,
) -> tuple[dict, dict]:
    """Derive bounded runtime corridor canopy from verified p1.09 survey surfaces."""
    source = survey_path.read_bytes()
    digest = hashlib.sha256(source).hexdigest()
    if digest != SURVEY_SURFACES_SHA256:
        raise ValueError("Survey surfaces differ from the verified p1.09 release")
    survey = json.loads(source)
    if survey.get("schemaVersion") != 1 or survey.get("crs") != "EPSG:8693":
        raise ValueError("Incompatible survey surfaces schema or CRS")

    route = survey.get("route")
    canopy = survey.get("canopy")
    if not isinstance(route, dict) or not isinstance(canopy, dict):
        raise ValueError("Survey surfaces missing route or canopy")
    if route.get("corridorHalfWidth") != 30.0 or route.get("corridorCaps") != "flat":
        raise ValueError("Unexpected corridor buffer specification in survey surfaces")
    route_path = [[r1(p[0]), r1(p[1])] for p in route["path"]]
    if len(route_path) < 2:
        raise ValueError("Corridor route path is degenerate")

    heights = canopy["heights"]
    e0 = float(heights["e0"])
    n0 = float(heights["n0"])
    cell = float(heights["cell"])
    cols = int(heights["cols"])
    rows = int(heights["rows"])
    unit = float(heights["unit"])
    raw = zlib.decompress(base64.b64decode(heights["data"]))
    if len(raw) != cols * rows:
        raise ValueError(f"Decoded canopy grid has {len(raw)} cells, expected {cols * rows}")
    if e0 < MIN_E or n0 < MIN_N or e0 + cols * cell > MAX_E or n0 + rows * cell > MAX_N:
        raise ValueError("Canopy grid extends outside the approved sample bounds")

    raw_groups_list = canopy.get("groups")
    if not isinstance(raw_groups_list, list) or len(raw_groups_list) != 46:
        raise ValueError(f"Expected 46 measured canopy groups, found {len(raw_groups_list) if isinstance(raw_groups_list, list) else 0}")

    bldg_boxes = []
    for b in buildings:
        ring = b["ring"]
        es = [p[0] for p in ring]
        ns = [p[1] for p in ring]
        margin = CANOPY_CORRIDOR_BLDG_MARGIN_M if "roof" in b else CANOPY_OUTSIDE_BLDG_MARGIN_M
        bldg_boxes.append((ring, min(es) - margin - cell, max(es) + margin + cell, min(ns) - margin - cell, max(ns) + margin + cell, margin))

    road_info = [(rd["path"], _kerb_radius(rd)) for rd in roads]
    junc_pts = [(j["e"], j["n"]) for j in junctions]

    kept = bytearray(cols * rows)
    raw_cells = 0
    kept_cells = 0
    bldg_clipped = 0
    road_clipped = 0
    junc_clipped = 0

    for row in range(rows):
        y0 = n0 + row * cell
        y1 = y0 + cell
        ym = y0 + 0.5 * cell
        for col in range(cols):
            idx = row * cols + col
            v = raw[idx]
            if v == 0:
                continue
            raw_cells += 1
            x0 = e0 + col * cell
            x1 = x0 + cell
            xm = x0 + 0.5 * cell
            bounds = (x0, x1, y0, y1)

            hit_bldg = False
            for ring, bx0, bx1, by0, by1, margin in bldg_boxes:
                if xm < bx0 or xm > bx1 or ym < by0 or ym > by1:
                    continue
                if point_in_ring((xm, ym), ring) or _near_cell(ring + ring[:1], bounds, margin):
                    hit_bldg = True
                    break
            if hit_bldg:
                bldg_clipped += 1
                continue

            if any(_near_cell(path, bounds, radius + CANOPY_ROAD_KERB_MARGIN_M) for path, radius in road_info):
                road_clipped += 1
                continue

            if any(_cell_distance(junction, bounds) < CANOPY_JUNCTION_CLEAR_M for junction in junc_pts):
                junc_clipped += 1
                continue

            kept[idx] = v
            kept_cells += 1

    # Count how many of the 46 raw 8-connected groups retain at least one kept cell.
    visited = bytearray(cols * rows)
    raw_group_count = 0
    rendered_groups = 0
    for row in range(rows):
        for col in range(cols):
            idx = row * cols + col
            if raw[idx] == 0 or visited[idx]:
                continue
            raw_group_count += 1
            stack = [(row, col)]
            visited[idx] = 1
            has_kept = False
            while stack:
                cr, cc = stack.pop()
                if kept[cr * cols + cc] > 0:
                    has_kept = True
                for dr in (-1, 0, 1):
                    for dc in (-1, 0, 1):
                        if dr == 0 and dc == 0:
                            continue
                        nr, nc = cr + dr, cc + dc
                        if 0 <= nr < rows and 0 <= nc < cols:
                            nidx = nr * cols + nc
                            if raw[nidx] > 0 and not visited[nidx]:
                                visited[nidx] = 1
                                stack.append((nr, nc))
            if has_kept:
                rendered_groups += 1

    if raw_group_count != 46:
        raise ValueError(f"Connected component check found {raw_group_count} raw groups, expected 46")

    if (cell, unit) != (1.0, 0.2):
        raise ValueError("Canopy checks require the 1 m survey with 0.2 m height steps")
    measured = _canopy_gaps(raw, route_path, e0, n0, cols)
    if measured != canopy["gaps"]:
        raise ValueError("Canopy station projection does not reproduce the surveyed gaps")
    gaps = _canopy_gaps(kept, route_path, e0, n0, cols)
    for gap in measured:
        if not any(g["side"] == gap["side"] and g["from"] <= gap["from"] and g["to"] >= gap["to"] for g in gaps):
            raise ValueError("Clipping filled a measured roadside opening")
    clipping = {
        "rawCells": raw_cells,
        "keptCells": kept_cells,
        "buildingClipped": bldg_clipped,
        "roadClipped": road_clipped,
        "junctionClipped": junc_clipped,
        "rawGroups": raw_group_count,
        "renderedGroups": rendered_groups,
    }
    runtime_canopy = {
        "route": route_path,
        "corridorHalfWidth": 30,
        "corridorCaps": "flat",
        "e0": e0,
        "n0": n0,
        "cell": cell,
        "cols": cols,
        "rows": rows,
        "unit": unit,
        "heights": _rle_encode(kept),
        "gaps": gaps,
        "clipping": clipping,
    }
    summary = {
        **clipping,
        "surveyGaps": len(measured),
        "renderedGaps": len(gaps),
        "surveySurfacesSha256": digest,
    }
    return runtime_canopy, summary


# --------------------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------------------


def grid(dem: GeoTiff, min_e: float, min_n: float, step: float, cols: int, rows: int):
    values = []
    for row in range(rows):  # row 0 = south edge
        n = min_n + row * step
        for col in range(cols):
            values.append(dem.sample(min_e + col * step, n))
    return values


def sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main(argv: list[str]) -> int:
    default_survey = pathlib.Path(__file__).resolve().parent.parent / "evidence" / "p1-09" / "survey-surfaces.json"
    if len(argv) in (3, 4) and argv[1] == "--attach-canopy":
        detail_path = pathlib.Path(argv[2])
        survey_path = pathlib.Path(argv[3]) if len(argv) == 4 else default_survey
        dataset = json.loads(detail_path.read_text())
        runtime_canopy, canopy_summary = attach_survey_canopy(
            dataset["roads"], dataset["buildings"], dataset["junctions"], survey_path
        )
        dataset["canopy"] = runtime_canopy
        dataset.setdefault("preparation", {})["corridorCanopy"] = canopy_summary
        detail_path.write_text(json.dumps(dataset, separators=(",", ":")) + "\n")
        print(f"canopy: {canopy_summary}")
        print(f"json: {detail_path.stat().st_size} bytes")
        return 0
    if len(argv) not in (5, 6):
        print(__doc__)
        return 2
    dem_path, r6_path, r8_path, st_path = (pathlib.Path(a) for a in argv[1:5])
    survey_path = pathlib.Path(argv[5]) if len(argv) == 6 else default_survey
    dem = GeoTiff(dem_path)
    layer6 = json.loads(r6_path.read_text())
    layer8 = json.loads(r8_path.read_text())
    structures = json.loads(st_path.read_text())

    if len(structures["features"]) != 180:
        raise ValueError(f"Expected 180 intersecting outlines, found {len(structures['features'])}")

    detail = grid(dem, MIN_E, MIN_N, DETAIL_STEP, DETAIL_COLS, DETAIL_ROWS)
    backdrop = grid(dem, BACK_MIN_E, BACK_MIN_N, BACK_STEP, BACK_COLS, BACK_ROWS)
    min_h = min(min(detail), min(backdrop))
    max_h = max(max(detail), max(backdrop))
    base = math.floor(min_h)
    if (max_h - base) * 100 > 65535:
        raise ValueError(f"Height span {min_h:.2f}..{max_h:.2f} m exceeds Uint16 cm range")
    encoded = bytearray()
    for v in detail + backdrop:
        cm = round((v - base) * 100)
        if not 0 <= cm <= 65535:
            raise ValueError("Height out of Uint16 range")
        encoded += struct.pack("<H", cm)

    roads, raw_count, dupes, snapped = prepare_roads(layer6, layer8)
    buildings, clearance = prepare_buildings(structures, dem, roads)
    corridor_summary = attach_survey_roofs(buildings, survey_path)
    for road in roads:
        gap = clearance[road["id"]]
        road["minBuildingClearance"] = round(gap, 2)
        if gap < WALKER_RADIUS_M + MIN_CORRIDOR_CLEARANCE_M:
            raise ValueError(f"{road['label']} centreline is blocked by a footprint ({gap:.2f} m)")
        # Keep the painted surface off every wall: narrow a road where a footprint is
        # closer than half its default width, and record why.
        limit = math.floor((gap - 0.25) * 2 * 10) / 10
        if limit < road["width"]:
            road["widthNote"] = (f"Narrowed from {road['width']} m to {limit} m: a footprint lies "
                                 f"{gap:.1f} m from the centreline.")
            road["width"] = limit

    out_dir = pathlib.Path(__file__).resolve().parent.parent / "public" / "data"
    bin_path = out_dir / "barrigada-ground.bin"
    bin_path.write_bytes(bytes(encoded))

    junction_refs = [
        ("route-16", "N Sabana and Route 16", 264018.4, 1492208.1, 125.0),
        ("carinoso", "N Sabana and Carinoso", 264260.3, 1492225.1, 136.5),
        ("lirio", "N Sabana and Lirio Avenue", 264442.5, 1492279.6, 155.5),
        ("flores-rosa-north", "Lirio Avenue and Flores Rosa Loop (north)", 264388.8, 1492081.9, 160.2),
        ("flores-rosa-south", "Lirio Avenue and Flores Rosa Loop (south)", 264342.1, 1491947.3, 164.1),
        ("s-sabana", "S Sabana and Lirio Avenue", 264332.3, 1491823.5, 166.1),
    ]
    junctions = [{"id": jid, "label": label, "e": e, "n": n,
                  "ground": round(dem.sample(e, n), 2), "reference": ref}
                 for jid, label, e, n, ref in junction_refs]
    runtime_canopy, canopy_summary = attach_survey_canopy(roads, buildings, junctions, survey_path)

    dataset = {
        "schemaVersion": 1,
        "id": "barrigada-heights-detail",
        "crs": "EPSG:8693",
        "verticalDatum": "GUVD04 (Geoid12B) metres",
        "bounds": {"minE": MIN_E, "maxE": MAX_E, "minN": MIN_N, "maxN": MAX_N},
        "origin": {"e": ORIGIN_E, "n": ORIGIN_N},
        "ground": {
            "file": "/data/barrigada-ground.bin",
            "bytes": len(encoded),
            "sha256": hashlib.sha256(bytes(encoded)).hexdigest(),
            "encoding": "uint16le centimetres above baseHeight, rows south to north",
            "baseHeight": base,
            "detail": {"minE": MIN_E, "minN": MIN_N, "step": DETAIL_STEP, "cols": DETAIL_COLS, "rows": DETAIL_ROWS},
            "backdrop": {"minE": BACK_MIN_E, "minN": BACK_MIN_N, "step": BACK_STEP, "cols": BACK_COLS, "rows": BACK_ROWS},
        },
        "roads": roads,
        "buildings": buildings,
        "junctions": junctions,
        "canopy": runtime_canopy,
        "start": {"roadLabel": "N Sabana Barrigada Drive", "e": 264075.0, "n": None, "heading": None},
        "preparation": {
            "inputs": {
                "dem": {"file": dem_path.name, "sha256": sha256(dem_path)},
                "roadsLayer6": {"sha256": sha256(r6_path), "features": len(layer6["features"])},
                "roadsLayer8": {"sha256": sha256(r8_path), "features": len(layer8["features"])},
                "structures": {"sha256": sha256(st_path), "features": len(structures["features"])},
            },
            "roadPiecesBeforeMerge": raw_count,
            "duplicateAliasPathsRemoved": dupes,
            "endpointsSnapped": snapped,
            "buildingsWithCentreInside": sum(1 for b in buildings if b["centreInside"]),
            "corridorRoofs": corridor_summary,
            "corridorCanopy": canopy_summary,
        },
    }

    # Start pose: on N Sabana 60 m east of its Route 16 end, facing up the hill (east).
    sabana = next(r for r in roads if r["label"] == "N Sabana Barrigada Drive")
    path = sabana["path"]
    if path[0][0] > path[-1][0]:
        path = list(reversed(path))
    remaining = 60.0
    for a, b in zip(path, path[1:]):
        seg = math.dist(a, b)
        if seg >= remaining:
            t = remaining / seg
            se, sn = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
            heading = math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])) % 360
            break
        remaining -= seg
    dataset["start"] = {"roadLabel": "N Sabana Barrigada Drive", "e": r1(se), "n": r1(sn), "heading": round(heading, 1)}

    json_path = out_dir / "barrigada-detail.json"
    json_path.write_text(json.dumps(dataset, separators=(",", ":")) + "\n")

    print(f"ground: {len(encoded)} bytes, base {base} m")
    print(f"roads: {len(roads)} paths from {raw_count} clipped pieces ({dupes} duplicates removed, {snapped} joins snapped)")
    for road in roads:
        print(f"  {road['id']} {road['label']:<28} {road['length']:7.1f} m  clearance {road['minBuildingClearance']:5.2f} m  {road['sourceNames']}")
    print(f"buildings: {len(buildings)} ({dataset['preparation']['buildingsWithCentreInside']} centres inside)")
    for j in junctions:
        print(f"  {j['label']}: {j['ground']} m (reference {j['reference']} m)")
    print(f"start: {dataset['start']}")
    print(f"json: {json_path.stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
