import { BufferGeometry, DirectionalLight, InstancedMesh, Matrix4, Mesh, Raycaster, Vector3 } from 'three';
import { afterAll, describe, expect, it } from 'vitest';
import { FLIGHT_GROUND_CLEARANCE_M } from '../../src/detail/flightModel';
import { buildStreetScene, MAX_PLANT_HEIGHT_M, type StreetScene } from '../../src/detail/streetScene';
import { MAX_PROJECTION_M, MIN_PROJECTION_HEIGHT_M, planBuilding } from '../../src/detail/scenery/architecture';
import { drawnHeight, GROUND_STRIDE } from '../../src/detail/scenery/landscape';
import {
  JUNCTION_CLEARANCE_M,
  PLANT_GEOMETRY_TOPS,
  ROAD_CANOPY_GAP_M,
  roadEdgeDistance,
  START_CLEARANCE_M,
  type Plant,
} from '../../src/detail/scenery/vegetation';
import { distanceToPath, pointInRing } from '../../src/detail/walkModel';
import type { EN } from '../../src/detail/types';
import { loadShippedDetail } from './detailFixture';

const data = loadShippedDetail();
const { manifest, ground, backdrop } = data;
const { bounds } = manifest;
const frame = { originE: manifest.origin.e, originN: manifest.origin.n };
const toEN = (x: number, z: number): EN => [manifest.origin.e + x, manifest.origin.n - z];
const inside = (e: number, n: number) => e >= bounds.minE && e <= bounds.maxE && n >= bounds.minN && n <= bounds.maxN;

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

function distanceToRing(e: number, n: number, ring: readonly EN[]): number {
  return distanceToPath(e, n, [...ring, ring[0]!]);
}

/** Height of the drawn surface (ground, stitched strip or backdrop) under (e, n). */
function surfaceAt(view: StreetScene, e: number, n: number): number {
  if (inside(e, n)) return drawnHeight(ground, GROUND_STRIDE, e, n);
  const ray = new Raycaster(new Vector3(e - frame.originE, 2000, frame.originN - n), new Vector3(0, -1, 0));
  const hit = ray.intersectObjects([mesh(view, 'edge-strip'), mesh(view, 'backdrop')], false)[0];
  if (!hit) throw new Error(`no surface under ${e}, ${n}`);
  return hit.point.y;
}

