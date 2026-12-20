import { readFileSync } from 'node:fs';
import { MeshStandardMaterial } from 'three';
import { afterAll, expect, it } from 'vitest';
import { buildHouses, type RoofFit } from '../../src/detail/photoreal/houses';
import { buildStreetside } from '../../src/detail/photoreal/streetside';
import { drawnHeight, GROUND_STRIDE } from '../../src/detail/scenery/landscape';
import { distanceToPath, pointInRing, WalkModel } from '../../src/detail/walkModel';
import type { EN } from '../../src/detail/types';
import { loadShippedDetail } from './detailFixture';

const data = loadShippedDetail();
const { origin, roads, buildings, start } = data.manifest;
const frame = { originE: origin.e, originN: origin.n };
const groundAt = (e: number, n: number) => drawnHeight(data.ground, GROUND_STRIDE, e, n);
const roofs = JSON.parse(readFileSync('public/photoreal/data/roofs.json', 'utf8')) as RoofFit[];
const shell = new MeshStandardMaterial();
const houses = buildHouses(frame, buildings, roofs, shell, { roads, groundAt });
const build = (pose: { e: number; n: number }) => buildStreetside(frame, roads, houses.pads, buildings, groundAt, pose);
const layer = build(start);
const route = roads.find(r => r.label === 'Lirio Avenue')!;
afterAll(() => { houses.dispose(); shell.dispose(); });

it('keeps walls off mapped roads and out of driveway openings while blocking passage through masonry', () => {
  const walk = new WalkModel(data);
  const withoutWalls = new WalkModel(data);
  expect(layer.barriers.length).toBeGreaterThan(100);
  walk.addBarriers(layer.barriers);
  for (const ring of layer.barriers) {
    for (const [e, n] of ring) {
      expect(withoutWalls.isFree(e, n)).toBe(true);
      expect(roads.some(r => distanceToPath(e, n, r.path) < r.width / 2)).toBe(false);
      expect(houses.pads.some(pad => pointInRing(e, n, pad))).toBe(false);
    }
    const [e, n] = midpoint(ring);
    expect(walk.isFree(e, n)).toBe(false);
    expect(layer.overPath(e, n, groundAt(e, n) + 1)).toBe(true);
    expect(layer.overPath(e, n, groundAt(e, n) + 8)).toBe(false);
  }
  for (const [e, n] of route.path) {
    expect(walk.isFree(e, n)).toBe(true);
    expect(layer.overPath(e, n, groundAt(e, n) + 2)).toBe(true);
  }
});

function midpoint(ring: EN[]): EN {
  return [(ring[0]![0] + ring[2]![0]) / 2, (ring[0]![1] + ring[2]![1]) / 2];
}

it('does not trap a walker already at a wall when detailed scenery arrives', () => {
  const [e, n] = midpoint(layer.barriers[0]!);
  const walk = new WalkModel(data);
  expect(walk.teleport(e, n)).toBe(true);
  walk.addBarriers(build({ e, n }).barriers);
  expect(walk.isFree(e, n)).toBe(true);
});

it('drapes both paved edges along all three parts of Lirio and lowers them at cuts', () => {
  const coverage = new Set<string>();
  let cuts = 0, raised = 0;
  const xyz = layer.paving.pos;
  for (let i = 0; i < xyz.length; i += 3) {
    const e = frame.originE + xyz[i]!, n = frame.originN - xyz[i + 2]!;
    const lift = xyz[i + 1]! - groundAt(e, n);
    if (Math.abs(lift - 0.12) < 0.001) cuts++;
    if (Math.abs(lift - 0.23) < 0.001) raised++;
    const part = Math.floor((route.path[0]![1] - n) / 155);
    const east = route.path.findIndex(p => p[1] <= n);
    if (east < 1) continue;
    const [a, b] = [route.path[east - 1]!, route.path[east]!];
    const center = a[0] + (b[0] - a[0]) * (n - a[1]) / (b[1] - a[1]);
    coverage.add(part + (e > center ? 'east' : 'west'));
  }
  expect(coverage.size).toBe(6);
  expect(cuts).toBeGreaterThan(0);
  expect(raised).toBeGreaterThan(cuts);
  expect(layer.walls.pos.every(Number.isFinite)).toBe(true);
});

it('keeps the east sidewalk continuous opposite both west turns while leaving the roads open', () => {
  const loop = roads.find(r => r.label === 'Flores Rosa Loop')!;
  // Isolate the junction ramps from legitimate driveway cuts on the same stretch.
  const noDriveways = buildStreetside(frame, roads, [], buildings, groundAt, start);
  // Sample the drawn slab triangles, not the road or foliage masks.
  const paved = (e: number, n: number, { pos, nrm } = layer.paving) => {
    const x = e - frame.originE, z = frame.originN - n;
    for (let i = 0; i < pos.length; i += 9) {
      if (nrm[i + 1] !== 1 || Math.abs(pos[i + 2]! - z) > 3) continue;
      const triangle = [i, i + 3, i + 6].map((j): EN => [pos[j]!, pos[j + 2]!]);
      if (pointInRing(x, z, triangle)) {
        return pos[i + 1]! - groundAt(frame.originE + pos[i]!, frame.originN - pos[i + 2]!);
      }
    }
    return undefined;
  };
  const offset = route.width / 2 + 1;
  for (const [e, n] of [loop.path[0]!, loop.path.at(-1)!]) {
    const i = route.path.findIndex(p => p[0] === e && p[1] === n);
    const [x, y] = route.path[i + 1]!;
    const length = Math.hypot(x - e, y - n);
    const de = (x - e) / length, dn = (y - n) / length;
    for (let s = -3; s <= 3; s += 0.5) {
      const east: EN = [e + s * de - offset * dn, n + s * dn + offset * de];
      expect(paved(...east)).toBeDefined();
      expect(paved(...east, noDriveways.paving)).toBeCloseTo(0.23, 3);
      expect(paved(e + s * de + offset * dn, n + s * dn - offset * de)).toBeUndefined();
    }
  }
  for (const [e, n] of [route.path[0]!, route.path.at(-1)!]) {
    for (const side of [-1, 1]) expect(paved(e + side * offset, n)).toBeUndefined();
  }
});

it('shades diagonal curb faces perpendicular to the street on both sides', () => {
  const { pos, nrm } = layer.paving;
  let left = 0, right = 0;
  // Use a straight diagonal segment, away from the mitered corners and end caps.
  const [x, y] = route.path[4]!, [e, n] = route.path[5]!;
  const length = Math.hypot(e - x, n - y);
  let worst = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const north = frame.originN - pos[i + 2]!;
    if (north >= y - 4 || north <= n + 4 || nrm[i + 1] !== 0) continue;
    const dot = (nrm[i]! * (e - x) + nrm[i + 2]! * (y - n)) / length;
    worst = Math.max(worst, Math.abs(dot));
    if (nrm[i]! < 0) left++;
    else right++;
  }
  expect(Math.min(left, right)).toBeGreaterThan(50);
  expect(worst).toBeLessThan(0.00001);
});
