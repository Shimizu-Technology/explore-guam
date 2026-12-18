import type { Epsg8693Bounds } from '../data/types';
import { sampleGrid } from './detailData';
import { decodeCanopyHeights, type DecodedCanopyGrid } from './scenery/canopy';
import type { DetailBuilding, DetailDataset, DetailRoad, EN, HeightGrid, MeasuredCanopy } from './types';
import {
  closestPointOnSegment,
  distanceToPath,
  distanceToSegment,
  EDGE_MARGIN_M,
  EYE_HEIGHT_M,
  LOOK_RATE_DPS,
  pointInRing,
  TURN_RATE_DPS,
  wrapHeading,
  type Edge,
  type WalkInput,
  type WalkModel,
  type WalkPose,
} from './walkModel';

export const FLIGHT_SPEED_MPS = 18;
export const FLIGHT_FAST_SPEED_MPS = 32;
export const FLIGHT_CLIMB_MPS = 18;
export const FLIGHT_FAST_CLIMB_MPS = 30;
export const FLIGHT_EDGE_MARGIN_M = EDGE_MARGIN_M;
export const FLIGHT_SOLID_MARGIN_M = 1.5;
export const FLIGHT_ROOF_CLEARANCE_M = 3.0;
/** Minimum vertical clearance above rendered measured corridor crowns (strictly >= 1 m on slopes). */
export const FLIGHT_CANOPY_CLEARANCE_M = 1.25;
/** Horizontal clearance margin around measured canopy cells. */
export const FLIGHT_CANOPY_MARGIN_M = 1.5;
/** Smooth look-ahead ramp slope (m rise per m horizontal) approaching tall canopy clusters. */
export const FLIGHT_CANOPY_RAMP_SLOPE = 0.35;
/** One continuous floor across streets and yards, above the planned 11 m palms. */
export const FLIGHT_GROUND_CLEARANCE_M = 13;
/** Default vertical lift above ground when switching from Walk to Fly. */
export const FLIGHT_LIFTOFF_AGL_M = 18.0;
export const FLIGHT_LIFTOFF_PITCH_DEG = -18;
export const FLIGHT_MIN_PITCH_DEG = -80;
export const FLIGHT_MAX_PITCH_DEG = 60;
export const FLIGHT_LAND_PITCH_LIMIT_DEG = 30;
/** Headroom above the tallest roof/ridge used to compute the finite sample ceiling. */
export const FLIGHT_CEILING_ROOF_HEADROOM_M = 60;
export const FLIGHT_CEILING_GROUND_HEADROOM_M = 65;
const FLIGHT_SUBSTEP_M = 0.5;
const EDGE_NEAR_M = 3.0;

export type FlightLimit = Edge | 'ceiling' | 'roof' | 'canopy' | 'ground';

export interface FlightPose {
  readonly e: number;
  readonly n: number;
  /** Camera elevation in GUVD04 metres. */
  readonly alt: number;
  /** Degrees clockwise from grid north. */
  readonly heading: number;
  /** Degrees above the horizon (negative looks down). */
  readonly pitch: number;
}

/**
 * Fade past overhead foliage, otherwise lift or descend vertically. A sideways landing can cross roofs and hills,
 * so fade between the two safe endpoints instead of flying through them.
 * Both modes preserve heading.
 */
export function sampleModeTransition(from: FlightPose, to: FlightPose, progress: number, obstructed = false) {
  const t = Math.max(0, Math.min(1, progress));
  if (obstructed || from.e !== to.e || from.n !== to.n) {
    return { pose: t < 0.5 ? from : to, opacity: Math.abs(2 * t - 1) };
  }
  const k = 1 - Math.pow(1 - t, 3);
  return {
    pose: {
      ...from,
      alt: from.alt + (to.alt - from.alt) * k,
      pitch: from.pitch + (to.pitch - from.pitch) * k,
    },
    opacity: 1,
  };
}

export interface FlightInput extends WalkInput {
  /** +1 climb, -1 descend. */
  ascend: number;
}

