#!/usr/bin/env python3
"""
Offline street cross-check against the 2020 NOAA surface survey (p1.09).

Compares the Lirio Avenue corridor with the public 2020 survey: roof surfaces on
whole USA Structures outlines that intersect a 30 m buffer either side of the
mapped Census line, canopy groups and gaps along the route, survey alignment,
tile boundaries and datum. It is a validation deliverable only and never writes
runtime data.

Commands (see docs/SURVEY_CHECK.md for the full procedure):

  run      analyse local public inputs, write the anonymous record, the compact
           surface data, an overview drawing and, outside Git, the withheld
           positions used for scoring
  score    score a surface at the withheld positions: either compact surface data
           (--surface) or heights sampled from a rendered scene (--rendered)

Inputs are passed as arguments. The script never fetches anything, never writes
raw points or withheld positions inside the repository and keeps no attributes
from the structure service.

Requires Python 3.10+ with numpy, scipy and shapely; `run` also needs laspy with
the lazrs backend to read the point tiles.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import importlib.util
import json
import math
import os
import pathlib
import sys
from dataclasses import dataclass, field

import numpy as np

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]

# --------------------------------------------------------------------------------------
# Approved extent, route and pinned public inputs
# --------------------------------------------------------------------------------------

EXTENT = (264000.0, 1491750.0, 264500.0, 1492500.0)  # minE, minN, maxE, maxN (EPSG:8693)
SURVEY_BOUNDS = (264000.0, 1491500.0, 264500.0, 1492500.0)  # union of the two point tiles
CORRIDOR_HALF_WIDTH_M = 30.0
ROUTE_NAME = "Lirio Ave"
ROUTE_START_ROAD = "N Sabana Barrigada Dr"
ROUTE_END_ROAD = "S Sabana Barrigada Dr"

NOAA_LAZ_BASE = "https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/laz/geoid12b/9322/"
PINNED_TILES = {
    "5edc9954bac66936c9d535d346c47261ed11bd3a5300798d4040c8441ca966f8": {
        "name": "20200123_264000e_1492000n.copc.laz",
        "bytes": 71428005,
        "nominal": (264000.0, 1491500.0, 264500.0, 1492000.0),
    },
    "a0d7c9e3bae748015a5fbae5c67953532426fb1e6fcbeb33563f7390e97ef104": {
        "name": "20200123_264000e_1492500n.copc.laz",
        "bytes": 75196422,
        "nominal": (264000.0, 1492000.0, 264500.0, 1492500.0),
    },
}
PINNED_DEM = {
    "name": "2020_260000e_1495000n_DEM.tif",
    "url": "https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/NGS_Guam_topobathy_DEM_2020_9323/2020_260000e_1495000n_DEM.tif",
    "bytes": 75020395,
    "sha256": "105a7c0071bb245257431804c46b736318932d248df4c45dc90eda66cebd0679",
}
# Live services may change; a different digest is recorded as a flag, not an error.
PINNED_QUERIES = {
    "roads8": {"sha256": "973c7f8d7355583491771188b54d8b29fb3e2653c390aff841c2d88787a669d1", "features": 21},
    "structures": {"sha256": "b3a4bf560b0289a30dd985ed0f0044e913588d775f1c3318e5b7f6b478bb249c", "features": 180},
}
EXPECTED_WKT_PARTS = ("NAD83(MA11) / UTM Zone 55N", "GUVD04")

# --------------------------------------------------------------------------------------
# Recorded criteria
# --------------------------------------------------------------------------------------

EDGE_MARGIN_M = 1.0          # interior returns lie at least this far inside the outline
MIN_ROOF_HAG_M = 2.0         # roof returns stand at least this far above bare ground
LOW_HAG_M = 0.5              # returns this close to bare ground show open ground
SMOOTH_RADIUS_M = 0.75       # neighbourhood for the local planarity test
SMOOTH_MIN_NEIGHBOURS = 6
SMOOTH_MAX_RMS_M = 0.10      # roofs are locally planar; foliage is not
FOLIAGE_MAX_SHARE = 0.35     # above this share of rough or partial returns, the roof is canopy
COVERAGE_MIN_SHARE = 0.5     # interior 1 m cells with an eligible return
MIN_ELIGIBLE_RETURNS = 75    # enough to hold out 25 and still fit
NEWER_MIN_OPEN_SHARE = 0.5   # mostly open ground inside an outline: absent from the 2020 scan

SPLIT_VERSION = "p1.09-split-v1"
SPLIT_CELL_M = 2.0
HOLDOUT_MINIMUM = 25
HOLDOUT_FRACTION = 0.2

PLANE_INLIER_M = 0.12
PLANE_ASSIGN_M = 0.30
PLANE_MAX_SLOPE_DEG = 60.0
PLANE_MAX_FACETS = 6
PLANE_ITERATIONS = 256
PITCH_MIN_DEG = 5.0
PITCH_MIN_SHARE = 0.2
LABEL_CELL_M = 0.5
FIT_MAX_RMS_M = 0.2
FIT_MIN_INLIER_SHARE = 0.6
MAE_LIMIT_M = 0.5

ALIGN_RANGE_M = 3.0
ALIGN_STEP_M = 0.25
ALIGN_MARGIN_M = 4.0
ALIGN_FLAG_M = 1.0

DATUM_FLAG_M = 0.15
SEAM_FLAG_M = 0.15
TILE_EDGE_TOLERANCE_M = 0.05

CANOPY_MIN_HAG_M = 2.5
CANOPY_CELL_M = 1.0
CANOPY_MIN_POINTS = 2
CANOPY_MIN_AREA_M2 = 6.0
CANOPY_NEAR_BAND_M = 12.0
CANOPY_ROAD_BAND_M = 3.5
CANOPY_MIN_GAP_M = 5.0
FOOTPRINT_CLEAR_M = 0.5

# Used only for estimated roofs, matching scripts/prepare-barrigada-detail.py.
STOREY_M = 3.2
PARAPET_M = 0.4
LARGE_FOOTPRINT_M2 = 600.0

GPS_EPOCH = _dt.datetime(1980, 1, 6, tzinfo=_dt.timezone.utc)


class SurveyError(ValueError):
    """Input or geometry that must stop the cross-check."""


# --------------------------------------------------------------------------------------
# Canonical rings (shared rule with the area preparation)
# --------------------------------------------------------------------------------------


def r1(v: float) -> float:
    """The existing preparation rounding (scripts/prepare-barrigada-detail.py)."""
    return round(v * 10) / 10


def _ring_area(ring) -> float:
    s = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return s / 2


def canonical_ring(coords) -> tuple[tuple[float, float], ...]:
    """Round to 0.1 m, drop closure and consecutive duplicates, orient counter-clockwise
    and start at the lexicographically smallest vertex. Degenerate rings raise."""
    out: list[tuple[float, float]] = []
    for x, y in coords:
        p = (r1(float(x)), r1(float(y)))
        if not math.isfinite(p[0]) or not math.isfinite(p[1]):
            raise SurveyError("Non-finite ring coordinate")
        if not out or out[-1] != p:
            out.append(p)
    while len(out) > 1 and out[0] == out[-1]:
        out.pop()
    if len(out) < 3:
        raise SurveyError("Degenerate ring: fewer than three distinct vertices")
    area = _ring_area(out)
    if abs(area) <= 1.0:
        raise SurveyError("Degenerate ring: area of 1 m² or less")
    if area < 0:
        out.reverse()
    start = min(range(len(out)), key=lambda k: out[k])
    return tuple(out[start:] + out[:start])


def ring_key(ring) -> str:
    """Digest of a canonical ring, formatted with one decimal per coordinate."""
    text = ";".join(f"{e:.1f},{n:.1f}" for e, n in ring)
    return hashlib.sha256(text.encode("ascii")).hexdigest()


def index_rings(rings) -> dict[str, int]:
    """Map canonical keys to positions. Two outlines with the same key are ambiguous."""
    out: dict[str, int] = {}
    for i, ring in enumerate(rings):
        key = ring_key(canonical_ring(ring))
        if key in out:
            raise SurveyError("Ambiguous footprint match: two outlines share one canonical ring")
        out[key] = i
    return out


def match_rings(source_rings, target_rings) -> dict[int, int]:
    """Join two outline lists by canonical geometry. Every source must match exactly one
    target; duplicates on either side or a missing match fail."""
    source = index_rings(source_rings)
    target = index_rings(target_rings)
    missing = [k for k in source if k not in target]
    if missing:
        raise SurveyError(f"{len(missing)} outline(s) have no geometric match")
    return {source[k]: target[k] for k in source}


# --------------------------------------------------------------------------------------
# Route, thirds and corridor
# --------------------------------------------------------------------------------------


def _check_wkid(data: dict, what: str) -> None:
    if data.get("spatialReference", {}).get("latestWkid") != 8693:
        raise SurveyError(f"{what} is not EPSG:8693")


def _seg_distance(p, path) -> float:
    best = math.inf
    for a, b in zip(path, path[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
        best = min(best, math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy))
    return best


def route_from_roads(roads: dict) -> list[tuple[float, float]]:
    """The full mapped Lirio line, oriented north to south and rounded like road paths."""
    _check_wkid(roads, "Road layer")
    paths = {}
    for feature in roads["features"]:
        name = feature["attributes"].get("NAME")
        for path in feature["geometry"]["paths"]:
            paths.setdefault(name, []).append([(float(x), float(y)) for x, y in path])
    lirio = paths.get(ROUTE_NAME, [])
    if not lirio:
        raise SurveyError("The road layer has no Lirio Ave line")
    chain = list(lirio[0])
    rest = [list(p) for p in lirio[1:]]
    while rest:
        for i, p in enumerate(rest):
            if math.dist(p[0], chain[-1]) < 0.05:
                chain += p[1:]
            elif math.dist(p[-1], chain[-1]) < 0.05:
                chain += list(reversed(p))[1:]
            elif math.dist(p[-1], chain[0]) < 0.05:
                chain = p[:-1] + chain
            elif math.dist(p[0], chain[0]) < 0.05:
                chain = list(reversed(p))[:-1] + chain
            else:
                continue
            rest.pop(i)
            break
        else:
            raise SurveyError("Lirio Ave pieces do not form one line")
    if chain[0][1] < chain[-1][1]:
        chain.reverse()
    route: list[tuple[float, float]] = []
    for x, y in chain:
        p = (r1(x), r1(y))
        if not route or route[-1] != p:
            route.append(p)
    for end, road in ((route[0], ROUTE_START_ROAD), (route[-1], ROUTE_END_ROAD)):
        others = paths.get(road, [])
        if not others or min(_seg_distance(end, p) for p in others) > 1.0:
            raise SurveyError(f"Lirio Ave does not end on {road}")
    return route


@dataclass
class Route:
    path: list[tuple[float, float]]
    line: object = field(repr=False)
    length: float = 0.0
    corridor: object = field(default=None, repr=False)

    @classmethod
    def build(cls, path, half_width=CORRIDOR_HALF_WIDTH_M):
        import shapely
        line = shapely.LineString(path)
        corridor = line.buffer(half_width, cap_style="flat", join_style="round", quad_segs=16)
        return cls(path=list(path), line=line, length=line.length, corridor=corridor)

    def along(self, x, y) -> np.ndarray:
        import shapely
        return np.asarray(shapely.line_locate_point(self.line, shapely.points(np.asarray(x), np.asarray(y))))

    def third(self, along) -> np.ndarray:
        return np.minimum(2, np.floor(np.asarray(along) * 3 / self.length)).astype(int)

    def thirds(self) -> list[list[float]]:
        return [[round(self.length * i / 3, 1), round(self.length * (i + 1) / 3, 1)] for i in range(3)]

    def side(self, x, y) -> np.ndarray:
        """Signed lateral offset: positive to the left when facing south along the line
        (east), negative to the right (west)."""
        x = np.asarray(x, float)
        y = np.asarray(y, float)
        best = np.full(x.shape, np.inf)
        signed = np.zeros(x.shape)
        for a, b in zip(self.path, self.path[1:]):
            dx, dy = b[0] - a[0], b[1] - a[1]
            l2 = dx * dx + dy * dy
            t = np.clip(((x - a[0]) * dx + (y - a[1]) * dy) / l2, 0, 1)
            px, py = a[0] + t * dx, a[1] + t * dy
            d = np.hypot(x - px, y - py)
            cross = dx * (y - a[1]) - dy * (x - a[0])
            closer = d < best
            best = np.where(closer, d, best)
            signed = np.where(closer, np.where(cross >= 0, d, -d), signed)
        return signed


# --------------------------------------------------------------------------------------
# Ground (NOAA 64812 DEM)
# --------------------------------------------------------------------------------------


@dataclass
class Ground:
    """Bare-earth heights on 1 m posts; bilinear between posts."""
    e0: float
    n0: float
    grid: np.ndarray  # rows south to north

    def __call__(self, x, y) -> np.ndarray:
        fx = np.asarray(x, float) - self.e0
        fy = np.asarray(y, float) - self.n0
        rows, cols = self.grid.shape
        c0 = np.clip(np.floor(fx).astype(int), 0, cols - 2)
        r0 = np.clip(np.floor(fy).astype(int), 0, rows - 2)
        tx = np.clip(fx - c0, 0, 1)
        ty = np.clip(fy - r0, 0, 1)
        g = self.grid
        return ((1 - tx) * (1 - ty) * g[r0, c0] + tx * (1 - ty) * g[r0, c0 + 1]
                + (1 - tx) * ty * g[r0 + 1, c0] + tx * ty * g[r0 + 1, c0 + 1])


def _load_prep_module():
    spec = importlib.util.spec_from_file_location(
        "prepare_barrigada_detail", REPO_ROOT / "scripts" / "prepare-barrigada-detail.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_ground(dem_path: pathlib.Path, work: pathlib.Path) -> Ground:
    """Read DEM posts over the survey bounds with the existing standard-library reader."""
    digest = sha256_file(dem_path)
    if digest != PINNED_DEM["sha256"]:
        raise SurveyError("DEM checksum differs from the pinned NOAA tile")
    cache = work / f"ground-{digest[:16]}.npz"
    if cache.exists():
        data = np.load(cache)
        return Ground(float(data["e0"]), float(data["n0"]), data["grid"])
    prep = _load_prep_module()
    dem = prep.GeoTiff(dem_path)
    # Posts are the DEM pixel centres (PixelIsPoint), so no resampling happens here.
    col0 = math.floor(EXTENT[0] - 10 - dem.tie_e)
    row_north = math.floor(dem.tie_n - (EXTENT[3] + 10))
    cols = int(EXTENT[2] - EXTENT[0]) + 21
    rows = int(EXTENT[3] - EXTENT[1]) + 21
    e0 = dem.tie_e + col0
    n0 = dem.tie_n - (row_north + rows - 1)
    grid = np.empty((rows, cols))
    for r in range(rows):
        row = row_north + rows - 1 - r  # grid rows run south to north
        for c in range(cols):
            v = dem.pixel(col0 + c, row)
            if v < -9999:
                raise SurveyError("DEM has no data inside the extent")
            grid[r, c] = v
    np.savez_compressed(cache, grid=grid, e0=e0, n0=n0)
    return Ground(e0, n0, grid)


# --------------------------------------------------------------------------------------
# Points (NOAA 64811 tiles)
# --------------------------------------------------------------------------------------

KEEP_FIELDS = ("x", "y", "z", "ret", "nret", "cls", "tile")
EXCLUDED_CLASSES = (7, 18, 40, 41, 42, 43, 44, 45)  # noise and water or bathymetry


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def gps_date(adjusted_gps: float) -> str:
    """Adjusted standard GPS time to a UTC date (leap seconds do not change the day here)."""
    return (GPS_EPOCH + _dt.timedelta(seconds=adjusted_gps + 1e9)).date().isoformat()


def check_tile_header(nominal, mins, maxs, outside_nominal: int) -> list[str]:
    """Tile boundary problems: header extent beyond or well short of the nominal bounds,
    or returns outside them."""
    problems = []
    tol = TILE_EDGE_TOLERANCE_M
    if mins[0] < nominal[0] - tol or mins[1] < nominal[1] - tol or maxs[0] > nominal[2] + tol or maxs[1] > nominal[3] + tol:
        problems.append("header extent exceeds the nominal tile bounds")
    if mins[0] > nominal[0] + 1 or mins[1] > nominal[1] + 1 or maxs[0] < nominal[2] - 1 or maxs[1] < nominal[3] - 1:
        problems.append("header extent falls short of the nominal tile bounds")
    if outside_nominal:
        problems.append(f"{outside_nominal} returns lie outside the nominal tile bounds")
    return problems


def read_tiles(tile_paths, crop_mask, work: pathlib.Path):
    """Read both tiles in chunks, keep returns inside the crop mask and summarise each
    tile. Cached as one compressed array file in the working folder."""
    import laspy

    infos = []
    digests = []
    for path in tile_paths:
        digest = sha256_file(path)
        pin = PINNED_TILES.get(digest)
        if pin is None:
            raise SurveyError("A point tile does not match either pinned NOAA tile")
        if path.stat().st_size != pin["bytes"]:
            raise SurveyError("A point tile has an unexpected size")
        digests.append(digest)
    if sorted(digests) != sorted(PINNED_TILES):
        raise SurveyError("Both pinned point tiles are required")
    cache = work / f"crop-{crop_mask.digest[:16]}.npz"
    summary_cache = work / f"crop-{crop_mask.digest[:16]}.json"
    if cache.exists() and summary_cache.exists():
        data = np.load(cache)
        return {k: data[k] for k in data.files}, json.loads(summary_cache.read_text())

    parts = {k: [] for k in KEEP_FIELDS}
    coverage = np.zeros((int((EXTENT[3] - EXTENT[1]) / 10), int((EXTENT[2] - EXTENT[0]) / 10)), int)
    for index, (path, digest) in enumerate(sorted(zip(tile_paths, digests), key=lambda t: PINNED_TILES[t[1]]["nominal"][1])):
        pin = PINNED_TILES[digest]
        nominal = pin["nominal"]
        info = {"name": pin["name"], "url": NOAA_LAZ_BASE + pin["name"], "bytes": pin["bytes"], "sha256": digest,
                "nominalBounds": list(nominal)}
        outside = withheld = excluded = total = 0
        gmin, gmax = math.inf, -math.inf
        with laspy.open(path) as reader:
            header = reader.header
            wkt = ""
            for vlr in header.vlrs:
                if vlr.record_id == 2112:
                    wkt = vlr.string if hasattr(vlr, "string") else bytes(vlr.record_data_bytes()).decode("ascii", "replace")
            info["crs"] = "EPSG:8693 + GUVD04" if all(p in wkt for p in EXPECTED_WKT_PARTS) else "unexpected"
            info["lasVersion"] = str(header.version)
            info["pointFormat"] = header.point_format.id
            info["headerPoints"] = int(header.point_count)
            mins = [float(v) for v in header.mins]
            maxs = [float(v) for v in header.maxs]
            for chunk in reader.chunk_iterator(1_500_000):
                x = np.asarray(chunk.x)
                y = np.asarray(chunk.y)
                total += x.size
                outside += int(np.count_nonzero((x < nominal[0] - 0.01) | (x > nominal[2] + 0.01)
                                                | (y < nominal[1] - 0.01) | (y > nominal[3] + 0.01)))
                gps = np.asarray(chunk.gps_time)
                gmin, gmax = min(gmin, float(gps.min())), max(gmax, float(gps.max()))
                held = np.asarray(chunk.withheld, bool)
                cls = np.asarray(chunk.classification)
                bad = np.isin(cls, EXCLUDED_CLASSES)
                withheld += int(np.count_nonzero(held))
                excluded += int(np.count_nonzero(bad & ~held))
                ok = ~held & ~bad
                inside = ok & (x >= EXTENT[0]) & (x < EXTENT[2]) & (y >= EXTENT[1]) & (y < EXTENT[3])
                ci = ((y[inside] - EXTENT[1]) // 10).astype(int)
                cj = ((x[inside] - EXTENT[0]) // 10).astype(int)
                np.add.at(coverage, (ci, cj), 1)
                keep = ok & crop_mask(x, y)
                parts["x"].append(x[keep])
                parts["y"].append(y[keep])
                parts["z"].append(np.asarray(chunk.z)[keep])
                parts["ret"].append(np.asarray(chunk.return_number, np.uint8)[keep])
                parts["nret"].append(np.asarray(chunk.number_of_returns, np.uint8)[keep])
                parts["cls"].append(cls[keep].astype(np.uint8))
                parts["tile"].append(np.full(int(keep.sum()), index, np.uint8))
        info["returnsRead"] = total
        info["withheldExcluded"] = withheld
        info["noiseOrWaterExcluded"] = excluded
        info["collected"] = sorted({gps_date(gmin), gps_date(gmax)})
        info["problems"] = check_tile_header(nominal, mins, maxs, outside)
        if info["crs"] != "EPSG:8693 + GUVD04":
            info["problems"].append("coordinate reference differs from EPSG:8693 + GUVD04")
        infos.append(info)
    points = {k: np.concatenate(v) for k, v in parts.items()}
    summary = {"tiles": infos, "emptyCells10m": int(np.count_nonzero(coverage == 0)),
               "cells10m": int(coverage.size)}
    np.savez_compressed(cache, **points)
    summary_cache.write_text(json.dumps(summary))
    return points, summary


@dataclass
class CropMask:
    """1 m raster of where returns are kept: the corridor plus a margin, the whole
    outlines that intersect it and a band each side of the tile seam."""
    e0: float
    n0: float
    mask: np.ndarray
    digest: str

    def __call__(self, x, y) -> np.ndarray:
        c = np.floor(np.asarray(x) - self.e0).astype(int)
        r = np.floor(np.asarray(y) - self.n0).astype(int)
        ok = (c >= 0) & (r >= 0) & (c < self.mask.shape[1]) & (r < self.mask.shape[0])
        out = np.zeros(c.shape, bool)
        out[ok] = self.mask[r[ok], c[ok]]
        return out


def build_crop_mask(route: Route, rings, seam_n: float = 1492000.0) -> CropMask:
    import shapely
    e0, n0 = EXTENT[0], EXTENT[1]
    cols = int(EXTENT[2] - EXTENT[0])
    rows = int(EXTENT[3] - EXTENT[1])
    cx, cy = np.meshgrid(e0 + 0.5 + np.arange(cols), n0 + 0.5 + np.arange(rows))
    region = route.line.buffer(CORRIDOR_HALF_WIDTH_M + ALIGN_MARGIN_M + 2, cap_style="flat")
    for ring in rings:
        minx, miny = min(p[0] for p in ring), min(p[1] for p in ring)
        maxx, maxy = max(p[0] for p in ring), max(p[1] for p in ring)
        m = ALIGN_MARGIN_M + ALIGN_RANGE_M + 2
        region = region.union(shapely.box(minx - m, miny - m, maxx + m, maxy + m))
    mask = shapely.contains_xy(region, cx, cy) | (np.abs(cy - seam_n) < 4)
    digest = hashlib.sha256(mask.tobytes() + json.dumps(EXTENT).encode()).hexdigest()
    return CropMask(e0, n0, mask, digest)


# --------------------------------------------------------------------------------------
# Deterministic hold-out split
# --------------------------------------------------------------------------------------


def _cell_rank(ce: np.ndarray, cn: np.ndarray) -> np.ndarray:
    out = np.empty(ce.size, np.uint64)
    for i, (a, b) in enumerate(zip(ce.tolist(), cn.tolist())):
        h = hashlib.sha256(f"{SPLIT_VERSION}:{a}:{b}".encode()).digest()
        out[i] = int.from_bytes(h[:8], "big")
    return out


def split_holdout(x, y, minimum=HOLDOUT_MINIMUM, fraction=HOLDOUT_FRACTION) -> np.ndarray:
    """Withhold whole 2 m cells of a global grid, in a fixed hash order, until at least
    `minimum` returns and `fraction` of them are reserved. Depends only on return
    positions: never on outline order, identifiers or any fitted value."""
    x = np.asarray(x)
    y = np.asarray(y)
    held = np.zeros(x.size, bool)
    if x.size == 0:
        return held
    ce = np.floor(x / SPLIT_CELL_M).astype(np.int64)
    cn = np.floor(y / SPLIT_CELL_M).astype(np.int64)
    cells, inverse, counts = np.unique(np.stack([ce, cn], 1), axis=0, return_inverse=True, return_counts=True)
    inverse = inverse.reshape(-1)
    rank = _cell_rank(cells[:, 0], cells[:, 1])
    order = np.lexsort((cells[:, 1], cells[:, 0], rank))
    target = max(minimum, math.ceil(fraction * x.size))
    taken = np.cumsum(counts[order])
    k = int(np.searchsorted(taken, target)) + 1
    chosen = np.zeros(cells.shape[0], bool)
    chosen[order[:k]] = True
    held[:] = chosen[inverse]
    return held


# --------------------------------------------------------------------------------------
# Roof surfaces
# --------------------------------------------------------------------------------------


def local_smoothness(x, y, z, radius=SMOOTH_RADIUS_M) -> np.ndarray:
    """RMS distance to the best local plane through each return's neighbours (NaN when
    too few neighbours)."""
    from scipy.spatial import cKDTree

    n = x.size
    out = np.full(n, np.nan)
    if n == 0:
        return out
    tree = cKDTree(np.c_[x, y])
    lists = tree.query_ball_point(np.c_[x, y], radius)
    sizes = np.fromiter((len(v) for v in lists), int, n)
    flat = np.fromiter((i for v in lists for i in v), int, int(sizes.sum()))
    owner = np.repeat(np.arange(n), sizes)
    xs = x[flat] - x[owner]
    ys = y[flat] - y[owner]
    zs = z[flat] - z[owner]

    def s(v):
        return np.bincount(owner, v, n)

    m = np.maximum(sizes, 1)
    mx, my, mz = s(xs) / m, s(ys) / m, s(zs) / m
    cov = np.empty((n, 3, 3))
    cov[:, 0, 0] = s(xs * xs) / m - mx * mx
    cov[:, 0, 1] = cov[:, 1, 0] = s(xs * ys) / m - mx * my
    cov[:, 0, 2] = cov[:, 2, 0] = s(xs * zs) / m - mx * mz
    cov[:, 1, 1] = s(ys * ys) / m - my * my
    cov[:, 1, 2] = cov[:, 2, 1] = s(ys * zs) / m - my * mz
    cov[:, 2, 2] = s(zs * zs) / m - mz * mz
    smallest = np.linalg.eigvalsh(cov)[:, 0]
    ok = sizes >= SMOOTH_MIN_NEIGHBOURS
    out[ok] = np.sqrt(np.maximum(smallest[ok], 0))
    return out


def fit_roof(x, y, z, origin, seed: int) -> dict:
    """Planar facets by sequential RANSAC on training returns only."""

    rng = np.random.default_rng(seed)
    X = np.asarray(x) - origin[0]
    Y = np.asarray(y) - origin[1]
    Z = np.asarray(z, float)
    n = Z.size
    remaining = np.arange(n)
    planes: list[tuple[float, float, float]] = []
    min_support = max(12, int(0.06 * n))
    max_grad = math.tan(math.radians(PLANE_MAX_SLOPE_DEG))
    while remaining.size >= min_support and len(planes) < PLANE_MAX_FACETS:
        P = remaining
        trip = np.stack([rng.choice(P.size, 3, replace=False) for _ in range(PLANE_ITERATIONS)])
        A = np.stack([X[P][trip], Y[P][trip], np.ones(trip.shape)], -1)
        b = Z[P][trip]
        det = np.linalg.det(A)
        good = np.abs(det) > 1e-6
        if not good.any():
            break
        coef = np.linalg.solve(A[good], b[good][..., None])[..., 0]
        coef = coef[np.hypot(coef[:, 0], coef[:, 1]) <= max_grad]
        if coef.size == 0:
            break
        res = np.abs(Z[P][None, :] - (coef[:, :1] * X[P][None, :] + coef[:, 1:2] * Y[P][None, :] + coef[:, 2:3]))
        counts = (res < PLANE_INLIER_M).sum(1)
        best = coef[int(np.argmax(counts))]
        inl = np.abs(Z[P] - (best[0] * X[P] + best[1] * Y[P] + best[2])) < PLANE_INLIER_M
        for _ in range(3):
            if inl.sum() < 3:
                break
            M = np.c_[X[P][inl], Y[P][inl], np.ones(int(inl.sum()))]
            best = np.linalg.lstsq(M, Z[P][inl], rcond=None)[0]
            inl = np.abs(Z[P] - (best[0] * X[P] + best[1] * Y[P] + best[2])) < PLANE_INLIER_M
        if inl.sum() < min_support:
            break
        planes.append((float(best[0]), float(best[1]), float(best[2])))
        remaining = P[~inl]

    model = {"origin": [float(origin[0]), float(origin[1])], "facets": planes}
    if not planes:
        model.update(labels=None, rms=math.inf, inlierShare=0.0, pitched=False)
        return model
    C = np.asarray(planes)
    res = np.abs(Z[:, None] - (X[:, None] * C[:, 0] + Y[:, None] * C[:, 1] + C[:, 2]))
    label = np.argmin(res, 1)
    best_res = res[np.arange(n), label]
    valid = best_res < PLANE_ASSIGN_M
    model["rms"] = float(np.sqrt(np.mean(best_res[valid] ** 2))) if valid.any() else math.inf
    model["inlierShare"] = float(valid.mean())
    slopes = np.degrees(np.arctan(np.hypot(C[:, 0], C[:, 1])))
    share = np.bincount(label[valid], minlength=len(planes)) / max(1, int(valid.sum()))
    model["pitched"] = bool(np.any((slopes >= PITCH_MIN_DEG) & (share >= PITCH_MIN_SHARE)))
    model["pitchedShare"] = float(share[slopes >= PITCH_MIN_DEG].sum())
    return model


def label_grid(model: dict, ring, x, y, z) -> None:
    """Attach a 0.5 m facet label grid over the outline's box, voted by training returns;
    empty cells take the nearest label."""
    from scipy import ndimage

    if not model["facets"]:
        return
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    e0 = math.floor(min(xs) / LABEL_CELL_M) * LABEL_CELL_M
    n0 = math.floor(min(ys) / LABEL_CELL_M) * LABEL_CELL_M
    cols = int(math.ceil((max(xs) - e0) / LABEL_CELL_M)) + 1
    rows = int(math.ceil((max(ys) - n0) / LABEL_CELL_M)) + 1
    ox, oy = model["origin"]
    C = np.asarray(model["facets"])
    X = np.asarray(x) - ox
    Y = np.asarray(y) - oy
    res = np.abs(np.asarray(z)[:, None] - (X[:, None] * C[:, 0] + Y[:, None] * C[:, 1] + C[:, 2]))
    label = np.argmin(res, 1)
    valid = res[np.arange(label.size), label] < PLANE_ASSIGN_M
    c = np.clip(((np.asarray(x) - e0) / LABEL_CELL_M).astype(int), 0, cols - 1)
    r = np.clip(((np.asarray(y) - n0) / LABEL_CELL_M).astype(int), 0, rows - 1)
    votes = np.zeros((rows * cols, len(model["facets"])), int)
    np.add.at(votes, (r[valid] * cols + c[valid], label[valid]), 1)
    grid = np.where(votes.sum(1) > 0, votes.argmax(1), -1).reshape(rows, cols)
    if (grid >= 0).any():
        _, (ir, ic) = ndimage.distance_transform_edt(grid < 0, return_indices=True)
        grid = grid[ir, ic]
    model["grid"] = {"e0": round(e0, 1), "n0": round(n0, 1), "cell": LABEL_CELL_M, "cols": cols, "rows": rows,
                     "labels": grid}


def predict(model: dict, x, y) -> np.ndarray:
    g = model["grid"]
    labels = g["labels"]
    if not isinstance(labels, np.ndarray):
        labels = rle_decode(labels, g["rows"] * g["cols"]).reshape(g["rows"], g["cols"])
    c = np.clip(np.floor((np.asarray(x) - g["e0"]) / g["cell"]).astype(int), 0, g["cols"] - 1)
    r = np.clip(np.floor((np.asarray(y) - g["n0"]) / g["cell"]).astype(int), 0, g["rows"] - 1)
    C = np.asarray(model["facets"], float)
    k = labels[r, c]
    ox, oy = model["origin"]
    return C[k, 0] * (np.asarray(x) - ox) + C[k, 1] * (np.asarray(y) - oy) + C[k, 2]


def rle_encode(values: np.ndarray) -> list[int]:
    flat = np.asarray(values).reshape(-1)
    out: list[int] = []
    start = 0
    for i in range(1, flat.size + 1):
        if i == flat.size or flat[i] != flat[start]:
            out += [int(flat[start]), i - start]
            start = i
    return out


def rle_decode(pairs, size: int) -> np.ndarray:
    out = np.repeat(np.asarray(pairs[0::2], int), np.asarray(pairs[1::2], int))
    if out.size != size:
        raise SurveyError("Label grid length does not match its size")
    return out


def compact_model(model: dict) -> dict:
    """Round a fitted model to its stored form (the form that is scored)."""
    g = model["grid"]
    return {
        "origin": [round(model["origin"][0], 1), round(model["origin"][1], 1)],
        "facets": [[round(a, 4), round(b, 4), round(c, 3)] for a, b, c in model["facets"]],
        "grid": {"e0": g["e0"], "n0": g["n0"], "cell": g["cell"], "cols": g["cols"], "rows": g["rows"],
                 "labels": rle_encode(g["labels"])},
    }


def estimated_top(ring, ground: Ground) -> float:
    """Positive low-rise estimate, the same rule as the existing preparation."""
    import shapely
    poly = shapely.Polygon(ring)
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    gx, gy = np.meshgrid(np.arange(min(xs), max(xs) + 1e-9, 2.0), np.arange(min(ys), max(ys) + 1e-9, 2.0))
    inside = shapely.contains_xy(poly, gx, gy)
    sx = np.r_[xs, np.mean(xs), gx[inside]]
    sy = np.r_[ys, np.mean(ys), gy[inside]]
    storeys = 2 if abs(_ring_area(ring)) >= LARGE_FOOTPRINT_M2 else 1
    return float(np.max(ground(sx, sy)) + storeys * STOREY_M + PARAPET_M)


@dataclass
class RoofResult:
    key: str
    ring: tuple
    third: int
    along: float
    status: str
    reason: str
    counts: dict
    model: dict | None = None
    held: dict | None = None  # x, y, z of withheld returns (never written to Git)
    mae: float | None = None
    estimated_top: float | None = None
    shift: tuple | None = None
    align_score: np.ndarray | None = None


def analyse_roof(ring, key, points, ground: Ground, route: Route, index) -> RoofResult:
    import shapely

    poly = shapely.Polygon(ring)
    boundary = shapely.LinearRing(ring)
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    cx, cy = poly.centroid.x, poly.centroid.y
    along = float(route.along([cx], [cy])[0])
    third = int(route.third([along])[0])
    m = ALIGN_MARGIN_M + ALIGN_RANGE_M
    sel = index(min(xs) - m, min(ys) - m, max(xs) + m, max(ys) + m)
    x, y, z = points["x"][sel], points["y"][sel], points["z"][sel]
    ret, nret = points["ret"][sel], points["nret"][sel]
    hag = z - ground(x, y)
    inside = shapely.contains_xy(poly, x, y)
    dist = shapely.distance(boundary, shapely.points(x, y)) if x.size else np.zeros(0)
    interior = inside & (dist >= EDGE_MARGIN_M)
    elevated = hag >= MIN_ROOF_HAG_M
    last = ret >= nret
    rough_pool = elevated & last
    rms = np.full(x.size, np.nan)
    rms[rough_pool] = local_smoothness(x[rough_pool], y[rough_pool], z[rough_pool])
    smooth = rough_pool & (rms <= SMOOTH_MAX_RMS_M)
    partial = elevated & ~last
    rough = rough_pool & ~smooth
    eligible = interior & smooth
    low = interior & (hag < LOW_HAG_M)

    # Interior 1 m cells and those holding an eligible return (missing returns).
    gx, gy = np.meshgrid(np.arange(math.floor(min(xs)), math.ceil(max(xs))) + 0.5,
                         np.arange(math.floor(min(ys)), math.ceil(max(ys))) + 0.5)
    cin = shapely.contains_xy(poly, gx, gy)
    cin &= shapely.distance(boundary, shapely.points(gx, gy)) >= EDGE_MARGIN_M
    cells = int(cin.sum())
    covered = 0
    if cells and eligible.any():
        occupied = set(zip(np.floor(x[eligible]).astype(int).tolist(), np.floor(y[eligible]).astype(int).tolist()))
        covered = sum(1 for a, b in zip(np.floor(gx[cin]).astype(int).tolist(), np.floor(gy[cin]).astype(int).tolist())
                      if (a, b) in occupied)
    n_elev = int((interior & elevated).sum())
    counts = {
        "insideReturns": int(inside.sum()),
        "interiorReturns": int(interior.sum()),
        "edgeExcluded": int((inside & ~interior & elevated).sum()),
        "partialReturnsExcluded": int((interior & partial).sum()),
        "roughReturnsExcluded": int((interior & rough).sum()),
        "openGroundReturns": int(low.sum()),
        "eligibleReturns": int(eligible.sum()),
        "interiorCells": cells,
        "cellsWithoutEligibleReturn": cells - covered,
    }
    foliage_share = (int((interior & (partial | rough)).sum()) / n_elev) if n_elev else 0.0
    coverage = covered / cells if cells else 0.0
    open_share = int(low.sum()) / max(1, int(interior.sum()))
    counts["foliageShare"] = round(foliage_share, 3)
    counts["coverage"] = round(coverage, 3)

    inside_survey = (min(xs) >= SURVEY_BOUNDS[0] and max(xs) <= SURVEY_BOUNDS[2]
                     and min(ys) >= SURVEY_BOUNDS[1] and max(ys) <= SURVEY_BOUNDS[3])
    if not inside_survey:
        status, reason = "estimate", "outline extends beyond the survey tiles"
    elif cells == 0:
        status, reason = "estimate", "too small for interior returns"
    elif open_share >= NEWER_MIN_OPEN_SHARE and coverage < COVERAGE_MIN_SHARE:
        status, reason = "estimate", "open ground in the 2020 scan (newer or missing structure)"
    elif foliage_share > FOLIAGE_MAX_SHARE:
        status, reason = "estimate", "roof hidden by canopy"
    elif coverage < COVERAGE_MIN_SHARE or int(eligible.sum()) < MIN_ELIGIBLE_RETURNS:
        status, reason = "estimate", "insufficient roof returns"
    else:
        status, reason = "measured", "eligible"
    result = RoofResult(key=key, ring=ring, third=third, along=along, status=status, reason=reason, counts=counts)

    # Alignment evidence on a 0.25 m raster: planar roof returns count for an outline,
    # open ground counts against it.
    weight = np.where(smooth, 1.0, 0.0) - np.where(hag < LOW_HAG_M, 1.0, 0.0)
    result.align_score = alignment_surface(poly, x, y, weight)

    if status != "measured":
        result.estimated_top = round(estimated_top(ring, ground), 2)
        return result

    ex, ey, ez = x[eligible], y[eligible], z[eligible]
    held = split_holdout(ex, ey)
    counts["heldOut"] = int(held.sum())
    counts["training"] = int((~held).sum())
    seed = int(key[:16], 16)
    model = fit_roof(ex[~held], ey[~held], ez[~held], ring[0], seed)
    label_grid(model, ring, ex[~held], ey[~held], ez[~held])
    if not model["facets"]:
        result.status, result.reason = "estimate", "no planar roof found"
        result.estimated_top = round(estimated_top(ring, ground), 2)
        result.held = {"x": ex[held], "y": ey[held], "z": ez[held]}
        return result
    if model["rms"] > FIT_MAX_RMS_M or model["inlierShare"] < FIT_MIN_INLIER_SHARE:
        result.reason = "measured with a weak planar fit (possible foliage)"
    result.model = model
    result.held = {"x": ex[held], "y": ey[held], "z": ez[held]}
    stored = compact_model(model)
    result.mae = float(np.median(np.abs(predict(stored, ex[held], ey[held]) - ez[held])))
    return result


def alignment_surface(poly, x, y, weight) -> np.ndarray:
    """Score of the outline shifted by (dx, dy) on a ±3 m grid, step 0.25 m:
    sum of weights of returns inside the shifted outline."""
    import shapely

    steps = int(round(ALIGN_RANGE_M / ALIGN_STEP_M))
    size = 2 * steps + 1
    if x.size == 0:
        return np.zeros((size, size))
    minx, miny, maxx, maxy = poly.bounds
    pad = ALIGN_RANGE_M + ALIGN_STEP_M
    e0, n0 = minx - pad, miny - pad
    cols = int(math.ceil((maxx + pad - e0) / ALIGN_STEP_M))
    rows = int(math.ceil((maxy + pad - n0) / ALIGN_STEP_M))
    W = np.zeros((rows, cols))
    c = np.floor((x - e0) / ALIGN_STEP_M).astype(int)
    r = np.floor((y - n0) / ALIGN_STEP_M).astype(int)
    ok = (c >= 0) & (r >= 0) & (c < cols) & (r < rows)
    np.add.at(W, (r[ok], c[ok]), weight[ok])
    gx, gy = np.meshgrid(e0 + (np.arange(cols) + 0.5) * ALIGN_STEP_M, n0 + (np.arange(rows) + 0.5) * ALIGN_STEP_M)
    M = shapely.contains_xy(poly, gx, gy).astype(float)
    out = np.zeros((size, size))
    for i, dy in enumerate(range(-steps, steps + 1)):
        for j, dx in enumerate(range(-steps, steps + 1)):
            # The outline moved by (dx, dy) cells covers W at (r + dy, c + dx).
            src = M[max(0, -dy):rows - max(0, dy), max(0, -dx):cols - max(0, dx)]
            dst = W[max(0, dy):rows - max(0, -dy), max(0, dx):cols - max(0, -dx)]
            out[i, j] = float((src * dst).sum())
    return out


def best_shift(surface: np.ndarray) -> tuple[float, float]:
    steps = (surface.shape[0] - 1) // 2
    i, j = np.unravel_index(int(np.argmax(surface)), surface.shape)
    # Prefer the smallest shift among ties.
    best = surface[i, j]
    ii, jj = np.nonzero(surface >= best - 1e-9)
    k = int(np.argmin((ii - steps) ** 2 + (jj - steps) ** 2))
    return (float((jj[k] - steps) * ALIGN_STEP_M), float((ii[k] - steps) * ALIGN_STEP_M))


# --------------------------------------------------------------------------------------
# Canopy groups and gaps
# --------------------------------------------------------------------------------------


def analyse_canopy(points, ground: Ground, route: Route, rings, rough_or_partial_inside) -> dict:
    """Vegetation returns in the corridor: at least 2.5 m above ground and either away
    from every outline or a partial / rough return over one. Grouped on a 1 m grid."""
    import shapely
    from scipy import ndimage
    from scipy.spatial import ConvexHull

    x, y, z = points["x"], points["y"], points["z"]
    in_corr = shapely.contains_xy(route.corridor, x, y)
    hag = z - ground(x, y)
    veg = in_corr & (hag >= CANOPY_MIN_HAG_M)
    near_outline = np.zeros(x.size, bool)
    for ring in rings:
        grown = shapely.Polygon(ring).buffer(FOOTPRINT_CLEAR_M, join_style="mitre")
        minx, miny, maxx, maxy = grown.bounds
        box = (x >= minx) & (x <= maxx) & (y >= miny) & (y <= maxy) & veg
        idx = np.nonzero(box)[0]
        near_outline[idx[shapely.contains_xy(grown, x[idx], y[idx])]] = True
    veg &= ~near_outline | rough_or_partial_inside
    minx, miny, maxx, maxy = route.corridor.bounds
    e0, n0 = math.floor(minx), math.floor(miny)
    cols, rows = int(math.ceil(maxx)) - e0, int(math.ceil(maxy)) - n0
    c = np.floor(x[veg] - e0).astype(int)
    r = np.floor(y[veg] - n0).astype(int)
    count = np.zeros((rows, cols), int)
    top = np.full((rows, cols), -np.inf)
    height = np.zeros((rows, cols))
    np.add.at(count, (r, c), 1)
    np.maximum.at(top, (r, c), z[veg])
    np.maximum.at(height, (r, c), hag[veg])
    gx, gy = np.meshgrid(e0 + 0.5 + np.arange(cols), n0 + 0.5 + np.arange(rows))
    corridor_cells = shapely.contains_xy(route.corridor, gx, gy)
    canopy = (count >= CANOPY_MIN_POINTS) & corridor_cells
    labels, n = ndimage.label(canopy, structure=np.ones((3, 3), int))
    groups = []
    keep = np.zeros(canopy.shape, bool)
    areas = np.bincount(labels.reshape(-1), minlength=n + 1)
    for g in range(1, n + 1):
        if areas[g] < CANOPY_MIN_AREA_M2:
            continue
        cells = labels == g
        keep |= cells
        px, py = gx[cells], gy[cells]
        corners = np.concatenate([np.c_[px + dx, py + dy] for dx in (-0.5, 0.5) for dy in (-0.5, 0.5)])
        hull = corners[ConvexHull(corners).vertices]
        along = route.along(px, py)
        side = route.side(px, py)
        groups.append({
            "hull": [[r1(e), r1(nn)] for e, nn in hull],
            "area": int(areas[g]),
            "heightP50": round(float(np.percentile(height[cells], 50)), 1),
            "heightMax": round(float(height[cells].max()), 1),
            "topMax": round(float(top[cells].max()), 1),
            "along": [round(float(along.min()), 1), round(float(along.max()), 1)],
            "side": "both" if (side.min() < 0 < side.max()) else ("east" if side.min() >= 0 else "west"),
        })
    groups.sort(key=lambda gp: (gp["along"][0], gp["hull"][0]))

    # Gaps: route stretches with no canopy cell in the near-street band on one side.
    px, py = gx[keep], gy[keep]
    along = route.along(px, py)
    lateral = route.side(px, py)
    gaps = []
    over_road = []
    stations = np.arange(0.0, route.length, 1.0)
    for name, sel in (("east", (lateral > 0) & (lateral <= CANOPY_NEAR_BAND_M)),
                      ("west", (lateral < 0) & (lateral >= -CANOPY_NEAR_BAND_M))):
        present = np.zeros(stations.size, bool)
        idx = np.clip(np.floor(along[sel]).astype(int), 0, stations.size - 1)
        present[idx] = True
        gaps += [{"side": name, "from": a, "to": b} for a, b in _runs(~present, CANOPY_MIN_GAP_M)]
    sel = np.abs(lateral) <= CANOPY_ROAD_BAND_M
    present = np.zeros(stations.size, bool)
    present[np.clip(np.floor(along[sel]).astype(int), 0, stations.size - 1)] = True
    over_road = [{"from": a, "to": b} for a, b in _runs(present, 1.0)]

    third_cells = route.third(route.along(gx[corridor_cells], gy[corridor_cells]))
    third_canopy = route.third(along)
    cover = [round(float(np.count_nonzero(third_canopy == t)) / max(1, int(np.count_nonzero(third_cells == t))), 3)
             for t in range(3)]
    return {"groups": groups, "gaps": gaps, "overRoad": over_road, "coverByThird": cover,
            "missingCells": int(np.count_nonzero(corridor_cells & (count == 0) & ~_any_return(points, e0, n0, rows, cols)))}


def _any_return(points, e0, n0, rows, cols) -> np.ndarray:
    c = np.floor(points["x"] - e0).astype(int)
    r = np.floor(points["y"] - n0).astype(int)
    ok = (c >= 0) & (r >= 0) & (c < cols) & (r < rows)
    out = np.zeros((rows, cols), bool)
    out[r[ok], c[ok]] = True
    return out


def _runs(flags: np.ndarray, min_len: float) -> list[tuple[float, float]]:
    out = []
    start = None
    for i, f in enumerate(list(flags) + [False]):
        if f and start is None:
            start = i
        elif not f and start is not None:
            if i - start >= min_len:
                out.append((float(start), float(i)))
            start = None
    return out


# --------------------------------------------------------------------------------------
# Checks across the whole corridor
# --------------------------------------------------------------------------------------


def datum_check(points, ground: Ground) -> dict:
    """Ground-classified returns against the DEM (both should be GUVD04)."""
    g = points["cls"] == 2
    res = points["z"][g] - ground(points["x"][g], points["y"][g])
    med = float(np.median(res)) if res.size else math.nan
    return {"groundReturns": int(res.size), "medianOffset": round(med, 3),
            "p95AbsOffset": round(float(np.percentile(np.abs(res), 95)), 3) if res.size else None,
            "pass": bool(res.size > 100 and abs(med) <= DATUM_FLAG_M)}


def seam_check(points, ground: Ground, seam_n=1492000.0) -> dict:
    """Ground returns within 3 m each side of the tile seam: same height offset and a
    comparable density, so neither tile is shifted or truncated."""
    g = (points["cls"] == 2) & (np.abs(points["y"] - seam_n) < 3)
    res = points["z"][g] - ground(points["x"][g], points["y"][g])
    south = points["y"][g] < seam_n
    if south.sum() < 50 or (~south).sum() < 50:
        return {"pass": False, "reason": "too few ground returns at the seam"}
    diff = float(np.median(res[~south]) - np.median(res[south]))
    ratio = float((~south).sum() / south.sum())
    tile_ok = bool(np.all(points["tile"][g][south] == 0) and np.all(points["tile"][g][~south] == 1))
    return {"medianStep": round(diff, 3), "densityRatio": round(ratio, 2), "returnsFromExpectedTile": tile_ok,
            "pass": bool(abs(diff) <= SEAM_FLAG_M and 0.5 <= ratio <= 2.0 and tile_ok)}


def alignment_check(results: list[RoofResult]) -> dict:
    measured = [r for r in results if r.status == "measured" and r.align_score is not None]
    if not measured:
        return {"pass": False, "reason": "no measured roofs"}
    total = sum(r.align_score for r in measured)
    shift = best_shift(total)
    per = [math.hypot(*best_shift(r.align_score)) for r in measured]
    return {"bestCommonShift": [shift[0], shift[1]], "shiftMagnitude": round(math.hypot(*shift), 2),
            "medianRoofShift": round(float(np.median(per)), 2),
            "roofsShiftedOverFlag": int(sum(1 for p in per if p > ALIGN_FLAG_M)),
            "roofs": len(measured), "pass": bool(math.hypot(*shift) <= ALIGN_FLAG_M)}


# --------------------------------------------------------------------------------------
# Pipeline
# --------------------------------------------------------------------------------------


class GridIndex:
    """Return indices of points inside an axis-aligned box using a 10 m bucket grid."""

    def __init__(self, x, y, size=10.0):
        self.size = size
        self.e0 = float(np.floor(x.min())) if x.size else 0.0
        self.n0 = float(np.floor(y.min())) if y.size else 0.0
        self.x = x
        self.y = y
        ci = np.floor((x - self.e0) / size).astype(np.int64)
        cj = np.floor((y - self.n0) / size).astype(np.int64)
        self.key = ci * 100000 + cj
        self.order = np.argsort(self.key, kind="stable")
        self.sorted = self.key[self.order]

    def __call__(self, minx, miny, maxx, maxy) -> np.ndarray:
        parts = []
        for ci in range(int((minx - self.e0) // self.size), int((maxx - self.e0) // self.size) + 1):
            lo = ci * 100000 + int((miny - self.n0) // self.size)
            hi = ci * 100000 + int((maxy - self.n0) // self.size)
            a = np.searchsorted(self.sorted, lo, "left")
            b = np.searchsorted(self.sorted, hi, "right")
            parts.append(self.order[a:b])
        idx = np.sort(np.concatenate(parts)) if parts else np.zeros(0, int)
        x, y = self.x[idx], self.y[idx]
        return idx[(x >= minx) & (x <= maxx) & (y >= miny) & (y <= maxy)]


def corridor_rings(structures: dict, route: Route):
    """Canonical exterior rings of every whole outline intersecting the corridor.
    Attributes are never read."""
    import shapely

    _check_wkid(structures, "Structure layer")
    rings = []
    multi = 0
    for feature in structures["features"]:
        geom_rings = feature["geometry"]["rings"]
        multi += len(geom_rings) > 1
        rings.append(canonical_ring(geom_rings[0]))
    index_rings(rings)  # fails on duplicates
    chosen = [r for r in rings if shapely.Polygon(r).intersects(route.corridor)]
    return chosen, len(rings), multi


def analyse(points, ground: Ground, route: Route, rings) -> dict:
    index = GridIndex(points["x"], points["y"])
    results = []
    for ring in rings:
        results.append(analyse_roof(ring, ring_key(ring), points, ground, route, index))
    rough_inside = _rough_or_partial(points, ground, rings, index)
    canopy = analyse_canopy(points, ground, route, rings, rough_inside)
    return {"roofs": results, "canopy": canopy, "datum": datum_check(points, ground),
            "seam": seam_check(points, ground), "alignment": alignment_check(results)}


def _rough_or_partial(points, ground, rings, index) -> np.ndarray:
    """Returns over an outline that look like foliage: partial or locally rough."""
    import shapely

    out = np.zeros(points["x"].size, bool)
    for ring in rings:
        grown = shapely.Polygon(ring).buffer(FOOTPRINT_CLEAR_M, join_style="mitre")
        idx = index(*grown.bounds)
        idx = idx[shapely.contains_xy(grown, points["x"][idx], points["y"][idx])]
        x, y, z = points["x"][idx], points["y"][idx], points["z"][idx]
        hag = z - ground(x, y)
        elevated = hag >= CANOPY_MIN_HAG_M
        partial = points["ret"][idx] < points["nret"][idx]
        pool = elevated & ~partial
        rms = np.full(idx.size, np.nan)
        rms[pool] = local_smoothness(x[pool], y[pool], z[pool])
        out[idx[elevated & (partial | ~(rms <= SMOOTH_MAX_RMS_M))]] = True
    return out


# --------------------------------------------------------------------------------------
# Outputs: anonymous record, compact surface data, withheld positions, drawing
# --------------------------------------------------------------------------------------


def holdout_document(results: list[RoofResult]) -> dict:
    roofs = []
    for r in sorted((r for r in results if r.held is not None and r.status == "measured"), key=lambda r: r.key):
        pts = [[round(float(a), 3), round(float(b), 3), round(float(c), 3)]
               for a, b, c in zip(r.held["x"], r.held["y"], r.held["z"])]
        roofs.append({"key": r.key, "ring": [list(p) for p in r.ring], "third": r.third,
                      "pitched": bool(r.model and r.model["pitched"]), "positions": pts})
    return {"splitVersion": SPLIT_VERSION, "digest": holdout_digest(roofs), "roofs": roofs}


def holdout_digest(roofs) -> str:
    text = json.dumps([[r["key"], r["positions"]] for r in roofs], separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()


def surface_document(results: list[RoofResult], canopy: dict, route: Route) -> dict:
    roofs = []
    for r in sorted(results, key=lambda r: r.key):
        entry = {"key": r.key, "ring": [list(p) for p in r.ring], "status": r.status}
        if r.status == "measured":
            entry.update(compact_model(r.model))
            entry["pitched"] = bool(r.model["pitched"])
            if r.reason != "eligible":
                entry["note"] = r.reason
        else:
            entry["reason"] = r.reason
            entry["estimatedTop"] = r.estimated_top
        roofs.append(entry)
    return {
        "schemaVersion": 1,
        "id": "barrigada-lirio-survey-surfaces",
        "purpose": "Validation data for p1.10 and p1.11. Not loaded by the viewer.",
        "crs": "EPSG:8693",
        "verticalDatum": "GUVD04 (Geoid12B) metres",
        "source": "NOAA 2020 Guam topobathy lidar (InPort 64811) and DEM (64812); USA Structures outlines (CC BY 4.0, ORNL and FEMA GRO); Census TIGERweb roads",
        "ringRule": "round each EPSG:8693 coordinate with round(v * 10) / 10, drop the closing and consecutive duplicate vertices, orient counter-clockwise, start at the lexicographically smallest vertex",
        "keyRule": "sha256 of the canonical ring as 'e,n;e,n;...' with one decimal",
        "facetRule": "height = a * (e - origin.e) + b * (n - origin.n) + c, for the facet labelled at the containing grid cell; labels run west to east, then south to north, as [label, run] pairs",
        "route": {"name": "Lirio Avenue", "length": round(route.length, 1), "path": [list(p) for p in route.path],
                  "corridorHalfWidth": CORRIDOR_HALF_WIDTH_M, "corridorCaps": "flat"},
        "roofs": roofs,
        "canopy": {"cell": CANOPY_CELL_M, "minHeightAboveGround": CANOPY_MIN_HAG_M, "groups": canopy["groups"],
                   "gaps": canopy["gaps"], "overRoad": canopy["overRoad"],
                   "gapRule": f"stretches of at least {CANOPY_MIN_GAP_M:g} m with no canopy cell within {CANOPY_NEAR_BAND_M:g} m of the centreline on that side; along-route metres from the north end"},
    }


def score_roofs(holdout: dict, heights_by_key: dict) -> list[dict]:
    """Per-roof median absolute error at the withheld positions."""
    out = []
    for roof in holdout["roofs"]:
        z = np.asarray([p[2] for p in roof["positions"]])
        h = heights_by_key.get(roof["key"])
        if h is None or len(h) != z.size or not np.all(np.isfinite(np.asarray(h, float))):
            mae = None
        else:
            mae = float(np.median(np.abs(np.asarray(h, float) - z)))
        out.append({"third": roof["third"], "pitched": roof["pitched"], "heldOut": int(z.size), "mae": mae})
    return out


def surface_heights(holdout: dict, surface: dict) -> dict:
    by_key = {r["key"]: r for r in surface["roofs"]}
    out = {}
    for roof in holdout["roofs"]:
        entry = by_key.get(roof["key"])
        if entry is None or entry.get("status") != "measured":
            continue
        pts = np.asarray(roof["positions"])
        out[roof["key"]] = predict(entry, pts[:, 0], pts[:, 1]).tolist()
    return out


def evaluation_summary(scored: list[dict], digest: str) -> dict:
    """Anonymous: errors sorted by value, aggregates per third, no keys or positions."""
    names = ["north", "middle", "south"]
    by_third = []
    for t in range(3):
        rows = [s for s in scored if s["third"] == t]
        maes = [s["mae"] for s in rows if s["mae"] is not None]
        by_third.append({"third": names[t], "tested": len(rows),
                         "passing": sum(1 for m in maes if m <= MAE_LIMIT_M),
                         "pitchedTested": sum(1 for s in rows if s["pitched"]),
                         "worstMedianAbsError": round(max(maes), 3) if maes else None})
    roofs = sorted(({"medianAbsError": None if s["mae"] is None else round(s["mae"], 3),
                     "heldOut": s["heldOut"], "pitched": s["pitched"]} for s in scored),
                   key=lambda s: (math.inf if s["medianAbsError"] is None else s["medianAbsError"], s["heldOut"], s["pitched"]))
    complete = all(b["tested"] >= 2 and b["passing"] == b["tested"] for b in by_third)
    return {"holdoutDigest": digest, "limit": MAE_LIMIT_M, "roofs": roofs, "byThird": by_third,
            "pitchedTested": sum(1 for s in scored if s["pitched"]),
            "pass": bool(complete and all(r["medianAbsError"] is not None for r in roofs))}


def build_record(analysis, route: Route, inputs: dict, totals: dict, holdout: dict) -> dict:
    results: list[RoofResult] = analysis["roofs"]
    status = {}
    for r in results:
        label = r.status if r.status == "measured" else f"estimate: {r.reason}"
        status[label] = status.get(label, 0) + 1
    weak = sum(1 for r in results if r.status == "measured" and r.reason != "eligible")
    exclusions = {}
    for r in results:
        for k, v in r.counts.items():
            if isinstance(v, int):
                exclusions[k] = exclusions.get(k, 0) + v
    per_third = []
    for t in range(3):
        rows = [r for r in results if r.third == t]
        per_third.append({"outlines": len(rows), "measured": sum(1 for r in rows if r.status == "measured"),
                          "estimates": sum(1 for r in rows if r.status != "measured")})
    surface = {r.key: {"status": "measured", **compact_model(r.model)} for r in results if r.status == "measured"}
    scored = score_roofs(holdout, surface_heights(holdout, {"roofs": [{"key": k, **v} for k, v in surface.items()]}))
    evaluation = evaluation_summary(scored, holdout["digest"])
    canopy = analysis["canopy"]
    flags = []
    for tile in inputs["tiles"]:
        flags += [f"{tile['name']}: {p}" for p in tile["problems"]]
    if not analysis["datum"]["pass"]:
        flags.append("ground returns and DEM disagree: possible datum mismatch")
    if not analysis["seam"]["pass"]:
        flags.append("tile seam check failed")
    if not analysis["alignment"]["pass"]:
        flags.append("outlines and roof returns are misaligned")
    for k, v in inputs["queries"].items():
        if not v["matchesPin"]:
            flags.append(f"{k} query differs from the pinned response; counts may differ")
    if weak:
        flags.append(f"{weak} measured roof(s) have a weak planar fit")
    estimates = sum(1 for r in results if r.status != "measured")
    if estimates:
        flags.append(f"{estimates} outline(s) keep an estimated low-rise height")
    if not evaluation["pass"]:
        flags.append("roof check open: a third lacks two passing roofs or a roof exceeds the limit")
    return {
        "schemaVersion": 1,
        "ticket": "p1.09",
        "purpose": "Offline cross-check of the Lirio corridor against the 2020 survey. Anonymous: no footprint keys, positions or location labels.",
        "inputs": inputs,
        "extent": {"minE": EXTENT[0], "minN": EXTENT[1], "maxE": EXTENT[2], "maxN": EXTENT[3], "crs": "EPSG:8693",
                   "verticalDatum": "GUVD04"},
        "route": {"name": "Lirio Avenue", "from": "N Sabana Barrigada Drive", "to": "S Sabana Barrigada Drive",
                  "length": round(route.length, 1), "thirds": route.thirds(),
                  "corridorHalfWidth": CORRIDOR_HALF_WIDTH_M, "corridorCaps": "flat"},
        "criteria": criteria(),
        "checks": {"datum": analysis["datum"], "seam": analysis["seam"], "alignment": analysis["alignment"],
                   "coverage": {"emptyCells10m": totals["emptyCells10m"], "cells10m": totals["cells10m"],
                                "corridorCellsWithoutReturns": canopy["missingCells"]}},
        "outlines": {"inExtent": totals["outlines"], "withInteriorRings": totals["multiRing"],
                     "intersectingCorridor": len(results), "byStatus": dict(sorted(status.items())),
                     "byThird": per_third},
        "exclusions": dict(sorted(exclusions.items())),
        "split": {"version": SPLIT_VERSION, "cell": SPLIT_CELL_M, "minimum": HOLDOUT_MINIMUM,
                  "fraction": HOLDOUT_FRACTION, "heldOut": sum(len(r["positions"]) for r in holdout["roofs"]),
                  "roofs": len(holdout["roofs"])},
        "evaluation": evaluation,
        "canopy": {"groups": len(canopy["groups"]), "coverByThird": canopy["coverByThird"],
                   "gaps": {s: {"count": sum(1 for g in canopy["gaps"] if g["side"] == s),
                                "length": round(sum(g["to"] - g["from"] for g in canopy["gaps"] if g["side"] == s), 1)}
                            for s in ("east", "west")},
                   "overRoadLength": round(sum(o["to"] - o["from"] for o in canopy["overRoad"]), 1)},
        "flags": flags,
    }


def criteria() -> dict:
    return {
        "interior": f"inside the outline and at least {EDGE_MARGIN_M:g} m from its edge",
        "roofReturn": f"last return, at least {MIN_ROOF_HAG_M:g} m above the DEM, local plane RMS at most {SMOOTH_MAX_RMS_M:g} m within {SMOOTH_RADIUS_M:g} m ({SMOOTH_MIN_NEIGHBOURS} neighbours)",
        "excluded": "withheld, noise and water classes; edge returns; partial returns (foliage); rough returns (foliage or clutter)",
        "eligibleRoof": f"inside both tiles; foliage share at most {FOLIAGE_MAX_SHARE:g}; at least {COVERAGE_MIN_SHARE:g} of interior 1 m cells hold an eligible return; at least {MIN_ELIGIBLE_RETURNS} eligible returns",
        "newerOrMissing": f"at least {NEWER_MIN_OPEN_SHARE:g} of interior returns within {LOW_HAG_M:g} m of ground and low coverage",
        "split": f"whole {SPLIT_CELL_M:g} m cells of a global grid ranked by sha256('{SPLIT_VERSION}:col:row'), taken until max({HOLDOUT_MINIMUM}, {HOLDOUT_FRACTION:g} of eligible) returns are withheld, before any fitting",
        "fit": f"sequential RANSAC planes (inlier {PLANE_INLIER_M:g} m, slope at most {PLANE_MAX_SLOPE_DEG:g}°, at most {PLANE_MAX_FACETS} facets) on training returns, {LABEL_CELL_M:g} m facet label grid",
        "pitched": f"a facet steeper than {PITCH_MIN_DEG:g}° holding at least {PITCH_MIN_SHARE:g} of the fitted returns",
        "pass": f"median absolute vertical error at most {MAE_LIMIT_M:g} m on every tested roof and at least two tested roofs in each third",
        "alignment": f"outline shifted within ±{ALIGN_RANGE_M:g} m (step {ALIGN_STEP_M:g} m) to maximise planar roof returns minus open-ground returns inside; flag above {ALIGN_FLAG_M:g} m",
        "datum": f"median ground-return offset from the DEM within {DATUM_FLAG_M:g} m",
        "seam": f"median ground step across the tile seam within {SEAM_FLAG_M:g} m and density ratio 0.5–2",
        "canopy": f"returns at least {CANOPY_MIN_HAG_M:g} m above ground, away from outlines (+{FOOTPRINT_CLEAR_M:g} m) or rough / partial over them; {CANOPY_CELL_M:g} m cells with {CANOPY_MIN_POINTS}+ returns; groups of {CANOPY_MIN_AREA_M2:g} m² or more",
    }


def write_svg(path: pathlib.Path, results: list[RoofResult], canopy: dict, route: Route) -> None:
    """Overview of measured and estimated outlines, canopy groups, gaps and thirds.
    Shows no withheld positions and does not mark which roofs were tested."""
    minx, miny, maxx, maxy = route.corridor.bounds
    for r in results:
        minx = min(minx, min(p[0] for p in r.ring))
        maxx = max(maxx, max(p[0] for p in r.ring))
        miny = min(miny, min(p[1] for p in r.ring))
        maxy = max(maxy, max(p[1] for p in r.ring))
    pad, scale = 12, 1.6
    w = (maxx - minx + 2 * pad) * scale
    h = (maxy - miny + 2 * pad) * scale + 70

    def pt(e, n):
        return f"{(e - minx + pad) * scale:.1f},{(maxy - n + pad) * scale:.1f}"

    def poly(coords):
        return " ".join(pt(e, n) for e, n in coords)

    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.0f}" height="{h:.0f}" viewBox="0 0 {w:.0f} {h:.0f}" font-family="sans-serif" font-size="11">',
           '<title>Lirio Avenue corridor against the 2020 NOAA survey</title>',
           f'<rect width="{w:.0f}" height="{h:.0f}" fill="#fbfaf7"/>']
    out.append(f'<polygon points="{poly(route.corridor.exterior.coords)}" fill="#eef1f4" stroke="#9aa5b1" stroke-dasharray="4 3"/>')
    for g in canopy["groups"]:
        out.append(f'<polygon points="{poly(g["hull"])}" fill="#5f9a55" fill-opacity="0.55" stroke="#3d6b35" stroke-width="0.6"/>')
    for r in sorted(results, key=lambda r: r.key):
        if r.status == "measured":
            out.append(f'<polygon points="{poly(r.ring)}" fill="#3b5f8a" stroke="#1f344d" stroke-width="0.8"/>')
        else:
            out.append(f'<polygon points="{poly(r.ring)}" fill="#f3d9a4" stroke="#b5832a" stroke-width="1" stroke-dasharray="3 2"/>')
    out.append(f'<polyline points="{poly(route.path)}" fill="none" stroke="#202020" stroke-width="2"/>')
    from shapely import ops
    for gap in canopy["gaps"]:
        seg = ops.substring(route.line, gap["from"], gap["to"])
        off = seg.offset_curve(6 if gap["side"] == "east" else -6) if seg.length > 0 else None
        if off is not None and not off.is_empty:
            out.append(f'<polyline points="{poly(off.coords)}" fill="none" stroke="#c0392b" stroke-width="2.5"/>')
    for t in (1, 2):
        p = route.line.interpolate(route.length * t / 3)
        out.append(f'<circle cx="{pt(p.x, p.y).split(",")[0]}" cy="{pt(p.x, p.y).split(",")[1]}" r="4" fill="#fff" stroke="#202020" stroke-width="1.5"/>')
    y0 = h - 58
    legend = [("#3b5f8a", "measured roof (2020 survey)"), ("#f3d9a4", "estimated height (no usable returns)"),
              ("#5f9a55", "canopy group"), ("#c0392b", "canopy gap beside the street"), ("#eef1f4", "30 m corridor")]
    for i, (colour, text) in enumerate(legend):
        x = 10 + (i % 3) * 230
        yy = y0 + (i // 3) * 20
        out.append(f'<rect x="{x}" y="{yy}" width="14" height="10" fill="{colour}" stroke="#555" stroke-width="0.5"/>')
        out.append(f'<text x="{x + 20}" y="{yy + 9}">{text}</text>')
    out.append(f'<text x="10" y="{h - 8:.0f}" fill="#555">North at top. Circles divide Lirio into equal thirds. EPSG:8693. NOAA 2020 lidar (public domain); outlines USA Structures, ORNL and FEMA GRO, CC BY 4.0; roads U.S. Census TIGERweb.</text>')
    out.append("</svg>")
    path.write_text("\n".join(out) + "\n")


# --------------------------------------------------------------------------------------
# Command line
# --------------------------------------------------------------------------------------


def _outside_repo(path: pathlib.Path) -> pathlib.Path:
    resolved = path.resolve()
    if resolved == REPO_ROOT or REPO_ROOT in resolved.parents:
        raise SurveyError("Working files and withheld positions must stay outside the repository")
    return resolved


def query_info(path: pathlib.Path, pin_key: str, data: dict) -> dict:
    digest = sha256_file(path)
    pin = PINNED_QUERIES[pin_key]
    return {"sha256": digest, "features": len(data["features"]), "matchesPin": digest == pin["sha256"]}


def cmd_run(args) -> int:
    work = _outside_repo(pathlib.Path(args.work))
    work.mkdir(parents=True, exist_ok=True)
    roads = json.loads(pathlib.Path(args.roads8).read_text())
    structures = json.loads(pathlib.Path(args.structures).read_text())
    route = Route.build(route_from_roads(roads))
    rings, outlines, multi = corridor_rings(structures, route)
    ground = load_ground(pathlib.Path(args.dem), work)
    crop = build_crop_mask(route, rings)
    points, summary = read_tiles([pathlib.Path(t) for t in args.tile], crop, work)
    analysis = analyse(points, ground, route, rings)
    holdout = holdout_document(analysis["roofs"])
    (work / "holdout.json").write_text(json.dumps(holdout, separators=(",", ":")) + "\n")
    inputs = {
        "tiles": summary["tiles"],
        "dem": {**PINNED_DEM, "inport": 64812, "collected": "2020-01-20 to 2020-07-14",
                "crs": "EPSG:8693 + GUVD04", "rights": "Public domain (U.S. Government work)"},
        "pointCloud": {"inport": 64811, "rights": "Public domain (U.S. Government work)"},
        "roads8": {**query_info(pathlib.Path(args.roads8), "roads8", roads), "vintage": "2026-01-01",
                   "source": "Census TIGERweb Transportation layer 8 (local roads)", "rights": "Public domain",
                   "envelope": list(EXTENT)},
        "structures": {**query_info(pathlib.Path(args.structures), "structures", structures),
                       "source": "USA Structures feature service layer 0, geometry only",
                       "dataEdit": "2026-10-29", "rights": "CC BY 4.0, Oak Ridge National Laboratory and FEMA Geospatial Response Office",
                       "envelope": list(EXTENT)},
    }
    totals = {"emptyCells10m": summary["emptyCells10m"], "cells10m": summary["cells10m"], "outlines": outlines,
              "multiRing": multi}
    record = build_record(analysis, route, inputs, totals, holdout)
    surface = surface_document(analysis["roofs"], analysis["canopy"], route)
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "survey-check.json").write_text(json.dumps(record, indent=1) + "\n")
    (out / "survey-surfaces.json").write_text(json.dumps(surface, separators=(",", ":")) + "\n")
    write_svg(out / "survey-overview.svg", analysis["roofs"], analysis["canopy"], route)
    ev = record["evaluation"]
    print(f"route {route.length:.1f} m; outlines in corridor {len(rings)}; status {record['outlines']['byStatus']}")
    for b in ev["byThird"]:
        print(f"  {b['third']}: tested {b['tested']} passing {b['passing']} pitched {b['pitchedTested']} worst {b['worstMedianAbsError']}")
    print(f"evaluation pass {ev['pass']}; holdout digest {ev['holdoutDigest'][:16]}; flags {len(record['flags'])}")
    return 0 if ev["pass"] else 1


def cmd_score(args) -> int:
    holdout = json.loads(pathlib.Path(args.holdout).read_text())
    if holdout_digest(holdout["roofs"]) != holdout["digest"]:
        raise SurveyError("Withheld positions do not match their digest")
    if args.expect:
        record = json.loads(pathlib.Path(args.expect).read_text())
        if record["evaluation"]["holdoutDigest"] != holdout["digest"]:
            raise SurveyError("Withheld positions differ from the committed split")
    if args.surface:
        heights = surface_heights(holdout, json.loads(pathlib.Path(args.surface).read_text()))
    else:
        rendered = json.loads(pathlib.Path(args.rendered).read_text())
        if rendered.get("holdoutDigest") != holdout["digest"]:
            raise SurveyError("Rendered heights were sampled at different positions")
        heights = rendered["heights"]
    summary = evaluation_summary(score_roofs(holdout, heights), holdout["digest"])
    text = json.dumps(summary, indent=1) + "\n"
    if args.out:
        pathlib.Path(args.out).write_text(text)
    else:
        sys.stdout.write(text)
    return 0 if summary["pass"] else 1


def main(argv=None) -> int:
    for var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
        os.environ.setdefault(var, "1")
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="analyse local public inputs")
    run.add_argument("--tile", action="append", required=True, help="NOAA 64811 COPC tile (give both)")
    run.add_argument("--dem", required=True, help="NOAA 64812 DEM tile 2020_260000e_1495000n_DEM.tif")
    run.add_argument("--roads8", required=True, help="TIGERweb layer 8 query result")
    run.add_argument("--structures", required=True, help="USA Structures geometry query result")
    run.add_argument("--work", required=True, help="working folder outside the repository")
    run.add_argument("--out", required=True, help="folder for the anonymous record, surface data and drawing")
    score = sub.add_parser("score", help="score heights at the withheld positions")
    score.add_argument("--holdout", required=True, help="holdout.json from the working folder")
    group = score.add_mutually_exclusive_group(required=True)
    group.add_argument("--surface", help="compact surface data (survey-surfaces.json format)")
    group.add_argument("--rendered", help='{"holdoutDigest": ..., "heights": {key: [heights in position order]}}')
    score.add_argument("--expect", help="committed record whose holdout digest must match")
    score.add_argument("--out", help="write the anonymous summary here instead of stdout")
    args = parser.parse_args(argv)
    try:
        return cmd_run(args) if args.command == "run" else cmd_score(args)
    except SurveyError as exc:
        print(f"survey check stopped: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
