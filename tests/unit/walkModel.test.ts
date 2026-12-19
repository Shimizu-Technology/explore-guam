import { describe, expect, it } from 'vitest';
import {
  distanceToPath,
  EDGE_MARGIN_M,
  EYE_HEIGHT_M,
  idleInput,
  pointInRing,
  resolveStreetStart,
  TURN_RATE_DPS,
  WalkModel,
  WALK_SPEED_MPS,
  type Edge,
} from '../../src/detail/walkModel';
import { FlightModel } from '../../src/detail/flightModel';
import type { DetailRoad, EN } from '../../src/detail/types';
import { loadShippedDetail } from './detailFixture';

const data = loadShippedDetail();
const roads = data.manifest.roads;
const road = (label: string, pick?: (r: DetailRoad) => boolean) => roads.filter((r) => r.label === label).find(pick ?? (() => true))!;
const SABANA = road('N Sabana Barrigada Drive');
const CARINOSO = road('Carinoso');
const LIRIO = road('Lirio Avenue');
const FLORES_ROSA = road('Flores Rosa Loop');
const S_SABANA = road('S Sabana Barrigada Drive');
const R16 = roads.filter((r) => r.label === 'Route 16 (Army Drive)');
const J_R16: EN = [264018.4, 1492208.1];
const J_CAR: EN = [264260.3, 1492225.1];
const J_LIR: EN = [264442.5, 1492279.6];
const J_FLORES_N: EN = [264388.8, 1492081.9];
const J_FLORES_S: EN = [264342.1, 1491947.3];
const J_S_SABANA: EN = [264332.3, 1491823.5];
const SPLIT: EN = [264022.9, 1492222.4];
const MERGE: EN = [264052.9, 1492309.6];

const DT = 0.05;

interface Leg {
  travelled: number;
  blockedSteps: number;
  limits: Set<Edge>;
  minGround: number;
  maxGround: number;
  maxRoadOffset: number;
}

/** Steers with the same keyboard-style inputs a visitor uses, toward each waypoint in turn. */
function walkTo(model: WalkModel, waypoints: readonly EN[], opts: { stopAtLimit?: boolean; run?: boolean } = {}): Leg {
  const leg: Leg = { travelled: 0, blockedSteps: 0, limits: new Set(), minGround: Infinity, maxGround: -Infinity, maxRoadOffset: 0 };
  for (const target of waypoints) {
    for (let guard = 0; guard < 20000; guard += 1) {
      const pose = model.getPose();
      const de = target[0] - pose.e;
      const dn = target[1] - pose.n;
      const dist = Math.hypot(de, dn);
      if (dist < 0.6) break;
      const bearing = ((Math.atan2(de, dn) * 180) / Math.PI + 360) % 360;
      let diff = bearing - pose.heading;
      if (diff > 180) diff -= 360;
      if (diff < -180) diff += 360;
      const input = idleInput();
      input.turn = Math.max(-1, Math.min(1, diff / (TURN_RATE_DPS * DT)));
      input.forward = Math.abs(diff) < 20 ? Math.min(1, dist / (WALK_SPEED_MPS * DT)) : 0;
      input.run = !!opts.run;
      const res = model.step(input, DT);
      leg.travelled += res.moved;
      if (res.blocked) leg.blockedSteps += 1;
      res.limits.forEach((l) => leg.limits.add(l));
      const g = model.groundAt(model.getPose().e, model.getPose().n);
      leg.minGround = Math.min(leg.minGround, g);
      leg.maxGround = Math.max(leg.maxGround, g);
      const offset = Math.min(...roads.map((r) => distanceToPath(model.getPose().e, model.getPose().n, r.path)));
      leg.maxRoadOffset = Math.max(leg.maxRoadOffset, offset);
      if (opts.stopAtLimit && res.limits.length) return leg;
      if (guard === 19999) throw new Error(`Stuck before ${target.join(',')}`);
    }
  }
  return leg;
}

