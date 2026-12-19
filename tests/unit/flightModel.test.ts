import { describe, expect, it } from 'vitest';
import {
  FLIGHT_CANOPY_CLEARANCE_M,
  FLIGHT_CANOPY_RAMP_SLOPE,
  FLIGHT_CLIMB_MPS,
  FLIGHT_EDGE_MARGIN_M,
  FLIGHT_LIFTOFF_AGL_M,
  FLIGHT_GROUND_CLEARANCE_M,
  FLIGHT_ROOF_CLEARANCE_M,
  FLIGHT_SPEED_MPS,
  FlightModel,
  idleFlightInput,
  sampleModeTransition,
} from '../../src/detail/flightModel';
import { decodeCanopyHeights } from '../../src/detail/scenery/canopy';
import { EDGE_MARGIN_M, EYE_HEIGHT_M, pointInRing, resolveStreetStart, WalkModel } from '../../src/detail/walkModel';
import { loadShippedDetail } from './detailFixture';

const data = loadShippedDetail();

describe('FlightModel bounds, ceiling and clearances', () => {
  it('computes a finite practical ceiling above the highest ridge and roof', () => {
    const flight = new FlightModel(data);
    const maxTop = Math.max(...data.manifest.buildings.map((b) => b.top));
    expect(flight.ceiling).toBe(250);
    expect(flight.ceiling).toBeGreaterThanOrEqual(maxTop + 60);
    expect(flight.ceiling).toBeLessThanOrEqual(maxTop + 70);
  });

  it('lifts off vertically from the walk pose with heading preserved and roof clearance', () => {
    const walk = new WalkModel(data);
    const flight = new FlightModel(data);
    const before = walk.getPose();
    const lifted = flight.takeoffFrom(before);
    expect(lifted.e).toBeCloseTo(before.e, 6);
    expect(lifted.n).toBeCloseTo(before.n, 6);
    expect(lifted.heading).toBeCloseTo(before.heading, 6);
    expect(lifted.alt).toBeGreaterThanOrEqual(walk.groundAt(before.e, before.n) + FLIGHT_LIFTOFF_AGL_M - 1e-6);
    expect(lifted.alt).toBeLessThanOrEqual(flight.ceiling);
    expect(lifted.pitch).toBeLessThan(0);
  });

  it('lifts clear of buildings from Walk Lirio and along the full road, then reaches the ceiling', () => {
    const start = resolveStreetStart(data, 'walk-lirio');
    expect(start.roadLabel).toBe('Lirio Avenue');
    const walk = new WalkModel(data, start);
    const flight = new FlightModel(data, start);
    const road = data.manifest.roads.find(r => r.label === start.roadLabel)!;

    function checkLift() {
      const before = { ...walk.getPose(), alt: walk.eyeHeight() };
      const lifted = flight.takeoffFrom(before);
      expect(lifted.alt).toBeGreaterThanOrEqual(flight.minAltitudeAt(before.e, before.n).minAlt);
      expect(lifted.alt).toBeLessThan(flight.ceiling);
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const { pose } = sampleModeTransition(before, lifted, t);
        expect([pose.e, pose.n]).toEqual([before.e, before.n]);
        expect(flight.isHorizontallyClear(pose.e, pose.n, pose.alt)).toBe(true);
      }
      for (let i = 0; i < 60 && flight.getPose().alt < flight.ceiling; i++) {
        flight.step({ ...idleFlightInput(), ascend: 1, run: true }, 0.25);
      }
      expect(flight.getPose().alt).toBe(flight.ceiling);
    }

    checkLift();
    // Sample at most one metre apart, including beside roofs between road vertices.
    for (let i = 1; i < road.path.length; i++) {
      const [e, n] = road.path[i - 1]!;
      const [x, y] = road.path[i]!;
      const steps = Math.ceil(Math.hypot(x - e, y - n));
      for (let j = 0; j <= steps; j++) {
        expect(walk.teleport(e + (x - e) * j / steps, n + (y - n) * j / steps)).toBe(true);
        checkLift();
      }
    }
  });

  it('stops ascent at the ceiling, signals the limit, and descends immediately', () => {
    const walk = new WalkModel(data);
    const flight = new FlightModel(data);
    flight.takeoffFrom(walk.getPose());

    let hitCeiling = false;
    for (let i = 0; i < 60; i += 1) {
      const res = flight.step({ ...idleFlightInput(), ascend: 1, run: true }, 0.25);
      if (res.limits.includes('ceiling')) {
        hitCeiling = true;
        break;
      }
    }
    expect(hitCeiling).toBe(true);
    expect(flight.getPose().alt).toBeCloseTo(flight.ceiling, 5);

    // Continued climb stays pinned at ceiling.
    const pinned = flight.step({ ...idleFlightInput(), ascend: 1 }, 0.5);
    expect(pinned.moved).toBeLessThan(0.01);
    expect(pinned.limits).toContain('ceiling');

    // Immediate descent works on the next step with no ceiling limit.
    const down = flight.step({ ...idleFlightInput(), ascend: -1 }, 0.5);
    expect(down.moved).toBeCloseTo(FLIGHT_CLIMB_MPS * 0.5, 4);
    expect(down.limits).toEqual([]);
    expect(flight.getPose().alt).toBeLessThan(flight.ceiling - 5);
  });

  it.each([
    ['west', 264010, 1492125, 270],
    ['east', 264490, 1492125, 90],
    ['south', 264250, 1491760, 180],
    ['north', 264250, 1492490, 0],
  ] as const)('stops outward flight at the %s edge, signals it, and allows immediate return', (edge, e, n, heading) => {
    const flight = new FlightModel(data);
    expect(flight.setPose(e, n, 210, heading, -15)).toBe(true);

    const out = flight.step({ ...idleFlightInput(), forward: 1, run: true }, 1);
    expect(out.limits).toContain(edge);
    const p = flight.getPose();
    const b = data.manifest.bounds;
    const inside = { west: p.e - b.minE, east: b.maxE - p.e, south: p.n - b.minN, north: b.maxN - p.n }[edge];
    expect(inside).toBeCloseTo(FLIGHT_EDGE_MARGIN_M, 5);

    // Pushing further stays put.
    const pinned = flight.step({ ...idleFlightInput(), forward: 1 }, 0.5);
    expect(pinned.moved).toBeLessThan(0.01);
    expect(pinned.limits).toContain(edge);

    // Immediate return moves back inside cleanly.
    const back = flight.step({ ...idleFlightInput(), forward: -1 }, 0.5);
    expect(back.moved).toBeCloseTo(FLIGHT_SPEED_MPS * 0.5, 3);
    expect(back.limits).toEqual([]);
  });

  it.each([
    ['sw', 264010, 1491760, 225, ['west', 'south']],
    ['se', 264490, 1491760, 135, ['east', 'south']],
    ['nw', 264010, 1492490, 315, ['west', 'north']],
    ['ne', 264490, 1492490, 45, ['east', 'north']],
  ] as const)('stops cleanly at the %s corner in flight with both edges reported', (_name, e, n, heading, expected) => {
    const flight = new FlightModel(data);
    expect(flight.setPose(e, n, 220, heading, -20)).toBe(true);
    const res = flight.step({ ...idleFlightInput(), forward: 1, run: true }, 2);
    for (const edge of expected) expect(res.limits).toContain(edge);
  });

  it('blocks horizontal entry into buildings below roof height and stops descent above roofs', () => {
    // Give one real footprint a taller roof so its limit takes precedence over the canopy floor.
    const footprint = data.manifest.buildings.find((bl) => bl.centreInside && bl.area > 150)!;
    const target = { ...footprint, top: footprint.top + 10 };
    const flight = new FlightModel({ ...data, manifest: { ...data.manifest, buildings: [target] } });
    const ce = target.ring.reduce((s, p) => s + p[0], 0) / target.ring.length;
    const cn = target.ring.reduce((s, p) => s + p[1], 0) / target.ring.length;

    // Above roof: can position over the building centre, and descent stops at top + ROOF_CLEARANCE.
    expect(flight.setPose(ce, cn, target.top + 20, 45, -30)).toBe(true);
    let hitRoof = false;
    for (let i = 0; i < 40; i += 1) {
      const res = flight.step({ ...idleFlightInput(), ascend: -1 }, 0.2);
      if (res.limits.includes('roof')) {
        hitRoof = true;
        break;
      }
    }
    expect(hitRoof).toBe(true);
    expect(flight.getPose().alt).toBeGreaterThanOrEqual(target.top + FLIGHT_ROOF_CLEARANCE_M - 1e-4);

    // Below roof height: horizontal movement cannot enter the building ring.
    const lowAlt = Math.max(flight.groundAt(ce, cn) + 1, target.top - 1);
    expect(lowAlt).toBeLessThan(target.top);
    expect(flight.isHorizontallyClear(ce, cn, lowAlt)).toBe(false);
    expect(pointInRing(ce, cn, target.ring)).toBe(true);
  });

  it('enforces 3 m overhead roof clearance over every measured corridor roof in horizontal flight and descent', () => {
    const flight = new FlightModel(data);
    const measured = data.manifest.buildings.filter((b) => b.roof?.status === 'measured');
    expect(measured).toHaveLength(29);
    for (const b of measured) {
      const ce = b.ring.reduce((s, p) => s + p[0], 0) / b.ring.length;
      const cn = b.ring.reduce((s, p) => s + p[1], 0) / b.ring.length;
      const floor = flight.minAltitudeAt(ce, cn);
      expect(floor.minAlt).toBeGreaterThanOrEqual(b.top + FLIGHT_ROOF_CLEARANCE_M - 1e-6);
      expect(flight.isHorizontallyClear(ce, cn, b.top + FLIGHT_ROOF_CLEARANCE_M - 0.1)).toBe(false);
      // Descent directly over the measured roof stops at least 3 m above its peak.
      expect(flight.setPose(ce, cn, b.top + 15, 180, -30)).toBe(true);
      for (let i = 0; i < 30; i += 1) {
        flight.step({ ...idleFlightInput(), ascend: -1 }, 0.2);
      }
      expect(flight.getPose().alt).toBeGreaterThanOrEqual(b.top + FLIGHT_ROOF_CLEARANCE_M - 1e-4);
    }
  });

  it('crosses a road edge at minimum height without a sudden climb', () => {
    const flight = new FlightModel(data);
    const { e, n } = data.manifest.start;
    expect(flight.setPose(e, n, 0, 0)).toBe(true);
    const walk = new WalkModel(data);
    expect(flight.planLanding(walk).reason).toBe('direct');
    for (let i = 0; i < 45; i++) {
      const previous = flight.getPose().alt;
      flight.step({ ...idleFlightInput(), forward: 1, ascend: -1 }, 0.01);
      expect(Math.abs(flight.getPose().alt - previous)).toBeLessThan(0.25);
    }
    expect(flight.planLanding(walk).reason).toBe('off-road');
  });

  it('keeps the same terrain clearance over streets and yards', () => {
    const flight = new FlightModel(data);
    const start = data.manifest.start;
    const roadFloor = flight.minAltitudeAt(start.e, start.n);
    expect(roadFloor.kind).toBe('ground');
    expect(roadFloor.minAlt - flight.groundAt(start.e, start.n)).toBeCloseTo(FLIGHT_GROUND_CLEARANCE_M, 4);

    // Pick an off-road point inside the sample clear of buildings.
    const offE = 264350;
    const offN = 1492100;
    const offFloor = flight.minAltitudeAt(offE, offN);
    expect(offFloor.minAlt - flight.groundAt(offE, offN)).toBeGreaterThanOrEqual(FLIGHT_GROUND_CLEARANCE_M - 1e-4);
  });
});

