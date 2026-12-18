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
  4. Verified shipped shoreline vertices against four independent USGS named features (Ritidian Point, Pati Point, Orote Point, Cocos Island) in `tests/unit/epsg8693.test.ts`.

### Reproduce the shoreline

Download the [2023 state boundaries archive](https://www2.census.gov/geo/tiger/GENZ2023/shp/cb_2023_us_state_500k.zip) for data preparation only. Its SHA-256 is `4a9b4f5cf993cd23738ac49b58fbb556f1f097fcf5e404a9dc10348dd41f7432`. From the project root, run the following with Python 3.10 or newer.

```sh
python3 scripts/prepare-guam-data.py /path/to/cb_2023_us_state_500k.zip /path/to/DomesticNames_GU_Text.zip
git diff --exit-code -- public/data/guam-map.json
```

Use the [USGS GNIS Guam archive](https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_GU_Text.zip) as the second input. The November 2, 2026 edition has SHA-256 `da612bbe5e6dbc07a387dc2bae42b13c5a8cb77ad8eb3e32726be47037fb1bbe`. This URL tracks the latest version. Check the digest before expecting identical results. Both inputs are public-domain US government data. Only the derived JSON ships.

### Independent geography checks

The [U.S. Geological Survey and U.S. Board on Geographic Names](https://www.usgs.gov/us-board-on-geographic-names/download-gnis-data) provide the display names and primary decimal coordinates in GNIS. Labels use Hagåtña (1389443), Apra Harbor (1389489), Mount Lamlam (1389785) and Tumon Bay (1390141). The script reads records by feature ID. The verifier compares four additional USGS locations against the nearest segment of the Census boundary.

| GNIS feature | ID | East (m) | North (m) | Distance (m) |
| --- | --- | ---: | ---: | ---: |
| Ritidian Point | 1389988 | 268663.6 | 1510322.9 | 183.33 |
| Pati Point | 1389952 | 278342.9 | 1503652.6 | 332.77 |
| Orote Point | 1389924 | 241919.1 | 1487565.4 | 240.55 |
| Cocos Island | 1389627 | 245221.0 | 1464444.0 | 80.85 |

Reference coordinates were projected separately using PROJ (`Transformer.from_crs(4326, 8693, always_xy=True)` on decimal longitude and latitude) and rounded to 0.1 m. Distances use Shapely Point to LineString on the shipped rings. Tests compare coordinates and distances to these fixed values within 0.1 m and cap the geographic discrepancy at 350 m. That precision checks reproducibility only. A named point on a cliff or island can lie inland or seaward of a generalized cartographic boundary.

### Neighborhood inputs

- [NOAA 2020 Guam lidar](https://www.fisheries.noaa.gov/inport/item/64811) and [ground elevation](https://www.fisheries.noaa.gov/inport/item/64812) are public-domain federal data. The atlas uses the nominal limits of tile `20200123_264000e_1492500n` (264000–264500 E and 1492000–1492500 N, EPSG:8693).
- U.S. Census TIGERweb [secondary roads](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/6) and [local roads](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8) both identify January 1, 2026 as their vintage. Public domain. The card expands Drive and Avenue and retains both names for Route 16.
- [USA Structures](https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24), Oak Ridge National Laboratory and FEMA Geospatial Response Office, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [feature service](https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0) reports a data edit on October 29, 2026. A geometry-free date check over the square on December 18, 2026 returned 107 records produced July 29, 2026 from July 7, 2026 imagery and four produced April 23, 2019 from November 10, 2018 imagery. No per-building records or attributes go into this atlas.

### Street view (`p1.03`)

The Barrigada Heights street view uses the NOAA ground, both Census road layers and the USA Structures outlines above. [DETAIL_DATA.md](DETAIL_DATA.md) records its inputs, checksums, transformations, estimated features, checks and regeneration steps.

## Modeled Features & Notices

- Decorative coastal rings, land shading, and (as added in later increments) trees, colors, roofs, and building heights are **modeled / illustrative**.
- This map is **neither live nor survey-grade**, is **not for navigation**, and simulated access does not establish real-world public or legal access.
