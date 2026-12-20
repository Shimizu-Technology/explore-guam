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
