import type { Epsg8693Bounds } from '../data/types';
import type { StreetEntryChoice } from '../state/mapSession';
import { sampleGrid } from './detailData';
import type { DetailBuilding, DetailDataset, DetailJunction, DetailRoad, DetailStart, EN, HeightGrid } from './types';

export const EYE_HEIGHT_M = 1.6;
export const WALKER_RADIUS_M = 0.35;
export const WALK_SPEED_MPS = 4;
export const RUN_SPEED_MPS = 9;
export const TURN_RATE_DPS = 90;
export const LOOK_RATE_DPS = 60;
export const PITCH_LIMIT_DEG = 60;
export const WALK_DEFAULT_PITCH_DEG = -4;
/** The walker stays this far inside the sample edge. */
export const EDGE_MARGIN_M = 0.5;
const SUBSTEP_M = 0.2;

export type Edge = 'north' | 'south' | 'east' | 'west';

export interface WalkPose {
  readonly e: number;
  readonly n: number;
  /** Degrees clockwise from grid north. */
  readonly heading: number;
  /** Degrees above the horizon. */
  readonly pitch: number;
}

export interface WalkInput {
  /** +1 forward, -1 back. */
  forward: number;
  /** +1 right, -1 left. */
  strafe: number;
  /** +1 turn right (clockwise), -1 left. */
  turn: number;
  /** +1 look up, -1 look down. */
  look: number;
  run: boolean;
}

export interface StepResult {
  readonly moved: number;
  readonly limits: readonly Edge[];
  readonly blocked: boolean;
}

export const idleInput = (): WalkInput => ({ forward: 0, strafe: 0, turn: 0, look: 0, run: false });

interface Solid {
  readonly ring: readonly EN[];
  readonly minE: number;
  readonly maxE: number;
  readonly minN: number;
  readonly maxN: number;
}

