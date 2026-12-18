import type { Epsg8693Bounds } from '../data/types';
import type { LocalOrigin } from '../graphics/threeRenderer';

export interface TerrainVerificationSample {
  readonly id: string;
  readonly name: string;
  readonly epsg8693: readonly [number, number];
  readonly sourceElevationMeters: number | null;
  readonly gridElevationMeters: number | null;
}

export interface GuamTerrainMetadata {
  readonly schemaVersion: number;
  readonly crs: 'EPSG:8693';
  readonly verticalDatum: string;
  readonly units: 'meters';
  readonly binaryFile: string;
  readonly encoding: 'int16-le-decimeters';
  readonly elevationScale: number;
  readonly nodataInt16: number;
  readonly bounds: Epsg8693Bounds;
  readonly origin: LocalOrigin;
  readonly cols: number;
  readonly rows: number;
  readonly stepMeters: number;
  readonly stats: {
    readonly minElevationMeters: number;
    readonly maxElevationMeters: number;
    readonly landSamples: number;
    readonly waterSamples: number;
    readonly nodataSamples: number;
  };
  readonly source: {
    readonly dataset: string;
    readonly vintage: string;
    readonly agency: string;
    readonly license: string;
    readonly url: string;
    readonly s3Prefix: string;
    readonly tileCount: number;
  };
  readonly verificationSamples: readonly TerrainVerificationSample[];
}

export interface GuamTerrainDataset {
  readonly meta: GuamTerrainMetadata;
  readonly heights: Int16Array;
}

export function isValidGuamTerrainMetadata(value: unknown): value is GuamTerrainMetadata {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const data = value as Partial<GuamTerrainMetadata>;
  const bounds = data.bounds;
  const origin = data.origin;
  return (
    data.schemaVersion === 1 &&
    data.crs === 'EPSG:8693' &&
    data.units === 'meters' &&
    data.encoding === 'int16-le-decimeters' &&
    data.verticalDatum === 'GUVD04' &&
    data.binaryFile === '/data/guam-terrain.bin' &&
    data.elevationScale === 0.1 &&
    data.nodataInt16 === -32768 &&
    Number.isInteger(data.cols) &&
    (data.cols ?? 0) >= 2 &&
    Number.isInteger(data.rows) &&
    (data.rows ?? 0) >= 2 &&
    typeof data.stepMeters === 'number' &&
    data.stepMeters > 0 &&
    !!bounds &&
    [bounds.minE, bounds.maxE, bounds.minN, bounds.maxN].every(Number.isFinite) &&
    bounds.maxE - bounds.minE === (data.cols! - 1) * data.stepMeters &&
    bounds.maxN - bounds.minN === (data.rows! - 1) * data.stepMeters &&
    // These are the outer bounds of the bundled Guam and Cocos elevation grid.
    bounds.minE === 240000 && bounds.maxE === 280050 &&
    bounds.minN === 1462000 && bounds.maxN === 1512400 &&
    !!origin &&
    Number.isFinite(origin.originE) &&
    Number.isFinite(origin.originN)
  );
}

/**
 * Fetches the local bundled Guam 3D terrain metadata and binary elevation grid.
 * Strictly same-origin; honors AbortSignal cancellation.
 */
export async function fetchLocalGuamTerrain(signal: AbortSignal): Promise<GuamTerrainDataset> {
  const metaResponse = await fetch('/data/guam-terrain.json', {
    signal,
    cache: 'no-cache',
    credentials: 'same-origin',
    mode: 'same-origin',
  });
  if (!metaResponse.ok) {
    throw new Error(`Terrain metadata request returned HTTP ${metaResponse.status}`);
  }
  const metaPayload: unknown = await metaResponse.json();
  if (!isValidGuamTerrainMetadata(metaPayload)) {
    throw new Error('Terrain metadata is missing required EPSG:8693 grid fields.');
  }

  const binResponse = await fetch(metaPayload.binaryFile, {
    signal,
    cache: 'no-cache',
    credentials: 'same-origin',
    mode: 'same-origin',
  });
  if (!binResponse.ok) {
    throw new Error(`Terrain elevation grid request returned HTTP ${binResponse.status}`);
  }
  const buffer = await binResponse.arrayBuffer();
  const expectedBytes = metaPayload.cols * metaPayload.rows * 2;
  if (buffer.byteLength !== expectedBytes) {
    throw new Error(
      `Terrain elevation grid size mismatch: expected ${expectedBytes} bytes, got ${buffer.byteLength}.`,
    );
  }

  // Decode little-endian Int16 explicitly for cross-endian safety
  const view = new DataView(buffer);
  const count = metaPayload.cols * metaPayload.rows;
  const heights = new Int16Array(count);
  let peak = -Infinity;
  let floor = Infinity;
  for (let i = 0; i < count; i += 1) {
    const raw = view.getInt16(i * 2, true);
    heights[i] = raw;
    if (raw === metaPayload.nodataInt16) continue;
    peak = Math.max(peak, raw);
    floor = Math.min(floor, raw);
  }
  if (
    peak <= 0 || floor >= 0 ||
    peak !== Math.round(metaPayload.stats?.maxElevationMeters / metaPayload.elevationScale) ||
    floor !== Math.round(metaPayload.stats?.minElevationMeters / metaPayload.elevationScale)
  ) {
    throw new Error('Terrain elevations do not match the bundled survey.');
  }

  return {
    meta: metaPayload,
    heights,
  };
}

/**
 * Bilinearly samples ground/bathymetry elevation in meters at an EPSG:8693 coordinate.
 * Returns null if outside bounds or all surrounding cells are nodata.
 */
export function sampleTerrainElevation(
  terrain: GuamTerrainDataset,
  easting: number,
  northing: number,
): number | null {
  const { meta, heights } = terrain;
  const fx = (easting - meta.bounds.minE) / meta.stepMeters;
  const fy = (meta.bounds.maxN - northing) / meta.stepMeters;
  const c0 = Math.floor(fx);
  const r0 = Math.floor(fy);

  if (c0 < 0 || r0 < 0 || c0 >= meta.cols - 1 || r0 >= meta.rows - 1) {
    return null;
  }

  const tx = fx - c0;
  const ty = fy - r0;
  const idx00 = r0 * meta.cols + c0;
  const idx10 = idx00 + 1;
  const idx01 = idx00 + meta.cols;
  const idx11 = idx01 + 1;

  const corners = [
    heights[idx00] ?? meta.nodataInt16,
    heights[idx10] ?? meta.nodataInt16,
    heights[idx01] ?? meta.nodataInt16,
    heights[idx11] ?? meta.nodataInt16,
  ];
  const weights = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];

  let sum = 0;
  let weightSum = 0;
  for (let i = 0; i < 4; i += 1) {
    const raw = corners[i]!;
    if (raw !== meta.nodataInt16) {
      sum += raw * meta.elevationScale * weights[i]!;
      weightSum += weights[i]!;
    }
  }

  if (weightSum <= 0) {
    return null;
  }
  return sum / weightSum;
}