/** Path vertices from `from` to `to` along a road (inclusive), in travel order. */
function along(r: DetailRoad, from: EN, to: EN): EN[] {
  const idx = (p: EN) => r.path.findIndex((v) => Math.hypot(v[0] - p[0], v[1] - p[1]) < 0.05);
  const a = idx(from);
  const b = idx(to);
  if (a < 0 || b < 0) throw new Error(`${r.label} lacks a vertex`);
  return a <= b ? r.path.slice(a, b + 1) : r.path.slice(b, a + 1).reverse();
}

describe('Walking N Sabana and its junctions', () => {
  it('starts on N Sabana at eye height, facing up the hill', () => {
    const model = new WalkModel(data);
    const pose = model.getPose();
    expect(model.nearestRoad()?.label).toBe('N Sabana Barrigada Drive');
    expect(model.eyeHeight() - model.groundAt(pose.e, pose.n)).toBeCloseTo(EYE_HEIGHT_M, 5);
    expect(pose.heading).toBeGreaterThan(80);
    expect(pose.heading).toBeLessThan(120);
    // Clear of the west junction: Route 16 is behind the walker, not underfoot.
    expect(Math.hypot(pose.e - J_R16[0], pose.n - J_R16[1])).toBeGreaterThan(40);
  });

  it('walks more than 250 m of N Sabana continuously, then turns down Lirio and Carinoso and back', () => {
    const model = new WalkModel(data);
    const east = walkTo(model, [...along(SABANA, J_R16, J_LIR)].filter((p) => p[0] > model.getPose().e));
    expect(east.blockedSteps).toBe(0);
    expect(east.maxRoadOffset).toBeLessThan(1);
    // From the start to Lirio, then beyond to the east edge.
    const toEdge = walkTo(model, along(SABANA, J_LIR, SABANA.path.at(-1)!), { stopAtLimit: true });
    expect(toEdge.limits.has('east')).toBe(true);
    const continuous = east.travelled + toEdge.travelled;
    expect(continuous).toBeGreaterThan(400);
    expect(east.maxGround - east.minGround).toBeGreaterThan(25);

    // Back to Lirio, 60 m down Lirio, and back up to N Sabana.
    walkTo(model, [J_LIR]);
    const lirioPath = along(LIRIO, J_LIR, LIRIO.path.at(-1)!);
    const down = walkTo(model, lirioPath.slice(0, 4));
    expect(down.blockedSteps).toBe(0);
    expect(model.nearestRoad()?.label).toBe('Lirio Avenue');
    walkTo(model, [...lirioPath.slice(0, 4)].reverse());
    expect(Math.hypot(model.getPose().e - J_LIR[0], model.getPose().n - J_LIR[1])).toBeLessThan(1);

    // Downhill to Carinoso, down Carinoso and back.
    const west = walkTo(model, along(SABANA, J_LIR, J_CAR));
    expect(west.blockedSteps).toBe(0);
    const carPath = along(CARINOSO, J_CAR, CARINOSO.path.at(-1)!);
    const car = walkTo(model, carPath.slice(0, 6));
    expect(car.blockedSteps).toBe(0);
    expect(model.nearestRoad()?.label).toBe('Carinoso');
    walkTo(model, [...carPath.slice(0, 6)].reverse());
    expect(Math.hypot(model.getPose().e - J_CAR[0], model.getPose().n - J_CAR[1])).toBeLessThan(1);
  });

  it('turns onto Route 16 in both directions, follows both carriageways and reaches both exits', () => {
    const model = new WalkModel(data);
    const toJunction = walkTo(model, along(SABANA, J_R16, J_CAR).filter((p) => p[0] < model.getPose().e).reverse());
    expect(toJunction.blockedSteps).toBe(0);
    walkTo(model, [J_R16]);
    expect(model.getPose().e - data.manifest.bounds.minE).toBeGreaterThan(15);

    // South-west on Route 16 to the west exit.
    const south = R16.find((r) => r.path.some(([e]) => e === 264000))!;
    const westLeg = walkTo(model, along(south, J_R16, south.path[0]!), { stopAtLimit: true });
    expect(westLeg.limits.has('west')).toBe(true);
    expect(westLeg.blockedSteps).toBe(0);
    // Immediate retreat from the edge.
    const back = model.step({ ...idleInput(), forward: -1 }, 0.5);
    expect(back.moved).toBeGreaterThan(1.5);
    expect(back.limits).toEqual([]);

    // North through each carriageway to the north exit and back.
    const carriageways = R16.filter((r) => r.path.some((v) => Math.hypot(v[0] - SPLIT[0], v[1] - SPLIT[1]) < 0.05)
      && r.path.some((v) => Math.hypot(v[0] - MERGE[0], v[1] - MERGE[1]) < 0.05));
    expect(carriageways).toHaveLength(2);
    const north = R16.find((r) => r.path.some(([, n]) => n === 1492500))!;
    walkTo(model, along(south, south.path[0]!, SPLIT).slice(1));
    const up = walkTo(model, along(carriageways[0]!, SPLIT, MERGE));
    expect(up.blockedSteps).toBe(0);
    const exit = walkTo(model, along(north, MERGE, north.path.at(-1)!), { stopAtLimit: true });
    expect(exit.limits.has('north')).toBe(true);
    walkTo(model, along(north, north.path.at(-2)!, MERGE));
    const down = walkTo(model, along(carriageways[1]!, MERGE, SPLIT));
    expect(down.blockedSteps).toBe(0);
    expect(down.maxRoadOffset).toBeLessThan(1);
    // And back east onto N Sabana.
    walkTo(model, [J_R16, SABANA.path[2]!]);
    expect(model.nearestRoad()?.label).toBe('N Sabana Barrigada Drive');
  });

  it('walks roughly 475 m down Lirio from N Sabana to S Sabana and back across the former 1492000 boundary, visiting both Flores Rosa Loop turns', () => {
    const model = new WalkModel(data);
    // Start at N Sabana & Lirio junction via N Sabana.
    walkTo(model, along(SABANA, J_R16, J_LIR).filter((p) => p[0] > model.getPose().e));
    expect(Math.hypot(model.getPose().e - J_LIR[0], model.getPose().n - J_LIR[1])).toBeLessThan(1);

    // Walk entire Lirio Avenue south from N Sabana to S Sabana (~475 m), crossing 1492000 N.
    const lirioSouth = along(LIRIO, J_LIR, J_S_SABANA);
    const down = walkTo(model, lirioSouth.slice(1));
    expect(down.blockedSteps).toBe(0);
    expect(down.limits.size).toBe(0);
    expect(down.maxRoadOffset).toBeLessThan(1);
    expect(down.travelled).toBeGreaterThan(460);
    expect(down.travelled).toBeLessThan(490);
    expect(model.getPose().n).toBeLessThan(1491830);

    // Step briefly onto S Sabana and back to the junction.
    const sSabanaStep = along(S_SABANA, J_S_SABANA, S_SABANA.path[0]!).slice(1, 3);
    const onSSabana = walkTo(model, sSabanaStep);
    expect(onSSabana.blockedSteps).toBe(0);
    expect(model.nearestRoad()?.label).toBe('S Sabana Barrigada Drive');
    walkTo(model, [J_S_SABANA]);

    // Walk north back up Lirio to Flores Rosa Loop (south junction), traverse the entire loop to the north junction (crossing 1492000 N).
    const toSouthLoop = walkTo(model, along(LIRIO, J_S_SABANA, J_FLORES_S).slice(1));
    expect(toSouthLoop.blockedSteps).toBe(0);
    const loopWalk = walkTo(model, along(FLORES_ROSA, J_FLORES_S, J_FLORES_N).slice(1));
    expect(loopWalk.blockedSteps).toBe(0);
    expect(loopWalk.limits.size).toBe(0);
    expect(loopWalk.travelled).toBeGreaterThan(300);
    expect(model.getPose().n).toBeGreaterThan(1492080);

    // Continue north on Lirio back to N Sabana.
    const toNSabana = walkTo(model, along(LIRIO, J_FLORES_N, J_LIR).slice(1));
    expect(toNSabana.blockedSteps).toBe(0);
    expect(toNSabana.limits.size).toBe(0);
    expect(Math.hypot(model.getPose().e - J_LIR[0], model.getPose().n - J_LIR[1])).toBeLessThan(1);
  });
});