describe('FlightModel safe street landing', () => {
  it('keeps the camera on the vertical path for a direct descent', () => {
    const flight = new FlightModel(data);
    const walk = new WalkModel(data);
    const from = flight.takeoffFrom(walk.getPose());
    const landing = flight.planLanding(walk);
    const to = { ...landing, alt: landing.eye };
    const { pose, opacity } = sampleModeTransition(from, to, 0.5);
    expect(opacity).toBe(1);
    expect(pose.e).toBe(from.e);
    expect(pose.n).toBe(from.n);
    expect(pose.alt).toBeGreaterThan(to.alt);
    expect(pose.alt).toBeLessThan(from.alt);
  });

  it('never interpolates through buildings when landing from the shipped roofs', () => {
    const flight = new FlightModel(data);
    const walk = new WalkModel(data);
    let checked = 0;
    let measured = 0;
    for (const { ring, roof } of data.manifest.buildings) {
      const e = ring.reduce((sum, p) => sum + p[0], 0) / ring.length;
      const n = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
      if (!pointInRing(e, n, ring) || !flight.setPose(e, n, 0, 307, -35)) continue;
      const from = flight.getPose();
      const landing = flight.planLanding(walk);
      const to = { ...landing, alt: landing.eye };
      expect(landing.reason).toBe('building');
      expect(walk.isFree(to.e, to.n)).toBe(true);
      expect(to.heading).toBe(from.heading);
      for (const t of [0, 0.25, 0.49, 0.5, 0.51, 0.75, 1]) {
        const frame = sampleModeTransition(from, to, t);
        expect(frame.pose).toBe(t < 0.5 ? from : to);
        expect(frame.opacity).toBeCloseTo(Math.abs(1 - 2 * t));
      }
      checked++;
      if (roof?.status === 'measured') measured++;
    }
    expect(measured).toBe(29);
    expect(checked).toBeGreaterThanOrEqual(160);
  });

  it('flies south and north across the former 1492000 boundary and lands safely on Lirio south of it', () => {
    const walk = new WalkModel(data);
    const flight = new FlightModel(data);
    expect(flight.setPose(264360, 1492040, 210, 180, -25)).toBe(true);
    const south = flight.step({ ...idleFlightInput(), forward: 1, run: true }, 4);
    expect(south.limits).toEqual([]);
    expect(flight.getPose().n).toBeLessThan(1491950);
    const landing = flight.planLanding(walk);
    expect(walk.insideWalkable(landing.e, landing.n)).toBe(true);
    expect(walk.isFree(landing.e, landing.n)).toBe(true);
    expect(landing.n).toBeLessThan(1492000);
    expect(landing.heading).toBeCloseTo(180, 5);
    const north = flight.step({ ...idleFlightInput(), forward: -1, run: true }, 4);
    expect(north.limits).toEqual([]);
    expect(flight.getPose().n).toBeGreaterThan(1492020);
  });


  it('reports the start and preserves heading if final placement is refused', () => {
    const walk = new WalkModel(data);
    const flight = new FlightModel(data);
    expect(flight.setPose(264350, 1492100, 220, 237.4, -65)).toBe(true);
    const planned = flight.planLanding(walk);
    const actual = flight.completeLanding(walk, { ...planned, e: 0, roadLabel: 'Unavailable' });
    expect(actual.reason).toBe('fallback');
    expect(actual.roadLabel).toBe(data.manifest.start.roadLabel);
    expect(walk.getPose()).toMatchObject({ e: actual.e, n: actual.n, heading: actual.heading, pitch: actual.pitch });
    expect(actual.heading).toBeCloseTo(237.4);
    expect(actual.e).toBe(walk.getStart().e);
    expect(actual.n).toBe(walk.getStart().n);
  });

  it('lands vertically without repositioning when already over a clear street', () => {
    const walk = new WalkModel(data);
    const flight = new FlightModel(data);
    const start = walk.getPose();
    flight.takeoffFrom(start);
    flight.look(42, -30);

    const landing = flight.planLanding(walk);
    expect(landing.repositioned).toBe(false);
    expect(landing.reason).toBe('direct');
    expect(landing.distance).toBe(0);
    expect(landing.e).toBeCloseTo(start.e, 5);
    expect(landing.n).toBeCloseTo(start.n, 5);
    expect(landing.heading).toBeCloseTo(flight.getPose().heading, 5);
    expect(landing.eye - landing.ground).toBeCloseTo(EYE_HEIGHT_M, 5);
  });

  it('restores the default walking pitch (-4 deg) when landing into Walk, keeping position and heading', () => {
    const lirioStart = resolveStreetStart(data, 'walk-lirio');
    const walk = new WalkModel(data, lirioStart);
    const flight = new FlightModel(data, lirioStart);
    const walkStart = walk.getPose();
    expect(walkStart.pitch).toBe(-4);

    // Direct Walk -> Fly -> Walk without touching the view.
    const lifted = flight.takeoffFrom(walkStart);
    expect(lifted.pitch).toBe(-18);
    const directLanding = flight.planLanding(walk);
    expect(directLanding.pitch).toBe(-4);
    expect(directLanding.e).toBeCloseTo(walkStart.e, 5);
    expect(directLanding.n).toBeCloseTo(walkStart.n, 5);
    expect(directLanding.heading).toBeCloseTo(walkStart.heading, 5);
    flight.completeLanding(walk, directLanding);
    expect(walk.getPose().pitch).toBe(-4);

    // Landing from a steep downward flight pitch over a building also restores -4 deg.
    const target = data.manifest.buildings.find((bl) => bl.centreInside && bl.area > 150)!;
    const ce = target.ring.reduce((s, p) => s + p[0], 0) / target.ring.length;
    const cn = target.ring.reduce((s, p) => s + p[1], 0) / target.ring.length;
    expect(flight.setPose(ce, cn, target.top + 20, 215, -55)).toBe(true);
    const roofLanding = flight.planLanding(walk);
    expect(roofLanding.pitch).toBe(-4);
    expect(roofLanding.heading).toBeCloseTo(215, 5);

    // Fallback landing also restores -4 deg.
    const fallback = flight.completeLanding(walk, { ...roofLanding, e: 0, pitch: -25 });
    expect(fallback.reason).toBe('fallback');
    expect(fallback.pitch).toBe(-4);
    expect(walk.getPose().pitch).toBe(-4);
  });

  it('lands on the nearest safe street when over a building, preserving heading', () => {
    const walk = new WalkModel(data);
    const flight = new FlightModel(data);
    const target = data.manifest.buildings.find((bl) => bl.centreInside && bl.area > 150)!;
    const ce = target.ring.reduce((s, p) => s + p[0], 0) / target.ring.length;
    const cn = target.ring.reduce((s, p) => s + p[1], 0) / target.ring.length;

    const heading = 237.4;
    expect(flight.setPose(ce, cn, target.top + 20, heading, -65)).toBe(true);
    const landing = flight.planLanding(walk);

    expect(landing.repositioned).toBe(true);
    expect(landing.reason).toBe('building');
    expect(landing.distance).toBeGreaterThan(1);
    expect(landing.heading).toBeCloseTo(heading, 5);
    expect(landing.pitch).toBeGreaterThanOrEqual(-30);
    expect(landing.pitch).toBeLessThanOrEqual(30);
    expect(walk.insideWalkable(landing.e, landing.n)).toBe(true);
    expect(walk.isFree(landing.e, landing.n)).toBe(true);
    expect(pointInRing(landing.e, landing.n, target.ring)).toBe(false);
    expect(walk.teleport(landing.e, landing.n, landing.heading, landing.pitch)).toBe(true);
  });

  it.each([
    ['west corner', 264000.6, 1492490, 301.2],
    ['east edge', 264499.4, 1491820, 123.5],
    ['south edge', 264250, 1491750.6, 15.0],
    ['north edge', 264480, 1492499.4, 180.0],
  ] as const)('lands safely inside the sample from near the %s with heading preserved', (_label, e, n, heading) => {
    const walk = new WalkModel(data);
    const flight = new FlightModel(data);
    expect(flight.setPose(e, n, 220, heading, -45)).toBe(true);

    const landing = flight.planLanding(walk);
    expect(landing.repositioned).toBe(true);
    expect(landing.heading).toBeCloseTo(heading, 5);
    expect(walk.insideWalkable(landing.e, landing.n)).toBe(true);
    expect(walk.isFree(landing.e, landing.n)).toBe(true);
    const b = data.manifest.bounds;
    expect(landing.e).toBeGreaterThanOrEqual(b.minE + EDGE_MARGIN_M - 1e-6);
    expect(landing.e).toBeLessThanOrEqual(b.maxE - EDGE_MARGIN_M + 1e-6);
    expect(landing.n).toBeGreaterThanOrEqual(b.minN + EDGE_MARGIN_M - 1e-6);
    expect(landing.n).toBeLessThanOrEqual(b.maxN - EDGE_MARGIN_M + 1e-6);
    expect(walk.teleport(landing.e, landing.n, landing.heading, landing.pitch)).toBe(true);
  });
});