describe('architecture', () => {
  it('keeps every building inside its solid: nothing above the top, projections small and overhead', () => {
    let pitched = 0;
    let projecting = 0;
    manifest.buildings.forEach((b, i) => {
      const plan = planBuilding(b, i);
      if (plan.kind !== 'flat') pitched += 1;
      expect(plan.roofTop).toBeLessThanOrEqual(b.top);
      for (const name of ['buildings', 'building-undersides']) {
        const geom = mesh(scenes.full, name).geometry;
        const p = geom.getAttribute('position');
        const { start, count } = geom.groups[i]!;
        if (name === 'buildings') expect(count).toBeGreaterThan(0);
        for (let k = start; k < start + count; k += 1) {
          const y = p.getY(k);
          expect(y).toBeLessThanOrEqual(b.top + 1e-3);
          const [e, n] = toEN(p.getX(k), p.getZ(k));
          if (pointInRing(e, n, b.ring)) continue;
          const out = distanceToRing(e, n, b.ring);
          expect(out).toBeLessThanOrEqual(MAX_PROJECTION_M + 0.01);
          // Window glass and frames sit 3 cm proud; anything further is above head height.
          if (out > 0.05) {
            projecting += 1;
            expect(y).toBeGreaterThanOrEqual(plan.floor + MIN_PROJECTION_HEIGHT_M - 0.01);
          }
        }
      }
    });
    // Varied roofs: a real share of hipped and gabled roofs among the flat concrete ones.
    expect(pitched).toBeGreaterThan(10);
    expect(pitched).toBeLessThan(manifest.buildings.length - 30);
    expect(projecting).toBeGreaterThan(0);
  });

  it('sinks every wall below the drawn ground, including edge buildings over the backdrop', () => {
    const view = scenes.full;
    const p = mesh(view, 'buildings').geometry.getAttribute('position');
    const lowest = new Map<string, number>();
    for (let k = 0; k < p.count; k += 1) {
      const key = `${p.getX(k).toFixed(2)},${p.getZ(k).toFixed(2)}`;
      lowest.set(key, Math.min(lowest.get(key) ?? Infinity, p.getY(k)));
    }
    let checked = 0;
    for (const b of manifest.buildings) {
      for (const [e, n] of b.ring) {
        const key = `${(e - frame.originE).toFixed(2)},${(frame.originN - n).toFixed(2)}`;
        const bottom = lowest.get(key);
        expect(bottom, `wall at ${e}, ${n}`).toBeDefined();
        expect(bottom!).toBeLessThan(surfaceAt(view, e, n) - 0.3);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(500);
  });
});

/** World-space vertices of one instance. */
function instanceVertices(m: InstancedMesh, i: number): Vector3[] {
  const mat = new Matrix4();
  m.getMatrixAt(i, mat);
  const p = (m.geometry as BufferGeometry).getAttribute('position');
  const out: Vector3[] = [];
  for (let k = 0; k < p.count; k += 1) out.push(new Vector3(p.getX(k), p.getY(k), p.getZ(k)).applyMatrix4(mat));
  return out;
}

// A bilinear ground sample cannot fall below its four surrounding posts.
// Bound each triangle separately so the uphill tip of a sloping palm frond
// is not compared with terrain under the far end of another frond.
function flightClearance(a: Vector3, b: Vector3, c: Vector3): number {
  const col = (x: number) => (frame.originE + x - ground.minE) / ground.step;
  const row = (z: number) => (frame.originN - z - ground.minN) / ground.step;
  const x0 = Math.max(0, Math.floor(col(Math.min(a.x, b.x, c.x))));
  const x1 = Math.min(ground.cols - 1, Math.ceil(col(Math.max(a.x, b.x, c.x))));
  const y0 = Math.max(0, Math.floor(row(Math.max(a.z, b.z, c.z))));
  const y1 = Math.min(ground.rows - 1, Math.ceil(row(Math.min(a.z, b.z, c.z))));
  let lowest = Infinity;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) lowest = Math.min(lowest, ground.heights[y * ground.cols + x]!);
  }
  return lowest + FLIGHT_GROUND_CLEARANCE_M - Math.max(a.y, b.y, c.y);
}

const KINDS: Record<string, Plant['kind'][]> = {
  'palm-trunks': ['palm'],
  'palm-crowns': ['palm'],
  'tree-trunks': ['broadleaf', 'flame'],
  'canopy-round': ['broadleaf'],
  'canopy-umbrella': ['flame'],
  shrubs: ['shrub'],
  'canopy-clumps': ['clump'],
};

