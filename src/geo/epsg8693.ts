import type { CoordinatePair, Epsg8693Bounds, GuamMapDataset } from '../data/types';

/**
 * Common EPSG:8693 true-scale coordinate frame:
 * NAD83(MA11) / UTM zone 55N (GRS80 ellipsoid, units in meters).
 * Shared by the 2D static atlas, future 3D island overview, and Barrigada Heights walk scene.
 */
export const EPSG_8693 = {
  code: 'EPSG:8693' as const,
  name: 'NAD83(MA11) / UTM zone 55N',
  ellipsoid: 'GRS80',
  semiMajorAxisMeters: 6378137.0,
  inverseFlattening: 298.257222101,
  centralMeridianDeg: 147.0,
  scaleFactor: 0.9996,
  falseEastingMeters: 500000.0,
  falseNorthingMeters: 0.0,
} as const;

export const BARRIGADA_HEIGHTS_TILE_BOUNDS: Epsg8693Bounds = {
  minE: 264000,
  maxE: 264500,
  minN: 1492000,
  maxN: 1492500,
};

const A = EPSG_8693.semiMajorAxisMeters;
const F = 1 / EPSG_8693.inverseFlattening;
const K0 = EPSG_8693.scaleFactor;
const LON0 = (EPSG_8693.centralMeridianDeg * Math.PI) / 180;
const E0 = EPSG_8693.falseEastingMeters;
const N0 = EPSG_8693.falseNorthingMeters;
const E2 = 2 * F - F * F;
const EP2 = E2 / (1 - E2);

export function latLonToEpsg8693(latDeg: number, lonDeg: number): CoordinatePair {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);

  const n = A / Math.sqrt(1 - E2 * sinLat * sinLat);
  const t = tanLat * tanLat;
  const c = EP2 * cosLat * cosLat;
  const aTerm = cosLat * (lon - LON0);

  const m =
    A *
    ((1 - E2 / 4 - (3 * E2 ** 2) / 64 - (5 * E2 ** 3) / 256) * lat -
      ((3 * E2) / 8 + (3 * E2 ** 2) / 32 + (45 * E2 ** 3) / 1024) * Math.sin(2 * lat) +
      ((15 * E2 ** 2) / 256 + (45 * E2 ** 3) / 1024) * Math.sin(4 * lat) -
      ((35 * E2 ** 3) / 3072) * Math.sin(6 * lat));

  const easting =
    E0 +
    K0 *
      n *
      (aTerm +
        ((1 - t + c) * aTerm ** 3) / 6 +
        ((5 - 18 * t + t * t + 72 * c - 58 * EP2) * aTerm ** 5) / 120);

  const northing =
    N0 +
    K0 *
      (m +
        n *
          tanLat *
          (aTerm ** 2 / 2 +
            ((5 - t + 9 * c + 4 * c * c) * aTerm ** 4) / 24 +
            ((61 - 58 * t + t * t + 600 * c - 330 * EP2) * aTerm ** 6) / 720));

  return [easting, northing];
}

export function epsg8693ToLatLon(easting: number, northing: number): { lat: number; lon: number } {
  const x = easting - E0;
  const y = northing - N0;
  const m = y / K0;
  const mu = m / (A * (1 - E2 / 4 - (3 * E2 ** 2) / 64 - (5 * E2 ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));

  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const tanPhi1 = Math.tan(phi1);

  const n1 = A / Math.sqrt(1 - E2 * sinPhi1 * sinPhi1);
  const t1 = tanPhi1 * tanPhi1;
  const c1 = EP2 * cosPhi1 * cosPhi1;
  const r1 = (A * (1 - E2)) / Math.pow(1 - E2 * sinPhi1 * sinPhi1, 1.5);
  const d = x / (n1 * K0);

  const latRad =
    phi1 -
    ((n1 * tanPhi1) / r1) *
      (d ** 2 / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) * d ** 6) / 720);

  const lonRad =
    LON0 +
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) * d ** 5) / 120) /
      cosPhi1;

  return {
    lat: (latRad * 180) / Math.PI,
    lon: (lonRad * 180) / Math.PI,
  };
}