describe('FlightModel measured canopy clearance and smooth look-ahead', () => {
  it('keeps the climb towards every canopy-limited grid point gradual on each approach', () => {
    const flight = new FlightModel(data);
    const { minE, minN, maxE, maxN } = data.manifest.bounds;
    let maxRise = 0;
    for (let n = minN; n <= maxN; n++) {
      for (let e = minE; e <= maxE; e++) {
        const floor = flight.minAltitudeAt(e, n);
        if (floor.kind !== 'canopy') continue;
        for (const [de, dn] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          maxRise = Math.max(maxRise, floor.minAlt - flight.minAltitudeAt(e + de, n + dn).minAlt);
        }
      }
    }
    expect(maxRise).toBeGreaterThan(0);
    expect(maxRise).toBeLessThanOrEqual(FLIGHT_CANOPY_RAMP_SLOPE / Math.SQRT2 + 1e-4);
  }, 30_000);

  it('enforces >= 1 m clearance above the tallest 16 m measured canopy cluster, reports canopy limit on descent, and climbs out cleanly', () => {
    const flight = new FlightModel(data);
    const walk = new WalkModel(data);
    const canopy = data.manifest.canopy!;
    const decoded = decodeCanopyHeights(canopy);
    let maxH = 0;
    let maxE = 0;
    let maxN = 0;
    for (let r = 0; r < decoded.rows; r += 1) {
      for (let c = 0; c < decoded.cols; c += 1) {
        const h = decoded.heights[r * decoded.cols + c]!;
        if (h > maxH) {
          maxH = h;
          maxE = decoded.e0 + (c + 0.5) * decoded.cell;
          maxN = decoded.n0 + (r + 0.5) * decoded.cell;
        }
      }
    }
    expect(maxH).toBeGreaterThanOrEqual(15.5);
    const g = flight.groundAt(maxE, maxN);
    const floor = flight.minAltitudeAt(maxE, maxN);
    expect(floor.kind).toBe('canopy');
    expect(floor.minAlt).toBeGreaterThanOrEqual(g + maxH + FLIGHT_CANOPY_CLEARANCE_M - 1e-4);

    // A lift through foliage shows only the two safe endpoints, even
    // when the walk and flight camera share the same horizontal position.
    const from = { e: maxE, n: maxN, heading: 45, pitch: 0, alt: g + EYE_HEIGHT_M };
    const to = flight.takeoffFrom(from, from.alt);
    const obstructed = flight.hasCanopyAt(maxE, maxN);
    expect(obstructed).toBe(true);
    expect(flight.hasCanopyAt(data.manifest.start.e, data.manifest.start.n)).toBe(false);
    expect(sampleModeTransition(from, to, 0.25, obstructed).pose).toEqual(from);
    expect(sampleModeTransition(from, to, 0.5, obstructed).opacity).toBe(0);
    expect(sampleModeTransition(from, to, 0.75, obstructed).pose).toEqual(to);
    expect(to.alt).toBeGreaterThanOrEqual(floor.minAlt);

    // Descent stops cleanly at the canopy floor and signals 'canopy'.
    expect(flight.setPose(maxE, maxN, floor.minAlt + 12, 180, -30)).toBe(true);
    let hitCanopy = false;
    for (let i = 0; i < 40; i += 1) {
      const res = flight.step({ ...idleFlightInput(), ascend: -1 }, 0.2);
      if (res.limits.includes('canopy')) {
        hitCanopy = true;
        break;
      }
    }
    expect(hitCanopy).toBe(true);
    expect(flight.getPose().alt).toBeGreaterThanOrEqual(floor.minAlt - 1e-4);

    // Immediate climb leaves the canopy limit cleanly.
    const up = flight.step({ ...idleFlightInput(), ascend: 1 }, 0.25);
    expect(up.limits).toEqual([]);
    expect(flight.getPose().alt).toBeGreaterThan(floor.minAlt + 3);

    // Landing from over the tall canopy cluster repositions safely to the nearest street with heading preserved.
    const landing = flight.planLanding(walk);
    expect(landing.repositioned).toBe(true);
    expect(landing.heading).toBeCloseTo(180, 5);
    expect(walk.insideWalkable(landing.e, landing.n)).toBe(true);
    expect(walk.isFree(landing.e, landing.n)).toBe(true);
  });

  it('approaches tall measured canopy horizontally at minimum altitude without abrupt camera pops', () => {
    const flight = new FlightModel(data);
    const canopy = data.manifest.canopy!;
    const decoded = decodeCanopyHeights(canopy);
    let maxH = 0;
    let targetE = 0;
    let targetN = 0;
    for (let r = 0; r < decoded.rows; r += 1) {
      for (let c = 0; c < decoded.cols; c += 1) {
        const h = decoded.heights[r * decoded.cols + c]!;
        if (h > maxH) {
          maxH = h;
          targetE = decoded.e0 + (c + 0.5) * decoded.cell;
          targetN = decoded.n0 + (r + 0.5) * decoded.cell;
        }
      }
    }
    // Start 22 m east of the tall cluster at minimum ground floor and fly west (270 deg) directly across it.
    const startE = targetE + 22;
    expect(flight.setPose(startE, targetN, 0, 270, -15)).toBe(true);
    let maxStepJump = 0;
    let peakAlt = -Infinity;
    for (let i = 0; i < 60; i += 1) {
      const prev = flight.getPose().alt;
      flight.step({ ...idleFlightInput(), forward: 1 }, 0.03);
      const next = flight.getPose().alt;
      maxStepJump = Math.max(maxStepJump, Math.abs(next - prev));
      peakAlt = Math.max(peakAlt, next);
      expect(next).toBeGreaterThanOrEqual(flight.minAltitudeAt(flight.getPose().e, flight.getPose().n).minAlt - 1e-4);
    }
    expect(peakAlt).toBeGreaterThanOrEqual(flight.groundAt(targetE, targetN) + maxH + 1.0);
    // Smooth look-ahead ramp keeps per-step altitude change small (no sudden vertical pop).
    expect(maxStepJump).toBeLessThan(0.35);
  });
});
