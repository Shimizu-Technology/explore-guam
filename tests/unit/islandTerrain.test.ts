import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LineLoop, Mesh, Plane, Triangle, Vector3 } from 'three';
import { createIslandScene } from '../../src/island/islandScene';
import type { GuamMapDataset } from '../../src/data/types';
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
      const tolerance = sample.id === 'mount-lamlam-gnis' ? 18 : 14;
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

  it('keeps the shoreline and its segment interiors above the actual rendered triangles', () => {
    const terrain = loadShippedTerrain();
    const map = JSON.parse(fs.readFileSync('public/data/guam-map.json', 'utf8')) as GuamMapDataset;
    const bundle = createIslandScene(map, terrain);
    const mesh = bundle.scene.getObjectByName('guam-terrain') as Mesh;
    const positions = mesh.geometry.getAttribute('position');
    const indices = mesh.geometry.getIndex()!;
    const { cols, stepMeters } = terrain.meta;
    // Index the rendered faces by cell, then intersect verticals using Three's triangle planes.
    const cells = new Map<number, Triangle[]>();
    const vertex = (i: number) => new Vector3().fromBufferAttribute(positions, indices.getX(i));
    for (let i = 0; i < indices.count; i += 3) {
      const face = new Triangle(vertex(i), vertex(i + 1), vertex(i + 2));
      const col = Math.round((Math.min(face.a.x, face.b.x, face.c.x) - positions.getX(0)) / stepMeters);
      const row = Math.round((Math.min(face.a.z, face.b.z, face.c.z) - positions.getZ(0)) / stepMeters);
      const key = row * cols + col;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key)!.push(face);
    }
    let minClearance = Infinity;
    let hits = 0;
    for (const island of map.islands) {
      const coast = bundle.scene.getObjectByName('coast-' + island.id) as LineLoop;
      const line = coast.geometry.getAttribute('position');
      for (let i = 0; i < line.count; i++) {
        const a = new Vector3().fromBufferAttribute(line, i);
        const b = new Vector3().fromBufferAttribute(line, (i + 1) % line.count);
        for (const point of [a, a.clone().lerp(b, 0.5)]) {
          const col = Math.floor((point.x - positions.getX(0)) / stepMeters);
          const row = Math.floor((point.z - positions.getZ(0)) / stepMeters);
          for (const face of cells.get(row * cols + col) ?? []) {
            const plane = face.getPlane(new Plane());
            const gap = plane.distanceToPoint(point) / plane.normal.y;
            if (!face.containsPoint(point.clone().setY(point.y - gap))) continue;
            minClearance = Math.min(minClearance, gap);
            hits++;
          }
        }
      }
    }
    bundle.dispose();
    expect(hits).toBeGreaterThan(2000);
    expect(minClearance).toBeGreaterThan(3);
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