export interface FlightStepResult {
  readonly moved: number;
  readonly limits: readonly FlightLimit[];
  readonly blocked: boolean;
}

export type LandingReason = 'direct' | 'building' | 'edge' | 'off-road' | 'fallback';

export interface LandingTarget {
  readonly e: number;
  readonly n: number;
  readonly ground: number;
  readonly eye: number;
  readonly heading: number;
  readonly pitch: number;
  readonly roadLabel: string;
  readonly repositioned: boolean;
  readonly distance: number;
  readonly reason: LandingReason;
}

export const idleFlightInput = (): FlightInput => ({
  forward: 0,
  strafe: 0,
  turn: 0,
  look: 0,
  run: false,
  ascend: 0,
});

function landingPitch(pitch: number): number {
  return Math.max(-FLIGHT_LAND_PITCH_LIMIT_DEG, Math.min(FLIGHT_LAND_PITCH_LIMIT_DEG, pitch));
}

interface FlightSolid {
  readonly ring: readonly EN[];
  readonly top: number;
  readonly minE: number;
  readonly maxE: number;
  readonly minN: number;
  readonly maxN: number;
}

/** Clips segment A->B to an axis-aligned box using Liang-Barsky. Returns null if outside. */
function clipSegmentToBox(
  a: EN,
  b: EN,
  minE: number,
  maxE: number,
  minN: number,
  maxN: number,
): readonly [EN, EN] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const checks: readonly [number, number][] = [
    [-dx, a[0] - minE],
    [dx, maxE - a[0]],
    [-dy, a[1] - minN],
    [dy, maxN - a[1]],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

/**
 * Bounded aerial movement over the Barrigada Heights sample.
 * Keeps the camera above ground, illustrative plantings and building roofs,
 * enforces horizontal sample edges and a finite ceiling, and computes safe
 * street landings with heading preserved.
 */
export class FlightModel {
  private pose: FlightPose;
  private readonly solids: FlightSolid[];
  private readonly ground: HeightGrid;
  private readonly canopy: DecodedCanopyGrid | null;
  private readonly canopyFloor: HeightGrid | null;
  readonly bounds: Epsg8693Bounds;
  private readonly roads: readonly DetailRoad[];
  /** Finite practical ceiling in GUVD04 metres (250 m on Barrigada Heights). */
  readonly ceiling: number;

  constructor(
    dataset: Pick<DetailDataset, 'ground'> & {
      manifest: {
        bounds: Epsg8693Bounds;
        buildings: readonly DetailBuilding[];
        roads: readonly DetailRoad[];
        canopy?: MeasuredCanopy;
        start: { e: number; n: number; heading: number };
      };
    },
    start: { readonly e: number; readonly n: number; readonly heading: number } = dataset.manifest.start,
  ) {
    const { manifest } = dataset;
    this.ground = dataset.ground;
    this.bounds = manifest.bounds;
    this.roads = manifest.roads;
    this.solids = manifest.buildings.map((b) => {
      const es = b.ring.map((p) => p[0]);
      const ns = b.ring.map((p) => p[1]);
      return {
        ring: b.ring,
        top: b.top,
        minE: Math.min(...es),
        maxE: Math.max(...es),
        minN: Math.min(...ns),
        maxN: Math.max(...ns),
      };
    });

    let maxGround = -Infinity;
    for (let i = 0; i < this.ground.heights.length; i += 1) {
      const h = this.ground.heights[i]!;
      if (h > maxGround) maxGround = h;
    }

    this.canopy = manifest.canopy ? decodeCanopyHeights(manifest.canopy) : null;
    const builtCanopy = this.canopy ? this.buildCanopyFloor(this.canopy) : null;
    this.canopyFloor = builtCanopy?.grid ?? null;
    const maxCanopy = builtCanopy?.maxTop ?? maxGround;

    const maxRoof = this.solids.reduce((acc, s) => Math.max(acc, s.top), maxGround);
    const rawCeiling = Math.max(
      maxRoof + FLIGHT_CEILING_ROOF_HEADROOM_M,
      maxCanopy + FLIGHT_CEILING_ROOF_HEADROOM_M,
      maxGround + FLIGHT_CEILING_GROUND_HEADROOM_M,
    );
    this.ceiling = Math.ceil(rawCeiling / 5) * 5;

    const startGround = this.groundAt(start.e, start.n);
    const { minAlt: startMin } = this.minAltitudeAt(start.e, start.n);
    this.pose = {
      e: start.e,
      n: start.n,
      alt: Math.min(this.ceiling, Math.max(startGround + FLIGHT_LIFTOFF_AGL_M, startMin)),
      heading: wrapHeading(start.heading),
      pitch: FLIGHT_LIFTOFF_PITCH_DEG,
    };
  }

  /**
   * Precomputes a smooth 1 m look-ahead altitude floor over the measured corridor canopy.
   * Within FLIGHT_CANOPY_MARGIN_M of every occupied cell (padded for bilinear sampling),
   * the floor is at least maxCornerGround + cellHeight + FLIGHT_CANOPY_CLEARANCE_M.
   * Outside that margin it ramps gently down at FLIGHT_CANOPY_RAMP_SLOPE so horizontal
   * flight never experiences abrupt altitude pops.
   */
  private buildCanopyFloor(decoded: DecodedCanopyGrid): { grid: HeightGrid; maxTop: number } {
    const { e0, n0, cell, cols, rows, heights } = decoded;
    // validateDetailManifest requires a 1 m detail grid, so each post offset is in metres.
    const { minE: fMinE, minN: fMinN, cols: fCols, rows: fRows } = this.ground;
    const floor = new Float32Array(fCols * fRows);
    floor.fill(-Infinity);

    // All four interpolation posts must clear the crown even at the edge of the margin.
    const flatMargin = FLIGHT_CANOPY_MARGIN_M + Math.SQRT2;
    const reach = Math.ceil(flatMargin);
    let maxTop = -Infinity;

    for (let r = 0; r < rows; r += 1) {
      const y0 = n0 + r * cell;
      const y1 = y0 + cell;
      for (let c = 0; c < cols; c += 1) {
        const h = heights[r * cols + c]!;
        if (h <= 0) continue;
        const x0 = e0 + c * cell;
        const x1 = x0 + cell;
        // Upper bound on ground height across the cell so sloping ground never erodes clearance.
        const maxCellGround = Math.max(
          this.groundAt(x0, y0),
          this.groundAt(x1, y0),
          this.groundAt(x1, y1),
          this.groundAt(x0, y1),
          this.groundAt(x0 + 0.5 * cell, y0 + 0.5 * cell),
        );
        const cellTop = maxCellGround + h;
        if (cellTop > maxTop) maxTop = cellTop;
        const reqAlt = cellTop + FLIGHT_CANOPY_CLEARANCE_M;
        const cLo = Math.max(0, Math.floor(x0 - reach - fMinE));
        const cHi = Math.min(fCols - 1, Math.ceil(x1 + reach - fMinE));
        const rLo = Math.max(0, Math.floor(y0 - reach - fMinN));
        const rHi = Math.min(fRows - 1, Math.ceil(y1 + reach - fMinN));
        for (let fr = rLo; fr <= rHi; fr += 1) {
          const pn = fMinN + fr;
          const dy = pn < y0 ? y0 - pn : pn > y1 ? pn - y1 : 0;
          const rowOff = fr * fCols;
          for (let fc = cLo; fc <= cHi; fc += 1) {
            const pe = fMinE + fc;
            const dx = pe < x0 ? x0 - pe : pe > x1 ? pe - x1 : 0;
            if (Math.hypot(dx, dy) <= flatMargin) {
              floor[rowOff + fc] = Math.max(floor[rowOff + fc]!, reqAlt);
            }
          }
        }
      }
    }

    // Propagate over the whole sample. A fixed search radius cut the ramp off
    // in mid-air on downhill approaches. Bounding both partial derivatives
    // by slope / sqrt(2) bounds the bilinear gradient in every direction.
    const drop = FLIGHT_CANOPY_RAMP_SLOPE / Math.SQRT2;
    const sweep = (start: number, stride: number, count: number) => {
      for (let k = 1, i = start + stride; k < count; k++, i += stride) {
        floor[i] = Math.max(floor[i]!, floor[i - stride]! - drop);
      }
    };
    for (let r = 0; r < fRows; r++) {
      sweep(r * fCols, 1, fCols);
      sweep((r + 1) * fCols - 1, -1, fCols);
    }
    for (let c = 0; c < fCols; c++) {
      sweep(c, fCols, fRows);
      sweep((fRows - 1) * fCols + c, -fCols, fRows);
    }
    return { grid: { ...this.ground, heights: floor }, maxTop };
  }

  /** A vertical lift directly under foliage must not animate through the crown. */
  hasCanopyAt(e: number, n: number): boolean {
    const grid = this.canopy;
    if (!grid) return false;
    const { e0, n0, cell, cols, rows, heights } = grid;
    const pad = 0.15; // allow for the camera near plane
    for (let r = Math.floor((n - n0 - pad) / cell); r <= (n - n0 + pad) / cell; r++) {
      for (let c = Math.floor((e - e0 - pad) / cell); c <= (e - e0 + pad) / cell; c++) {
        if (r >= 0 && r < rows && c >= 0 && c < cols && heights[r * cols + c]! > 0) return true;
      }
    }
    return false;
  }

  getPose(): FlightPose {
    return this.pose;
  }

  groundAt(e: number, n: number): number {
    return sampleGrid(this.ground, e, n);
  }

  agl(): number {
    return this.pose.alt - this.groundAt(this.pose.e, this.pose.n);
  }

  insideBounds(e: number, n: number): boolean {
    const b = this.bounds;
    return e >= b.minE + FLIGHT_EDGE_MARGIN_M - 1e-9
      && e <= b.maxE - FLIGHT_EDGE_MARGIN_M + 1e-9
      && n >= b.minN + FLIGHT_EDGE_MARGIN_M - 1e-9
      && n <= b.maxN - FLIGHT_EDGE_MARGIN_M + 1e-9;
  }

  private touchesSolid(e: number, n: number, solid: FlightSolid): boolean {
    const r = FLIGHT_SOLID_MARGIN_M;
    if (e < solid.minE - r || e > solid.maxE + r || n < solid.minN - r || n > solid.maxN + r) {
      return false;
    }
    if (pointInRing(e, n, solid.ring)) return true;
    for (let i = 0, j = solid.ring.length - 1; i < solid.ring.length; j = i, i += 1) {
      if (distanceToSegment(e, n, solid.ring[j]!, solid.ring[i]!) < r) return true;
    }
    return false;
  }

  private roadUnder(e: number, n: number): DetailRoad | null {
    let best: DetailRoad | null = null;
    let bestDist = Infinity;
    for (const road of this.roads) {
      const d = distanceToPath(e, n, road.path);
      if (d <= road.width / 2 && d < bestDist) {
        bestDist = d;
        best = road;
      }
    }
    return best;
  }

  /** Minimum safe flight elevation at (e, n) above ground, measured canopy and roofs. */
  minAltitudeAt(e: number, n: number): { readonly minAlt: number; readonly kind: 'roof' | 'canopy' | 'ground' } {
    const g = this.groundAt(e, n);
    let minAlt = g + FLIGHT_GROUND_CLEARANCE_M;
    let kind: 'roof' | 'canopy' | 'ground' = 'ground';
    const canopyMin = this.canopyFloor ? sampleGrid(this.canopyFloor, e, n) : -Infinity;
    if (canopyMin > minAlt) {
      minAlt = canopyMin;
      kind = 'canopy';
    }
    for (const s of this.solids) {
      if (this.touchesSolid(e, n, s)) {
        const roofMin = s.top + FLIGHT_ROOF_CLEARANCE_M;
        if (roofMin > minAlt) {
          minAlt = roofMin;
          kind = 'roof';
        }
      }
    }
    return { minAlt: Math.min(this.ceiling, minAlt), kind };
  }

  /** True when (e, n) at `alt` does not penetrate any building solid horizontally. */
  isHorizontallyClear(e: number, n: number, alt: number): boolean {
    for (const s of this.solids) {
      if (alt < s.top + FLIGHT_ROOF_CLEARANCE_M - 1e-6 && this.touchesSolid(e, n, s)) {
        return false;
      }
    }
    return true;
  }

  /** Nearest named road within maxDistance metres, for the location label. */
  nearestRoad(maxDistance = 12): DetailRoad | null {
    let best: DetailRoad | null = null;
    let bestD = maxDistance;
    for (const road of this.roads) {
      const d = distanceToPath(this.pose.e, this.pose.n, road.path) - road.width / 2;
      if (d < bestD) {
        bestD = d;
        best = road;
      }
    }
    return best;
  }

  /**
   * Computes a vertical takeoff pose from the current walk pose (or an in-progress
   * camera position). Preserves heading and ensures safe clearance above roofs and plantings.
   */
  takeoffFrom(walkPose: WalkPose, currentAlt?: number): FlightPose {
    const g = this.groundAt(walkPose.e, walkPose.n);
    const { minAlt } = this.minAltitudeAt(walkPose.e, walkPose.n);
    const desiredAlt = Math.max(g + FLIGHT_LIFTOFF_AGL_M, minAlt, currentAlt ?? 0);
    const alt = Math.min(this.ceiling, desiredAlt);
    const pitch = Math.max(
      FLIGHT_MIN_PITCH_DEG,
      Math.min(FLIGHT_MAX_PITCH_DEG, Math.min(walkPose.pitch, FLIGHT_LIFTOFF_PITCH_DEG)),
    );
    this.pose = {
      e: walkPose.e,
      n: walkPose.n,
      alt,
      heading: wrapHeading(walkPose.heading),
      pitch,
    };
    return this.pose;
  }

  /** Directly places the flyer (for tests or resuming from an interrupted transition). */
  setPose(e: number, n: number, alt: number, heading = this.pose.heading, pitch = this.pose.pitch): boolean {
    if (!this.insideBounds(e, n)) return false;
    const { minAlt } = this.minAltitudeAt(e, n);
    const clampedAlt = Math.max(minAlt, Math.min(this.ceiling, alt));
    if (!this.isHorizontallyClear(e, n, clampedAlt)) return false;
    this.pose = {
      e,
      n,
      alt: clampedAlt,
      heading: wrapHeading(heading),
      pitch: Math.max(FLIGHT_MIN_PITCH_DEG, Math.min(FLIGHT_MAX_PITCH_DEG, pitch)),
    };
    return true;
  }

  look(deltaHeadingDeg: number, deltaPitchDeg: number): void {
    this.pose = {
      ...this.pose,
      heading: wrapHeading(this.pose.heading + deltaHeadingDeg),
      pitch: Math.max(FLIGHT_MIN_PITCH_DEG, Math.min(FLIGHT_MAX_PITCH_DEG, this.pose.pitch + deltaPitchDeg)),
    };
  }

  /** Advances the flyer by dt seconds of input. */
  step(input: FlightInput, dt: number): FlightStepResult {
    const turn = Math.max(-1, Math.min(1, input.turn));
    const lookIn = Math.max(-1, Math.min(1, input.look));
    if (turn || lookIn) this.look(turn * TURN_RATE_DPS * dt, lookIn * LOOK_RATE_DPS * dt);

    const fwd = Math.max(-1, Math.min(1, input.forward));
    const side = Math.max(-1, Math.min(1, input.strafe));
    const ascend = Math.max(-1, Math.min(1, input.ascend));
    if (!fwd && !side && !ascend) return { moved: 0, limits: [], blocked: false };

    const limits = new Set<FlightLimit>();
    let blocked = false;
    const startE = this.pose.e;
    const startN = this.pose.n;
    const startAlt = this.pose.alt;
    let { e, n, alt } = this.pose;

    const climbSpeed = input.run ? FLIGHT_FAST_CLIMB_MPS : FLIGHT_CLIMB_MPS;
    const dAlt = ascend * climbSpeed * dt;

    // Apply climb first so climbing immediately clears nearby roofs.
    if (dAlt > 0) {
      if (alt + dAlt >= this.ceiling) {
        alt = this.ceiling;
        limits.add('ceiling');
      } else {
        alt += dAlt;
      }
    }

    // Horizontal motion with sliding building collisions and hard sample bounds.
    if (fwd || side) {
      const speed = input.run ? FLIGHT_FAST_SPEED_MPS : FLIGHT_SPEED_MPS;
      const h = (this.pose.heading * Math.PI) / 180;
      let de = (Math.sin(h) * fwd + Math.cos(h) * side) * speed * dt;
      let dn = (Math.cos(h) * fwd - Math.sin(h) * side) * speed * dt;
      const len = Math.hypot(de, dn);
      const maxLen = speed * dt;
      if (len > maxLen) {
        de *= maxLen / len;
        dn *= maxLen / len;
      }
      const steps = Math.max(1, Math.ceil(Math.hypot(de, dn) / FLIGHT_SUBSTEP_M));
      const se = de / steps;
      const sn = dn / steps;
      const b = this.bounds;
      for (let i = 0; i < steps; i += 1) {
        let te = e + se;
        let tn = n + sn;
        if (te < b.minE + FLIGHT_EDGE_MARGIN_M) { te = b.minE + FLIGHT_EDGE_MARGIN_M; limits.add('west'); }
        if (te > b.maxE - FLIGHT_EDGE_MARGIN_M) { te = b.maxE - FLIGHT_EDGE_MARGIN_M; limits.add('east'); }
        if (tn < b.minN + FLIGHT_EDGE_MARGIN_M) { tn = b.minN + FLIGHT_EDGE_MARGIN_M; limits.add('south'); }
        if (tn > b.maxN - FLIGHT_EDGE_MARGIN_M) { tn = b.maxN - FLIGHT_EDGE_MARGIN_M; limits.add('north'); }

        if (this.isHorizontallyClear(te, tn, alt)) {
          e = te;
          n = tn;
        } else if (this.isHorizontallyClear(te, n, alt)) {
          e = te;
          blocked = true;
        } else if (this.isHorizontallyClear(e, tn, alt)) {
          n = tn;
          blocked = true;
        } else {
          blocked = true;
          break;
        }
        // Follow rising terrain without changing the clearance at kerbs.
        const floor = this.minAltitudeAt(e, n);
        if (alt < floor.minAlt) {
          alt = floor.minAlt;
        }
      }
    }

    // Apply descent after horizontal step, stopping cleanly at roof or ground/planting clearance.
    if (dAlt < 0) {
      const floor = this.minAltitudeAt(e, n);
      if (alt + dAlt <= floor.minAlt) {
        alt = floor.minAlt;
        limits.add(floor.kind);
      } else {
        alt += dAlt;
      }
    } else {
      const floor = this.minAltitudeAt(e, n);
      if (alt < floor.minAlt) alt = floor.minAlt;
      if (alt > this.ceiling) {
        alt = this.ceiling;
        limits.add('ceiling');
      }
    }

    this.pose = { ...this.pose, e, n, alt };
    const moved = Math.hypot(e - startE, n - startN, alt - startAlt);
    return { moved, limits: [...limits], blocked };
  }

  /**
   * Finds the nearest safe street point inside the sample for landing in Walk mode,
   * preserving heading and reporting whether repositioning was needed.
   */
  planLanding(walk: WalkModel, fromPose: Pick<FlightPose, 'e' | 'n' | 'heading' | 'pitch'> = this.pose): LandingTarget {
    const heading = wrapHeading(fromPose.heading);
    const pitch = landingPitch(fromPose.pitch);
    const { e, n } = fromPose;

    const directRoad = this.roadUnder(e, n);
    if (directRoad && walk.insideWalkable(e, n) && walk.isFree(e, n)) {
      const ground = walk.groundAt(e, n);
      return {
        e,
        n,
        ground,
        eye: ground + EYE_HEIGHT_M,
        heading,
        pitch,
        roadLabel: directRoad.label,
        repositioned: false,
        distance: 0,
        reason: 'direct',
      };
    }

    const b = this.bounds;
    const minE = b.minE + EDGE_MARGIN_M;
    const maxE = b.maxE - EDGE_MARGIN_M;
    const minN = b.minN + EDGE_MARGIN_M;
    const maxN = b.maxN - EDGE_MARGIN_M;

    const overBuilding = !walk.isFree(e, n)
      || this.solids.some((s) => pointInRing(e, n, s.ring));
    const nearEdge = e - b.minE < EDGE_NEAR_M || b.maxE - e < EDGE_NEAR_M
      || n - b.minN < EDGE_NEAR_M || b.maxN - n < EDGE_NEAR_M;
    const reason: LandingReason = overBuilding ? 'building' : nearEdge ? 'edge' : 'off-road';

    let bestE = 0;
    let bestN = 0;
    let bestRoadLabel = '';
    let bestDist = Infinity;

    const consider = (ce: number, cn: number, label: string) => {
      const dist = Math.hypot(ce - e, cn - n);
      if (dist < bestDist && walk.insideWalkable(ce, cn) && walk.isFree(ce, cn)) {
        bestDist = dist;
        bestE = ce;
        bestN = cn;
        bestRoadLabel = label;
      }
    };

    for (const road of this.roads) {
      for (let i = 1; i < road.path.length; i += 1) {
        const clipped = clipSegmentToBox(road.path[i - 1]!, road.path[i]!, minE, maxE, minN, maxN);
        if (!clipped) continue;
        const [a, c] = clipped;
        const [ce, cn] = closestPointOnSegment(e, n, a, c);
        if (walk.insideWalkable(ce, cn) && walk.isFree(ce, cn)) {
          consider(ce, cn, road.label);
        } else {
          // Defensive fallback if a segment endpoint is close to a footprint.
          const segLen = Math.hypot(c[0] - a[0], c[1] - a[1]);
          const samples = Math.max(2, Math.ceil(segLen));
          for (let k = 0; k <= samples; k += 1) {
            const se = a[0] + ((c[0] - a[0]) * k) / samples;
            const sn = a[1] + ((c[1] - a[1]) * k) / samples;
            consider(se, sn, road.label);
          }
        }
      }
    }

    if (Number.isFinite(bestDist)) {
      const ground = walk.groundAt(bestE, bestN);
      return {
        e: bestE,
        n: bestN,
        ground,
        eye: ground + EYE_HEIGHT_M,
        heading,
        pitch,
        roadLabel: bestRoadLabel,
        repositioned: true,
        distance: bestDist,
        reason,
      };
    }

    return this.startLanding(walk, fromPose);
  }

  /** Recheck the final placement and report the actual destination to the visitor. */
  completeLanding(walk: WalkModel, target: LandingTarget): LandingTarget {
    if (walk.teleport(target.e, target.n, target.heading, target.pitch)) return target;
    const fallback = this.startLanding(walk, { ...this.pose, heading: target.heading, pitch: target.pitch });
    walk.reset();
    const start = walk.getPose();
    walk.look(fallback.heading - start.heading, fallback.pitch - start.pitch);
    return fallback;
  }

  private startLanding(walk: WalkModel, from: Pick<FlightPose, 'e' | 'n' | 'heading' | 'pitch'>): LandingTarget {
    const start = walk.getStart();
    const startGround = walk.groundAt(start.e, start.n);
    return {
      e: start.e,
      n: start.n,
      ground: startGround,
      eye: startGround + EYE_HEIGHT_M,
      heading: wrapHeading(from.heading),
      pitch: landingPitch(from.pitch),
      roadLabel: this.roadUnder(start.e, start.n)?.label ?? 'the starting street',
      repositioned: true,
      distance: Math.hypot(start.e - from.e, start.n - from.n),
      reason: 'fallback',
    };
  }
}
