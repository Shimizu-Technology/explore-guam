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
    id: 'noaa-point-cloud-2020',
    linkLabel: 'NOAA 2020 lidar point cloud',
    title: 'Barrigada Heights Corridor Roofs & Canopy (NOAA 2020 Lidar Point Cloud)',
    status: 'active',
    vintage: '2020 NOAA NGS Topobathy Lidar (flown Jan 23–24, 2020)',
    agency: 'NOAA National Geodetic Survey / Office for Coastal Management',
    license: 'Public Domain (U.S. Government Work)',
    sourceUrl: 'https://www.fisheries.noaa.gov/inport/item/64811',
    provenance:
      'InPort 64811 classified point cloud tiles 20200123_264000e_1492000n.copc.laz (flown Jan 23–24, 2020) and 20200123_264000e_1492500n.copc.laz (flown Jan 24, 2020) in EPSG:8693 and GUVD04 vertical meters. Predates Typhoon Mawar (May 2023) and later construction, roof, or tree canopy changes.',
    edits:
      'The detailed street uses the scan across the neighborhood for tree cover, roof estimates and utility lines. The standard view uses it within the 30 m flat-ended corridor along Lirio Avenue (33 whole USA Structures outlines and 46 measured 1 m canopy groups with 20 roadside openings). Point tiles were aligned to the DEM frame and registered to the mapped outlines by a single 1.5 m common horizontal shift. Of the 33 corridor outlines, 29 carry measured 2020 roof profiles (including pitched and multi-level forms) preserved identically across graphics settings; 4 outlines obscured by canopy keep positive low-rise estimated heights rather than fitting to foliage. Four measured roofs remain more than 2 m horizontally offset from their mapped outlines after common registration. For corridor canopy, 3,262 of 10,312 candidate cells from 41 of 46 groups render as connected crowns with grounded trunks and cast shadows across graphics settings (adding dimensional foliage clusters on hardware graphics) after clipping cells over or touching buildings (6,924), road kerbs (122) and junctions (4) so streets, sidewalks, junctions and footprints stay clear. The scan supplies the retained positions and heights, while bundled procedural concrete, asphalt, kerb, grass, bark and leaf surface textures, neutral finishes and generic windows remain illustrative.',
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
    provenance: 'Of 180 intersecting outlines (167 centres inside, 13 edge outlines kept whole), 174 use imagery from July 7, 2026 and six use imagery from November 10, 2018.',
    edits: 'Street view keeps only the exterior outline of the 180 footprints that intersect the 500 m × 750 m sample, rounded to 0.1 m, oriented counterclockwise from the smallest coordinate, and discards every attribute. Edge buildings keep their full outlines and sink at least 0.6 m below drawn ground. In the standard view inside the 30 m Lirio Avenue corridor (33 outlines), 29 roofs use measured 2020 NOAA lidar profiles and 4 canopy-obscured outlines keep positive low-rise estimated heights (3.2 m per storey plus 0.4 m parapet), all with neutral finishes and no invented roof fittings. Outside the corridor (147 outlines), heights, flat/hipped/gabled roof forms, colours, window hoods and roof fittings remain illustrative and do not show any real home. The static map omits buildings.',
  },
];

export const MODELED_FEATURES_NOTICE =
  'The island and street views use 2020 NOAA ground elevations at true vertical scale. The blue coastal bands are decorative and do not show depth. Sky, ocean shading and land colors are illustrative. The sun and its shadows are a fixed morning scene. ' +
  'In Barrigada Heights, roads and all 180 building outlines come from mapped data. Road widths are estimates. Lane markings, wall finishes, windows, roof fittings and tree shapes are illustrative. ' +
  'On supported devices, the detailed view uses the 2020 scan to estimate roof shapes and tree cover. Low scan returns suggest possible roadside walls. Sidewalks, driveway cuts, wall finishes, paint, windows, fences and vehicles are illustrative. The surface textures come from ambientCG (CC0). This is a reconstruction, not street photography. ' +
  'The following figures describe the standard view shown while details load or when extra scenery is unavailable. Within 30 m of Lirio Avenue, 29 roofs use measured 2020 NOAA lidar profiles. Trees obscured four other roofs, so their heights are estimates. All 33 use neutral concrete finishes without arbitrary building colors, gates, tanks, solar panels or other invented roof equipment. Bundled procedural concrete, asphalt, kerb, grass and leaf textures colour the corridor surfaces on desktop and phone views. Desktop views also add bark texture and fine surface relief; phones show the same colour textures without them, and software graphics show plain colours without textures. None of these textures depict actual paint, materials or frontage details. Roof details on four measured buildings may be more than 2 m out of place. ' +
  'Along Lirio, the 2020 scan shows 20 roadside openings in the trees. The model shows 27. We left out about two-thirds of the canopy samples to keep buildings, roads and junctions clear. Some openings join or widen, and real branches may be missing. Trees taper at the 30 m survey boundary. ' +
  'Outside the corridor, a fixed pattern places illustrative trees and shrubs whose positions are not mapped, and the other 147 buildings keep illustrative heights, roofs, colors and fittings rather than corridor concrete finishes. The 2020 survey predates Typhoon Mawar (May 2023) and later changes.';

export const DISCLAIMERS: readonly string[] = [
  'Not for navigation: never use this map or future 3D views for maritime, aviation, emergency, or land navigation.',
  'Neither live nor survey-grade: source surveys (including 2020 lidar and 2023 Census boundaries) predate recent construction and coastal changes.',
  'Simulated access does not establish real-world public, private, or legal access to any street, parcel, or shoreline.',
  'Private local build: all map assets are bundled locally with zero outbound runtime requests, tracking, accounts, or location access. External credit links open only when you choose to activate them.',
];
