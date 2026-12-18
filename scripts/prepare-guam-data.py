#!/usr/bin/env python3
"""
Extract Guam shoreline polygons from the U.S. Census Bureau 2023 Cartographic
Boundary File (cb_2023_us_state_500k.zip, 1:500,000, NAD83 / GRS80, Public Domain),
project vertices into EPSG:8693 (NAD83(MA11) / UTM zone 55N, true-scale meters),
join USGS GNIS positions, and write public/data/guam-map.json.
The unit suite checks the shoreline against the GNIS references.

Usage:
  python3 scripts/prepare-guam-data.py /path/to/cb_2023_us_state_500k.zip DomesticNames_GU_Text.zip
"""

import csv
import io
import json
import math
import pathlib
import struct
import sys
import zipfile

# EPSG:8693 — NAD83(MA11) / UTM zone 55N (GRS80 ellipsoid)
A = 6378137.0
F = 1.0 / 298.257222101
K0 = 0.9996
LON0 = math.radians(147.0)
E0 = 500000.0
N0 = 0.0
E2 = 2.0 * F - F * F
EP2 = E2 / (1.0 - E2)


def latlon_to_epsg8693(lat_deg: float, lon_deg: float) -> tuple[float, float]:
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    sin_lat = math.sin(lat)
    cos_lat = math.cos(lat)
    tan_lat = math.tan(lat)

    n = A / math.sqrt(1.0 - E2 * sin_lat * sin_lat)
    t = tan_lat * tan_lat
    c = EP2 * cos_lat * cos_lat
    a_term = cos_lat * (lon - LON0)

    m = A * (
        (1.0 - E2 / 4.0 - 3.0 * E2**2 / 64.0 - 5.0 * E2**3 / 256.0) * lat
        - (3.0 * E2 / 8.0 + 3.0 * E2**2 / 32.0 + 45.0 * E2**3 / 1024.0) * math.sin(2.0 * lat)
        + (15.0 * E2**2 / 256.0 + 45.0 * E2**3 / 1024.0) * math.sin(4.0 * lat)
        - (35.0 * E2**3 / 3072.0) * math.sin(6.0 * lat)
    )

    easting = E0 + K0 * n * (
        a_term
        + (1.0 - t + c) * a_term**3 / 6.0
        + (5.0 - 18.0 * t + t * t + 72.0 * c - 58.0 * EP2) * a_term**5 / 120.0
    )
    northing = N0 + K0 * (
        m
        + n
        * tan_lat
        * (
            a_term**2 / 2.0
            + (5.0 - t + 9.0 * c + 4.0 * c * c) * a_term**4 / 24.0
            + (61.0 - 58.0 * t + t * t + 600.0 * c - 330.0 * EP2) * a_term**6 / 720.0
        )
    )
    return (round(easting, 1), round(northing, 1))


def read_guam_rings(zip_path: pathlib.Path) -> list[list[tuple[float, float]]]:
    with zipfile.ZipFile(zip_path) as zf:
        dbf_name = next(n for n in zf.namelist() if n.endswith(".dbf"))
        shp_name = next(n for n in zf.namelist() if n.endswith(".shp"))
        dbf = zf.read(dbf_name)
        shp = zf.read(shp_name)

    num_rec, hdr_len, rec_len = struct.unpack("<IHH", dbf[4:12])
    fields: list[tuple[str, int]] = []
    pos = 32
    while dbf[pos] != 0x0D:
        name = dbf[pos : pos + 11].split(b"\x00")[0].decode("ascii")
        flen = dbf[pos + 16]
        fields.append((name, flen))
        pos += 32

    guam_idx = None
    for i in range(num_rec):
        off = hdr_len + i * rec_len + 1
        rec = {}
        for name, flen in fields:
            rec[name] = dbf[off : off + flen].decode("utf-8", errors="replace").strip()
            off += flen
        if rec.get("STATEFP") == "66":
            guam_idx = i
            break

    if guam_idx is None:
        raise RuntimeError("Guam (STATEFP=66) not found in shapefile")

    pos = 100
    idx = 0
    while pos < len(shp):
        _, content_len = struct.unpack(">II", shp[pos : pos + 8])
        pos += 8
        content = shp[pos : pos + content_len * 2]
        pos += content_len * 2
        if idx == guam_idx:
            num_parts, num_points = struct.unpack("<II", content[36:44])
            parts = list(struct.unpack(f"<{num_parts}I", content[44 : 44 + 4 * num_parts]))
            pts_off = 44 + 4 * num_parts
            pts = [
                struct.unpack("<2d", content[pts_off + j * 16 : pts_off + (j + 1) * 16])
                for j in range(num_points)
            ]
            parts.append(num_points)
            return [pts[parts[p] : parts[p + 1]] for p in range(num_parts)]
        idx += 1

    raise RuntimeError("Guam geometry record missing in shapefile")


