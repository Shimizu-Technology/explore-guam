import { BufferGeometry, DirectionalLight, InstancedMesh, Matrix4, Mesh, Ray, Raycaster, Vector3 } from 'three';
import { afterAll, describe, expect, it } from 'vitest';
import { FLIGHT_GROUND_CLEARANCE_M, FlightModel } from '../../src/detail/flightModel';
import { buildStreetScene, MAX_PLANT_HEIGHT_M, type StreetScene } from '../../src/detail/streetScene';
import { MAX_PROJECTION_M, MIN_PROJECTION_HEIGHT_M, planBuilding } from '../../src/detail/scenery/architecture';
import { decodeCanopyHeights, distanceToFlatCorridor } from '../../src/detail/scenery/canopy';
import { drawnHeight, GROUND_STRIDE } from '../../src/detail/scenery/landscape';
import {
  CORRIDOR_PLANT_GAP_M,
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
  it('keeps every building inside its solid: nothing above the top, projections small and overhead', { timeout: 30_000 }, () => {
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

  it('preserves identical corridor roof profiles across full and lite, closes steps and walls without holes, and omits invented corridor fittings', { timeout: 30_000 }, () => {
    const fullGeom = mesh(scenes.full, 'buildings').geometry;
    const liteGeom = mesh(scenes.lite, 'buildings').geometry;
    const fullPos = fullGeom.getAttribute('position');
    const litePos = liteGeom.getAttribute('position');
    const fullNorm = fullGeom.getAttribute('normal');
    const liteNorm = liteGeom.getAttribute('normal');
    const underGeom = mesh(scenes.full, 'building-undersides').geometry;

    const extractUpwardTris = (pos: typeof fullPos, norm: typeof fullNorm, start: number, count: number): number[] => {
      const out: number[] = [];
      for (let k = start; k < start + count; k += 3) {
        if (norm.getY(k) > 0.05) {
          for (let v = 0; v < 3; v += 1) {
            out.push(
              Math.round(pos.getX(k + v) * 1000),
              Math.round(pos.getY(k + v) * 1000),
              Math.round(pos.getZ(k + v) * 1000),
            );
          }
        }
      }
      return out;
    };

    const rayHitRoof = (pos: typeof fullPos, norm: typeof fullNorm, start: number, count: number, x: number, z: number): number | null => {
      let bestY = -Infinity;
      for (let k = start; k < start + count; k += 3) {
        if (norm.getY(k) <= 0.05) continue;
        const ax = pos.getX(k);
        const az = pos.getZ(k);
        const bx = pos.getX(k + 1);
        const bz = pos.getZ(k + 1);
        const cx = pos.getX(k + 2);
        const cz = pos.getZ(k + 2);
        const denom = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
        if (Math.abs(denom) < 1e-10) continue;
        const w1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / denom;
        const w2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / denom;
        const w3 = 1 - w1 - w2;
        if (w1 >= -1e-5 && w2 >= -1e-5 && w3 >= -1e-5) {
          const y = w1 * pos.getY(k) + w2 * pos.getY(k + 1) + w3 * pos.getY(k + 2);
          if (y > bestY) bestY = y;
        }
      }
      return Number.isFinite(bestY) ? bestY : null;
    };

    let measuredChecked = 0;
    let estimatedChecked = 0;
    let multiFacetStepWalls = 0;

    manifest.buildings.forEach((b, i) => {
      if (!b.roof) return;
      const plan = planBuilding(b, i);
      // No invented distinctive roof fittings or undersides (hoods/eaves) in the corridor.
      expect(plan.fitting).toBe('none');
      expect(underGeom.groups[i]!.count).toBe(0);

      // Identical roof surface geometry between full and lite modes.
      const fg = fullGeom.groups[i]!;
      const lg = liteGeom.groups[i]!;
      expect(extractUpwardTris(fullPos, fullNorm, fg.start, fg.count))
        .toEqual(extractUpwardTris(litePos, liteNorm, lg.start, lg.count));

      if (b.roof.status === 'estimate') {
        estimatedChecked += 1;
        return;
      }

      measuredChecked += 1;
      // Every vertex stays within 4 cm of the outline (only 3 cm window glass/frame).
      for (let k = fg.start; k < fg.start + fg.count; k += 1) {
        const [e, n] = toEN(fullPos.getX(k), fullPos.getZ(k));
        if (!pointInRing(e, n, b.ring)) {
          expect(distanceToRing(e, n, b.ring)).toBeLessThanOrEqual(0.04);
        }
      }

      // Watertight roof coverage: sample a 1 m interior grid inside the footprint and ensure zero holes.
      const es = b.ring.map((p) => p[0]);
      const ns = b.ring.map((p) => p[1]);
      let interiorSamples = 0;
      for (let e = Math.ceil(Math.min(...es)); e <= Math.floor(Math.max(...es)); e += 1) {
        for (let n = Math.ceil(Math.min(...ns)); n <= Math.floor(Math.max(...ns)); n += 1) {
          if (!pointInRing(e, n, b.ring)) continue;
          const hit = rayHitRoof(fullPos, fullNorm, fg.start, fg.count, e - frame.originE, frame.originN - n);
          expect(hit, `hole in ${b.id} at (${e}, ${n})`).not.toBeNull();
          expect(hit!).toBeGreaterThan(b.base);
          expect(hit!).toBeLessThanOrEqual(b.top + 1e-3);
          interiorSamples += 1;
        }
      }
      expect(interiorSamples).toBeGreaterThan(10);

      // Independent wall join check: at every ring vertex, highest vertical wall vertex matches highest roof vertex.
      for (const [e, n] of b.ring) {
        const vx = e - frame.originE;
        const vz = frame.originN - n;
        let wallMax = -Infinity;
        let roofMax = -Infinity;
        for (let k = fg.start; k < fg.start + fg.count; k += 1) {
          if (Math.hypot(fullPos.getX(k) - vx, fullPos.getZ(k) - vz) > 0.02) continue;
          const ny = fullNorm.getY(k);
          const y = fullPos.getY(k);
          if (Math.abs(ny) < 0.05) wallMax = Math.max(wallMax, y);
          else if (ny > 0.05) roofMax = Math.max(roofMax, y);
        }
        expect(wallMax, `missing wall at ${b.id} (${e},${n})`).toBeGreaterThan(b.base);
        expect(roofMax, `missing roof at ${b.id} (${e},${n})`).toBeGreaterThan(b.base);
        expect(Math.abs(wallMax - roofMax), `wall-roof gap at ${b.id} (${e},${n})`).toBeLessThan(0.02);
      }

      // Multi-facet roofs must emit internal vertical step walls where facet heights differ.
      if (b.roof.facets.length > 1) {
        let internalVertical = 0;
        for (let k = fg.start; k < fg.start + fg.count; k += 3) {
          if (Math.abs(fullNorm.getY(k)) >= 0.05) continue;
          const mx = (fullPos.getX(k) + fullPos.getX(k + 1) + fullPos.getX(k + 2)) / 3;
          const mz = (fullPos.getZ(k) + fullPos.getZ(k + 1) + fullPos.getZ(k + 2)) / 3;
          const [me, mn] = toEN(mx, mz);
          if (pointInRing(me, mn, b.ring) && distanceToRing(me, mn, b.ring) > 0.05) {
            internalVertical += 1;
          }
        }
        if (internalVertical > 0) multiFacetStepWalls += 1;
      }
    });

    expect(measuredChecked).toBe(29);
    expect(estimatedChecked).toBe(4);
    expect(multiFacetStepWalls).toBeGreaterThanOrEqual(15);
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

  it('keeps procedural and backdrop planting crowns outside the flat-ended 30 m Lirio corridor and mapped gaps', () => {
    const canopy = manifest.canopy!;
    expect(canopy).toBeDefined();
    for (const p of plants) {
      const dist = distanceToFlatCorridor(p.e, p.n, canopy.route, canopy.corridorHalfWidth);
      expect(dist, `${p.kind} (${p.inSample ? 'sample' : 'backdrop'}) at ${p.e}, ${p.n} reaches into corridor`).toBeGreaterThanOrEqual(
        p.reach + CORRIDOR_PLANT_GAP_M - 1e-6,
      );
    }
  });

  it('renders measured corridor canopy with cast shadows, clear roads/buildings/junctions, grounded trunks, and >= 1 m flight clearance', { timeout: 60_000 }, () => {
    const canopy = manifest.canopy!;
    const decoded = decodeCanopyHeights(canopy);
    const group = view.scene.getObjectByName('measured-canopy-group');
    expect(group).toBeDefined();
    const canopyMesh = group!.getObjectByName('measured-canopy') as Mesh;
    const trunkMesh = group!.getObjectByName('measured-canopy-trunks') as InstancedMesh;
    expect(canopyMesh).toBeInstanceOf(Mesh);
    expect(trunkMesh).toBeInstanceOf(InstancedMesh);
    expect(canopyMesh.castShadow).toBe(true);
    expect(trunkMesh.castShadow).toBe(true);

    // Every trunk is grounded below terrain and rises into the crown.
    expect(view.canopyTrunks.length).toBeGreaterThanOrEqual(canopy.clipping.renderedGroups);
    expect(trunkMesh.count).toBe(view.canopyTrunks.length);
    for (let i = 0; i < trunkMesh.count; i += 1) {
      const tr = view.canopyTrunks[i]!;
      const verts = instanceVertices(trunkMesh, i);
      const bottom = Math.min(...verts.map((v) => v.y));
      const top = Math.max(...verts.map((v) => v.y));
      expect(bottom).toBeLessThan(tr.ground);
      expect(top).toBeGreaterThan(tr.ground + 0.5);
    }

    // Check every rendered canopy vertex and triangle against occupied cells, roads, buildings, junctions and FlightModel.
    const pos = canopyMesh.geometry.getAttribute('position');
    const idx = canopyMesh.geometry.getIndex();
    const triVertCount = idx ? idx.count : pos.count;
    expect(triVertCount).toBeGreaterThan(0);
    const flight = new FlightModel(data);
    let minFlightGap = Infinity;
    let minRoadGap = Infinity;
    const touchedCells = new Set<number>();
    const seen = new Set<number>();
    let minBuildingGap = Infinity;
    let minJunctionGap = Infinity;
    const top = new Float32Array(decoded.heights.length);
    const underside = new Float32Array(decoded.heights.length);
    const ray = new Ray(new Vector3(), new Vector3(0, -1, 0));
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3();

    for (let k = 0; k < triVertCount; k += 3) {
      let maxY = -Infinity;
      let sumE = 0;
      let sumN = 0;
      const triEN: [number, number][] = [];
      for (let v = 0; v < 3; v += 1) {
        const vi = idx ? idx.getX(k + v) : k + v;
        const vx = pos.getX(vi);
        const vy = pos.getY(vi);
        const vz = pos.getZ(vi);
        const [e, n] = toEN(vx, vz);
        triEN.push([e, n]);
        sumE += e;
        sumN += n;
        if (vy > maxY) maxY = vy;
        if (seen.has(vi)) continue;
        seen.add(vi);
        minRoadGap = Math.min(minRoadGap, roadEdgeDistance(manifest, e, n));
        for (const j of manifest.junctions) minJunctionGap = Math.min(minJunctionGap, Math.hypot(e - j.e, n - j.n));
        for (const building of manifest.buildings) {
          if (!building.ring.some(([x, y]) => Math.abs(x - e) < 50 && Math.abs(y - n) < 50)) continue;
          minBuildingGap = Math.min(minBuildingGap, pointInRing(e, n, building.ring) ? 0 : distanceToRing(e, n, building.ring));
        }
      }
      const ce = sumE / 3;
      const cn = sumN / 3;
      const col = Math.floor((ce - decoded.e0) / decoded.cell);
      const row = Math.floor((cn - decoded.n0) / decoded.cell);
      expect(col >= 0 && col < decoded.cols && row >= 0 && row < decoded.rows).toBe(true);
      // Float32 vertex rounding on a shared diagonal corner can land ~1e-5 m across a cell boundary;
      // verify every triangle centroid is inside (or within 2 cm of) an occupied measured cell.
      let nearOccupied = false;
      for (let dr = -1; dr <= 1 && !nearOccupied; dr += 1) {
        for (let dc = -1; dc <= 1 && !nearOccupied; dc += 1) {
          const nc = col + dc;
          const nr = row + dr;
          if (nc < 0 || nc >= decoded.cols || nr < 0 || nr >= decoded.rows) continue;
          if (decoded.heights[nr * decoded.cols + nc]! <= 0) continue;
          const x0 = decoded.e0 + nc * decoded.cell;
          const y0 = decoded.n0 + nr * decoded.cell;
          const dx = ce < x0 ? x0 - ce : ce > x0 + decoded.cell ? ce - (x0 + decoded.cell) : 0;
          const dy = cn < y0 ? y0 - cn : cn > y0 + decoded.cell ? cn - (y0 + decoded.cell) : 0;
          if (Math.hypot(dx, dy) <= 0.02) {
            nearOccupied = true;
            touchedCells.add(nr * decoded.cols + nc);
          }
        }
      }
      expect(nearOccupied, `triangle rendered in empty/gap cell (${col}, ${row})`).toBe(true);

      // Intersect the rendered triangles at the survey cell centre. Winding
      // separates the sunlit top from the underside a trunk must reach.
      const index = row * decoded.cols + col;
      ray.origin.set(decoded.e0 + col + 0.5 - frame.originE, 500, frame.originN - decoded.n0 - row - 0.5);
      a.fromBufferAttribute(pos, idx ? idx.getX(k) : k);
      b.fromBufferAttribute(pos, idx ? idx.getX(k + 1) : k + 1);
      c.fromBufferAttribute(pos, idx ? idx.getX(k + 2) : k + 2);
      if (ray.intersectTriangle(a, b, c, true, hit)) top[index] = Math.max(top[index]!, hit.y);
      if (ray.intersectTriangle(c, b, a, true, hit)) underside[index] = Math.max(underside[index]!, hit.y);

      // Every triangle stays >= 1 m below FlightModel.minAltitudeAt across its 3 corners and centroid.
      for (const [e, n] of triEN) {
        const floor = flight.minAltitudeAt(e, n).minAlt;
        minFlightGap = Math.min(minFlightGap, floor - maxY);
      }
      minFlightGap = Math.min(minFlightGap, flight.minAltitudeAt(ce, cn).minAlt - maxY);
    }

    let edgeCells = 0, tallEdgeCells = 0;
    decoded.heights.forEach((height, i) => {
      if (!height) return;
      const e = decoded.e0 + i % decoded.cols + 0.5;
      const n = decoded.n0 + Math.floor(i / decoded.cols) + 0.5;
      expect(top[i]! - surfaceAt(view, e, n)).toBeCloseTo(height, 3);
      if (distanceToFlatCorridor(e, n, canopy.route, canopy.corridorHalfWidth) >= -1.5) {
        edgeCells++;
        if (height > 6) tallEdgeCells++;
      }
    });
    // Reference counts from the clipped p1.11 survey grid (see p1-11-qa.md).
    // Both modes must retain those samples, including every crown above 6 m.
    expect(edgeCells).toBe(340);
    expect(tallEdgeCells).toBe(125);
    for (const trunk of view.canopyTrunks) {
      const i = Math.floor(trunk.n - decoded.n0) * decoded.cols + Math.floor(trunk.e - decoded.e0);
      expect(underside[i]).toBeGreaterThan(trunk.ground);
      expect(trunk.top).toBeGreaterThan(underside[i]!);
      expect(trunk.top).toBeLessThan(top[i]!);
    }
    expect(minBuildingGap).toBeGreaterThanOrEqual(0.25 - 1e-4);
    expect(minJunctionGap).toBeGreaterThanOrEqual(6 - 1e-4);
    expect(touchedCells.size).toBe(canopy.clipping.keptCells);
    expect(minRoadGap).toBeGreaterThanOrEqual(0.2);
    expect(minFlightGap).toBeGreaterThanOrEqual(1.0);
  });
});

it('simplifies measured canopy geometry in lite mode while matching full extents and cell coverage', () => {
  const fullCanopy = (scenes.full.scene.getObjectByName('measured-canopy') as Mesh).geometry;
  const liteCanopy = (scenes.lite.scene.getObjectByName('measured-canopy') as Mesh).geometry;
  const fullTris = fullCanopy.getIndex()!.count / 3;
  const liteTris = liteCanopy.getIndex()!.count / 3;
  expect(liteTris).toBeLessThan(fullTris * 0.75);
  fullCanopy.computeBoundingBox();
  liteCanopy.computeBoundingBox();
  const fb = fullCanopy.boundingBox!;
  const lb = liteCanopy.boundingBox!;
  expect(Math.abs(fb.min.x - lb.min.x)).toBeLessThan(0.35);
  expect(Math.abs(fb.max.x - lb.max.x)).toBeLessThan(0.35);
  expect(Math.abs(fb.min.z - lb.min.z)).toBeLessThan(0.35);
  expect(Math.abs(fb.max.z - lb.max.z)).toBeLessThan(0.35);
  expect(Math.abs(fb.max.y - lb.max.y)).toBeLessThan(0.35);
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

  it('faces every road, kerb and paint triangle upward, since they draw one-sided', () => {
    for (const name of ['roads', 'road-edges', 'lane-lines']) {
      const g = mesh(view, name).geometry;
      const p = g.getAttribute('position');
      const idx = g.getIndex();
      const count = idx ? idx.count : p.count;
      const at = (k: number) => (idx ? idx.getX(k) : k);
      const a = new Vector3();
      const b = new Vector3();
      const c = new Vector3();
      expect(count, name).toBeGreaterThan(0);
      let faced = 0;
      for (let t = 0; t < count; t += 3) {
        a.fromBufferAttribute(p, at(t));
        b.fromBufferAttribute(p, at(t + 1));
        c.fromBufferAttribute(p, at(t + 2));
        const normal = b.clone().sub(a).cross(c.clone().sub(a));
        // Clipping leaves a few zero-area triangles with repeated corners; they draw nothing.
        if (normal.lengthSq() < 1e-12) continue;
        if (!(normal.y > 0)) throw new Error(`${name} triangle ${t / 3} faces down`);
        faced += 1;
      }
      expect(faced, name).toBeGreaterThan(count / 3 - 20);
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
