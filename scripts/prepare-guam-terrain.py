#!/usr/bin/env python3
"""
Build the compact true-scale EPSG:8693 Guam 3D terrain grid from the public
2020 NOAA NGS Topobathy Lidar DEM: Guam (InPort 64812).

Source:
  https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/NGS_Guam_topobathy_DEM_2020_9323/
  CRS: EPSG:8693 (NAD83(MA11) / UTM zone 55N, true-scale meters)
  Vertical datum: GUVD04 (meters)

Usage (with uv, no global installs required):
  uv run --with rasterio --with numpy python3 scripts/prepare-guam-terrain.py

Cache:
  Reduced-resolution per-tile slices are cached outside git in
  $TMPDIR/explore-guam-dem-cache (or --cache-dir). Raw GeoTIFF tiles are never
  committed and are removed immediately after downsampling.

Outputs:
  public/data/guam-terrain.json  (metadata, bounds, origin, verification samples)
  public/data/guam-terrain.bin   (row-major little-endian Int16, 0.1 m units, -32768 = nodata)
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import pathlib
import tempfile
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any

import numpy as np
import rasterio

S3_BUCKET_URL = "https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com"
S3_PREFIX = "dem/NGS_Guam_topobathy_DEM_2020_9323/"
INPORT_URL = "https://www.fisheries.noaa.gov/inport/item/64812"

# Grid covers Guam main island + Cocos Island + ~2 km coastal/reef buffer in EPSG:8693
MIN_E = 240000.0
MAX_E = 280050.0
MIN_N = 1462000.0
MAX_N = 1512400.0
STEP_M = 150.0

COLS = int(round((MAX_E - MIN_E) / STEP_M)) + 1  # 268
ROWS = int(round((MAX_N - MIN_N) / STEP_M)) + 1  # 337

ORIGIN_E = (MIN_E + MAX_E) / 2.0  # 260025.0
ORIGIN_N = (MIN_N + MAX_N) / 2.0  # 1487200.0

ELEVATION_SCALE = 0.1
NODATA_INT16 = -32768
SOURCE_NODATA_THRESHOLD = -10000.0

# Independent verification points in EPSG:8693 (Barrigada Heights, USGS GNIS peaks/coast)
VERIFICATION_POINTS = [
    ("barrigada-heights-center", "Barrigada Heights tile center", 264250.0, 1492250.0),
    ("mount-lamlam-gnis", "Mount Lamlam (USGS GNIS)", 246807.7, 1475769.3),
    ("hagatna-gnis", "Hagåtña (USGS GNIS)", 256181.6, 1490690.0),
    ("cocos-island-gnis", "Cocos Island (USGS GNIS)", 245221.0, 1464444.0),
    ("ritidian-point-gnis", "Ritidian Point (USGS GNIS)", 268663.6, 1510322.9),
    ("tumon-bay-gnis", "Tumon Bay (USGS GNIS)", 261434.5, 1494847.6),
]


def list_guam_dem_keys() -> list[str]:
    keys: list[str] = []
    token: str | None = None
    ns = {"s3": "http://s3.amazonaws.com/doc/2006-03-01/"}
    while True:
        url = f"{S3_BUCKET_URL}/?list-type=2&prefix={urllib.parse.quote(S3_PREFIX)}"
        if token:
            url += f"&continuation-token={urllib.parse.quote(token)}"
        with urllib.request.urlopen(url, timeout=30) as resp:
            root = ET.fromstring(resp.read())
        for content in root.findall("s3:Contents", ns):
            key_el = content.find("s3:Key", ns)
            if key_el is None or not key_el.text:
                continue
            key = key_el.text
            if not key.endswith("_DEM.tif"):
                continue
            # Parse tile origin from filename: 2020_260000e_1495000n_DEM.tif
            # Note: tile filename gives west easting (e) and north northing (n) or south northing;
            # filter out far offshore Santa Rosa Reef tiles (220000e, 225000e).
            name = pathlib.Path(key).name
            parts = name.split("_")
            if len(parts) >= 3 and parts[1].endswith("e") and parts[2].endswith("n"):
                tile_e = float(parts[1][:-1])
                tile_n = float(parts[2][:-1])
                if tile_e + 5000.0 < MIN_E or tile_e > MAX_E:
                    continue
                if tile_n + 5000.0 < MIN_N or tile_n - 5000.0 > MAX_N:
                    continue
            keys.append(key)
        nt = root.find("s3:NextContinuationToken", ns)
        if nt is None or not nt.text:
            break
        token = nt.text
    return sorted(keys)


def process_tile(key: str, cache_dir: pathlib.Path) -> dict[str, Any]:
    tile_name = pathlib.Path(key).name
    slice_path = cache_dir / f"{tile_name}.step{int(STEP_M)}.npz"
    if slice_path.exists():
        data = np.load(slice_path, allow_pickle=False)
        return {
            "tile": tile_name,
            "rows": data["rows"],
            "cols": data["cols"],
            "values": data["values"],
            "samples": json.loads(str(data["samples"])),
        }

    url = f"{S3_BUCKET_URL}/{key}"
    tmp_tif = cache_dir / f".tmp_{tile_name}"
    try:
        urllib.request.urlretrieve(url, tmp_tif)
        with rasterio.open(tmp_tif) as src:
            b = src.bounds
            # Find grid indices inside this tile's bounds
            c_min = max(0, int(math.ceil((b.left - MIN_E) / STEP_M)))
            c_max = min(COLS - 1, int(math.floor((b.right - MIN_E) / STEP_M)))
            r_min = max(0, int(math.ceil((MAX_N - b.top) / STEP_M)))
            r_max = min(ROWS - 1, int(math.floor((MAX_N - b.bottom) / STEP_M)))

            out_rows: list[int] = []
            out_cols: list[int] = []
            out_vals: list[float] = []

            if c_min <= c_max and r_min <= r_max:
                # Read the overlapping tile region once at full 1 m res (max 5000x5000 float32 = 100 MB)
                # and compute a 15 m x 15 m mean around each 150 m grid node to preserve peaks cleanly.
                arr = src.read(1)
                h, w = arr.shape
                inv_transform = ~src.transform
                half = 7  # 15 m x 15 m window centered on node

                for r in range(r_min, r_max + 1):
                    n_coord = MAX_N - r * STEP_M
                    for c in range(c_min, c_max + 1):
                        e_coord = MIN_E + c * STEP_M
                        px_f, py_f = inv_transform * (e_coord, n_coord)
                        px = int(round(px_f))
                        py = int(round(py_f))
                        if px < 0 or px >= w or py < 0 or py >= h:
                            continue
                        y0 = max(0, py - half)
                        y1 = min(h, py + half + 1)
                        x0 = max(0, px - half)
                        x1 = min(w, px + half + 1)
                        patch = arr[y0:y1, x0:x1]
                        valid = patch[np.isfinite(patch) & (patch > SOURCE_NODATA_THRESHOLD)]
                        if valid.size > 0:
                            out_rows.append(r)
                            out_cols.append(c)
                            out_vals.append(float(np.mean(valid)))

            # Sample exact 1 m source elevation for any verification point inside this tile
            point_samples: dict[str, float] = {}
            for pid, _pname, pe, pn in VERIFICATION_POINTS:
                if b.left <= pe <= b.right and b.bottom <= pn <= b.top:
                    val = float(next(src.sample([(pe, pn)]))[0])
                    if math.isfinite(val) and val > SOURCE_NODATA_THRESHOLD:
                        point_samples[pid] = round(val, 2)

            rows_arr = np.array(out_rows, dtype=np.int32)
            cols_arr = np.array(out_cols, dtype=np.int32)
            vals_arr = np.array(out_vals, dtype=np.float32)

            np.savez_compressed(
                slice_path,
                rows=rows_arr,
                cols=cols_arr,
                values=vals_arr,
                samples=json.dumps(point_samples),
            )
            return {
                "tile": tile_name,
                "rows": rows_arr,
                "cols": cols_arr,
                "values": vals_arr,
                "samples": point_samples,
            }
    finally:
        if tmp_tif.exists():
            tmp_tif.unlink()


def bilinear_sample(grid: np.ndarray, e: float, n: float) -> float | None:
    fx = (e - MIN_E) / STEP_M
    fy = (MAX_N - n) / STEP_M
    c0 = int(math.floor(fx))
    r0 = int(math.floor(fy))
    if c0 < 0 or r0 < 0 or c0 + 1 >= COLS or r0 + 1 >= ROWS:
        return None
    tx = fx - c0
    ty = fy - r0
    corners = [
        grid[r0, c0],
        grid[r0, c0 + 1],
        grid[r0 + 1, c0],
        grid[r0 + 1, c0 + 1],
    ]
    weights = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty]
    acc = 0.0
    wsum = 0.0
    for val, w in zip(corners, weights):
        if val != NODATA_INT16:
            acc += (val * ELEVATION_SCALE) * w
            wsum += w
    if wsum <= 0.0:
        return None
    return round(acc / wsum, 2)


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare Guam 3D terrain dataset from NOAA 2020 DEM.")
    parser.add_argument(
        "--cache-dir",
        type=pathlib.Path,
        default=pathlib.Path(tempfile.gettempdir()) / "explore-guam-dem-cache",
        help="Directory outside git for reduced-resolution per-tile slice cache.",
    )
    parser.add_argument("--workers", type=int, default=4, help="Parallel tile download workers.")
    args = parser.parse_args()

    cache_dir: pathlib.Path = args.cache_dir
    cache_dir.mkdir(parents=True, exist_ok=True)

    keys = list_guam_dem_keys()
    print(f"Found {len(keys)} overlapping NOAA 2020 Guam DEM tiles. Cache: {cache_dir}")

    sum_grid = np.zeros((ROWS, COLS), dtype=np.float64)
    cnt_grid = np.zeros((ROWS, COLS), dtype=np.int32)
    source_samples: dict[str, float] = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(process_tile, key, cache_dir): key for key in keys}
        completed = 0
        for fut in concurrent.futures.as_completed(futures):
            res = fut.result()
            completed += 1
            rows_arr = res["rows"]
            cols_arr = res["cols"]
            vals_arr = res["values"]
            if len(vals_arr) > 0:
                np.add.at(sum_grid, (rows_arr, cols_arr), vals_arr)
                np.add.at(cnt_grid, (rows_arr, cols_arr), 1)
            source_samples.update(res["samples"])
            if completed % 10 == 0 or completed == len(keys):
                print(f"  Processed {completed}/{len(keys)} tiles...")

    valid_mask = cnt_grid > 0
    elev_meters = np.full((ROWS, COLS), np.nan, dtype=np.float32)
    elev_meters[valid_mask] = (sum_grid[valid_mask] / cnt_grid[valid_mask]).astype(np.float32)

    quantized = np.full((ROWS, COLS), NODATA_INT16, dtype="<i2")
    q_vals = np.rint(elev_meters[valid_mask] / ELEVATION_SCALE)
    q_vals = np.clip(q_vals, -32767, 32767).astype("<i2")
    quantized[valid_mask] = q_vals

    out_dir = pathlib.Path("public/data")
    out_dir.mkdir(parents=True, exist_ok=True)
    bin_path = out_dir / "guam-terrain.bin"
    json_path = out_dir / "guam-terrain.json"

    bin_path.write_bytes(quantized.tobytes(order="C"))

    valid_elevs = elev_meters[valid_mask]
    verification_entries = []
    for pid, pname, pe, pn in VERIFICATION_POINTS:
        grid_val = bilinear_sample(quantized, pe, pn)
        src_val = source_samples.get(pid)
        verification_entries.append(
            {
                "id": pid,
                "name": pname,
                "epsg8693": [pe, pn],
                "sourceElevationMeters": src_val,
                "gridElevationMeters": grid_val,
            }
        )

    metadata = {
        "schemaVersion": 1,
        "crs": "EPSG:8693",
        "verticalDatum": "GUVD04",
        "units": "meters",
        "binaryFile": "/data/guam-terrain.bin",
        "encoding": "int16-le-decimeters",
        "elevationScale": ELEVATION_SCALE,
        "nodataInt16": NODATA_INT16,
        "bounds": {
            "minE": MIN_E,
            "maxE": MAX_E,
            "minN": MIN_N,
            "maxN": MAX_N,
        },
        "origin": {
            "originE": ORIGIN_E,
            "originN": ORIGIN_N,
        },
        "cols": COLS,
        "rows": ROWS,
        "stepMeters": STEP_M,
        "stats": {
            "minElevationMeters": round(float(np.min(valid_elevs)), 1),
            "maxElevationMeters": round(float(np.max(valid_elevs)), 1),
            "landSamples": int(np.sum(valid_elevs >= 0.0)),
            "waterSamples": int(np.sum(valid_elevs < 0.0)),
            "nodataSamples": int(np.sum(~valid_mask)),
        },
        "source": {
            "dataset": "2020 NOAA NGS Topobathy Lidar DEM: Guam (InPort 64812)",
            "vintage": "2020-01-20 to 2020-07-14 (published 2021)",
            "agency": "NOAA National Geodetic Survey / Office for Coastal Management",
            "license": "Public Domain (U.S. Government Work)",
            "url": INPORT_URL,
            "s3Prefix": f"{S3_BUCKET_URL}/{S3_PREFIX}",
            "tileCount": len(keys),
        },
        "verificationSamples": verification_entries,
    }

    json_path.write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {bin_path} ({bin_path.stat().st_size} bytes) and {json_path} ({json_path.stat().st_size} bytes)")
    print("Stats:", metadata["stats"])
    print("Verification samples:")
    for entry in verification_entries:
        print(f"  {entry['name']}: source={entry['sourceElevationMeters']} m, grid={entry['gridElevationMeters']} m")


if __name__ == "__main__":
    main()
