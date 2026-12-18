import type { SourceCredit } from './types';

export const SOURCE_CREDITS: readonly SourceCredit[] = [
  {
    id: 'census-shoreline-2023',
    title: 'Guam Shoreline & Cocos Island Boundary',
    status: 'active',
    vintage: '2023 Cartographic Boundary (1:500,000)',
    agency: 'U.S. Census Bureau',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html',
    provenance: 'Extracted from cb_2023_us_state_500k (STATEFP=66, NAD83 / GRS80).',
    edits:
      'Filtered to Guam main island (571 vertices) and Cocos Island (11 vertices), projected to EPSG:8693 (NAD83(MA11) / UTM zone 55N) true-scale meters, rounded to 0.1 m, and verified against four independent coastal control points.',
  },
  {
    id: 'noaa-lidar-2020',
    title: 'Barrigada Heights Nominal Tile & Elevation Reference',
    status: 'planned',
    vintage: '2020 NOAA Topobathymetric Lidar (tile 20200123_264000e_1492500n)',
    agency: 'NOAA Office for Coastal Management',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://www.fisheries.noaa.gov/inport/item/64812',
    provenance:
      'Defines the 500 m × 500 m Barrigada Heights sample bounds (264000–264500 E, 1492000–1492500 N, EPSG:8693). Detailed 3D terrain mesh lands in a follow-up increment.',
    edits: 'Nominal tile extents plotted in true scale on the EPSG:8693 island atlas.',
  },
  {
    id: 'census-tigerweb-roads',
    title: 'Barrigada Heights Road Network Reference',
    status: 'planned',
    vintage: 'U.S. Census TIGERweb Transportation (Layers 6 & 8)',
    agency: 'U.S. Census Bureau',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8',
    provenance:
      'Secondary roads (Layer 6, Route 16 / Army Drive) and local roads (Layer 8, N Sabana Barrigada Drive, Carinoso, Lirio Avenue) for upcoming neighborhood walk exploration.',
    edits: 'Street names referenced in the pilot target summary; road geometry loads in later 3D increments.',
  },
  {
    id: 'usa-structures',
    title: 'Building Footprints Reference (USA Structures)',
    status: 'planned',
    vintage: 'USA Structures (coverage checked Dec 2026)',
    agency: 'FEMA Geospatial Response Office & Oak Ridge National Laboratory (ORNL)',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24',
    provenance: 'Building footprint locations for the upcoming Barrigada Heights neighborhood scene.',
    edits: 'Not yet rendered in this static atlas increment; future footprints will be simplified to low-rise illustrative volumes.',
  },
];

export const MODELED_FEATURES_NOTICE =
  'Ocean bathymetry contours, coastal shelf rings, island shading, and — as added in upcoming 3D increments — trees, vegetation, surface colors, roofs, and building heights are modeled and illustrative rather than live measurements.';

export const DISCLAIMERS: readonly string[] = [
  'Not for navigation: never use this map or future 3D views for maritime, aviation, emergency, or land navigation.',
  'Neither live nor survey-grade: source surveys (including 2020 lidar and 2023 Census boundaries) predate recent construction and coastal changes.',
  'Simulated access does not establish real-world public, private, or legal access to any street, parcel, or shoreline.',
  'Private local build: all map assets are bundled locally with zero outbound runtime requests, tracking, accounts, or location access. External credit links open only when you choose to activate them.',
];