export function wrapHeading(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function pointInRing(e: number, n: number, ring: readonly EN[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if ((yi > n) !== (yj > n) && e < ((xj - xi) * (n - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function closestPointOnSegment(e: number, n: number, a: EN, b: EN): EN {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((e - a[0]) * dx + (n - a[1]) * dy) / l2));
  return [a[0] + t * dx, a[1] + t * dy];
}

export function distanceToSegment(e: number, n: number, a: EN, b: EN): number {
  const [ce, cn] = closestPointOnSegment(e, n, a, b);
  return Math.hypot(e - ce, n - cn);
}

export function makeSolid(ring: readonly EN[]): Solid {
  const es = ring.map(p => p[0]), ns = ring.map(p => p[1]);
  return { ring, minE: Math.min(...es), maxE: Math.max(...es), minN: Math.min(...ns), maxN: Math.max(...ns) };
}

export function nearSolid(s: Solid, e: number, n: number, margin: number): boolean {
  if (e < s.minE - margin || e > s.maxE + margin || n < s.minN - margin || n > s.maxN + margin) return false;
  if (pointInRing(e, n, s.ring)) return true;
  for (let i = 0, j = s.ring.length - 1; i < s.ring.length; j = i, i += 1) {
    if (distanceToSegment(e, n, s.ring[j]!, s.ring[i]!) < margin) return true;
  }
  return false;
}

export function distanceToPath(e: number, n: number, path: readonly EN[]): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i += 1) best = Math.min(best, distanceToSegment(e, n, path[i - 1]!, path[i]!));
  return best;
}

function headingBetween(from: EN, to: EN): number {
  return wrapHeading((Math.atan2(to[0] - from[0], to[1] - from[1]) * 180) / Math.PI);
}

/**
 * Resolves the walking start pose for the chosen entry.
 * Walk N Sabana and Fly overhead use the original manifest start.
 * Walk Lirio starts at the mapped northern N Sabana / Lirio Avenue junction,
 * facing south along the mapped Lirio Avenue centerline on clear road.
 */
export function resolveStreetStart(
  dataset: Pick<DetailDataset, 'ground'> & {
    manifest: {
      bounds: Epsg8693Bounds;
      buildings: readonly DetailBuilding[];
      roads: readonly DetailRoad[];
      junctions?: readonly DetailJunction[];
      start: DetailStart;
    };
  },
  entry: StreetEntryChoice = 'walk',
): DetailStart {
  const { manifest } = dataset;
  const fallback: DetailStart = {
    roadLabel: manifest.start.roadLabel,
    e: manifest.start.e,
    n: manifest.start.n,
    heading: wrapHeading(manifest.start.heading),
  };
  if (entry !== 'walk-lirio') return fallback;

  const junctions = manifest.junctions ?? [];
  const junction =
    junctions.find((j) => j.id === 'lirio') ??
    junctions.find((j) => /lirio/i.test(j.label) && /n\s*sabana/i.test(j.label)) ??
    junctions.find((j) => /lirio/i.test(j.label));

  const lirioRoads = manifest.roads.filter(
    (r) => (/lirio/i.test(r.label) || r.sourceNames.some((n) => /lirio/i.test(n))) && r.path.length >= 2,
  );
  if (lirioRoads.length === 0) return fallback;

  const lirioRoad = junction
    ? lirioRoads.reduce((best, r) =>
      distanceToPath(junction.e, junction.n, r.path) < distanceToPath(junction.e, junction.n, best.path) ? r : best,
    )
    : lirioRoads.reduce((best, r) => {
      const maxN = (pts: readonly EN[]) => Math.max(...pts.map((p) => p[1]));
      return maxN(r.path) > maxN(best.path) ? r : best;
    });

  const path = lirioRoad.path;
  let anchorIdx = 0;
  if (junction) {
    let bestDist = Infinity;
    for (let i = 0; i < path.length; i += 1) {
      const d = Math.hypot(path[i]![0] - junction.e, path[i]![1] - junction.n);
      if (d < bestDist) {
        bestDist = d;
        anchorIdx = i;
      }
    }
  } else {
    anchorIdx = path[0]![1] >= path[path.length - 1]![1] ? 0 : path.length - 1;
  }

  const anchor = path[anchorIdx]!;
  const nextInDirection = (step: 1 | -1): EN | null => {
    let fallbackVertex: EN | null = null;
    for (let i = anchorIdx + step; i >= 0 && i < path.length; i += step) {
      const v = path[i]!;
      const dist = Math.hypot(v[0] - anchor[0], v[1] - anchor[1]);
      if (dist > 1e-3 && !fallbackVertex) fallbackVertex = v;
      if (dist >= 0.5) return v;
    }
    return fallbackVertex;
  };

  const fwd = nextInDirection(1);
  const bwd = nextInDirection(-1);
  let step: 1 | -1 = 1;
  let target: EN | null = null;
  if (fwd && bwd) {
    const fwdSouth = anchor[1] - fwd[1];
    const bwdSouth = anchor[1] - bwd[1];
    if (bwdSouth > fwdSouth) {
      step = -1;
      target = bwd;
    } else {
      step = 1;
      target = fwd;
    }
  } else if (fwd) {
    step = 1;
    target = fwd;
  } else if (bwd) {
    step = -1;
    target = bwd;
  }
  if (!target) return fallback;

  const startE = junction ? junction.e : anchor[0];
  const startN = junction ? junction.n : anchor[1];
  const heading = headingBetween([startE, startN], target);
  const probe = new WalkModel(dataset, fallback);
  if (probe.insideWalkable(startE, startN) && probe.isFree(startE, startN)) {
    return { roadLabel: lirioRoad.label, e: startE, n: startN, heading };
  }

  // Defensive fallback if the junction vertex is ever obstructed: advance south along the centerline.
  for (let i = anchorIdx; i + step >= 0 && i + step < path.length; i += step) {
    const a = path[i]!;
    const b = path[i + step]!;
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segLen < 1e-3) continue;
    const segHeading = headingBetween(a, b);
    const samples = Math.max(1, Math.ceil(segLen));
    for (let k = 1; k <= samples; k += 1) {
      const ce = a[0] + ((b[0] - a[0]) * k) / samples;
      const cn = a[1] + ((b[1] - a[1]) * k) / samples;
      if (probe.insideWalkable(ce, cn) && probe.isFree(ce, cn)) {
        return { roadLabel: lirioRoad.label, e: ce, n: cn, heading: segHeading };
      }
    }
  }
  return fallback;
}

/**
 * Walking on the true-scale ground with building collisions and a hard sample edge.
 * Positions are EPSG:8693 metres; the scene converts them to local coordinates.
 */
export class WalkModel {
  private pose: WalkPose;
  private readonly start: WalkPose;
  private readonly solids: Solid[];
  private readonly ground: HeightGrid;
  readonly bounds: Epsg8693Bounds;
  private readonly roads: readonly DetailRoad[];

  constructor(
    dataset: Pick<DetailDataset, 'ground'> & {
      manifest: { bounds: Epsg8693Bounds; buildings: readonly DetailBuilding[]; roads: readonly DetailRoad[]; start: { e: number; n: number; heading: number } };
    },
    start: { readonly e: number; readonly n: number; readonly heading: number } = dataset.manifest.start,
  ) {
    const { manifest } = dataset;
    this.ground = dataset.ground;
    this.bounds = manifest.bounds;
    this.roads = manifest.roads;
    this.solids = [];
    this.addBarriers(manifest.buildings.map(b => b.ring));
    this.start = { e: start.e, n: start.n, heading: wrapHeading(start.heading), pitch: WALK_DEFAULT_PITCH_DEG };
    this.pose = this.start;
  }

  /** Include solid street walls only after their detailed geometry is available. */
  addBarriers(rings: readonly (readonly EN[])[]): void {
    for (const ring of rings) this.solids.push(makeSolid(ring));
  }

  getPose(): WalkPose {
    return this.pose;
  }

  getStart(): WalkPose {
    return this.start;
  }

  groundAt(e: number, n: number): number {
    return sampleGrid(this.ground, e, n);
  }

  eyeHeight(): number {
    return this.groundAt(this.pose.e, this.pose.n) + EYE_HEIGHT_M;
  }

  reset(): void {
    this.pose = this.start;
  }

  /** Places the walker (tests and flight landing). Invalid spots are refused. */
  teleport(e: number, n: number, heading = this.pose.heading, pitch = this.pose.pitch): boolean {
    if (!this.isFree(e, n) || !this.insideWalkable(e, n)) return false;
    this.pose = {
      ...this.pose,
      e,
      n,
      heading: wrapHeading(heading),
      pitch: Math.max(-PITCH_LIMIT_DEG, Math.min(PITCH_LIMIT_DEG, pitch)),
    };
    return true;
  }

  look(deltaHeadingDeg: number, deltaPitchDeg: number): void {
    this.pose = {
      ...this.pose,
      heading: wrapHeading(this.pose.heading + deltaHeadingDeg),
      pitch: Math.max(-PITCH_LIMIT_DEG, Math.min(PITCH_LIMIT_DEG, this.pose.pitch + deltaPitchDeg)),
    };
  }

  insideWalkable(e: number, n: number): boolean {
    const b = this.bounds;
    return e >= b.minE + EDGE_MARGIN_M - 1e-9 && e <= b.maxE - EDGE_MARGIN_M + 1e-9
      && n >= b.minN + EDGE_MARGIN_M - 1e-9 && n <= b.maxN - EDGE_MARGIN_M + 1e-9;
  }

  /** True when a walker-sized circle at (e, n) touches no building or street wall. */
  isFree(e: number, n: number): boolean {
    for (const solid of this.solids) {
      if (nearSolid(solid, e, n, WALKER_RADIUS_M)) return false;
    }
    return true;
  }

  /** Nearest named road within a few metres, for the location label. */
  nearestRoad(maxDistance = 6): DetailRoad | null {
    return this.nearestRoadAt(this.pose.e, this.pose.n, maxDistance);
  }

  /** Nearest named road to (e, n) within maxDistance metres. */
  nearestRoadAt(e: number, n: number, maxDistance = 6): DetailRoad | null {
    let best: DetailRoad | null = null;
    let bestD = maxDistance;
    for (const road of this.roads) {
      const d = distanceToPath(e, n, road.path) - road.width / 2;
      if (d < bestD) {
        bestD = d;
        best = road;
      }
    }
    return best;
  }

  /** Advances the walker by dt seconds of input. */
  step(input: WalkInput, dt: number): StepResult {
    const turn = Math.max(-1, Math.min(1, input.turn));
    const lookIn = Math.max(-1, Math.min(1, input.look));
    if (turn || lookIn) this.look(turn * TURN_RATE_DPS * dt, lookIn * LOOK_RATE_DPS * dt);

    const fwd = Math.max(-1, Math.min(1, input.forward));
    const side = Math.max(-1, Math.min(1, input.strafe));
    if (!fwd && !side) return { moved: 0, limits: [], blocked: false };

    const speed = input.run ? RUN_SPEED_MPS : WALK_SPEED_MPS;
    const h = (this.pose.heading * Math.PI) / 180;
    // Heading is clockwise from north: forward = (sin h, cos h) in (E, N).
    let de = (Math.sin(h) * fwd + Math.cos(h) * side) * speed * dt;
    let dn = (Math.cos(h) * fwd - Math.sin(h) * side) * speed * dt;
    const len = Math.hypot(de, dn);
    const maxLen = speed * dt;
    if (len > maxLen) {
      de *= maxLen / len;
      dn *= maxLen / len;
    }
    return this.move(de, dn);
  }

  /** Finds the closest building boundary segment within WALKER_RADIUS_M of (e, n). */
  private closestBlockingSegment(e: number, n: number): { a: EN; b: EN; contact: EN } | null {
    const r = WALKER_RADIUS_M;
    let bestDist = r;
    let best: { a: EN; b: EN; contact: EN } | null = null;
    for (const s of this.solids) {
      if (e < s.minE - r || e > s.maxE + r || n < s.minN - r || n > s.maxN + r) continue;
      for (let i = 0, j = s.ring.length - 1; i < s.ring.length; j = i, i += 1) {
        const a = s.ring[j]!;
        const b = s.ring[i]!;
        const contact = closestPointOnSegment(e, n, a, b);
        const d = Math.hypot(e - contact[0], n - contact[1]);
        if (d < bestDist) {
          bestDist = d;
          best = { a, b, contact };
        }
      }
    }
    return best;
  }

  /** Moves by (de, dn) metres with wall-tangent sliding collisions and edge limits. */
  move(de: number, dn: number): StepResult {
    const limits = new Set<Edge>();
    let blocked = false;
    const total = Math.hypot(de, dn);
    const steps = Math.max(1, Math.ceil(total / SUBSTEP_M));
    const se = de / steps;
    const sn = dn / steps;
    let { e, n } = this.pose;
    const startE = e;
    const startN = n;
    const b = this.bounds;
    const minE = b.minE + EDGE_MARGIN_M;
    const maxE = b.maxE - EDGE_MARGIN_M;
    const minN = b.minN + EDGE_MARGIN_M;
    const maxN = b.maxN - EDGE_MARGIN_M;

    const clampPoint = (ce: number, cn: number, recordLimits: boolean): [number, number] => {
      let x = ce;
      let y = cn;
      if (x < minE) { x = minE; if (recordLimits) limits.add('west'); }
      if (x > maxE) { x = maxE; if (recordLimits) limits.add('east'); }
      if (y < minN) { y = minN; if (recordLimits) limits.add('south'); }
      if (y > maxN) { y = maxN; if (recordLimits) limits.add('north'); }
      return [x, y];
    };

    for (let i = 0; i < steps; i += 1) {
      const [te, tn] = clampPoint(e + se, n + sn, true);
      if (this.isFree(te, tn)) {
        e = te;
        n = tn;
        continue;
      }

      blocked = true;
      const stepE = te - e;
      const stepN = tn - n;
      if (Math.hypot(stepE, stepN) < 1e-9) break;

      const hit = this.closestBlockingSegment(te, tn);
      let slid = false;
      if (hit) {
        const tangents: [number, number][] = [];
        // Contact normal from the current free point: exact wall tangent on flat walls,
        // and exact clearance-circle tangent around convex corners.
        const cp = closestPointOnSegment(e, n, hit.a, hit.b);
        for (const [nx, ny] of [
          [e - cp[0], n - cp[1]],
          [te - hit.contact[0], tn - hit.contact[1]],
        ] as const) {
          const nl = Math.hypot(nx, ny);
          if (nl > 1e-9) tangents.push([-ny / nl, nx / nl]);
        }
        const ex = hit.b[0] - hit.a[0];
        const ey = hit.b[1] - hit.a[1];
        const el = Math.hypot(ex, ey);
        if (el > 1e-9) tangents.push([ex / el, ey / el]);

        for (const scale of [1, 0.5]) {
          for (const [tx, ty] of tangents) {
            const proj = (stepE * tx + stepN * ty) * scale;
            if (Math.abs(proj) < 1e-6) continue;
            const [ce, cn] = clampPoint(e + proj * tx, n + proj * ty, false);
            if (Math.hypot(ce - e, cn - n) < 1e-6) continue;
            // Clamping at the sample edge can leave only a backward part of the slide; skip it
            // so holding forward against a wall at the edge doesn't shake the walker.
            if ((ce - e) * stepE + (cn - n) * stepN <= 0) continue;
            if (this.isFree(ce, cn) && this.insideWalkable(ce, cn)) {
              clampPoint(e + proj * tx, n + proj * ty, true);
              e = ce;
              n = cn;
              slid = true;
              break;
            }
          }
          if (slid) break;
        }
      }

      if (!slid) {
        if (Math.abs(stepE) > 1e-6 && this.isFree(te, n) && this.insideWalkable(te, n)) {
          e = te;
        } else if (Math.abs(stepN) > 1e-6 && this.isFree(e, tn) && this.insideWalkable(e, tn)) {
          n = tn;
        } else {
          break;
        }
      }
    }
    this.pose = { ...this.pose, e, n };
    return { moved: Math.hypot(e - startE, n - startN), limits: [...limits], blocked };
  }
}