export function distanceMeters(a: CoordinatePair, b: CoordinatePair): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function boundsDimensions(bounds: Epsg8693Bounds): {
  widthMeters: number;
  heightMeters: number;
  center: CoordinatePair;
} {
  return {
    widthMeters: bounds.maxE - bounds.minE,
    heightMeters: bounds.maxN - bounds.minN,
    center: [(bounds.minE + bounds.maxE) / 2, (bounds.minN + bounds.maxN) / 2],
  };
}

/**
 * True-scale (1:1 aspect ratio) north-up viewport transform from EPSG:8693 meters
 * into SVG/screen atlas coordinates.
 */
export interface AtlasProjection {
  readonly viewBoxWidth: number;
  readonly viewBoxHeight: number;
  readonly metersPerUnit: number;
  readonly originE: number;
  readonly originN: number;
  project(point: CoordinatePair): readonly [x: number, y: number];
  metersToUnits(meters: number): number;
}

export function createAtlasProjection(
  bounds: Epsg8693Bounds,
  viewBoxWidth = 1000,
  viewBoxHeight = 1000,
  paddingFraction = 0.14,
): AtlasProjection {
  const { widthMeters, heightMeters, center } = boundsDimensions(bounds);
  const usableWidth = viewBoxWidth * (1 - paddingFraction * 2);
  const usableHeight = viewBoxHeight * (1 - paddingFraction * 2);
  const metersPerUnit = Math.max(widthMeters / usableWidth, heightMeters / usableHeight);

  const originE = center[0] - (viewBoxWidth / 2) * metersPerUnit;
  const originN = center[1] + (viewBoxHeight / 2) * metersPerUnit;

  return {
    viewBoxWidth,
    viewBoxHeight,
    metersPerUnit,
    originE,
    originN,
    project([easting, northing]: CoordinatePair): readonly [number, number] {
      const x = (easting - originE) / metersPerUnit;
      const y = (originN - northing) / metersPerUnit;
      return [x, y];
    },
    metersToUnits(meters: number): number {
      return meters / metersPerUnit;
    },
  };
}

export interface ControlPointVerification {
  readonly id: string;
  readonly name: string;
  readonly nearestVertexMeters: number;
  readonly withinTolerance: boolean;
}

/**
 * Verifies each geographic control point against the closest shoreline vertex
 * in the EPSG:8693 dataset.
 */
export function verifyControlPoints(
  dataset: GuamMapDataset,
  toleranceMeters = 1200,
): readonly ControlPointVerification[] {
  const allVertices: CoordinatePair[] = dataset.islands.flatMap((island) => [...island.ring]);
  return dataset.controlPoints.map((cp) => {
    let minDistance = Number.POSITIVE_INFINITY;
    for (const vertex of allVertices) {
      const dist = distanceMeters(cp.epsg8693, vertex);
      if (dist < minDistance) {
        minDistance = dist;
      }
    }
    return {
      id: cp.id,
      name: cp.name,
      nearestVertexMeters: Math.round(minDistance),
      withinTolerance: minDistance <= toleranceMeters,
    };
  });
}

function isPoint(point: unknown): point is CoordinatePair {
  return Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
}

function isBounds(box?: Epsg8693Bounds): box is Epsg8693Bounds {
  return !!box && [box.minE, box.maxE, box.minN, box.maxN].every(Number.isFinite)
    && box.minE < box.maxE && box.minN < box.maxN;
}

export function isValidGuamMapDataset(value: unknown): value is GuamMapDataset {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<GuamMapDataset>;
  const target = data.pilotTarget;
  return (
    data.schemaVersion === 1 && data.crs === 'EPSG:8693' && data.units === 'meters' &&
    isBounds(data.bounds) &&
    Array.isArray(data.islands) && data.islands.length > 0 &&
    data.islands.every(island => typeof island?.id === 'string' &&
      Array.isArray(island.ring) && island.ring.length >= 3 && island.ring.every(isPoint)) &&
    target?.id === 'barrigada-heights' && typeof target.name === 'string' &&
    typeof target.tileId === 'string' && isPoint(target.center) && isBounds(target.bounds) &&
    Array.isArray(target.referenceStreets) && target.referenceStreets.every(s => typeof s === 'string') &&
    Array.isArray(data.landmarks) && data.landmarks.every(point =>
      typeof point?.id === 'string' && typeof point.name === 'string' && isPoint(point.epsg8693)) &&
    Array.isArray(data.controlPoints) && data.controlPoints.every(point => isPoint(point?.epsg8693))
  );
}
