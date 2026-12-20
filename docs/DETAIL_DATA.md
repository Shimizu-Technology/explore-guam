# Barrigada Heights street view data (`p1.03` through `p1.12`)

The street view loads two local files on demand when a visitor chooses **Walk N Sabana**, **Walk Lirio** or **Fly overhead**.

| File | Bytes | Contents |
| --- | ---: | --- |
| `public/data/barrigada-detail.json` | 92,774 | Roads, canonical building solids, 29 measured Lirio corridor roofs + 4 corridor estimates, measured 2020 Lirio corridor canopy grid & openings, junction checks, start pose, input checksums |
| `public/data/barrigada-ground.bin` | 805,654 | Ground heights, Uint16 little-endian centimetres above 73 m, rows south to north |
| `dist/assets/streetView-*.js` | about 67 kB on disk | Street renderer, measured corridor scenery, procedural streetscape and controls, loaded with the data |

All horizontal coordinates are EPSG:8693 (NAD83(MA11) / UTM zone 55N) metres over `264000–264500 E` and `1491750–1492500 N` (500 m × 750 m). Heights are GUVD04 (Geoid12B) metres from the NOAA DEM. The scene uses a local frame with `x = easting − 264250`, `y = height`, `z = 1492125 − northing`, so north is `−z` and the vertical scale is true.

## Inputs

Downloaded once on December 18, 2026 for offline preparation. Raw inputs are not committed.