describe('Collisions, edges and reset', () => {
  it('lets the walker along every road centreline but never inside a building', () => {
    const model = new WalkModel(data);
    const b = data.manifest.bounds;
    for (const r of roads) {
      for (let i = 1; i < r.path.length; i += 1) {
        const [ax, ay] = r.path[i - 1]!;
        const [bx, by] = r.path[i]!;
        const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.5);
        for (let k = 0; k <= steps; k += 1) {
          const e = ax + ((bx - ax) * k) / steps;
          const n = ay + ((by - ay) * k) / steps;
          if (e < b.minE + EDGE_MARGIN_M || e > b.maxE - EDGE_MARGIN_M || n < b.minN + EDGE_MARGIN_M || n > b.maxN - EDGE_MARGIN_M) continue;
          expect(model.isFree(e, n)).toBe(true);
        }
      }
    }
    // Walk straight at a building that is fully inside the sample.
    const target = data.manifest.buildings.find((bl) => bl.centreInside && bl.area > 150)!;
    const ce = target.ring.reduce((s, p) => s + p[0], 0) / target.ring.length;
    const cn = target.ring.reduce((s, p) => s + p[1], 0) / target.ring.length;
    let placed = false;
    for (let d = 10; d < 40 && !placed; d += 1) {
      for (const heading of [90, 270, 0, 180]) {
        const rad = (heading * Math.PI) / 180;
        if (model.teleport(ce - Math.sin(rad) * d, cn - Math.cos(rad) * d, heading)) {
          placed = true;
          break;
        }
      }
    }
    expect(placed).toBe(true);
    let blocked = false;
    for (let i = 0; i < 400; i += 1) {
      const res = model.step({ ...idleInput(), forward: 1 }, DT);
      blocked ||= res.blocked;
      const p = model.getPose();
      expect(pointInRing(p.e, p.n, target.ring)).toBe(false);
    }
    expect(blocked).toBe(true);
    expect(model.teleport(ce, cn)).toBe(false);
  });

  it.each([
    ['west', 264006, 1492440, 270],
    ['east', 264494, 1492330, 90],
    ['south', 264120, 1491756, 180],
    ['north', 264130, 1492494, 0],
  ] as const)('stops outward motion at the %s edge, reports it and allows retreat', (edge, e, n, heading) => {
    const model = new WalkModel(data);
    expect(model.teleport(e, n, heading)).toBe(true);
    let res = model.step({ ...idleInput(), forward: 1, run: true }, 2);
    expect(res.limits).toContain(edge);
    const p = model.getPose();
    const b = data.manifest.bounds;
    const inside = { west: p.e - b.minE, east: b.maxE - p.e, south: p.n - b.minN, north: b.maxN - p.n }[edge];
    expect(inside).toBeCloseTo(EDGE_MARGIN_M, 5);
    // Pushing again stays put.
    res = model.step({ ...idleInput(), forward: 1 }, 1);
    expect(res.moved).toBeLessThan(0.01);
    expect(res.limits).toContain(edge);
    // Immediate retreat.
    res = model.step({ ...idleInput(), forward: -1 }, 1);
    expect(res.moved).toBeGreaterThan(3);
    expect(res.limits).toEqual([]);
  });

  it.each([
    ['sw', 264004, 1491754, 225, ['west', 'south']],
    ['se', 264496, 1491754, 135, ['east', 'south']],
    ['nw', 264004, 1492496, 315, ['west', 'north']],
  ] as const)('stops cleanly at the %s corner with both edges reported', (_name, e, n, heading, expected) => {
    const model = new WalkModel(data);
    expect(model.teleport(e, n, heading)).toBe(true);
    const res = model.step({ ...idleInput(), forward: 1, run: true }, 4);
    for (const edge of expected) expect(res.limits).toContain(edge);
  });

  it('stops at the building that covers the northeast corner', () => {
    const model = new WalkModel(data);
    expect(model.teleport(264496, 1492496, 45)).toBe(false);
    expect(model.teleport(264470, 1492470, 45)).toBe(true);
    const result = model.step({ ...idleInput(), forward: 1, run: true }, 6);
    const { e, n } = model.getPose();
    expect(result.blocked).toBe(true);
    expect(result.moved).toBeGreaterThan(0);
    expect(model.isFree(e, n)).toBe(true);
    expect(model.insideWalkable(e, n)).toBe(true);
  });

  it('caps diagonal speed and clamps lateral input in both directions', () => {
    for (const strafe of [-3, 3]) {
      const model = new WalkModel(data);
      const { heading, e, n } = model.getPose();
      model.step({ ...idleInput(), strafe }, DT);
      const after = model.getPose();
      const sideways = (after.e - e) * Math.cos(heading * Math.PI / 180)
        - (after.n - n) * Math.sin(heading * Math.PI / 180);
      expect(sideways).toBeCloseTo(Math.sign(strafe) * WALK_SPEED_MPS * DT, 6);
      const diagonal = model.step({ ...idleInput(), strafe, forward: 1 }, DT);
      expect(diagonal.moved).toBeCloseTo(WALK_SPEED_MPS * DT, 6);
    }
  });

  it('reset returns to the initial street pose after walking, turning and looking', () => {
    const model = new WalkModel(data);
    const start = model.getPose();
    model.step({ forward: 1, strafe: 0.5, turn: 1, look: 1, run: true }, 2);
    expect(model.getPose()).not.toEqual(start);
    model.reset();
    expect(model.getPose()).toEqual(start);
  });

  it('limits looking up and down and wraps heading', () => {
    const model = new WalkModel(data);
    model.look(370, 200);
    expect(model.getPose().pitch).toBe(60);
    model.look(-20, -500);
    expect(model.getPose().pitch).toBe(-60);
    expect(model.getPose().heading).toBeGreaterThanOrEqual(0);
    expect(model.getPose().heading).toBeLessThan(360);
  });

  it('looks up the nearest road at an arbitrary camera pose without mutating walk position', () => {
    const model = new WalkModel(data);
    expect(model.nearestRoad()?.label).toBe('N Sabana Barrigada Drive');
    const lirioMid = LIRIO.path[Math.floor(LIRIO.path.length / 2)]!;
    expect(model.nearestRoadAt(lirioMid[0], lirioMid[1], 6)?.label).toBe('Lirio Avenue');
    // Walk pose stays at the start street.
    expect(model.nearestRoad()?.label).toBe('N Sabana Barrigada Drive');
  });

  it('slides smoothly along an angled wall and around an angled corner without entering the solid or leaving bounds', () => {
    // 10 m × 6 m rectangle rotated 30° inside a flat 100 m × 100 m test patch.
    const cx = 50;
    const cy = 50;
    const rad = (30 * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const localCorners: readonly EN[] = [[-5, -3], [5, -3], [5, 3], [-5, 3]];
    const ring: EN[] = localCorners.map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos]);
    const synth = {
      ground: { minE: 0, minN: 0, step: 1, cols: 101, rows: 101, heights: new Float32Array(101 * 101).fill(100) },
      manifest: {
        bounds: { minE: 0, maxE: 100, minN: 0, maxN: 100 },
        roads: [],
        start: { e: 10, n: 10, heading: 0 },
        buildings: [{ id: 'angled-1', ring, base: 100, top: 106, storeys: 1, area: 60, centreInside: true }],
      },
    };
    const model = new WalkModel(synth);

    // 1. Run into the angled NW wall heading SSE (160°): axis-only sliding sticks, tangent sliding glides along the wall.
    expect(model.teleport(46, 56, 160)).toBe(true);
    let sawBlock = false;
    let movedAfterBlock = 0;
    for (let i = 0; i < 60; i += 1) {
      const res = model.step({ ...idleInput(), forward: 1, run: true }, DT);
      if (res.blocked) {
        sawBlock = true;
        movedAfterBlock += res.moved;
      }
      const p = model.getPose();
      expect(model.isFree(p.e, p.n)).toBe(true);
      expect(model.insideWalkable(p.e, p.n)).toBe(true);
      expect(pointInRing(p.e, p.n, ring)).toBe(false);
    }
    expect(sawBlock).toBe(true);
    expect(movedAfterBlock).toBeGreaterThan(2);

    // 2. Run straight into an angled corner slightly off-center (glides around the corner, never stuck for 3 s).
    const corner = ring[3]!;
    expect(model.teleport(corner[0] - 0.15, corner[1] + 2.0, 180)).toBe(true);
    let cornerBlocked = false;
    for (let i = 0; i < 60; i += 1) {
      const res = model.step({ ...idleInput(), forward: 1, run: true }, DT);
      if (res.blocked) cornerBlocked = true;
      const p = model.getPose();
      expect(model.isFree(p.e, p.n)).toBe(true);
      expect(model.insideWalkable(p.e, p.n)).toBe(true);
      expect(pointInRing(p.e, p.n, ring)).toBe(false);
    }
    expect(cornerBlocked).toBe(true);
    expect(model.getPose().n).toBeLessThan(corner[1] - 2);
  });

  it('glides past angled buildings when running south on the left verge of Lirio past south Flores Rosa Loop', () => {
    for (const [heading, steps, targetN] of [[170, 60, 1491925], [175, 60, 1491925], [180, 280, 1491880]] as const) {
      const model = new WalkModel(data);
      expect(model.teleport(J_FLORES_S[0] + 3, J_FLORES_S[1], heading)).toBe(true);
      let stalledSteps = 0;
      let maxStalledSteps = 0;
      for (let i = 0; i < steps; i += 1) {
        const res = model.step({ ...idleInput(), forward: 1, run: true }, DT);
        const p = model.getPose();
        expect(model.isFree(p.e, p.n)).toBe(true);
        expect(model.insideWalkable(p.e, p.n)).toBe(true);
        for (const bl of data.manifest.buildings) {
          expect(pointInRing(p.e, p.n, bl.ring)).toBe(false);
        }
        if (res.moved < 0.01) {
          stalledSteps += 1;
          maxStalledSteps = Math.max(maxStalledSteps, stalledSteps);
        } else {
          stalledSteps = 0;
        }
      }
      // Never stuck dead on the angled building wall/corner and progresses smoothly south past it.
      expect(maxStalledSteps).toBeLessThan(10);
      expect(model.getPose().n).toBeLessThan(targetN);
    }
  });
});

