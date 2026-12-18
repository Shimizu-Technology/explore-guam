# Data Provenance & Transformations

All coordinates in Explore Guam use a common **EPSG:8693** (`NAD83(MA11) / UTM zone 55N`, GRS80 ellipsoid, true-scale meters) coordinate frame.

## Active Dataset (`p1.01`)

### U.S. Census Bureau 2023 Cartographic Boundary File — Guam Shoreline
- **Source file:** `cb_2023_us_state_500k.zip` (1:500,000 generalized shoreline)
- **Vintage:** 2023
- **Agency:** U.S. Census Bureau
- **License:** Public Domain (U.S. Government Work)
- **URL:** https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html
- **Extraction & transformation script:** `scripts/prepare-guam-data.py`
- **Transformations applied:**
  1. Filtered shapefile records to `STATEFP = "66"` (Guam main island: 571 vertices; Cocos Island: 11 vertices; total 582 vertices).
  2. Projected NAD83 (GRS80) geographic coordinates `(lon, lat)` to EPSG:8693 (`NAD83(MA11) / UTM zone 55N`) true-scale meters.
  3. Rounded vertex coordinates to `0.1 m` precision and wrote `public/data/guam-map.json` (bundled locally into `dist/data/guam-map.json`).
  4. Verified shipped shoreline vertices against four approximate coastal reference points (Ritidian Point, Pati Point, Orote Point, Cocos Island) in `tests/unit/epsg8693.test.ts`.

### Reproduce the shoreline

Download the [2023 state boundaries archive](https://www2.census.gov/geo/tiger/GENZ2023/shp/cb_2023_us_state_500k.zip) for data preparation only. Its SHA-256 is `4a9b4f5cf993cd23738ac49b58fbb556f1f097fcf5e404a9dc10348dd41f7432`. From the project root, run the following with Python 3.10 or newer.

```sh
python3 scripts/prepare-guam-data.py /path/to/cb_2023_us_state_500k.zip
git diff --exit-code -- public/data/guam-map.json
```

The production app only reads the bundled JSON. The source archive reproduces all 582 shoreline vertices. The preparation script supplies approximate place labels and four reference coordinates separately. Those coordinates help detect gross shifts and inverted axes. They have no documented survey accuracy.

## Referenced Pilot Datasets (Planned 3D Increments)

- **NOAA 2020 Guam Topobathymetric Lidar & Elevation** (`20200123_264000e_1492500n`, `264000–264500 E`, `1492000–1492500 N`, EPSG:8693) — Public Domain. Nominal 500 m bounds are plotted on the atlas today; 3D terrain lands in a follow-up increment.
- **U.S. Census TIGERweb Transportation** (Secondary Roads Layer 6 & Local Roads Layer 8) — Public Domain. Reference street names appear in the Barrigada Heights target summary.
- **USA Structures** (FEMA Geospatial Response Office & Oak Ridge National Laboratory / ORNL) — CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Building footprints land in a follow-up increment.

## Modeled Features & Notices

- Ocean bathymetry rings, coastal shelf shading, upland contour tinting, and (as added in later increments) trees, colors, roofs, and building heights are **modeled / illustrative**.
- This map is **neither live nor survey-grade**, is **not for navigation**, and simulated access does not establish real-world public or legal access.