| Input | Source and vintage | License | Query or file | SHA-256 |
| --- | --- | --- | --- | --- |
| Ground | [NOAA NGS 2020 Guam topobathy lidar DEM](https://www.fisheries.noaa.gov/inport/item/64812), collected January–July 2020. Tile [`2020_260000e_1495000n_DEM.tif`](https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/NGS_Guam_topobathy_DEM_2020_9323/2020_260000e_1495000n_DEM.tif): 5000 × 5000 1 m posts, LZW float32, PixelIsPoint, EPSG:8693 + GUVD04 | Public domain (U.S. Government work) | Whole file, 75,020,395 bytes | `105a7c0071bb245257431804c46b736318932d248df4c45dc90eda66cebd0679` |
| Secondary roads | [Census TIGERweb Transportation layer 6](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/6), January 1, 2026 | Public domain | Envelope query below, `outFields=NAME,MTFCC,OBJECTID` | `b0611fe5…f797` (8 features) |
| Local roads | [Census TIGERweb Transportation layer 8](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8), January 1, 2026 | Public domain | Envelope query below, same fields | `973c7f8d…a669d1` (21 features) |
| Building outlines | [USA Structures](https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24), Oak Ridge National Laboratory and FEMA Geospatial Response Office, data edit October 29, 2026 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [Feature service layer 0](https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0/query), envelope `264000,1491750,264500,1492500`, geometry only | `b3a4bf56…8bb249c` (180 features) |

The full input checksums are stored in `barrigada-detail.json` under `preparation.inputs`. The script also checks the SHA-256 of `evidence/p1-09/survey-surfaces.json` before joining any roofs. It records that digest in `preparation.corridorRoofs`. See [survey checks](SURVEY_CHECK.md) for the two point tiles and alignment limits. The road and structure queries used `inSR=8693`, `outSR=8693`, `spatialRel=esriSpatialRelIntersects` and `geometryType=esriGeometryEnvelope`. The service still returned one image identifier per structure with an empty field list. The script reads only the exterior ring and discards every attribute.

## Transformations

The [preparation script](../scripts/prepare-barrigada-detail.py) uses only the Python 3.10+ standard library, including its own LZW GeoTIFF reader.

1. **Ground.** Pixel centres sit at `260000.5 + column` E and `1494999.5 − row` N. The script interpolates bilinearly to whole-metre posts from 264000 to 264500 E and 1491750 to 1492500 N (501 × 751), and to 10 m posts over 263500–265000 E and 1491250–1493000 N (151 × 176) for the backdrop. It checks the full height span (detail `118.04–183.68 m`, backdrop `73.76–200.65 m`) before encoding both to 1 cm above 73 m. The bare-earth model includes no trees or wires.
2. **Roads.** Each path is clipped to the 500 m × 750 m sample and rounded to 0.1 m. Identical paths in either direction become one road and keep every source name: 29 clipped pieces became 22 roads (7 alias duplicates removed: the Army Dr copies of the four Route 16 paths, Carinoso St/Ave, Asusena/Asucena Ave, and Colina Barrigada Loop/Adelfa Loop). Route 16 keeps both split carriageways (93.6 m and 94.7 m) between the split at 264022.9 E, 1492222.4 N and the merge at 264052.9 E, 1492309.6 N. Lirio Avenue spans 475.0 m north-to-south from N Sabana to S Sabana across the former 1492000 N boundary, sharing vertices with both Flores Rosa Loop junctions (322.0 m loop) and S Sabana Barrigada Drive (500.4 m). No endpoints needed snapping.
3. **Road widths are estimates**: 7.2 m for Route 16 and 5.6 m for local roads, with up to 0.5 m of kerb on each side. The unnamed road linking N Sabana and Route 16 is narrowed to 4.4 m because the nearest footprint is 2.49 m from its centreline. The kerb uses 0.24 m on each side there, leaving 5 cm for rounding.
4. **Buildings.** The 180 intersecting outlines are kept whole, including the 13 whose centres fall outside the rectangle, so edge buildings are not cut. Each exterior ring is canonicalised to match `p1.09`: rounded to 0.1 m with `r1`, consecutive and closure duplicates removed, oriented counter-clockwise, rotated to the lexicographically smallest coordinate, and checked against degenerate or duplicate rings. Each becomes a plain solid sunk 0.6 m below the lowest ground sampled under it (vertices, centroid and a 2 m grid inside), with its top at the highest ground plus one storey of 3.2 m (two storeys for footprints ≥ 600 m²) and a 0.4 m parapet. This initial height is an estimate. For 29 measured outlines, the preparation script replaces it with the survey peak rounded up to the next centimetre.
5. **Starts.** Walk Lirio faces south from the northern Lirio junction. Walk N Sabana and Fly overhead use N Sabana Barrigada Drive, 60 m east of its Route 16 end (264076.0 E, 1492191.8 N), facing 101.1° up the hill. Eye height is 1.6 m above the ground.

## Checks

| Check | Result |
| --- | --- |
| Ground at N Sabana and Route 16 (264018.4 E, 1492208.1 N) | 124.29 m; independent reference 125.0 m |
| Ground at N Sabana and Carinoso (264260.3 E, 1492225.1 N) | 136.10 m; reference 136.5 m |
| Ground at N Sabana and Lirio (264442.5 E, 1492279.6 N) | 154.80 m; reference 155.5 m |
| Ground at Lirio and Flores Rosa Loop north (264388.8 E, 1492081.9 N) | 160.19 m |
| Ground at Lirio and Flores Rosa Loop south (264342.1 E, 1491947.3 N) | 164.06 m |
| Ground at S Sabana and Lirio (264332.3 E, 1491823.5 N) | 166.09 m |
| Rise from Route 16 to Lirio | 30.5 m, matching the reference |
| Route 16 mapped length inside the sample | 458.2 m over four paths |
| N Sabana, Lirio, Flores Rosa Loop, S Sabana and Carinoso lengths | 500.3 m, 475.0 m, 322.0 m, 500.4 m and 411.1 m |
| Footprints with centres inside | 167 of 180 |
| Minimum centreline clearance to a footprint | N Sabana 5.36 m, Lirio 5.26 m, Flores Rosa Loop 7.72 m, S Sabana 7.26 m, Carinoso 10.55 m, Route 16 17.15 m, unnamed link 2.49 m |

The three northern N Sabana references come from an earlier smoothed 1 m ground experiment rounded to 0.5 m. The two Flores Rosa and S Sabana reference values are regression snapshots rounded from the DEM. A separate check sampled the median of NOAA 64811 class 2 ground returns within 1.5 m of each junction after subtracting the measured tile offsets (0.46 m east, 0.18 m north and 0.43 m vertical). In table order the medians were 124.283, 136.093, 154.833, 160.183, 164.049 and 166.069 m. These agree with the DEM within 4 cm. Both products come from the same 2020 survey. The unit suite (`tests/unit/detailData.test.ts` and `tests/unit/walkModel.test.ts`) checks these values, the checksum, the absence of attributes, address or parcel fields, and scripted walks along every junction, both carriageways and all four edges.

## Regenerate

```sh
mkdir -p /tmp/explore-guam-raw && cd /tmp/explore-guam-raw
curl -sSO https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/NGS_Guam_topobathy_DEM_2020_9323/2020_260000e_1495000n_DEM.tif
G='{"xmin":264000,"ymin":1491750,"xmax":264500,"ymax":1492500,"spatialReference":{"wkid":8693}}'
for L in 6 8; do
  curl -sS -G "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/$L/query" \
    --data-urlencode "geometry=$G" --data-urlencode geometryType=esriGeometryEnvelope \
    --data-urlencode inSR=8693 --data-urlencode outSR=8693 --data-urlencode spatialRel=esriSpatialRelIntersects \
    --data-urlencode outFields=NAME,MTFCC,OBJECTID --data-urlencode returnGeometry=true --data-urlencode f=json -o roads$L.json
done
curl -sS -G "https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0/query" \
  --data-urlencode "geometry=264000,1491750,264500,1492500" --data-urlencode geometryType=esriGeometryEnvelope \
  --data-urlencode inSR=8693 --data-urlencode outSR=8693 --data-urlencode spatialRel=esriSpatialRelIntersects \
  --data-urlencode outFields= --data-urlencode returnGeometry=true --data-urlencode f=json -o structures.json
cd -
python3 scripts/prepare-barrigada-detail.py /tmp/explore-guam-raw/2020_260000e_1495000n_DEM.tif \
  /tmp/explore-guam-raw/roads6.json /tmp/explore-guam-raw/roads8.json /tmp/explore-guam-raw/structures.json
git diff --exit-code -- public/data/barrigada-detail.json public/data/barrigada-ground.bin
```

The script stops if the DEM is not EPSG:8693 LZW float32 PixelIsPoint, if a query is not in EPSG:8693, if the structure count is not 180, if any footprint ring is degenerate or ambiguous, or if any road centreline comes within 1.35 m of a footprint. The live services may change. Compare the input checksums before expecting identical output. The DEM tile and therefore `barrigada-ground.bin` should reproduce byte for byte.

## Runtime behaviour

- The island and street scenes share Three.js. The street module and its data load locally after **Walk** or **Fly**. A return visit reuses them until reload.
- The loader checks the centred 151 × 176 backdrop, each clipped road’s class and rounded path length, positive building area and one or two storeys. It rejects data whose bounds differ from 264000–264500 E and 1491750–1492500 N, whose rectangular grid does not cover the sample, or whose roads, buildings or start are malformed. A ground file of the wrong length is rejected. Visitors see **Street view unavailable** with Retry and Island and no technical detail.
- Data with no roads or buildings shows **No street data found** with Retry and Island.
- **Island** during loading aborts both requests. A late response is ignored.
- Without WebGL 2 the Barrigada Heights card explains that street view needs 3D graphics and offers **Retry graphics**; the map keeps working. If the renderer fails at entry, or the context is lost, the street view shows **Street view needs 3D graphics** with Retry and Island.
- Leaving street view disposes the renderer, geometry and materials and releases the WebGL context, so one WebGL view exists at a time. Loaded data stays in memory for the next entry.

## Streetscape

The streetscape is generated in the browser from the same data. Roof surfaces travel in the detail manifest without a separate download. Every placement uses a fixed seed, so each visit shows the same scene. The implementation lives in `src/detail/scenery/` (`architecture.ts`, `vegetation.ts`, `landscape.ts`, `roads.ts`) and `src/detail/streetScene.ts`.

### Buildings

- **Lirio corridor.** Of the 33 whole outlines that intersect the 30 m buffer on either side of the route, 29 have measured roof planes. Four obscured by trees retain their estimated low-rise heights. All 33 use neutral finishes and omit invented rooftop equipment. Windows and wall colours remain illustrative.
- **Roof edges.** Each 0.5 m grid cell selects a roof plane. An interior cell switches planes if at least six of its eight neighbours agree on a different plane. Both graphics modes clip the same roof triangles to the outline and the runs of cells. Vertical faces close height changes. Some edges show steps at the grid resolution. Both the preparation script and the loader check the original and smoothed surfaces, including facets wholly inside the outline. Both allow at most 16 planes, a maximum slope of 2 m per horizontal metre and only heights more than 1 m above the buried base. This last check is relative to the base. It does not measure the local terrain beneath every point on a sloping site.
- **Limits.** The 2020 scan predates Typhoon Mawar. After alignment, four measured roofs still differ horizontally from the outlines by more than 2 m. The [height checks](../evidence/p1-10-qa.md) measure vertical error in the aligned frame. They cannot establish current appearance or exact position.
- **Outside the corridor.** The other 147 buildings retain illustrative flat, hipped or gabled roofs, varied colours and occasional rooftop fittings.
- **Clearance.** Perimeter walls extend below the drawn ground. The walk model uses the original outlines. Flight clearance uses the solid top across the whole footprint, including the low side of pitched roofs.

### Planting

- **Measured Lirio corridor canopy (`p1.11`).** Within the flat-ended 30 m buffer on both sides of Lirio Avenue, the viewer renders the 2020 NOAA InPort 64811 derived 1 m canopy grid from `evidence/p1-09/survey-surfaces.json` (verified by SHA-256 in offline prep) as connected crowns (`src/detail/scenery/canopy.ts`) with shaded undersides, grounded trunks and cast shadows in both `full` and `lite` modes. To keep mapped footprints, streets, sidewalks and intersections clear, offline prep clips cells touching mapped buildings (6,924 cells, 0.25 m margin on corridor buildings and 0.75 m outside), road kerbs (122 cells, 0.25 m margin) and mapped junctions (4 cells, 6 m radius), keeping 3,262 of 10,312 cells (41 of 46 measured groups) and leaving all 20 surveyed roadside openings clear. These exclusions remove about two-thirds of the candidates, mostly near buildings. The scan can mix roof returns with overhanging foliage, so some real branches may be missing. Measured canopy heights reach up to 16.0 m above ground. The 2020 survey supplies cell locations and heights. Crown shapes, leaf tones and trunk positions are illustrative. Crowns taper at the 30 m boundary, where surveyed cover stops. Each kept cell reaches its surveyed height at its centre above the drawn terrain. Both modes place 346 illustrative trunks across 220 edge-connected patches. The 41 groups count original survey groups with at least one retained cell. Clipping can split them. Lighter graphics use fewer triangles around shallow changes in height, simplify the undersides and use four-sided trunks. Both modes keep the same occupied cells, openings and cast shadows.
- **Roadside openings.** The survey and the preparation script project occupied cell centres onto the closest point of the Lirio route and count consecutive empty one-metre stations on each side. Each opening spans at least five stations with no cell centre within 12 m of the road centreline on that side. The original scan has 20 such runs. Clipping leaves 27 runs (12 east, 15 west), including wider, joined and additional openings. The runtime `canopy.gaps` array describes the retained grid. The source intervals remain in `evidence/p1-09/survey-surfaces.json`. The exporter checks the source intervals before clipping and verifies that all of them stay open afterwards.
- **Outside the corridor.** Coconut palms, round broadleaf trees, flame trees (about a third in bloom), shrubs (a quarter flowering) and, outside the sample, low-detail canopy clumps remain procedural and illustrative. A smooth noise field leaves open lawns between groves. Near buildings, palms and shrubs are more common.
- **Clearances.** Every part of every procedural plant (in-sample and backdrop) keeps its full crown reach (1.2 radii, plus a palm's lean) at least 0.5 m outside the flat-ended 30 m Lirio corridor so procedural crowns never enter the corridor or its openings. In-sample procedural plants stay at least 1 m outside the drawn kerb, 14 m from mapped junctions, 15 m from the N Sabana walk start, and clear of every footprint plus projecting eaves/hoods. Backdrop plants stay 12 m outside the sample, off the stitched edge, and out of a 14 m corridor beyond each road that leaves the sample.
- **Maximum procedural plant height: 11 m above the ground at the trunk** (`MAX_PLANT_HEIGHT_M`, exported from `streetScene.ts`). Across the sample, procedural plants taller than 7 m are omitted if their tops would stand more than 11 m above the lowest of eight terrain samples taken 1 m beyond the crown.

### Light and shadow

- A warm sun from the east-southeast, 52° above the horizon, with a sky and ground fill. The expanded shadow box spans about 976 m (previously 730 m), which reduces fine shadow detail. One directional shadow map covers the sample (4096² full, 2048² lite) and is rendered once: the light and scene never move, so the shadow map is not redrawn while walking, and idle frames are still skipped.
- Static contact shading darkens the ground under each canopy and along wall feet, so shadows read even where the map is coarse.
- Route 16 carries an illustrative dashed lane line.

### Landscape beyond the sample

- The 10 m backdrop leaves out every cell within 10 m of the sample. A stitched strip joins the ground's 1,250 edge vertices (every 2 m, exact heights, colours and normals) to the backdrop posts 10 m outside, so there is no step, gap or seam. The soil skirt below the edge remains as a second guard.
- Beyond the 1.5 × 1.75 km backdrop, an apron runs 2.6 km further. Its first row copies the backdrop edge exactly. Later rows smooth those heights along the edge, ease them to their average with a slight fall, and fade toward the haze colour. These distant heights are estimated.
- Roads end flush with the sample edge. Each segment, rounded join and stripe is clipped at terrain rows, columns and triangle diagonals. The kerb, asphalt and paint follow the same planes as the ground with lifts of 5, 10 and 13 cm respectively. The orange boundary fence still marks the limit, and the backdrop is a muted colour so the edge stays legible.

### Checks

`tests/unit/scenery.test.ts` checks the built geometry: every roof and fitting under its solid's top, the projection limits, wall bottoms below the drawn surface at every outline vertex, a watertight surface from the ground to the apron (only the outermost apron ring is open), every terrain triangle facing up, no backdrop inside the sample, the edge strip at the ground's exact heights, roads draped 5–13 cm above the drawn ground inside the sample, plant heights and ground contact per instance, and every plant vertex off the kerbs. `scripts/render-scenery.mjs` renders `tests/visual/scenery.html` (a local Vite page that is never built) from ground, aerial and edge poses. It also renders all four edges and all four corners from above against a magenta background and counts background pixels below the horizon.

## Walking and flight

Landing and walking share the same building solids. Off-road walkers can pass through trunks. The flight floor is the union of 13 m above ground, 3 m above building tops (within 1.5 m horizontally), and a smooth look-ahead canopy floor (`FlightModel.canopyFloor`) keeping at least 1.25 m above the highest corner ground plus measured canopy height within 1.5 m horizontally of every kept canopy cell with a maximum slope of 0.35 m/m for the canopy component. Four sweeps over the 1 m terrain grid spread the height constraint in both directions on each axis. Each axis allows at most 0.35 / √2 m of descent per metre. This also bounds the diagonal slope after bilinear interpolation. The terrain and roof constraints still apply independently. Lifting off under measured cover fades between the endpoints so the camera skips the interior of the crown. To check sloping ground under both procedural plants and measured corridor crowns, the unit tests compare every rendered triangle’s highest point against `FlightModel.minAltitudeAt` in both `full` and `lite` modes. They also measure each road triangle at all three corners, edge midpoints and the centre.

## Corridor materials and lighting (`p1.12`)

`src/detail/scenery/materials.ts` generates deterministic, tileable `DataTexture` albedo and bump maps offline in memory (zero network requests and zero DOM canvas dependency) for concrete walls/roofs, coral-aggregate asphalt, poured concrete kerbs, tropical turf/soil, overlapping foliage leaf clusters and fissured bark. Desktop hardware (`full`) uses PBR bump relief, bark texture and `4096²` static sun shadows; touch hardware (`lite`) keeps the five core albedo textures on `MeshLambertMaterial` without bump relief or bark texture (`2048²` static shadows); software rendering (`software`) skips pixel generation, textures and baked foliage clusters to draw plain vertex-coloured `MeshLambertMaterial` surfaces (`2048²` static shadows). Inside the 30 m Lirio corridor, the 33 buildings keep neutral finishes with subtle vertical weathering and no invented colors, gates, tanks or solar panels; outside the corridor, the 147 buildings sample a constant flat texel so they remain illustrative in the same single batched draw call (`buildings` / `building-undersides`, 180 manifest-order groups preserved), and the backdrop/apron terrain remains untextured illustrative. Measured corridor crowns add multi-tier inward-sculpted foliage silhouettes and, on hardware graphics, baked leaf-cluster tufts strictly inside occupied 1 m cells and below measured heights.

### Detailed Lirio street edges

The optional hardware renderer uses the same road centreline and terrain as the standard view. It adds a curb and walking surface on either side of Lirio, leaving junctions clear. The sidewalk width, gutters, slab joints, curb cuts, railings and finishes are illustrative. The cuts follow the generated driveways. These are visual estimates, not a map of pedestrian access.

To regenerate the candidate wall runs from the same two public NOAA point tiles used for the detailed scenery, run the following with NumPy, SciPy and laspy with LAZ support. Keep all raw files and the raster outside Git.

```sh
python3 scripts/photoreal/rasters.py --out "$WORK/rasters.npz" "$TILE_NORTH" "$TILE_SOUTH"
python3 scripts/photoreal/frontages.py "$WORK/rasters.npz"
```

The second command samples half-metre terrain and first-return heights in bands parallel to Lirio. It selects 31 stretches of consistent low returns. A hedge, parked vehicle or older structure can resemble a wall in the 2020 survey. Short gaps can merge and newer changes will be missing. The renderer leaves openings around buildings, roads, generated driveways and anyone already walking there when the layer appears. It trims foliage over pavement and walls, which can also remove real branches. The wall outlines block walking only while the detailed layer is active. Neither the detail manifest nor the flight height grid changes.

On a Metal-capable Mac, build first and run `GUAM_METAL=1 npx playwright test tests/e2e/streetscape.spec.ts -g 'detailed Lirio'` for a north-to-south walk, street and flight captures, and touch control checks.