describe('Entry start resolution (Walk Lirio)', () => {
  it('keeps the original N Sabana start for walk and fly entries', () => {
    for (const entry of ['walk', 'fly'] as const) {
      const start = resolveStreetStart(data, entry);
      expect(start.e).toBe(data.manifest.start.e);
      expect(start.n).toBe(data.manifest.start.n);
      expect(start.heading).toBeCloseTo(data.manifest.start.heading, 4);
    }
  });

  it('derives the Walk Lirio start at the northern junction facing south along Lirio Avenue', () => {
    const start = resolveStreetStart(data, 'walk-lirio');
    expect(start.e).toBeCloseTo(J_LIR[0], 2);
    expect(start.n).toBeCloseTo(J_LIR[1], 2);
    // Southward bearing from Lirio northern junction to the next mapped vertex.
    const expectedHeading = ((Math.atan2(LIRIO.path[1]![0] - LIRIO.path[0]![0], LIRIO.path[1]![1] - LIRIO.path[0]![1]) * 180) / Math.PI + 360) % 360;
    expect(start.heading).toBeCloseTo(expectedHeading, 3);
    expect(start.heading).toBeGreaterThan(135);
    expect(start.heading).toBeLessThan(225);

    const model = new WalkModel(data, start);
    expect(model.isFree(start.e, start.n)).toBe(true);
    expect(model.insideWalkable(start.e, start.n)).toBe(true);
    // Walking straight forward moves south along Lirio Avenue.
    const step = model.step({ ...idleInput(), forward: 1 }, 2);
    expect(step.blocked).toBe(false);
    expect(model.getPose().n).toBeLessThan(start.n - 5);
    expect(model.nearestRoad()?.label).toBe('Lirio Avenue');

    // Reset restores the Lirio start, not N Sabana.
    model.reset();
    expect(model.getPose().e).toBeCloseTo(start.e, 4);
    expect(model.getPose().n).toBeCloseTo(start.n, 4);
    expect(model.getPose().heading).toBeCloseTo(start.heading, 4);
  });

  it('derives the same south heading when Lirio vertices are reversed or road order changes', () => {
    const expected = resolveStreetStart(data, 'walk-lirio');
    const reversedRoads = [...data.manifest.roads]
      .reverse()
      .map((r) => (r.label === 'Lirio Avenue' ? { ...r, id: 'road-99', path: [...r.path].reverse() } : r));
    const derived = resolveStreetStart({
      ...data,
      manifest: { ...data.manifest, roads: reversedRoads },
    }, 'walk-lirio');
    expect(derived.e).toBeCloseTo(expected.e, 2);
    expect(derived.n).toBeCloseTo(expected.n, 2);
    expect(derived.heading).toBeCloseTo(expected.heading, 3);
  });

  it('advances south to a clear road point if a building blocks the exact junction vertex', () => {
    const blocker = {
      id: 'bldg-synthetic-blocker',
      ring: [
        [J_LIR[0] - 2, J_LIR[1] - 2],
        [J_LIR[0] + 2, J_LIR[1] - 2],
        [J_LIR[0] + 2, J_LIR[1] + 2],
        [J_LIR[0] - 2, J_LIR[1] + 2],
      ] as const,
      base: 150,
      top: 160,
      storeys: 1,
      area: 16,
      centreInside: true,
    };
    const obstructed = {
      ...data,
      manifest: { ...data.manifest, buildings: [...data.manifest.buildings, blocker] },
    };
    const start = resolveStreetStart(obstructed, 'walk-lirio');
    const model = new WalkModel(obstructed, start);
    expect(model.isFree(start.e, start.n)).toBe(true);
    expect(start.n).toBeLessThan(J_LIR[1] - 2);
    expect(start.heading).toBeGreaterThan(135);
    expect(start.heading).toBeLessThan(225);
  });

  it('uses the chosen Lirio start for FlightModel fallback landing', () => {
    const lirioStart = resolveStreetStart(data, 'walk-lirio');
    const walk = new WalkModel(data, lirioStart);
    const flight = new FlightModel(data, lirioStart);
    const landed = flight.completeLanding(walk, {
      e: data.manifest.bounds.minE - 50,
      n: data.manifest.bounds.minN - 50,
      ground: 120,
      eye: 121.6,
      heading: 210,
      pitch: -10,
      roadLabel: 'Off bounds',
      repositioned: true,
      distance: 100,
      reason: 'edge',
    });
    expect(landed.reason).toBe('fallback');
    expect(landed.e).toBeCloseTo(lirioStart.e, 2);
    expect(landed.n).toBeCloseTo(lirioStart.n, 2);
    expect(walk.getPose().e).toBeCloseTo(lirioStart.e, 2);
    expect(walk.getPose().n).toBeCloseTo(lirioStart.n, 2);
  });
});
