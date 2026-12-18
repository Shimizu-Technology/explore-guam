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
      'Filtered to Guam main island (571 vertices) and Cocos Island (11 vertices), projected to EPSG:8693 (NAD83(MA11) / UTM zone 55N) true-scale meters, rounded to 0.1 m, and checked against four USGS place locations.',
  },
  {
    id: 'usgs-gnis',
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
    title: 'Barrigada Heights Ground Elevation (street view)',
    status: 'active',
    vintage: '2020 NOAA NGS Topobathy Lidar DEM, Guam (collected January–July 2020)',
    agency: 'NOAA National Geodetic Survey and Office for Coastal Management',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://www.fisheries.noaa.gov/inport/item/64812',
    provenance:
      '1 m bare-earth DEM tile 2020_260000e_1495000n (EPSG:8693, GUVD04 heights). The 500 m sample uses the nominal bounds of lidar tile 20200123_264000e_1492500n (264000–264500 E, 1492000–1492500 N).',
    edits: 'Resampled bilinearly to 1 m posts at whole metres inside the sample and 10 m posts for the surrounding 1.5 km backdrop, stored to 1 cm. True vertical scale. Street view walks this ground at 1.6 m eye height. Bare earth only: trees and wires are not included.',
  },
  {
    id: 'census-tigerweb-roads',
    title: 'Barrigada Heights Road Network Reference',
    status: 'active',
    vintage: 'TIGERweb Transportation · January 1, 2026 (layers 6 and 8)',
    agency: 'U.S. Census Bureau',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer',
    provenance:
      'Secondary roads (Layer 6, Route 16 / Army Drive) and local roads (Layer 8, N Sabana Barrigada Drive, Carinoso, Lirio Avenue).',
    edits: 'Street view clips both layers to the sample in EPSG:8693 and rounds to 0.1 m. Paths repeated under an alias (Rte 16 and Army Dr, Carinoso St and Ave, Asusena and Asucena Ave) are drawn once and keep every name. Route 16 keeps its two split carriageways. Road widths of 7.2 m (Route 16) and 5.6 m (local) are estimates; one unnamed road is narrowed to 4.4 m where a footprint is 2.5 m from its centreline.',
  },
  {
    id: 'usa-structures',
    title: 'Building Footprints (USA Structures)',
    status: 'active',
    vintage: 'USA Structures · October 29, 2026 data update',
    agency: 'FEMA Geospatial Response Office & Oak Ridge National Laboratory (ORNL)',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24',
    provenance: 'Of 111 local outlines, 107 use imagery from July 7, 2026 and four use imagery from November 10, 2018.',
    edits: 'Street view keeps only the exterior outline of the 111 footprints that intersect the sample, rounded to 0.1 m, and discards every attribute. Edge buildings keep their full outlines. Each outline becomes a plain solid sunk 0.6 m below the lowest ground under it; heights (one storey of 3.2 m, two storeys over 600 m², plus a 0.4 m parapet), wall and roof colours are estimates. The static map omits buildings.',
  },
];

export const MODELED_FEATURES_NOTICE =
  'The blue bands around the coast are decorative. They do not show depth. Island shading is illustrative. In the Barrigada Heights street view, ground heights and road and building positions come from the sources below, while road widths, building heights, roofs, surface colors and the sky are estimated. Trees and vegetation are not drawn yet; later 3D views will add estimated trees, vegetation, surface colors, roofs, and building heights.';

export const DISCLAIMERS: readonly string[] = [
  'Not for navigation: never use this map or future 3D views for maritime, aviation, emergency, or land navigation.',
  'Neither live nor survey-grade: source surveys (including 2020 lidar and 2023 Census boundaries) predate recent construction and coastal changes.',
  'Simulated access does not establish real-world public, private, or legal access to any street, parcel, or shoreline.',
  'Private local build: all map assets are bundled locally with zero outbound runtime requests, tracking, accounts, or location access. External credit links open only when you choose to activate them.',
];
