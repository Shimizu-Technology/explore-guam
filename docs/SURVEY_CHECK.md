# Lirio street cross-check against the 2020 survey (`p1.09`)

This check compares the Lirio Avenue corridor with the public 2020 NOAA survey. It measures roof surfaces and canopy, flags what the survey cannot show, and fixes a withheld sample so later tickets can score rendered roofs. It is a validation deliverable only. The viewer does not load any of it and no runtime data changes.

| File | Contents |
| --- | --- |
| [`tests/survey/survey_check.py`](../tests/survey/survey_check.py) | The cross-check and the reusable scorer |
| [`tests/survey/test_survey_check.py`](../tests/survey/test_survey_check.py) | Synthetic regression cases (no survey data) |
| [`tests/survey/ring-vectors.json`](../tests/survey/ring-vectors.json) | Canonical ring examples for other implementations |
| [`evidence/p1-09/survey-check.json`](../evidence/p1-09/survey-check.json) | Anonymous record: inputs, criteria, checks, counts, per-roof errors |
| [`evidence/p1-09/survey-surfaces.json`](../evidence/p1-09/survey-surfaces.json) | Compact roof surfaces keyed to outline geometry, canopy heights, groups and gaps |
| [`evidence/p1-09/survey-overview.svg`](../evidence/p1-09/survey-overview.svg) | Drawing of measured and estimated roofs, canopy groups, gaps and thirds |

Everything lives under `tests/`, `docs/` and `evidence/`, so the Netlify ignore rule skips a production build for this change.

## Inputs

All inputs are public and non-personal. They stay in a working folder outside the repository. Only derived, anonymous results enter Git.

