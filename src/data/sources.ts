import type { SourceCredit } from './types';

export const SOURCE_CREDITS: readonly SourceCredit[] = [
  {
    id: 'census-shoreline-2023',
    linkLabel: 'Census shoreline boundaries',
    title: 'Guam Shoreline & Cocos Island Boundary',
    status: 'active',
    vintage: '2023 Cartographic Boundary (1:500,000)',
    agency: 'U.S. Census Bureau',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html',
    provenance: 'Extracted from cb_2023_us_state_500k (STATEFP=66, NAD83 / GRS80).',
    edits:
      'Filtered to Guam main island (571 vertices) and Cocos Island (11 vertices), projected to EPSG:8693 (NAD83(MA11) / UTM zone 55N) true-scale meters, rounded to 0.1 m, and checked against four USGS place locations.',
  },
  {
    id: 'usgs-gnis',
    linkLabel: 'USGS geographic names',
    title: 'Guam place names and coastline checks',
    status: 'active',
    vintage: 'GNIS Domestic Names, Guam · November 2, 2026',
    agency: 'U.S. Geological Survey and U.S. Board on Geographic Names',
    license: 'Public domain (U.S. Government work)',
    sourceUrl: 'https://www.usgs.gov/us-board-on-geographic-names/download-gnis-data',
    provenance: 'Hagåtña, Apra Harbor, Mount Lamlam and Tumon Bay use GNIS feature coordinates.',
    edits: 'Projected to EPSG:8693. Ritidian Point, Pati Point, Orote Point and Cocos Island lie 81–333 m from the simplified shoreline. These place locations do not define the waterline.',
  },
  {
    id: 'noaa-lidar-2020',
    linkLabel: 'NOAA Guam elevation survey',
    title: 'Guam 3D Ground Elevation & Coastal Bathymetry (NOAA 2020 DEM)',
    status: 'active',
    vintage: '2020 NOAA NGS Topobathy Lidar DEM (surveyed Jan 20 – Jul 14, 2020; published 2021)',
    agency: 'NOAA National Geodetic Survey / Office for Coastal Management',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://www.fisheries.noaa.gov/inport/item/64812',
    provenance:
      'InPort 64812 (NGS_Guam_topobathy_DEM_2020_9323), 47 1 m GeoTIFF tiles in EPSG:8693 (NAD83(MA11) / UTM zone 55N) and GUVD04 vertical meters. Also covers the 500 m × 750 m Barrigada Heights sample bounds (264000–264500 E, 1491750–1492500 N, within tile 2020_260000e_1495000n).',
    edits:
      'Downsampled offline to a 150 m overview grid (268 × 337 samples, 0.1 m Int16 quantization, 15 m node window mean) at true 1:1 vertical scale with no exaggeration. Where the survey has gaps, the model shows water at an assumed depth. Coarse overview spacing smooths fine cliffs and predates post-2020 grading or coastal change. For street view, we resampled bare-earth tile 2020_260000e_1495000n bilinearly at 1 m spacing in the 500 m × 750 m sample (501 × 751 posts) and 10 m across the surrounding 1.5 km × 1.75 km (151 × 176 posts), storing heights to 1 cm. The walking camera sits 1.6 m above the ground. Outside the sample the 10 m backdrop is joined to the 1 m ground without a step. Beyond the backdrop the distant land is estimated: it eases from the last measured heights to their average and fades into the haze.',
  },
  {
    id: 'census-tigerweb-roads',
    linkLabel: 'Census TIGERweb roads',
    title: 'Barrigada Heights Road Network Reference',
    status: 'active',
    vintage: 'TIGERweb Transportation · January 1, 2026 (layers 6 and 8)',
    agency: 'U.S. Census Bureau',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer',
    provenance:
      'Secondary roads (Layer 6, Route 16 / Army Drive) and local roads (Layer 8, N Sabana Barrigada Drive, S Sabana Barrigada Drive, Carinoso, Lirio Avenue, Flores Rosa Loop and adjoining streets).',
    edits: 'Street view clips both layers to the 500 m × 750 m sample in EPSG:8693 and rounds to 0.1 m. Paths repeated under an alias (Rte 16 and Army Dr, Carinoso St and Ave, Asusena and Asucena Ave, Colina Barrigada Loop and Adelfa Loop) are drawn once and keep every name. Route 16 keeps its two split carriageways. Road widths of 7.2 m (Route 16) and 5.6 m (local) are estimates; one unnamed road is narrowed to 4.4 m where a footprint is 2.5 m from its centreline.',
  },
  {
    id: 'usa-structures',
    linkLabel: 'USA Structures building outlines',
    title: 'Building Footprints (USA Structures)',
    status: 'active',
    vintage: 'USA Structures · October 29, 2026 data update',
    agency: 'FEMA Geospatial Response Office & Oak Ridge National Laboratory (ORNL)',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24',
    provenance: 'Of 180 local outlines, 174 use imagery from July 7, 2026 and six use imagery from November 10, 2018.',
    edits: 'Street view keeps only the exterior outline of the 180 footprints that intersect the 500 m × 750 m sample, rounded to 0.1 m, oriented counterclockwise from the smallest coordinate, and discards every attribute. Edge buildings keep their full outlines. Each outline becomes an illustrative low-rise building sunk at least 0.6 m below the ground around it. Heights (one storey of 3.2 m, two storeys over 600 m², plus a 0.4 m parapet) are estimates. Roof forms are chosen by pattern, not observed: flat concrete roofs with parapets, or hipped and gabled roofs on rectangular and L-shaped outlines. Windows, window hoods, water tanks, solar panels, roof units and colours are generic and do not show any real home. Nothing rises above the estimated height; eaves reach at most 0.42 m past an outline, above 2.2 m. The static map omits buildings.',
  },
];

export const MODELED_FEATURES_NOTICE =
  'The island and street views use NOAA ground elevations at true vertical scale. The blue bands around the coast are decorative. They do not show depth. Sky, light, ocean shading and land colors are illustrative. In Barrigada Heights, the roads and building outlines come from mapped data. Road widths, lane markings, surface colors, roofs, and building heights are estimates. Trees, shrubs, windows and roof fittings are illustrative and placed by a fixed pattern: they are not mapped trees, and they do not show any real home. Planting stays clear of streets and junctions. The sun and its shadows are a fixed morning scene.';

export const DISCLAIMERS: readonly string[] = [
  'Not for navigation: never use this map or future 3D views for maritime, aviation, emergency, or land navigation.',
  'Neither live nor survey-grade: source surveys (including 2020 lidar and 2023 Census boundaries) predate recent construction and coastal changes.',
  'Simulated access does not establish real-world public, private, or legal access to any street, parcel, or shoreline.',
  'Private local build: all map assets are bundled locally with zero outbound runtime requests, tracking, accounts, or location access. External credit links open only when you choose to activate them.',
];
