import {
  BufferGeometry,
  DataTexture,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { FlightModel } from '../../src/detail/flightModel';
import { decodeCanopyHeights } from '../../src/detail/scenery/canopy';
import { createStreetMaterials } from '../../src/detail/scenery/materials';
import { roadEdgeDistance } from '../../src/detail/scenery/vegetation';
import { buildStreetScene, type StreetScene } from '../../src/detail/streetScene';
import type { EN } from '../../src/detail/types';
import { distanceToPath, pointInRing } from '../../src/detail/walkModel';
import { MODELED_FEATURES_NOTICE } from '../../src/data/sources';
import { loadShippedDetail } from './detailFixture';

const data = loadShippedDetail();
const { manifest } = data;
const toEN = (x: number, z: number): EN => [manifest.origin.e + x, manifest.origin.n - z];

const scenes: Record<'full' | 'lite', StreetScene> = {
  full: buildStreetScene(data),
  lite: buildStreetScene(data, { quality: 'lite' }),
};

afterAll(() => {
  scenes.full.dispose();
  scenes.lite.dispose();
});

function mesh(view: StreetScene, name: string): Mesh {
  const m = view.scene.getObjectByName(name);
  if (!(m instanceof Mesh)) throw new Error(`missing mesh ${name}`);
  return m;
}

function textureVariance(tex: DataTexture): number {
  const buf = tex.image.data as Uint8Array;
  let sum = 0;
  let sumSq = 0;
  const n = buf.length / 4;
  for (let i = 0; i < buf.length; i += 4) {
    const lum = (buf[i]! + buf[i + 1]! + buf[i + 2]!) / 3;
    sum += lum;
    sumSq += lum * lum;
  }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

describe('bundled procedural materials', () => {
  it('gives each scene its own textures while reusing the generated pixels', () => {
    const first = createStreetMaterials(false);
    const second = createStreetMaterials(true);
    try {
      expect(second.textures).toHaveLength(first.textures.length);
      first.textures.forEach((tex, i) => {
        const other = second.textures[i] as DataTexture;
        expect(other).not.toBe(tex);
        expect(other.image.data).toBe((tex as DataTexture).image.data);
        expect(other.colorSpace).toBe(tex.colorSpace);
        expect(other.anisotropy).toBe(2);
        expect(tex.anisotropy).toBe(4);
      });
      expect(second.concreteFlatUv).toEqual(first.concreteFlatUv);
      const dispose = vi.fn();
      second.textures[0]!.addEventListener('dispose', dispose);
      first.dispose();
      expect(dispose).not.toHaveBeenCalled();
    } finally {
      second.dispose();
    }
  });

  it.each([false, true] as const)('builds tileable non-flat textures and disposes cleanly (lite=%s)', (lite) => {
    const mats = createStreetMaterials(lite);
    try {
      expect(mats.textures.length).toBe(12);
      for (const tex of mats.textures) {
        expect(tex).toBeInstanceOf(DataTexture);
        expect(tex.wrapS).toBe(RepeatWrapping);
        expect(tex.wrapT).toBe(RepeatWrapping);
        expect(tex.generateMipmaps).toBe(true);
        expect(tex.anisotropy).toBe(lite ? 2 : 4);
        expect(textureVariance(tex as DataTexture)).toBeGreaterThan(8);
      }
      for (const mat of [mats.buildings, mats.asphalt, mats.kerb, mats.terrainCorridor, mats.canopy, mats.bark]) {
        expect(mat).toBeInstanceOf(MeshStandardMaterial);
        expect(mat.map?.colorSpace).toBe(SRGBColorSpace);
        expect(mat.bumpMap?.colorSpace).toBe(NoColorSpace);
        expect(mat.bumpScale).toBeGreaterThan(0);
      }
      const [u, v] = mats.concreteFlatUv;
      expect(u).toBeGreaterThan(0);
      expect(u).toBeLessThan(1);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(1);
    } finally {
      const spies = mats.textures.map((t) => vi.spyOn(t, 'dispose'));
      mats.dispose();
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it.each(['full', 'lite'] as const)('applies textured corridor concrete while keeping outside-corridor buildings illustrative (%s)', (quality) => {
    const view = scenes[quality];
    const bMesh = mesh(view, 'buildings');
    const uMesh = mesh(view, 'building-undersides');
    expect(Array.isArray(bMesh.material)).toBe(false);
    expect(bMesh.material).toBeInstanceOf(MeshStandardMaterial);
    expect((bMesh.material as MeshStandardMaterial).map).toBeInstanceOf(DataTexture);
    expect(bMesh.geometry.groups.length).toBe(manifest.buildings.length);
    expect(uMesh.geometry.groups.length).toBe(manifest.buildings.length);

    const uv = bMesh.geometry.getAttribute('uv');
    expect(uv).toBeDefined();
    let corridorTextured = 0;
    let illustrativeFlat = 0;
    manifest.buildings.forEach((b, i) => {
      const { start, count } = bMesh.geometry.groups[i]!;
      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      for (let k = start; k < start + count; k += 1) {
        const u = uv.getX(k);
        const v = uv.getY(k);
        minU = Math.min(minU, u);
        maxU = Math.max(maxU, u);
        minV = Math.min(minV, v);
        maxV = Math.max(maxV, v);
      }
      if (b.roof) {
        expect(maxU - minU + (maxV - minV)).toBeGreaterThan(0.5);
        corridorTextured += 1;
      } else {
        expect(maxU - minU).toBeCloseTo(0, 5);
        expect(maxV - minV).toBeCloseTo(0, 5);
        illustrativeFlat += 1;
      }
    });
    expect(corridorTextured).toBe(33);
    expect(illustrativeFlat).toBe(147);
  });

  it.each(['full', 'lite'] as const)('textures roads, kerbs and ground with edge blending and cast shadows (%s)', (quality) => {
    const view = scenes[quality];
    for (const name of ['roads', 'road-edges', 'ground']) {
      const m = mesh(view, name);
      expect(m.receiveShadow).toBe(true);
      expect(m.material).toBeInstanceOf(MeshStandardMaterial);
      const mat = m.material as MeshStandardMaterial;
      expect(mat.map).toBeInstanceOf(DataTexture);
      expect(mat.bumpMap).toBeInstanceOf(DataTexture);
      expect(m.geometry.getAttribute('uv')).toBeDefined();
      expect(m.geometry.getAttribute('color')).toBeDefined();
    }
    // Backdrop and apron stay untextured illustrative.
    for (const name of ['backdrop', 'apron']) {
      const m = mesh(view, name);
      expect((m.material as MeshStandardMaterial).map).toBeNull();
    }
  });

  it.each(['full', 'lite'] as const)('keeps dimensional corridor foliage clusters inside occupied cells, clear of roads/buildings, and >= 1 m below flight (%s)', { timeout: 60_000 }, (quality) => {
    const view = scenes[quality];
    const canopy = manifest.canopy!;
    const decoded = decodeCanopyHeights(canopy);
    const group = view.scene.getObjectByName('measured-canopy-group')!;
    const canopyMesh = group.getObjectByName('measured-canopy') as Mesh;
    const trunkMesh = group.getObjectByName('measured-canopy-trunks') as InstancedMesh;
    const clusterMesh = group.getObjectByName('measured-canopy-clusters') as InstancedMesh;

    expect(canopyMesh.castShadow).toBe(true);
    expect((canopyMesh.material as MeshStandardMaterial).map).toBeInstanceOf(DataTexture);
    expect((canopyMesh.material as MeshStandardMaterial).bumpMap).toBeInstanceOf(DataTexture);
    expect(canopyMesh.geometry.getAttribute('uv')).toBeDefined();

    expect(trunkMesh.castShadow).toBe(true);
    expect((trunkMesh.material as MeshStandardMaterial).map).toBeInstanceOf(DataTexture);
    expect(trunkMesh.geometry.getAttribute('uv')).toBeDefined();

    expect(clusterMesh).toBeInstanceOf(InstancedMesh);
    expect(clusterMesh.castShadow).toBe(true);
    expect(clusterMesh.count).toBeGreaterThan(quality === 'full' ? 500 : 200);

    const geom = clusterMesh.geometry as BufferGeometry;
    const pos = geom.getAttribute('position');
    const mat = new Matrix4();
    const v = new Vector3();
    const flight = new FlightModel(data);
    let minFlightGap = Infinity;
    let minRoadGap = Infinity;
    let minBuildingGap = Infinity;
    let minJunctionGap = Infinity;

    for (let i = 0; i < clusterMesh.count; i += 1) {
      clusterMesh.getMatrixAt(i, mat);
      for (let k = 0; k < pos.count; k += 1) {
        v.set(pos.getX(k), pos.getY(k), pos.getZ(k)).applyMatrix4(mat);
        const [e, n] = toEN(v.x, v.z);
        const col = Math.floor((e - decoded.e0) / decoded.cell);
        const row = Math.floor((n - decoded.n0) / decoded.cell);
        expect(col >= 0 && col < decoded.cols && row >= 0 && row < decoded.rows).toBe(true);
        expect(decoded.heights[row * decoded.cols + col]!, `cluster ${i} vertex in empty cell (${col}, ${row})`).toBeGreaterThan(0);

        minFlightGap = Math.min(minFlightGap, flight.minAltitudeAt(e, n).minAlt - v.y);
        minRoadGap = Math.min(minRoadGap, roadEdgeDistance(manifest, e, n));
        for (const j of manifest.junctions) minJunctionGap = Math.min(minJunctionGap, Math.hypot(e - j.e, n - j.n));
        for (const building of manifest.buildings) {
          if (!building.ring.some(([bx, by]) => Math.abs(bx - e) < 50 && Math.abs(by - n) < 50)) continue;
          const d = pointInRing(e, n, building.ring)
            ? 0
            : distanceToPath(e, n, [...building.ring, building.ring[0]!]);
          minBuildingGap = Math.min(minBuildingGap, d);
        }
      }
    }

    expect(minFlightGap).toBeGreaterThanOrEqual(1.0);
    expect(minRoadGap).toBeGreaterThanOrEqual(0.2);
    expect(minBuildingGap).toBeGreaterThanOrEqual(0.25 - 1e-4);
    expect(minJunctionGap).toBeGreaterThanOrEqual(6 - 1e-4);
  });

  it('discloses bundled procedural finishes, neutral corridor treatment and illustrative surroundings in Sources', () => {
    expect(MODELED_FEATURES_NOTICE).toContain('neutral textured concrete finishes without arbitrary building colors, gates, tanks, solar panels');
    expect(MODELED_FEATURES_NOTICE).toContain('Bundled procedural concrete, asphalt, kerb, grass, bark and leaf textures');
    expect(MODELED_FEATURES_NOTICE).toContain('rather than corridor concrete finishes');
  });
});