| Input | Source, date and datum | Rights | Pinned file |
| --- | --- | --- | --- |
| Point tile south | [NOAA 2020 Guam topobathy lidar](https://www.fisheries.noaa.gov/inport/item/64811) (InPort 64811), [`20200123_264000e_1492000n.copc.laz`](https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/laz/geoid12b/9322/20200123_264000e_1492000n.copc.laz), flown January 23–24, 2020. EPSG:8693 + GUVD04 (EPSG:6644) from the file's WKT | Public domain (U.S. Government work) | 71,428,005 bytes, SHA-256 `5edc9954bac66936c9d535d346c47261ed11bd3a5300798d4040c8441ca966f8` |
| Point tile north | Same survey, [`20200123_264000e_1492500n.copc.laz`](https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/laz/geoid12b/9322/20200123_264000e_1492500n.copc.laz), flown January 24, 2020 | Public domain | 75,196,422 bytes, SHA-256 `a0d7c9e3bae748015a5fbae5c67953532426fb1e6fcbeb33563f7390e97ef104` |
| Ground | [NOAA 2020 Guam DEM](https://www.fisheries.noaa.gov/inport/item/64812) (InPort 64812), [`2020_260000e_1495000n_DEM.tif`](https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/NGS_Guam_topobathy_DEM_2020_9323/2020_260000e_1495000n_DEM.tif), collected January 20 – July 14, 2020. EPSG:8693 + GUVD04, 1 m posts | Public domain | 75,020,395 bytes, SHA-256 `105a7c0071bb245257431804c46b736318932d248df4c45dc90eda66cebd0679` (the file `p1.03` uses) |
| Lirio line | [Census TIGERweb layer 8](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8), vintage January 1, 2026, envelope 264000–264500 E, 1491750–1492500 N | Public domain | 21 features, SHA-256 `973c7f8d7355583491771188b54d8b29fb3e2653c390aff841c2d88787a669d1` |
| Outlines | [USA Structures](https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24), Oak Ridge National Laboratory and FEMA Geospatial Response Office, data edit October 29, 2026, same envelope, geometry only | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 180 features, SHA-256 `b3a4bf560b0289a30dd985ed0f0044e913588d775f1c3318e5b7f6b478bb249c` |

The script refuses point tiles or a DEM whose checksum differs from the pins. The two service queries are live, so a different digest is recorded as a flag rather than an error. Downloaded on December 18, 2026. The structure service returns an image identifier even with an empty field list; the script reads only each exterior ring.

## Reproduce

Use Python 3.10 or newer. The recorded run used an existing local environment with Python 3.12.8, laspy 2.7.0, lazrs 0.8.2, numpy 2.5.5, scipy 1.18.1 and shapely 2.2.0, with numeric libraries limited to one thread. A second run used the pinned `uv` environment below with the same Python version and libraries. Install the dependencies before working offline. Pick any working folder outside the repository.

```sh
WORK=/path/outside/the/repo/p109
mkdir -p "$WORK/inputs" && cd "$WORK/inputs"
base=https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com
curl -sSfO "$base/laz/geoid12b/9322/20200123_264000e_1492000n.copc.laz"
curl -sSfO "$base/laz/geoid12b/9322/20200123_264000e_1492500n.copc.laz"
curl -sSfO "$base/dem/NGS_Guam_topobathy_DEM_2020_9323/2020_260000e_1495000n_DEM.tif"
G='{"xmin":264000,"ymin":1491750,"xmax":264500,"ymax":1492500,"spatialReference":{"wkid":8693}}'
curl -sSf -G "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8/query" \
  --data-urlencode "geometry=$G" --data-urlencode geometryType=esriGeometryEnvelope \
  --data-urlencode inSR=8693 --data-urlencode outSR=8693 --data-urlencode spatialRel=esriSpatialRelIntersects \
  --data-urlencode outFields=NAME,MTFCC,OBJECTID --data-urlencode returnGeometry=true --data-urlencode f=json -o roads8.json
curl -sSf -G "https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0/query" \
  --data-urlencode "geometry=264000,1491750,264500,1492500" --data-urlencode geometryType=esriGeometryEnvelope \
  --data-urlencode inSR=8693 --data-urlencode outSR=8693 --data-urlencode spatialRel=esriSpatialRelIntersects \
  --data-urlencode outFields= --data-urlencode returnGeometry=true --data-urlencode f=json -o structures.json
shasum -a 256 *
cd -
```

Once the packages are cached, the survey calculation runs offline. Start in the repository root.

```sh
uv run --python 3.12 --with 'laspy==2.7.0' --with 'lazrs==0.8.2' --with 'numpy==2.5.5' \
  --with 'scipy==1.18.1' --with 'shapely==2.2.0' python3 -B tests/survey/survey_check.py run \
  --tile "$WORK/inputs/20200123_264000e_1492000n.copc.laz" \
  --tile "$WORK/inputs/20200123_264000e_1492500n.copc.laz" \
  --dem "$WORK/inputs/2020_260000e_1495000n_DEM.tif" \
  --roads8 "$WORK/inputs/roads8.json" --structures "$WORK/inputs/structures.json" \
  --work "$WORK/work" --out evidence/p1-09
git diff --exit-code -- evidence/p1-09
```

`run` exits 0 when every check and every tested roof passes, 1 when a check or roof fails, and 2 when an input is refused. The checker reads each tile in chunks of 1.5 million returns. It pads the raw crop by 9 m around the corridor, including both ends, to retain points that move inside during alignment. The final analysis uses flat ends. The ground cache key includes the DEM checksum, extent and padding. It writes three files to `--out` and, to `--work` only, a cropped point cache, a ground cache and `holdout.json`, the withheld positions. The script refuses a working folder inside the repository.

Synthetic regression cases need only numpy, scipy and shapely:

```sh
python3 -B -m unittest discover -s tests/survey -t tests/survey
```

CI does not run these Python cases. The TypeScript gate (`npm run check`) is unaffected.

## Method

The record's `criteria` section states every threshold. In order:

1. **Route.** The Census `Lirio Ave` line is chained, oriented north to south and rounded like the existing road paths. It must start on N Sabana Barrigada Dr and end on S Sabana Barrigada Dr. Its mapped length is 475.0 m. Thirds are equal distances along the line from the north end: 0–158.3, 158.3–316.7 and 316.7–475.0 m. The corridor is a 30 m buffer either side of the line with flat ends.
2. **Outlines.** Every outline's exterior ring is made canonical (next section). Every whole outline that intersects the corridor is kept: 33 of the 180 in the envelope. Each belongs to the third containing its centroid's projection on the line. Duplicate canonical rings stop the run.
3. **Frame.** Ground-classified returns are fitted to the DEM by a horizontal shift (±1 m, refined to 0.02 m) and a median vertical offset. An offset over 1 m, a shift at the search limit or a poor fit is a datum mismatch and fails the run. Otherwise every return moves into the DEM frame, and the tile bounds, datum and seam are checked there.
4. **Registration.** Each outline is slid over a ±3 m grid in 0.25 m steps. The score counts planar roof returns inside the outline, minus open-ground returns inside and minus planar roof returns in a 1.5 m band just outside. The best common shift over all outlines moves the survey into the outline frame. A best shift at either search limit fails the check. Heights stay in the GUVD04 frame. Only the outlines determine this shift. Canopy groups use that same shift, so their distances to Census road lines depend on how well those lines match the survey. Check the rendered road clearance independently in p1.11.
5. **Roof returns.** Interior returns lie at least 1 m inside the outline. A roof return is a last return at least 2 m above the DEM whose neighbours within 0.75 m fit a plane to 0.1 m RMS. Partial returns and rough returns are counted as canopy or clutter, edge returns as edge exclusions, near-ground returns as open ground, and interior 1 m cells with no roof return as missing. These filters read only raw returns and run before the split, so withheld and training returns face the same rules.
6. **Eligibility, before any fit.** An outline is eligible when it lies inside both tiles, at least half its interior cells hold a roof return and it has at least 75 roof returns. An ineligible outline is "under canopy" when more than 35 % of its raised interior returns are partial or rough, "newer or missing" when at least half its interior returns are open ground, and otherwise "insufficient returns". Ineligible outlines keep the existing low-rise estimate (highest ground under the outline plus 3.2 m per storey and a 0.4 m parapet). Estimates sample the original DEM at the mapped outline, without the registration shift. Every eligible roof is tested, so preselection depends only on these counts.
7. **Split, before any fit.** Roof returns fall into whole 2 m cells of a global grid. Cells are ranked by `sha256("p1.09-split-v1:col:row")` and withheld in that order until at least 25 returns and 20 % of the roof's returns are reserved. The split depends only on return positions, never on outline order, identifiers or fitted values. The fit never sees withheld returns.
8. **Fit.** Sequential RANSAC finds up to six planes (0.12 m inliers, at most 60° slope) in the training returns, seeded from the outline key. A 0.5 m grid labels each cell with its majority plane, and empty cells take the nearest label. A plane inclined at least 5° is a pitched section.
9. **Score.** The stored, rounded surface is sampled at each withheld position. Each roof reports its median absolute vertical error, plus a separate error on withheld positions over pitched sections when there are at least 10. Both the whole roof and any scored pitched portion must pass at 0.5 m or less. Both use the same coordinates rounded to 1 mm. A missing height vector fails the roof and any qualifying pitched portion. The check passes when every tested roof passes and each third has at least two.
10. **Canopy.** Returns at least 2.5 m above ground form canopy when they are away from every outline (0.5 m margin), or partial or rough over one. 1 m cells with two or more such returns form canopy, and 8-connected groups of at least 6 m² are kept. A gap is a stretch of at least 5 m along the line with no canopy within 12 m of the centreline on that side. Canopy within 3.5 m of the centreline is reported as over the road.

## Canonical rings (shared with `p1.07`)

`canonical_ring` rounds each EPSG:8693 coordinate with the existing preparation rule `round(v * 10) / 10` (Python rounding: ties go to even on the binary value), drops the closing vertex and consecutive duplicates, orients counter-clockwise and starts at the lexicographically smallest vertex. Fewer than three distinct vertices or an area of 1 m² or less is degenerate. The key is the SHA-256 of `e,n;e,n;...` with one decimal. A join must match every outline exactly once: a duplicate on either side or a missing match fails. `ring-vectors.json` holds worked examples, including a tie that JavaScript's `Math.round` would round differently.

## Results on the 2020 survey

From `evidence/p1-09/survey-check.json`, reproduced byte for byte by two cold runs with the tiles given in opposite order.

| Third (by distance from N Sabana) | Outlines | Measured and tested | Passing | Worst median error |
| --- | ---: | ---: | ---: | ---: |
| North, 0–158.3 m | 10 | 10 | 10 | 0.043 m |
| Middle, 158.3–316.7 m | 14 | 12 | 12 | 0.074 m |
| South, 316.7–475.0 m | 9 | 7 | 7 | 0.086 m |

- **Roofs.** 29 roofs tested with 13,879 withheld returns (55 to 1,401 per roof). Median errors range from 0.013 m to 0.086 m, with a median of 0.025 m. Two roofs are mainly pitched. Seven roofs carry pitched sections with enough withheld returns to score separately, and all pass (767 returns, worst 0.149 m).
- **Estimates.** Four outlines, two each in the middle and south thirds, have too few roof returns under canopy and keep the low-rise estimate. No outline shows open ground in the 2020 scan.
- **Exclusions.** Of 139,089 interior returns, 20,938 were partial and 32,635 rough (canopy or clutter), and 13,866 were open ground. Another 30,521 raised returns fell within 1 m of an edge. 2,596 of 8,103 interior cells had no roof return. 4 corridor cells had no return at all.
- **Canopy.** 46 groups. Canopy covers 26.9 % of the north third of the corridor, 41.2 % of the middle and 40.5 % of the south. Gaps total 113 m on the east side in 9 stretches and 174 m on the west in 11. Canopy reaches within 3.5 m of the centreline for 29 m of the route.
- **Tiles and datum.** Both tiles carry the EPSG:8693 + GUVD04 WKT and were flown January 23–24, 2020. The point tiles sit **0.44 m east, 0.18 m north and 0.43 m above the DEM**. Fitting moves ground returns from a 0.033 m to a 0.019 m median deviation from the DEM. After the move, the tile bounds, datum (median 0.000 m, 95th percentile 0.088 m) and seam (step 0.000 m, density ratio 1.09) pass.
- **Alignment.** The mapped outlines are **misaligned by 1.5 m east to west**: roofs in the survey sit 1.5 m east of them. The surfaces are registered to the outlines by that shift. Afterwards the median per-roof residual is 0.9 m, the 90th percentile 2.32 m, and 4 of 29 roofs stay more than 2 m from their outline. The surface data notes those roofs.

### Matching against the expanded map

The 15 route vertices match the expanded street data exactly. All 180 outlines use the same canonical order. The flat-ended 30 m buffer selects exactly the 33 whole outlines in this file, each matching one map outline. Rounded caps would add three structures beyond the route ends. Use flat caps for the roof and canopy passes. Matching keys identify map geometry only. They do not resolve the four survey offsets above 2 m.

## Scoring a rendered surface (`p1.10`)

`holdout.json` in the working folder lists, for each tested roof, its key, canonical ring, third, and withheld positions `[e, n, z]` in the outline frame. Its digest is in the committed record (`evaluation.holdoutDigest`, `05e963abdb3491ff…`). The digest covers the split version and every roof row, including the roof classification and the pitched-section flags in sample order. Keep the file outside Git. Regenerate older files before scoring.

1. Regenerate it with `run` from the pinned inputs. The digest must match.
2. Match each key to a rendered building by canonical ring. A missing or ambiguous match fails that roof.
3. Sample the rendered roof height at each `[e, n]` in the order given, in the same frame (mapped-outline positions, GUVD04 heights), and write `{"holdoutDigest": "<digest>", "heights": {"<key>": [h, ...]}}` outside the repository.
4. Score:

```sh
python3 -B tests/survey/survey_check.py score --holdout "$WORK/work/holdout.json" \
  --rendered "$WORK/rendered.json" --expect evidence/p1-09/survey-check.json --out "$WORK/rendered-score.json"
```

`--surface evidence/p1-09/survey-surfaces.json` scores the stored surfaces instead and reproduces the committed evaluation. The output has the same anonymous form: errors sorted by value, aggregates per third, no keys or positions. Supply one finite numeric height per position. The 0.5 m median absolute error limit applies to each roof and separately to its pitched portion when that portion has at least ten withheld returns. This prevents a large flat portion from hiding a missing or misplaced slope. The command exits 0 on a pass, 1 on a failed or missing roof or scored slope and 2 when a document is malformed, sample metadata is missing or digests differ.

## Surface data

`survey-surfaces.json` is ordered by key, so its order carries no location. Each outline has its key, canonical ring and status. A measured roof adds its plane origin, facets `[a, b, c]` (height `a·(e − origin.e) + b·(n − origin.n) + c`), a 0.5 m facet label grid as `[label, run]` pairs (west to east, then south to north), a pitched flag and its residual offset from the outline. An estimate adds the reason and the estimated top. Canopy heights are a 1 m grid in 0.2 m steps, zlib-compressed and base64-encoded, with group statistics, gaps and over-road stretches in metres along the line from the north end. The file records the frame offset and the registration shift.

## Limits

- The survey is from January 2020. It predates Typhoon Mawar (May 2023) and every later change. The outlines come from later imagery: in the original square, 107 were traced from July 2026 imagery and 4 from November 2018 imagery. This run did not query dates for the larger envelope. A good fit means the rendered roof matches the 2020 scan, not the street today.
- The 0.5 m pass mark tests fit to 2020 only. Roofs under canopy, inside an outline without enough clean returns, or changed since 2020 keep estimates, and the check never fits them to foliage.
- The outline registration is one common shift. Outlines trace roofs from imagery, so individual roofs scatter by about a metre around it, and four exceed 2 m.
- The corridor cap shape (flat) and the thresholds are recorded choices. `p1.07` should use the same corridor rule when it selects outlines for the higher-fidelity treatment.
- Most tested roofs are flat or low-pitched concrete. Only two are mainly pitched, so pitched sections are also reported on their own.
- The withheld positions are reproducible only from the pinned tiles. The checker rejects changed tiles by checksum. `score --expect` rejects changes to the split version, roof rows or sample classifications.
- No personal reference, private input, attribute, address or parcel data is used. The record carries no outline keys, positions or location labels. The only per-roof values are anonymous errors and counts sorted by error.

## Verification (December 19, 2026)

| Check | Result |
| --- | --- |
| Synthetic regression cases (`unittest`, 35 cases) | Pass: canonical rings and vectors, rejection of non-finite coordinates before rounding, ambiguous and missing joins, route orientation and thirds, deterministic order-free cell split, no leakage of withheld heights into the fit, measured flat and pitched roofs in every third, foliage-covered roof kept as an estimate, empty lot flagged as newer, canopy groups and gaps, anonymous record, scoring of stored and rendered heights (pass, 0.6 m high, missing roof, wrong digest, malformed documents and vectors, classification changes, missing slopes, facet rounding, crop margins, extent-specific caching, legend bounds, a misplaced slope on a mostly flat roof), repeatable runs, 2 m outline misalignment detected and registered, frame offset recovered, 30 m datum mismatch rejected, shifted and truncated tiles, swapped and stepped seam, working files kept out of the repository |
| Real survey run | Exit 0. All checks pass with the flags listed above |
| Repeat from a cold working folder, tiles in reverse order | Record, surface data, drawing and withheld positions byte-identical |
| `score --surface` on the regenerated withheld positions | Exit 0, identical per-roof errors, digest matches the record |

## Attribution

Point cloud and ground: NOAA National Geodetic Survey, 2020 Guam topobathy lidar (InPort 64811) and DEM (InPort 64812), public domain. Roads: U.S. Census Bureau TIGERweb, public domain. Outlines: USA Structures, Oak Ridge National Laboratory and FEMA Geospatial Response Office, CC BY 4.0.