describe.each(['full', 'lite'] as const)('vegetation (%s)', (quality) => {
  const view = scenes[quality];
  const plants = view.plants;

  it('roots plants on the ground and keeps every canopy below the flight floor', { timeout: 60_000 }, () => {
    for (const p of plants) {
      expect(p.top - p.ground).toBeLessThanOrEqual(MAX_PLANT_HEIGHT_M);
      if (p.inSample) expect(p.ground).toBeCloseTo(drawnHeight(ground, GROUND_STRIDE, p.e, p.n), 5);
    }
    let clearance = Infinity;
    const veg = view.scene.getObjectByName('vegetation')!;
    for (const child of veg.children) {
      const m = child as InstancedMesh;
      const list = plants.filter((p) => KINDS[m.name]!.includes(p.kind));
      // Instances follow the same order as the plants of that kind.
      const ordered = m.name === 'tree-trunks' ? [...list.filter((p) => p.kind === 'broadleaf'), ...list.filter((p) => p.kind === 'flame')] : list;
      expect(m.count).toBe(ordered.length);
      for (let i = 0; i < m.count; i += 1) {
        const p = ordered[i]!;
        const verts = instanceVertices(m, i);
        const reach = Math.max(...verts.map(v =>
          Math.hypot(v.x - (p.e - frame.originE), v.z - (frame.originN - p.n))));
        // Instance translations use float32 local coordinates.
        expect(reach, `${m.name} ${i} extends beyond its placement radius`).toBeLessThanOrEqual(p.reach + 0.0001);
        // The flight controller stays inside the sample. Backdrop crowns
        // are checked separately against the sample boundary.
        if (p.inSample) {
          const index = m.geometry.getIndex();
          const vertex = (k: number) => verts[index ? index.getX(k) : k]!;
          for (let k = 0; k < (index?.count ?? verts.length); k += 3) {
            clearance = Math.min(clearance, flightClearance(vertex(k), vertex(k + 1), vertex(k + 2)));
          }
        }
        const top = Math.max(...verts.map((v) => v.y));
        const bottom = Math.min(...verts.map((v) => v.y));
        expect(top, `${m.name} ${i}`).toBeLessThanOrEqual(p.top + 0.02);
        if (/trunks|shrubs|clumps/.test(m.name)) expect(bottom).toBeLessThan(p.ground);
        if (p.inSample) {
          // Every vertex of every in-sample plant stays clear of the kerbs.
          let worst = Infinity;
          for (const v of verts) {
            const [e, n] = toEN(v.x, v.z);
            worst = Math.min(worst, roadEdgeDistance(manifest, e, n));
          }
          expect(worst, `${m.name} ${i} over a road`).toBeGreaterThanOrEqual(ROAD_CANOPY_GAP_M - 0.0001);
        }
      }
    }
    expect(Number.isFinite(clearance)).toBe(true);
    expect(clearance).toBeGreaterThanOrEqual(1);
    expect(Math.max(...plants.map((p) => p.top - p.ground))).toBeGreaterThan(8);
  });

  it('keeps junctions, the start and every building clear', { timeout: 30_000 }, () => {
    const inSample = plants.filter((p) => p.inSample);
    expect(inSample.length).toBeGreaterThan(quality === 'full' ? 900 : 400);
    for (const p of inSample) {
      for (const j of manifest.junctions) expect(Math.hypot(p.e - j.e, p.n - j.n)).toBeGreaterThanOrEqual(JUNCTION_CLEARANCE_M);
      expect(Math.hypot(p.e - manifest.start.e, p.n - manifest.start.n)).toBeGreaterThanOrEqual(START_CLEARANCE_M);
    }
    // Backdrop plants never stand on the sample or its stitched edge strip.
    for (const p of plants.filter((pl) => !pl.inSample)) {
      const dx = Math.max(bounds.minE - p.e, 0, p.e - bounds.maxE);
      const dy = Math.max(bounds.minN - p.n, 0, p.n - bounds.maxN);
      expect(Math.max(dx, dy)).toBeGreaterThanOrEqual(backdrop.step + 2);
      expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(p.reach + 1);
    }
    for (const p of plants) {
      for (const building of manifest.buildings) {
        if (pointInRing(p.e, p.n, building.ring) ||
          distanceToRing(p.e, p.n, building.ring) < p.reach + MAX_PROJECTION_M) {
          throw new Error(`${p.kind} at ${p.e}, ${p.n} intersects ${building.id}`);
        }
      }
    }
  });

  it('keeps every part of every plant off every street the walker can reach', () => {
    for (const p of plants.filter((pl) => pl.inSample)) {
      for (const road of manifest.roads) expect(distanceToPath(p.e, p.n, road.path) - road.width / 2).toBeGreaterThan(p.reach + 1);
    }
  });
});

it('keeps the plant geometry tops within the documented bounds', () => {
  const veg = scenes.full.scene.getObjectByName('vegetation')!;
  const top = (name: string) => {
    const g = (veg.getObjectByName(name) as InstancedMesh).geometry;
    g.computeBoundingBox();
    return g.boundingBox!.max.y;
  };
  expect(top('canopy-round')).toBeLessThanOrEqual(PLANT_GEOMETRY_TOPS.round);
  expect(top('canopy-umbrella')).toBeLessThanOrEqual(PLANT_GEOMETRY_TOPS.umbrella);
  expect(top('shrubs')).toBeLessThanOrEqual(PLANT_GEOMETRY_TOPS.shrub);
  expect(top('canopy-clumps')).toBeLessThanOrEqual(PLANT_GEOMETRY_TOPS.clump);
});

