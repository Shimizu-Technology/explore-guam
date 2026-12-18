import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GuamMapDataset } from '../../src/data/types';
import {
  BARRIGADA_HEIGHTS_TILE_BOUNDS,
  boundsDimensions,
  createAtlasProjection,
  epsg8693ToLatLon,
  isValidGuamMapDataset,
  latLonToEpsg8693,
  verifyControlPoints,
} from '../../src/geo/epsg8693';

const datasetPath = path.resolve(process.cwd(), 'public/data/guam-map.json');
const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf-8')) as GuamMapDataset;

describe('EPSG:8693 true-scale coordinate frame & Guam dataset', () => {
  it('round-trips Barrigada Heights tile center with sub-meter accuracy', () => {
    const centerE = 264250;
    const centerN = 1492250;
    const { lat, lon } = epsg8693ToLatLon(centerE, centerN);

    expect(lat).toBeCloseTo(13.4889, 3);
    expect(lon).toBeCloseTo(144.8221, 3);

    const [roundE, roundN] = latLonToEpsg8693(lat, lon);
    expect(Math.abs(roundE - centerE)).toBeLessThan(0.05);
    expect(Math.abs(roundN - centerN)).toBeLessThan(0.05);
  });

  it('ships a valid EPSG:8693 Guam dataset with proportionate island dimensions', () => {
    expect(isValidGuamMapDataset(dataset)).toBe(true);
    expect(dataset.crs).toBe('EPSG:8693');
    expect(dataset.islands.length).toBeGreaterThanOrEqual(2);
    expect(dataset.islands[0]?.name).toBe('Guam');
    expect(dataset.islands[0]?.ring.length).toBeGreaterThan(300);

    const dims = boundsDimensions(dataset.bounds);
    // Guam is ~36.8 km E-W by ~46.3 km N-S including Cocos Island
    expect(dims.widthMeters).toBeGreaterThan(35000);
    expect(dims.widthMeters).toBeLessThan(39000);
    expect(dims.heightMeters).toBeGreaterThan(44000);
    expect(dims.heightMeters).toBeLessThan(48500);
  });

  it('matches the nominal 500 m NOAA Barrigada Heights lidar tile bounds', () => {
    expect(dataset.pilotTarget.bounds).toEqual(BARRIGADA_HEIGHTS_TILE_BOUNDS);
    const dims = boundsDimensions(dataset.pilotTarget.bounds);
    expect(dims.widthMeters).toBe(500);
    expect(dims.heightMeters).toBe(500);
    expect(dims.center).toEqual([264250, 1492250]);
  });

  it('matches USGS GNIS positions and independently measured distances to Census segments', () => {
    // Independent PROJ projections and Shapely distances, see DATA_PROVENANCE.
    const controls = [
      ['1389988', 268663.6, 1510322.9, 183.33],
      ['1389952', 278342.9, 1503652.6, 332.77],
      ['1389924', 241919.1, 1487565.4, 240.55],
      ['1389627', 245221.0, 1464444.0, 80.85],
    ] as const;
    const results = verifyControlPoints(dataset);
    expect(results).toHaveLength(controls.length);
    for (const [id, east, north, expected] of controls) {
      const point = dataset.controlPoints.find(p => p.gnisId === id)!;
      expect(point.epsg8693).toEqual([east, north]);
      const projected = latLonToEpsg8693(point.lat, point.lon);
      expect(Math.hypot(projected[0] - east, projected[1] - north)).toBeLessThan(0.1);
      const result = results.find(p => p.gnisId === id)!;
      expect(Math.abs(result.distance - expected)).toBeLessThan(0.1);
      expect(result.distance).toBeLessThan(350);
    }
  });

  it('preserves 1:1 true-scale aspect ratio and north-up orientation in atlas projection', () => {
    const projection = createAtlasProjection(dataset.bounds, 920, 1060, 0.12);
    const [x0, y0] = projection.project([264000, 1492000]);
    const [x1, y1] = projection.project([265000, 1492000]);
    const [x2, y2] = projection.project([264000, 1493000]);

    // 1 km east equals 1 km north in screen units; north is up (smaller y)
    expect(x1 - x0).toBeCloseTo(y0 - y2, 6);
    expect(y1).toBeCloseTo(y0, 6);
    expect(x2).toBeCloseTo(x0, 6);
    expect(y2).toBeLessThan(y0);
  });
});

it('rejects damaged map geometry and missing callout fields before rendering', () => {
  for (const patch of [
    { landmarks: null },
    { islands: [{ ring: [null] }] },
    { pilotTarget: { ...dataset.pilotTarget, center: [NaN, 1] } },
    { pilotTarget: { ...dataset.pilotTarget, referenceStreets: null } },
    { bounds: { ...dataset.bounds, maxE: dataset.bounds.minE } },
  ]) {
    expect(isValidGuamMapDataset({ ...dataset, ...patch })).toBe(false);
  }
});
