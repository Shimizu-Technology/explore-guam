import type { Epsg8693Bounds } from '../data/types';
import { sampleGrid } from './detailData';
import type { DetailBuilding, DetailDataset, DetailRoad, EN, HeightGrid } from './types';

export const EYE_HEIGHT_M = 1.6;
export const WALKER_RADIUS_M = 0.35;
export const WALK_SPEED_MPS = 4;
export const RUN_SPEED_MPS = 9;
export const TURN_RATE_DPS = 90;
export const LOOK_RATE_DPS = 60;
export const PITCH_LIMIT_DEG = 60;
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

export function distanceToPath(e: number, n: number, path: readonly EN[]): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i += 1) best = Math.min(best, distanceToSegment(e, n, path[i - 1]!, path[i]!));
  return best;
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

  constructor(dataset: Pick<DetailDataset, 'ground'> & {
    manifest: { bounds: Epsg8693Bounds; buildings: readonly DetailBuilding[]; roads: readonly DetailRoad[]; start: { e: number; n: number; heading: number } };
  }) {
    const { manifest } = dataset;
    this.ground = dataset.ground;
    this.bounds = manifest.bounds;
    this.roads = manifest.roads;
    this.solids = manifest.buildings.map((b) => {
      const es = b.ring.map((p) => p[0]);
      const ns = b.ring.map((p) => p[1]);
      return { ring: b.ring, minE: Math.min(...es), maxE: Math.max(...es), minN: Math.min(...ns), maxN: Math.max(...ns) };
    });
    this.start = { e: manifest.start.e, n: manifest.start.n, heading: wrapHeading(manifest.start.heading), pitch: -4 };
    this.pose = this.start;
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

  /** True when a walker-sized circle at (e, n) touches no building. */
  isFree(e: number, n: number): boolean {
    const r = WALKER_RADIUS_M;
    for (const s of this.solids) {
      if (e < s.minE - r || e > s.maxE + r || n < s.minN - r || n > s.maxN + r) continue;
      if (pointInRing(e, n, s.ring)) return false;
      for (let i = 0, j = s.ring.length - 1; i < s.ring.length; j = i, i += 1) {
        if (distanceToSegment(e, n, s.ring[j]!, s.ring[i]!) < r) return false;
      }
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

  /** Moves by (de, dn) metres with sliding collisions and edge limits. */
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
    for (let i = 0; i < steps; i += 1) {
      let te = e + se;
      let tn = n + sn;
      if (te < b.minE + EDGE_MARGIN_M) { te = b.minE + EDGE_MARGIN_M; limits.add('west'); }
      if (te > b.maxE - EDGE_MARGIN_M) { te = b.maxE - EDGE_MARGIN_M; limits.add('east'); }
      if (tn < b.minN + EDGE_MARGIN_M) { tn = b.minN + EDGE_MARGIN_M; limits.add('south'); }
      if (tn > b.maxN - EDGE_MARGIN_M) { tn = b.maxN - EDGE_MARGIN_M; limits.add('north'); }
      if (this.isFree(te, tn)) {
        e = te;
        n = tn;
      } else if (this.isFree(te, n)) {
        e = te;
        blocked = true;
      } else if (this.isFree(e, tn)) {
        n = tn;
        blocked = true;
      } else {
        blocked = true;
        break;
      }
    }
    this.pose = { ...this.pose, e, n };
    return { moved: Math.hypot(e - startE, n - startN), limits: [...limits], blocked };
  }
}
