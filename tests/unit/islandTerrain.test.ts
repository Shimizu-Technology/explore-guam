import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isValidGuamTerrainMetadata,
  sampleTerrainElevation,
  type GuamTerrainDataset,
  type GuamTerrainMetadata,
} from '../../src/island/terrainData';

const metaPath = path.resolve(process.cwd(), 'public/data/guam-terrain.json');
const binPath = path.resolve(process.cwd(), 'public/data/guam-terrain.bin');

function loadShippedTerrain(): GuamTerrainDataset {
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as GuamTerrainMetadata;
  const raw = fs.readFileSync(binPath);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const count = meta.cols * meta.rows;
  const heights = new Int16Array(count);
  for (let i = 0; i < count; i += 1) {
    heights[i] = view.getInt16(i * 2, true);
  }
  return { meta, heights };
}

describe('NOAA 2020 Guam 3D terrain dataset (EPSG:8693, GUVD04)', () => {
  it('ships valid EPSG:8693 terrain metadata and matching binary elevation grid', () => {
    const terrain = loadShippedTerrain();
    expect(isValidGuamTerrainMetadata(terrain.meta)).toBe(true);
    expect(terrain.meta.crs).toBe('EPSG:8693');
    expect(terrain.meta.verticalDatum).toBe('GUVD04');
    expect(terrain.heights.length).toBe(terrain.meta.cols * terrain.meta.rows);

    // Guam's peak elevation (Mount Lamlam ridge) is ~400 m; bathymetry extends below sea level
    expect(terrain.meta.stats.maxElevationMeters).toBeGreaterThan(360);
    expect(terrain.meta.stats.maxElevationMeters).toBeLessThan(430);
    expect(terrain.meta.stats.minElevationMeters).toBeLessThan(-10);
    expect(terrain.meta.stats.landSamples).toBeGreaterThan(20000);
    expect(terrain.meta.stats.waterSamples).toBeGreaterThan(4000);
  });

  it('matches independent NOAA 1 m source elevation samples across ridges, coast, and bay', () => {
    const terrain = loadShippedTerrain();
    expect(terrain.meta.verificationSamples.length).toBeGreaterThanOrEqual(5);

    for (const sample of terrain.meta.verificationSamples) {
      const [e, n] = sample.epsg8693;
      const sampled = sampleTerrainElevation(terrain, e, n);
      expect(sampled, `${sample.name} should have valid elevation`).not.toBeNull();
      expect(sample.sourceElevationMeters, `${sample.name} source elevation`).not.toBeNull();
      expect(sample.gridElevationMeters, `${sample.name} grid elevation`).not.toBeNull();

      // Shipped bilinear sample matches recorded grid sample within 0.2 m
      expect(Math.abs(sampled! - sample.gridElevationMeters!)).toBeLessThan(0.2);

      // 150 m overview grid stays faithful to the 1 m NOAA source within ridge-smoothing tolerance
      const tolerance = sample.id === 'mount-lamlam-gnis' ? 40 : 18;
      expect(
        Math.abs(sampled! - sample.sourceElevationMeters!),
        `${sample.name}: grid=${sampled} vs source=${sample.sourceElevationMeters}`,
      ).toBeLessThan(tolerance);
    }

    // Specific physical sanity checks: Barrigada Heights upland (>100 m), Cocos Island low (>0 m), Tumon Bay submerged (<0 m)
    const barrigada = sampleTerrainElevation(terrain, 264250, 1492250)!;
    const cocos = sampleTerrainElevation(terrain, 245221.0, 1464444.0)!;
    const tumon = sampleTerrainElevation(terrain, 261434.5, 1494847.6)!;
    expect(barrigada).toBeGreaterThan(100);
    expect(barrigada).toBeLessThan(180);
    expect(cocos).toBeGreaterThan(0);
    expect(cocos).toBeLessThan(15);
    expect(tumon).toBeLessThan(0);
  });

  it('preserves the uphill grade from Army Drive to Lirio in independent lidar checks', () => {
    const terrain = loadShippedTerrain();
    // Separately gridded 2020 NOAA point cloud, tile 20200123_264000e_1492500n.
    // Allow smoothing from the 150 m overview and the half-meter reference rounding.
    for (const [e, n, z] of [
      [264018.4, 1492208.1, 125.0],
      [264260.3, 1492225.1, 136.5],
      [264442.5, 1492279.6, 155.5],
    ] as const) {
      expect(sampleTerrainElevation(terrain, e, n)).toBeCloseTo(z, -1);
    }
  });

  it('rejects malformed terrain metadata', () => {
    const terrain = loadShippedTerrain();
    for (const invalid of [
      { binaryFile: '//example.invalid/terrain.bin' },
      { stepMeters: 1 }, { rows: 300 }, { verticalDatum: 'unknown' },
      { elevationScale: 10 }, { origin: { originE: Infinity, originN: 1487200 } },
    ]) {
      expect(isValidGuamTerrainMetadata({ ...terrain.meta, ...invalid })).toBe(false);
    }
    expect(isValidGuamTerrainMetadata(null)).toBe(false);
    expect(isValidGuamTerrainMetadata({ ...terrain.meta, crs: 'EPSG:4326' })).toBe(false);
    expect(isValidGuamTerrainMetadata({ ...terrain.meta, cols: 1 })).toBe(false);
    expect(isValidGuamTerrainMetadata({ ...terrain.meta, binaryFile: 'https://evil.example/t.bin' })).toBe(false);
  });
});
