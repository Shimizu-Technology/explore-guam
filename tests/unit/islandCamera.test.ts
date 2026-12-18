import fs from 'node:fs';
import { PerspectiveCamera, Vector3 } from 'three';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { GuamMapDataset } from '../../src/data/types';
import { epsg8693ToLocal, localToEpsg8693 } from '../../src/graphics/threeRenderer';
import {
  DEFAULT_ISLAND_AZIMUTH,
  DEFAULT_ISLAND_POLAR,
  IslandCameraRig,
  MAX_ISLAND_DISTANCE,
  MAX_ISLAND_POLAR,
  MIN_ISLAND_DISTANCE,
  MIN_ISLAND_POLAR,
  computeFullIslandFitDistance,
} from '../../src/island/cameraRig';
import type { GuamTerrainDataset } from '../../src/island/terrainData';
import { MapSessionController } from '../../src/state/mapSession';

const mapPath = path.resolve(process.cwd(), 'public/data/guam-map.json');
const mapDataset = JSON.parse(fs.readFileSync(mapPath, 'utf-8')) as GuamMapDataset;

const origin = { originE: 260025, originN: 1487200 } as const;

describe('Local EPSG:8693 3D coordinate frame & IslandCameraRig', () => {
  it('maps EPSG:8693 to local x=E-originE, y=elevation, z=originN-N with exact inverse', () => {
    const [x, y, z] = epsg8693ToLocal(264250, 1492250, 133.5, origin);
    expect(x).toBe(4225);
    expect(y).toBe(133.5);
    expect(z).toBe(-5050);

    const [e, n] = localToEpsg8693(x, z, origin);
    expect(e).toBe(264250);
    expect(n).toBe(1492250);
  });

  it('fits Guam + Cocos Island across both desktop landscape and mobile portrait viewports', () => {
    const desktopDist = computeFullIslandFitDistance(mapDataset.bounds, 1280 / 800, 42);
    const mobileDist = computeFullIslandFitDistance(mapDataset.bounds, 390 / 844, 42);

    expect(desktopDist).toBeGreaterThanOrEqual(MIN_ISLAND_DISTANCE);
    expect(desktopDist).toBeLessThanOrEqual(MAX_ISLAND_DISTANCE);
    expect(mobileDist).toBeGreaterThan(desktopDist);
    expect(mobileDist).toBeLessThanOrEqual(MAX_ISLAND_DISTANCE);
  });

  it('keeps every shoreline vertex on screen at home, including after rotation of the device', () => {
    const rig = new IslandCameraRig(mapDataset.bounds, origin, 1280 / 800);
    for (const aspect of [1280 / 800, 390 / 844, 844 / 390, 320 / 720]) {
      rig.setAspect(aspect, true);
      const camera = new PerspectiveCamera(42, aspect, 80, 380000);
      rig.applyToCamera(camera);
      camera.updateMatrixWorld();
      const projected = mapDataset.islands.flatMap(({ ring }) =>
        ring.map(([e, n]) => new Vector3(...epsg8693ToLocal(e, n, 0, origin)).project(camera)));
      expect(Math.max(...projected.map(p => Math.max(Math.abs(p.x), Math.abs(p.y))))).toBeLessThan(0.96);
    }
    rig.zoomByFactor(0.5, true);
    const zoomed = rig.getPose().distance;
    rig.setAspect(1280 / 800, true);
    expect(rig.getPose().distance).toBe(zoomed);
    rig.resetToFullIsland(true);
    expect(rig.getPose()).toEqual(rig.computeHomePose());
  });

  it('bounds polar tilt, zoom distance, and focus target while supporting reset and recenter', () => {
    const rig = new IslandCameraRig(mapDataset.bounds, origin, 1280 / 800, 42);
    const home = rig.getPose();
    expect(home.azimuth).toBe(DEFAULT_ISLAND_AZIMUTH);
    expect(home.polar).toBe(DEFAULT_ISLAND_POLAR);

    // Clamp extreme tilt & zoom
    rig.tiltBy(-10, true);
    expect(rig.getPose().polar).toBe(MIN_ISLAND_POLAR);
    rig.tiltBy(10, true);
    expect(rig.getPose().polar).toBe(MAX_ISLAND_POLAR);

    rig.zoomByFactor(0.001, true);
    expect(rig.getPose().distance).toBe(MIN_ISLAND_DISTANCE);
    rig.zoomByFactor(1000, true);
    expect(rig.getPose().distance).toBe(MAX_ISLAND_DISTANCE);

    // Frame Barrigada Heights and verify reduced-motion instant snap
    rig.frameNeighborhood(264250, 1492250, 133.5, false);
    expect(rig.update(0.016, true)).toBe(true);
    const framed = rig.getPose();
    expect(framed.targetX).toBeCloseTo(264250 - origin.originE, 1);
    expect(framed.targetZ).toBeCloseTo(origin.originN - 1492250, 1);
    expect(framed.distance).toBeLessThan(home.distance);

    // Recenter keeps current azimuth/polar but shifts focus back to island center
    rig.recenter(undefined, true);
    const recentered = rig.getPose();
    expect(recentered.azimuth).toBeCloseTo(framed.azimuth, 5);
    expect(recentered.targetX).toBeCloseTo(home.targetX, 1);
    expect(recentered.targetZ).toBeCloseTo(home.targetZ, 1);

    // Reset restores original north-up orientation and full-island distance
    rig.resetToFullIsland(true);
    expect(rig.getPose()).toEqual(home);
  });

  it('finishes delayed motion and keeps a full-island return framed after resize', () => {
    const rig = new IslandCameraRig(mapDataset.bounds, origin, 1280 / 800);
    rig.rotateBy(0.6);
    expect(rig.isMoving()).toBe(true);
    rig.update(0.016, false);
    expect(rig.getPose().azimuth).toBeLessThan(0.6);
    rig.update(0.25, false);
    expect(rig.isMoving()).toBe(false);
    expect(rig.getPose().azimuth).toBeCloseTo(0.6);
    rig.frameNeighborhood(264250, 1492250, 133.5, true);
    rig.setAspect(390 / 844);
    rig.closeNeighborhood(true);
    expect(rig.getPose().distance).toBe(rig.computeHomePose().distance);
    expect(rig.getPose().azimuth).toBeCloseTo(0.6);
  });

  it('handles terrain load failure, retry, and WebGL context loss in MapSessionController', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let shouldFail = true;
    const mockTerrain: GuamTerrainDataset = {
      meta: {
        schemaVersion: 1,
        crs: 'EPSG:8693',
        verticalDatum: 'GUVD04',
        units: 'meters',
        binaryFile: '/data/guam-terrain.bin',
        encoding: 'int16-le-decimeters',
        elevationScale: 0.1,
        nodataInt16: -32768,
        bounds: { minE: 240000, maxE: 280050, minN: 1462000, maxN: 1512400 },
        origin,
        cols: 2,
        rows: 2,
        stepMeters: 150,
        stats: {
          minElevationMeters: -10,
          maxElevationMeters: 400,
          landSamples: 2,
          waterSamples: 2,
          nodataSamples: 0,
        },
        source: {
          dataset: 'test',
          vintage: '2020',
          agency: 'NOAA',
          license: 'Public Domain',
          url: 'https://www.fisheries.noaa.gov/inport/item/64812',
          s3Prefix: 'https://example.invalid/',
          tileCount: 1,
        },
        verificationSamples: [],
      },
      heights: new Int16Array([0, 100, 200, 300]),
    };

    const controller = new MapSessionController({
      loadMap: async () => mapDataset,
      loadTerrain: async () => {
        if (shouldFail) throw new Error('404 missing bin');
        return mockTerrain;
      },
      probeWebGL2: () => ({ available: true, reason: 'ok' }),
    });

    await controller.initialize();
    await controller.loadIslandTerrain();
    expect(controller.getState().terrainStatus).toBe('error');
    expect(controller.getState().terrainError).toBe('We couldn’t load the 3D terrain data.');
    warnSpy.mockRestore();

    shouldFail = false;
    await controller.retryTerrain();
    expect(controller.getState().terrainStatus).toBe('ready');
    expect(controller.getState().terrain).toBe(mockTerrain);

    controller.reportGraphicsLost('Context lost');
    expect(controller.getState().graphicsStatus).toBe('fallback');
    expect(controller.getState().graphicsReason).toBe('Context lost');
  });
});
