import {
  BufferGeometry,
  DataTexture,
  FrontSide,
  InstancedMesh,
  Mesh,
  MeshLambertMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
} from 'three';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { FlightModel } from '../../src/detail/flightModel';
import { decodeCanopyHeights } from '../../src/detail/scenery/canopy';
import { createStreetMaterials, type StreetQuality } from '../../src/detail/scenery/materials';
import { roadEdgeDistance } from '../../src/detail/scenery/vegetation';
import { buildStreetScene, type StreetScene } from '../../src/detail/streetScene';
import type { EN } from '../../src/detail/types';
import { distanceToPath, pointInRing } from '../../src/detail/walkModel';
import { MODELED_FEATURES_NOTICE } from '../../src/data/sources';
import { loadShippedDetail } from './detailFixture';

const data = loadShippedDetail();
const { manifest } = data;
const toEN = (x: number, z: number): EN => [manifest.origin.e + x, manifest.origin.n - z];

const scenes: Record<StreetQuality, StreetScene> = {
  full: buildStreetScene(data),
  lite: buildStreetScene(data, { quality: 'lite' }),
  software: buildStreetScene(data, { quality: 'software' }),
};

afterAll(() => {
  scenes.full.dispose();
  scenes.lite.dispose();
  scenes.software.dispose();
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

/** Mean luminance step across each wrap edge, and the largest such step between neighbouring interior rows and columns. */
function edgeSteps(tex: DataTexture): { wrapRow: number; innerRow: number; wrapCol: number; innerCol: number } {
  const buf = tex.image.data as Uint8Array;
  const size = tex.image.width;
  const lum = (x: number, y: number) => {
    const i = (y * size + x) * 4;
    return (buf[i]! + buf[i + 1]! + buf[i + 2]!) / 3;
  };
  const rowStep = (a: number, b: number) => {
    let d = 0;
    for (let x = 0; x < size; x += 1) d += Math.abs(lum(x, a) - lum(x, b));
    return d / size;
  };
  const colStep = (a: number, b: number) => {
    let d = 0;
    for (let y = 0; y < size; y += 1) d += Math.abs(lum(a, y) - lum(b, y));
    return d / size;
  };
  let innerRow = 0;
  let innerCol = 0;
  for (let k = 0; k < size - 1; k += 1) {
    innerRow = Math.max(innerRow, rowStep(k, k + 1));
    innerCol = Math.max(innerCol, colStep(k, k + 1));
  }
  return { wrapRow: rowStep(size - 1, 0), innerRow, wrapCol: colStep(size - 1, 0), innerCol };
}

describe('bundled procedural materials', () => {
  it('gives each scene its own textures while reusing the generated pixels', () => {
    const first = createStreetMaterials('full');
    const second = createStreetMaterials('lite');
    const third = createStreetMaterials('full');
    const soft = createStreetMaterials('software');
    try {
      expect(first.textures).toHaveLength(12);
      expect(second.textures).toHaveLength(5);
      expect(third.textures).toHaveLength(12);
      expect(soft.textures).toHaveLength(0);
      // Lite reuses the same 5 core surface albedo pixel buffers with anisotropy 1 and skips bump & bark textures.
      second.textures.forEach((other, i) => {
        const tex = first.textures[i] as DataTexture;
        expect(other === tex).toBe(false);
        expect((other as DataTexture).image.data === tex.image.data).toBe(true);
        expect(other.colorSpace).toBe(tex.colorSpace);
        expect(other.anisotropy).toBe(1);
        expect(tex.anisotropy).toBe(4);
      });
      // Another full scene reuses all 12 pixel buffers (6 albedo + 6 bump) with new DataTexture objects.
      first.textures.forEach((tex, i) => {
        const other = third.textures[i] as DataTexture;
        expect(other === tex).toBe(false);
        expect(other.image.data === (tex as DataTexture).image.data).toBe(true);
        expect(other.colorSpace).toBe(tex.colorSpace);
        expect(other.anisotropy).toBe(4);
      });
      expect(second.concreteFlatUv).toEqual(first.concreteFlatUv);
      const dispose = vi.fn();
      second.textures[0]!.addEventListener('dispose', dispose);
      first.dispose();
      expect(dispose).not.toHaveBeenCalled();
    } finally {
      second.dispose();
      third.dispose();
      soft.dispose();
    }
  });

  it.each(['full', 'lite'] as const)('builds tileable non-flat textures and disposes cleanly (%s)', (quality) => {
    const lite = quality === 'lite';
    const mats = createStreetMaterials(quality);
    try {
      expect(mats.textures.length).toBe(lite ? 5 : 12);
      for (const tex of mats.textures) {
        expect(tex).toBeInstanceOf(DataTexture);
        expect(tex.wrapS).toBe(RepeatWrapping);
        expect(tex.wrapT).toBe(RepeatWrapping);
        expect(tex.generateMipmaps).toBe(true);
        expect(tex.anisotropy).toBe(lite ? 1 : 4);
        expect(textureVariance(tex as DataTexture)).toBeGreaterThan(8);
        // The wrap edges must be no sharper than the sharpest step inside the texture
        // (concrete has deliberate formwork joints every quarter, including the wrap row).
        const { wrapRow, innerRow, wrapCol, innerCol } = edgeSteps(tex as DataTexture);
        expect(wrapRow, `${tex.uuid} top/bottom seam`).toBeLessThanOrEqual(innerRow * 1.1 + 1);
        expect(wrapCol, `${tex.uuid} left/right seam`).toBeLessThanOrEqual(innerCol * 1.1 + 1);
      }
      for (const mat of [mats.buildings, mats.asphalt, mats.kerb, mats.terrainCorridor, mats.canopy]) {
        expect(mat).toBeInstanceOf(lite ? MeshLambertMaterial : MeshStandardMaterial);
        expect(mat.map?.colorSpace).toBe(SRGBColorSpace);
        if (lite) {
          expect(mat.bumpMap).toBeNull();
        } else {
          expect(mat.bumpMap?.colorSpace).toBe(NoColorSpace);
          expect(mat.bumpScale).toBeGreaterThan(0);
        }
      }
      expect(mats.bark).toBeInstanceOf(lite ? MeshLambertMaterial : MeshStandardMaterial);
      if (lite) {
        expect(mats.bark.map).toBeNull();
        expect(mats.bark.bumpMap).toBeNull();
      } else {
        expect(mats.bark.map?.colorSpace).toBe(SRGBColorSpace);
        expect(mats.bark.bumpMap?.colorSpace).toBe(NoColorSpace);
        expect(mats.bark.bumpScale).toBeGreaterThan(0);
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

  it('falls back to untextured vertex-coloured Lambert surfaces without leaf clusters in software mode', () => {
    const mats = createStreetMaterials('software');
    try {
      expect(mats.textures).toHaveLength(0);
      for (const mat of [mats.buildings, mats.asphalt, mats.kerb, mats.terrainCorridor, mats.canopy, mats.bark]) {
        expect(mat).toBeInstanceOf(MeshLambertMaterial);
        expect(mat.vertexColors).toBe(true);
        expect(mat.map).toBeNull();
        expect(mat.bumpMap).toBeNull();
      }
      for (const mat of [mats.asphalt, mats.kerb, mats.paint]) {
        expect(mat.side).toBe(FrontSide);
      }
    } finally {
      const spies = mats.materials.map((m) => vi.spyOn(m, 'dispose'));
      mats.dispose();
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    }

    const view = scenes.software;
    const bMesh = mesh(view, 'buildings');
    const uMesh = mesh(view, 'building-undersides');
    expect(Array.isArray(bMesh.material)).toBe(false);
    expect(bMesh.material).toBeInstanceOf(MeshLambertMaterial);
    expect((bMesh.material as MeshLambertMaterial).map).toBeNull();
    expect(bMesh.geometry.groups.length).toBe(manifest.buildings.length);
    expect(uMesh.geometry.groups.length).toBe(manifest.buildings.length);

    for (const name of ['roads', 'road-edges', 'ground']) {
      const m = mesh(view, name);
      expect(m.receiveShadow).toBe(true);
      expect(m.material).toBeInstanceOf(MeshLambertMaterial);
      const mat = m.material as MeshLambertMaterial;
      expect(mat.map).toBeNull();
      expect(mat.bumpMap).toBeNull();
      expect(m.geometry.getAttribute('color')).toBeDefined();
    }

    const group = view.scene.getObjectByName('measured-canopy-group')!;
    const canopyMesh = group.getObjectByName('measured-canopy') as Mesh;
    const trunkMesh = group.getObjectByName('measured-canopy-trunks') as InstancedMesh;
    expect(canopyMesh.castShadow).toBe(true);
    expect((canopyMesh.material as MeshLambertMaterial).map).toBeNull();
    expect(canopyMesh.geometry.getAttribute('uv')).toBeUndefined();
    expect(trunkMesh.castShadow).toBe(true);
    expect((trunkMesh.material as MeshLambertMaterial).map).toBeNull();
    expect(group.getObjectByName('measured-canopy-clusters')).toBeUndefined();
  });

  it.each(['full', 'lite'] as const)('applies textured corridor concrete while keeping outside-corridor buildings illustrative (%s)', (quality) => {
    const view = scenes[quality];
    const bMesh = mesh(view, 'buildings');
    const uMesh = mesh(view, 'building-undersides');
    expect(Array.isArray(bMesh.material)).toBe(false);
    expect(bMesh.material).toBeInstanceOf(quality === 'lite' ? MeshLambertMaterial : MeshStandardMaterial);
    expect((bMesh.material as MeshStandardMaterial | MeshLambertMaterial).map).toBeInstanceOf(DataTexture);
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
    const lite = quality === 'lite';
    for (const name of ['roads', 'road-edges', 'ground']) {
      const m = mesh(view, name);
      expect(m.receiveShadow).toBe(true);
      expect(m.material).toBeInstanceOf(lite ? MeshLambertMaterial : MeshStandardMaterial);
      const mat = m.material as MeshStandardMaterial | MeshLambertMaterial;
      expect(mat.map).toBeInstanceOf(DataTexture);
      if (lite) expect(mat.bumpMap).toBeNull();
      else expect(mat.bumpMap).toBeInstanceOf(DataTexture);
      expect(m.geometry.getAttribute('uv')).toBeDefined();
      expect(m.geometry.getAttribute('color')).toBeDefined();
    }
    // Backdrop and apron stay untextured illustrative.
    for (const name of ['backdrop', 'apron']) {
      const m = mesh(view, name);
      expect((m.material as MeshLambertMaterial).map).toBeNull();
    }
  });

  it.each(['full', 'lite'] as const)('keeps dimensional corridor foliage clusters inside occupied cells, clear of roads/buildings, and >= 1 m below flight (%s)', { timeout: 60_000 }, (quality) => {
    const view = scenes[quality];
    const lite = quality === 'lite';
    const canopy = manifest.canopy!;
    const decoded = decodeCanopyHeights(canopy);
    const group = view.scene.getObjectByName('measured-canopy-group')!;
    const canopyMesh = group.getObjectByName('measured-canopy') as Mesh;
    const trunkMesh = group.getObjectByName('measured-canopy-trunks') as InstancedMesh;
    const clusterMesh = group.getObjectByName('measured-canopy-clusters') as Mesh;

    expect(canopyMesh.castShadow).toBe(true);
    const canopyMat = canopyMesh.material as MeshStandardMaterial | MeshLambertMaterial;
    expect(canopyMat.map).toBeInstanceOf(DataTexture);
    if (lite) expect(canopyMat.bumpMap).toBeNull();
    else expect(canopyMat.bumpMap).toBeInstanceOf(DataTexture);
    expect(canopyMesh.geometry.getAttribute('uv')).toBeDefined();

    expect(trunkMesh.castShadow).toBe(true);
    if (lite) expect((trunkMesh.material as MeshLambertMaterial).map).toBeNull();
    else expect((trunkMesh.material as MeshStandardMaterial).map).toBeInstanceOf(DataTexture);
    expect(trunkMesh.geometry.getAttribute('uv')).toBeDefined();

    expect(clusterMesh).toBeInstanceOf(Mesh);
    expect(clusterMesh).not.toBeInstanceOf(InstancedMesh);
    expect(clusterMesh.castShadow).toBe(false);

    const geom = clusterMesh.geometry as BufferGeometry;
    const pos = geom.getAttribute('position');
    const uvs = geom.getAttribute('uv');
    const vertsPerCluster = lite ? 60 : 240;
    expect(pos.count / vertsPerCluster).toBeGreaterThan(lite ? 200 : 500);
    // No face may stretch across a wrap-around: each spans well under one texture repeat.
    for (let t = 0; t < uvs.count; t += 3) {
      for (const read of [(k: number) => uvs.getX(k), (k: number) => uvs.getY(k)]) {
        const values = [read(t), read(t + 1), read(t + 2)];
        expect(Math.max(...values) - Math.min(...values), `cluster face ${t / 3}`).toBeLessThan(0.75);
      }
    }
    const flight = new FlightModel(data);
    let minFlightGap = Infinity;
    let minRoadGap = Infinity;
    let minBuildingGap = Infinity;
    let minJunctionGap = Infinity;
    // Deduplicate vertices shared across adjacent faces of each cluster puff.
    const seen = new Set<string>();
    for (let k = 0; k < pos.count; k += 1) {
      const vx = pos.getX(k);
      const vy = pos.getY(k);
      const vz = pos.getZ(k);
      const key = `${Math.round(vx * 1000)},${Math.round(vy * 1000)},${Math.round(vz * 1000)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const [e, n] = toEN(vx, vz);
      const col = Math.floor((e - decoded.e0) / decoded.cell);
      const row = Math.floor((n - decoded.n0) / decoded.cell);
      expect(col >= 0 && col < decoded.cols && row >= 0 && row < decoded.rows).toBe(true);
      expect(decoded.heights[row * decoded.cols + col]!, `cluster vertex ${k} in empty cell (${col}, ${row})`).toBeGreaterThan(0);

      minFlightGap = Math.min(minFlightGap, flight.minAltitudeAt(e, n).minAlt - vy);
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

    expect(minFlightGap).toBeGreaterThanOrEqual(1.0);
    expect(minRoadGap).toBeGreaterThanOrEqual(0.2);
    expect(minBuildingGap).toBeGreaterThanOrEqual(0.25 - 1e-4);
    expect(minJunctionGap).toBeGreaterThanOrEqual(6 - 1e-4);
  });

  it('discloses bundled procedural finishes, neutral corridor treatment and illustrative surroundings in Sources', () => {
    expect(MODELED_FEATURES_NOTICE).toContain('neutral textured concrete finishes without arbitrary building colors, gates, tanks, solar panels');
    expect(MODELED_FEATURES_NOTICE).toContain('Bundled procedural concrete, asphalt, kerb, grass and leaf textures');
    expect(MODELED_FEATURES_NOTICE).toContain('phones show the same colour textures without them, and software graphics show plain colours without textures');
    expect(MODELED_FEATURES_NOTICE).toContain('rather than corridor concrete finishes');
  });
});
