# Barrigada Heights street view data (`p1.03`)

The street view loads two local files on demand when a visitor chooses **Walk N Sabana**:

| File | Bytes | Contents |
| --- | ---: | --- |
| `public/data/barrigada-detail.json` | 33,220 | Roads, building solids, junction checks, start pose, input checksums |
| `public/data/barrigada-ground.bin` | 547,604 | Ground heights, Uint16 little-endian centimetres above 73 m, rows south to north |
| `dist/assets/streetView-*.js` | about 16,400 (6,760 gzip) | Street renderer and controls, loaded with the data |

All horizontal coordinates are EPSG:8693 (NAD83(MA11) / UTM zone 55N) metres. Heights are GUVD04 (Geoid12B) metres from the NOAA DEM. The scene uses a local frame with `x = easting − 264250`, `y = height`, `z = 1492250 − northing`, so north is `−z` and the vertical scale is true.

## Inputs

Downloaded once on December 18, 2026 for offline preparation. Raw inputs are not committed.

| Input | Source and vintage | License | Query or file | SHA-256 |
| --- | --- | --- | --- | --- |
| Ground | [NOAA NGS 2020 Guam topobathy lidar DEM](https://www.fisheries.noaa.gov/inport/item/64812), collected January–July 2020. Tile [`2020_260000e_1495000n_DEM.tif`](https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/NGS_Guam_topobathy_DEM_2020_9323/2020_260000e_1495000n_DEM.tif): 5000 × 5000 1 m posts, LZW float32, PixelIsPoint, EPSG:8693 + GUVD04 | Public domain (U.S. Government work) | Whole file, 75,020,395 bytes | `105a7c0071bb245257431804c46b736318932d248df4c45dc90eda66cebd0679` |
| Secondary roads | [Census TIGERweb Transportation layer 6](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/6), January 1, 2026 | Public domain | Envelope query below, `outFields=NAME,MTFCC,OBJECTID` | `b0611fe5…f797` (8 features) |
| Local roads | [Census TIGERweb Transportation layer 8](https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8), January 1, 2026 | Public domain | Envelope query below, same fields | `d985352a…6036867` (14 features) |
| Building outlines | [USA Structures](https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24), Oak Ridge National Laboratory and FEMA Geospatial Response Office, data edit October 29, 2026 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [Feature service layer 0](https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0/query), envelope `264000,1492000,264500,1492500`, geometry only | `351eb557…2fbf797` (111 features) |

The full input checksums are stored in `barrigada-detail.json` under `preparation.inputs`. The road and structure queries used `inSR=8693`, `outSR=8693`, `spatialRel=esriSpatialRelIntersects` and `geometryType=esriGeometryEnvelope`. The service still returned one image identifier per structure with an empty field list. The script reads only the exterior ring and discards every attribute.

## Transformations

The [preparation script](../scripts/prepare-barrigada-detail.py) uses only the Python 3.10+ standard library, including its own LZW GeoTIFF reader.

1. **Ground.** Pixel centres sit at `260000.5 + column` E and `1494999.5 − row` N. The script interpolates bilinearly to whole-metre posts from 264000 to 264500 E and 1492000 to 1492500 N (501 × 501), and to 10 m posts over 263500–265000 E and 1491500–1493000 N (151 × 151) for the backdrop. It stores both to 1 cm. The bare-earth model includes no trees or wires.
2. **Roads.** Each path is clipped to the sample square and rounded to 0.1 m. Identical paths in either direction become one road and keep every source name: 22 clipped pieces became 16 roads. This removed the Army Dr copies of the four Route 16 paths and the duplicate Carinoso St/Ave and Asusena/Asucena Ave paths. Route 16 keeps both split carriageways (93.6 m and 94.7 m) between the split at 264022.9 E, 1492222.4 N and the merge at 264052.9 E, 1492309.6 N. Its west exit is at 264000 E, 1492156.4 N and its north exit at 264114.0 E, 1492500 N. No endpoints needed snapping: N Sabana, Carinoso, Lirio and the unnamed links already share vertices with the roads they join.
3. **Road widths are estimates**: 7.2 m for Route 16 and 5.6 m for local roads, with up to 0.5 m of kerb on each side. The unnamed road linking N Sabana and Route 16 is narrowed to 4.4 m because the nearest footprint is 2.49 m from its centreline. The kerb uses 0.24 m on each side there, leaving 5 cm for rounding.
4. **Buildings.** The 111 intersecting outlines are kept whole, including the 11 whose centres fall outside the square, so edge buildings are not cut. Each becomes a plain solid. Its base sits 0.6 m below the lowest ground sampled under it (vertices, centroid and a 2 m grid inside), so no solid floats on a slope. Its top is the highest ground under it plus one storey of 3.2 m, two storeys for footprints of 600 m² or more, and a 0.4 m parapet. Heights, roofs and colours are estimates.
5. **Start.** N Sabana Barrigada Drive, 60 m east of its Route 16 end (264076.0 E, 1492191.8 N), facing 101.1° up the hill. Eye height is 1.6 m above the ground.

## Checks

| Check | Result |
| --- | --- |
| Ground at N Sabana and Route 16 (264018.4 E, 1492208.1 N) | 124.29 m; independent reference 125.0 m |
| Ground at N Sabana and Carinoso (264260.3 E, 1492225.1 N) | 136.10 m; reference 136.5 m |
| Ground at N Sabana and Lirio (264442.5 E, 1492279.6 N) | 154.80 m; reference 155.5 m |
| Rise from Route 16 to Lirio | 30.5 m, matching the reference |
| Route 16 mapped length inside the square | 458.2 m over four paths |
| N Sabana and Carinoso mapped lengths | 500.3 m and 235.8 m |
| Footprints with centres inside | 100 of 111 |
| Minimum centreline clearance to a footprint | N Sabana 5.36 m, Lirio 5.26 m, Carinoso 13.57 m, Route 16 17.15 m, unnamed link 2.49 m |

The references come from an earlier smoothed 1 m ground experiment rounded to 0.5 m, so differences under 1 m are expected. The unit suite (`tests/unit/detailData.test.ts` and `tests/unit/walkModel.test.ts`) checks these values, the checksum, the absence of attributes, address or parcel fields, and scripted walks along every junction, both carriageways and all four edges.

## Regenerate

```sh
mkdir -p /tmp/explore-guam-raw && cd /tmp/explore-guam-raw
curl -sSO https://noaa-nos-coastal-lidar-pds.s3.amazonaws.com/dem/NGS_Guam_topobathy_DEM_2020_9323/2020_260000e_1495000n_DEM.tif
G='{"xmin":264000,"ymin":1492000,"xmax":264500,"ymax":1492500,"spatialReference":{"wkid":8693}}'
for L in 6 8; do
  curl -sS -G "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/$L/query" \
    --data-urlencode "geometry=$G" --data-urlencode geometryType=esriGeometryEnvelope \
    --data-urlencode inSR=8693 --data-urlencode outSR=8693 --data-urlencode spatialRel=esriSpatialRelIntersects \
    --data-urlencode outFields=NAME,MTFCC,OBJECTID --data-urlencode returnGeometry=true --data-urlencode f=json -o roads$L.json
done
curl -sS -G "https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0/query" \
  --data-urlencode "geometry=264000,1492000,264500,1492500" --data-urlencode geometryType=esriGeometryEnvelope \
  --data-urlencode inSR=8693 --data-urlencode outSR=8693 --data-urlencode spatialRel=esriSpatialRelIntersects \
  --data-urlencode outFields= --data-urlencode returnGeometry=true --data-urlencode f=json -o structures.json
cd -
python3 scripts/prepare-barrigada-detail.py /tmp/explore-guam-raw/2020_260000e_1495000n_DEM.tif \
  /tmp/explore-guam-raw/roads6.json /tmp/explore-guam-raw/roads8.json /tmp/explore-guam-raw/structures.json
git diff --exit-code -- public/data/barrigada-detail.json public/data/barrigada-ground.bin
```

The script stops if the DEM is not EPSG:8693 LZW float32 PixelIsPoint, if a query is not in EPSG:8693, if the structure count is not 111, or if any road centreline comes within 1.35 m of a footprint. The live services may change. Compare the input checksums before expecting identical output. The DEM tile and therefore `barrigada-ground.bin` should reproduce byte for byte.

## Runtime behaviour

- The island and street scenes share Three.js. The street module and its data load locally after **Walk**. A return visit reuses them until reload.
- The loader rejects data whose bounds differ from 264000–264500 E and 1492000–1492500 N, whose grid does not cover the sample, or whose roads, buildings or start are malformed. A ground file of the wrong length is rejected. Visitors see **Street view unavailable** with Retry and Island and no technical detail.
- Data with no roads or buildings shows **No street data found** with Retry and Island.
- **Island** during loading aborts both requests. A late response is ignored.
- Without WebGL 2 the Barrigada Heights card explains that street view needs 3D graphics and offers **Retry graphics**; the map keeps working. If the renderer fails at entry, or the context is lost, the street view shows **Street view needs 3D graphics** with Retry and Island.
- Leaving street view disposes the renderer, geometry and materials and releases the WebGL context, so one WebGL view exists at a time. Loaded data stays in memory for the next entry.

## Kept for later

The solids (`buildings[].ring`, `base`, `top`) and the collision model (`src/detail/walkModel.ts`: `isFree`, `teleport`, `insideWalkable`) are written to serve flight landing (#5) and replacement architecture (#6) without changing the controls. Trees, vegetation, flight, shadows and detailed streetscape are not part of this slice.