def main() -> None:
    if len(sys.argv) != 3:
        print(f"Usage: {sys.argv[0]} /path/to/cb_2023_us_state_500k.zip DomesticNames_GU_Text.zip", file=sys.stderr)
        sys.exit(1)

    zip_path = pathlib.Path(sys.argv[1])
    raw_rings = read_guam_rings(zip_path)

    islands = []
    all_e: list[float] = []
    all_n: list[float] = []

    # Sort largest ring first (Guam main island, then Cocos Island)
    sorted_rings = sorted(raw_rings, key=len, reverse=True)
    ring_names = ["Guam", "Cocos Island"]

    for idx, ring in enumerate(sorted_rings):
        projected = [list(latlon_to_epsg8693(lat, lon)) for (lon, lat) in ring]
        for e, n in projected:
            all_e.append(e)
            all_n.append(n)
        islands.append(
            {
                "id": "guam-main" if idx == 0 else f"island-{idx}",
                "name": ring_names[idx] if idx < len(ring_names) else f"Islet {idx}",
                "ring": projected,
            }
        )

    # Separate USGS names archive, November 2, 2026. Anchor by feature ID
    # because distinct civil, census and natural features share names.
    with zipfile.ZipFile(sys.argv[2]) as archive:
        text = io.StringIO(archive.read("Text/DomesticNames_GU.txt").decode("utf-8-sig"))
        features = {row["feature_id"]: row for row in csv.DictReader(text, delimiter="|")}

    def feature(gnis_id: str, slug: str, kind: str | None = None) -> dict:
        row = features[gnis_id]
        lat, lon = float(row["prim_lat_dec"]), float(row["prim_long_dec"])
        point = {
            "id": slug,
            "gnisId": gnis_id,
            "name": row["feature_name"],
            "epsg8693": list(latlon_to_epsg8693(lat, lon)),
        }
        if kind:
            point["kind"] = kind
        else:
            point.update(lat=lat, lon=lon)
        return point

    control_points = [
        feature("1389988", "ritidian-point"),
        feature("1389952", "pati-point"),
        feature("1389924", "orote-point"),
        feature("1389627", "cocos-island"),
    ]
    landmarks = [
        feature("1389443", "hagatna", "village"),
        feature("1389489", "apra-harbor", "water"),
        feature("1389785", "mount-lamlam", "peak"),
        feature("1390141", "tumon-bay", "water"),
    ]

    # Barrigada Heights nominal 500 m NOAA lidar tile bounds (EPSG:8693)
    pilot_target = {
        "id": "barrigada-heights",
        "name": "Barrigada Heights",
        "subtitle": "500 m neighborhood sample",
        "tileId": "20200123_264000e_1492500n",
        "bounds": {
            "minE": 264000,
            "maxE": 264500,
            "minN": 1492000,
            "maxN": 1492500,
        },
        "center": [264250, 1492250],
        "referenceStreets": [
            "N Sabana Barrigada Drive",
            "Route 16 (Army Drive)",
            "Carinoso",
            "Lirio Avenue",
        ],
    }

    output = {
        "schemaVersion": 1,
        "crs": "EPSG:8693",
        "crsName": "NAD83(MA11) / UTM zone 55N",
        "units": "meters",
        "source": {
            "dataset": "U.S. Census Bureau 2023 Cartographic Boundary File (cb_2023_us_state_500k)",
            "vintage": "2023",
            "fips": "66",
            "license": "Public Domain (U.S. Government Work)",
            "transformations": [
                "Filtered STATEFP=66 (Guam main island and Cocos Island)",
                "Projected NAD83 geographic coordinates (GRS80) to EPSG:8693 UTM Zone 55N meters",
                "Rounded vertex coordinates to 0.1 m precision",
            ],
        },
        "bounds": {
            "minE": min(all_e),
            "maxE": max(all_e),
            "minN": min(all_n),
            "maxN": max(all_n),
        },
        "islands": islands,
        "pilotTarget": pilot_target,
        "landmarks": landmarks,
        "controlPoints": control_points,
    }

    out_path = pathlib.Path("public/data/guam-map.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(output, separators=(",", ":")) + "\n", encoding="utf-8")
    print(
        f"Wrote {out_path} ({out_path.stat().st_size} bytes): "
        f"{sum(len(i['ring']) for i in islands)} vertices, "
        f"E=[{output['bounds']['minE']}, {output['bounds']['maxE']}], "
        f"N=[{output['bounds']['minN']}, {output['bounds']['maxN']}]"
    )


if __name__ == "__main__":
    main()