describe('landscape continuity', () => {
  const view = scenes.full;
  const key = (x: number, y: number, z: number) => `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;

  function edges(geom: BufferGeometry, counts: Map<string, number>): void {
    const p = geom.getAttribute('position');
    const idx = geom.getIndex()!;
    const v = (i: number) => key(p.getX(i), p.getY(i), p.getZ(i));
    for (let t = 0; t < idx.count; t += 3) {
      const tri = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)];
      for (let k = 0; k < 3; k += 1) {
        const a = v(tri[k]!);
        const b = v(tri[(k + 1) % 3]!);
        const e = a < b ? `${a}|${b}` : `${b}|${a}`;
        counts.set(e, (counts.get(e) ?? 0) + 1);
      }
    }
  }

  it('joins ground, edge strip, backdrop and apron without holes or seams', () => {
    const counts = new Map<string, number>();
    for (const name of ['ground', 'edge-strip', 'backdrop', 'apron']) edges(mesh(view, name).geometry, counts);
    const open = [...counts.entries()].filter(([, c]) => c === 1).map(([e]) => e);
    // Only the outermost apron ring may be open: 2 * ((cols - 1) + (rows - 1)) edges.
    const expectedOpen = 2 * ((backdrop.cols - 1) + (backdrop.rows - 1));
    expect(open.length).toBe(expectedOpen);
    const apron = mesh(view, 'apron').geometry.getAttribute('position');
    let maxAbsX = 0;
    let maxAbsZ = 0;
    for (let i = 0; i < apron.count; i += 1) {
      maxAbsX = Math.max(maxAbsX, Math.abs(apron.getX(i)));
      maxAbsZ = Math.max(maxAbsZ, Math.abs(apron.getZ(i)));
    }
    expect(maxAbsZ).toBeGreaterThan(maxAbsX + 100);
    for (const e of open) {
      const [x, , z] = e.split('|')[0]!.split(',').map(Number);
      const onOuterX = Math.abs(Math.abs(x!) - maxAbsX) < 1;
      const onOuterZ = Math.abs(Math.abs(z!) - maxAbsZ) < 1;
      expect(onOuterX || onOuterZ).toBe(true);
    }
    // No edge is shared by more than two triangles (no overlapping backdrop under the sample).
    expect([...counts.values()].every((c) => c <= 2)).toBe(true);
  });

  it('faces every terrain triangle upward and leaves no backdrop inside the sample', () => {
    for (const name of ['ground', 'edge-strip', 'backdrop', 'apron']) {
      const g = mesh(view, name).geometry;
      const p = g.getAttribute('position');
      const idx = g.getIndex()!;
      const a = new Vector3();
      const b = new Vector3();
      const c = new Vector3();
      for (let t = 0; t < idx.count; t += 3) {
        a.fromBufferAttribute(p, idx.getX(t));
        b.fromBufferAttribute(p, idx.getX(t + 1));
        c.fromBufferAttribute(p, idx.getX(t + 2));
        const ny = b.clone().sub(a).cross(c.clone().sub(a)).y;
        if (!(ny > 0)) throw new Error(`${name} triangle ${t / 3} faces down or is degenerate`);
        if (name === 'backdrop') {
          for (const v of [a, b, c]) {
            const [e, n] = toEN(v.x, v.z);
            if (e > bounds.minE && e < bounds.maxE && n > bounds.minN && n < bounds.maxN) {
              throw new Error(`Backdrop inside sample at ${e}, ${n}`);
            }
          }
        }
      }
    }
  });

  it('meets the ground edge at its exact heights, with no step at the boundary', () => {
    const strip = mesh(view, 'edge-strip').geometry.getAttribute('position');
    let onEdge = 0;
    for (let i = 0; i < strip.count; i += 1) {
      const [e, n] = toEN(strip.getX(i), strip.getZ(i));
      if (!inside(e, n)) continue;
      onEdge += 1;
      expect(strip.getY(i)).toBeCloseTo(drawnHeight(ground, GROUND_STRIDE, e, n), 3);
    }
    const gCols = Math.floor((ground.cols - 1) / GROUND_STRIDE) + 1;
    const gRows = Math.floor((ground.rows - 1) / GROUND_STRIDE) + 1;
    expect(onEdge).toBe(2 * ((gCols - 1) + (gRows - 1)));
  });

  it('drapes every road on the drawn ground, inside the sample, never buried or floating', () => {
    for (const name of ['roads', 'road-edges', 'lane-lines']) {
      const p = mesh(view, name).geometry.getAttribute('position');
      expect(p.count).toBeGreaterThan(0);
      const expected = name === 'roads' ? 0.1 : name === 'road-edges' ? 0.05 : 0.13;
      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < p.count; i += 3) {
        // Include the centroid and edge midpoints. Checking only vertices
        // misses pavement bridging a slope or cutting through a ridge.
        for (const [a, b, c] of [[1,0,0],[0,1,0],[0,0,1],[1,1,0],[1,0,1],[0,1,1],[1,1,1]] as const) {
          const sample = (axis: number) => (a * p.getComponent(i, axis) +
            b * p.getComponent(i + 1, axis) + c * p.getComponent(i + 2, axis)) / (a + b + c);
          const [e, n] = toEN(sample(0), sample(2));
          if (!inside(e, n)) throw new Error(`${name} outside the sample at ${e}, ${n}`);
          const lift = sample(1) - drawnHeight(ground, GROUND_STRIDE, e, n);
          min = Math.min(min, lift);
          max = Math.max(max, lift);
        }
      }
      expect([min, max], name).toEqual([expect.closeTo(expected, 3), expect.closeTo(expected, 3)]);
    }
  });
});

it('casts static sun shadows covering all four rectangular corners and keeps the sky for the view to follow', () => {
  for (const view of [scenes.full, scenes.lite]) {
    const sun = view.scene.getObjectByName('sun') as DirectionalLight;
    expect(sun.castShadow).toBe(true);
    expect(sun.shadow.autoUpdate).toBe(false);
    expect(sun.shadow.needsUpdate).toBe(true);
    expect(view.sky.name).toBe('sky');
    expect(mesh(view, 'buildings').castShadow).toBe(true);
    expect(mesh(view, 'ground').receiveShadow).toBe(true);

    // Every sample corner (ground and roof height) projects inside the shadow frustum.
    sun.updateMatrixWorld(true);
    sun.target.updateMatrixWorld(true);
    sun.shadow.camera.position.copy(sun.position);
    sun.shadow.camera.lookAt(sun.target.position);
    sun.shadow.camera.updateMatrixWorld(true);
    sun.shadow.camera.updateProjectionMatrix();
    for (const e of [bounds.minE, bounds.maxE]) {
      for (const n of [bounds.minN, bounds.maxN]) {
        const g = drawnHeight(ground, GROUND_STRIDE, e, n);
        for (const h of [g, g + 12]) {
          const ndc = new Vector3(e - frame.originE, h, frame.originN - n).project(sun.shadow.camera);
          expect(Math.abs(ndc.x), `corner (${e}, ${n}, ${h}) ndc.x`).toBeLessThanOrEqual(1);
          expect(Math.abs(ndc.y), `corner (${e}, ${n}, ${h}) ndc.y`).toBeLessThanOrEqual(1);
          expect(ndc.z, `corner (${e}, ${n}, ${h}) ndc.z`).toBeGreaterThanOrEqual(-1);
          expect(ndc.z, `corner (${e}, ${n}, ${h}) ndc.z`).toBeLessThanOrEqual(1);
        }
      }
    }
  }
  expect(scenes.lite.plants.length).toBeLessThan(scenes.full.plants.length * 0.75);
  expect((scenes.lite.scene.getObjectByName('sun') as DirectionalLight).shadow.mapSize.x).toBeLessThan(4096);
  // Vegetation populates both sides of the former 1492000 N boundary.
  const inSample = scenes.full.plants.filter((p) => p.inSample);
  expect(inSample.filter((p) => p.n >= 1492000).length).toBeGreaterThan(500);
  expect(inSample.filter((p) => p.n < 1492000).length).toBeGreaterThan(250);
});
