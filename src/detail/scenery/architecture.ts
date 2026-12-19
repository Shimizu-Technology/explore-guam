import { clipToRect, decodeLabels, smoothLabels } from '../roofGrid';
import { BufferAttribute, BufferGeometry, Color, ShapeUtils, Vector2 } from 'three';
import type { DetailBuilding, EN, MeasuredRoof } from '../types';
import { epsg8693ToLocal, type LocalOrigin } from '../../graphics/threeRenderer';
import { distanceToPath, distanceToSegment, pointInRing } from '../walkModel';
import { hash } from './random';

/**
 * Illustrative low-rise architecture fitted to the mapped solids.
 *
 * Every wall stands on the footprint ring and nothing rises above the solid's
 * estimated top, so the collision prism, the roof height used for flight and the
 * walkable streets are unchanged. Eaves and window hoods project at most
 * {@link MAX_PROJECTION_M} beyond the ring (window glass 3 cm) and, beyond 5 cm,
 * only from {@link MIN_PROJECTION_HEIGHT_M} above the floor: never at head height.
 */

/** Storey height and parapet used by the data preparation (docs/DETAIL_DATA.md). */
export const STOREY_M = 3.2;
export const PARAPET_M = 0.4;
/** Furthest any roof or window detail reaches outside the footprint (an eave corner), in metres. */
export const MAX_PROJECTION_M = 0.42;
/** Lowest height above the floor at which anything projects outside the footprint. */
export const MIN_PROJECTION_HEIGHT_M = 2.2;

const EAVE_OVERHANG_M = 0.18;
const GABLE_END_OVERHANG_M = 0.1;
const HOOD_DEPTH_M = 0.3;
const ROOF_PITCH = Math.tan((24 * Math.PI) / 180);
const MIN_EAVE_ABOVE_FLOOR_M = 2.7;
const PARAPET_INSET_M = 0.22;
const DECK_BELOW_TOP_M = 0.9;

const WALLS = ['#efe3c8', '#f2d8b8', '#e9c9a6', '#dfe6d8', '#f0e9de', '#e8cfc2', '#d8e3e6', '#f3e2a9', '#e6d3b3'];
const FLAT_ROOFS = ['#d6d3ca', '#e9e7e1', '#c9c5ba', '#dcd8cd'];
const PITCHED_ROOFS = ['#a4553f', '#6f8d7a', '#7c8a96', '#8b5a44', '#b0684c', '#5f7f8f'];
/** Neutral illustrative finishes for corridor structures (no randomized colours or invented fittings). */
const CORRIDOR_WALL = '#e6dfd3';
const CORRIDOR_FLAT_ROOF = '#cbc6bb';
const CORRIDOR_PITCHED_ROOF = '#9b968c';
const PLINTH = new Color('#9d988c');
const GLASS = new Color('#2f3d45');
const FRAME = new Color('#f4f1ea');
const TANK = new Color('#3d4b55');
const SOLAR = new Color('#233a5c');
const UNIT = new Color('#c4c6c2');

type V3 = readonly [number, number, number];

/** A rectangle in E/N: centre, unit long axis u, half length a (along u) and half width b. */
export interface RoofRect {
  readonly ce: number;
  readonly cn: number;
  readonly ue: number;
  readonly un: number;
  readonly a: number;
  readonly b: number;
}

export type RoofKind = 'flat' | 'hip' | 'gable' | 'measured';

export interface BuildingPlan {
  readonly kind: RoofKind;
  /** Floor level: highest ground under the footprint. */
  readonly floor: number;
  /** Top of the walls (eave for pitched roofs, parapet for flat roofs). */
  readonly wallTop: number;
  /** Highest point of the roof and its fittings: never above the solid's top. */
  readonly roofTop: number;
  readonly rects: readonly RoofRect[];
  readonly wall: string;
  readonly roof: string;
  readonly fitting: 'none' | 'tank' | 'solar' | 'unit';
}

function signedArea(ring: readonly EN[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, y0] = ring[i]!;
    const [x1, y1] = ring[(i + 1) % ring.length]!;
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** True when every corner is within a few degrees of a right angle. */
function orthogonal(ring: readonly EN[]): boolean {
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[(i + ring.length - 1) % ring.length]!;
    const c = ring[i]!;
    const n = ring[(i + 1) % ring.length]!;
    const ax = c[0] - p[0];
    const ay = c[1] - p[1];
    const bx = n[0] - c[0];
    const by = n[1] - c[1];
    const cos = (ax * bx + ay * by) / ((Math.hypot(ax, ay) * Math.hypot(bx, by)) || 1);
    if (Math.abs(cos) > 0.12) return false;
  }
  return true;
}

function rectFrom(ue: number, un: number, u0: number, u1: number, v0: number, v1: number): RoofRect {
  const cu = (u0 + u1) / 2;
  const cv = (v0 + v1) / 2;
  let a = (u1 - u0) / 2;
  let b = (v1 - v0) / 2;
  let ax = [ue, un] as const;
  if (b > a) {
    [a, b] = [b, a];
    ax = [-un, ue] as const;
  }
  return { ce: cu * ue - cv * un, cn: cu * un + cv * ue, ue: ax[0], un: ax[1], a, b };
}

/** Rectangles whose union is the footprint (one for a rectangle, two overlapping arms for an L), or none. */
export function roofRects(ring: readonly EN[]): RoofRect[] {
  if ((ring.length !== 4 && ring.length !== 6) || !orthogonal(ring)) return [];
  const [p0, p1] = [ring[0]!, ring[1]!];
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
  const ue = (p1[0] - p0[0]) / len;
  const un = (p1[1] - p0[1]) / len;
  // Local frame: u along the first edge, v to its left.
  const uv = ring.map(([e, n]) => [e * ue + n * un, -e * un + n * ue] as const);
  const us = uv.map((p) => p[0]);
  const vs = uv.map((p) => p[1]);
  const u0 = Math.min(...us);
  const u1 = Math.max(...us);
  const v0 = Math.min(...vs);
  const v1 = Math.max(...vs);
  if (ring.length === 4) return fitsRing([rectFrom(ue, un, u0, u1, v0, v1)], ring);
  // L shape: the bounding-box corner not on the ring is the notch, the vertex
  // nearest it (not on the box) is the reflex corner.
  // Outlines are rounded to 0.1 m, so corners can sit up to about 0.14 m off square.
  const tol = 0.15;
  const onBox = (u: number, v: number) => (Math.abs(u - u0) < tol || Math.abs(u - u1) < tol) && (Math.abs(v - v0) < tol || Math.abs(v - v1) < tol);
  const corners = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]] as const;
  const notch = corners.find(([u, v]) => !uv.some((p) => Math.abs(p[0] - u) < tol && Math.abs(p[1] - v) < tol));
  const reflex = uv.find((p) => !onBox(p[0], p[1]) && Math.abs(p[0] - u0) > tol && Math.abs(p[0] - u1) > tol && Math.abs(p[1] - v0) > tol && Math.abs(p[1] - v1) > tol);
  if (!notch || !reflex) return [];
  const [nu, nv] = notch;
  const [ru, rv] = reflex;
  // Arm A spans the full u range on the side away from the notch in v; arm B the full v range.
  const armA = nv === v0 ? rectFrom(ue, un, u0, u1, rv, v1) : rectFrom(ue, un, u0, u1, v0, rv);
  const armB = nu === u0 ? rectFrom(ue, un, ru, u1, v0, v1) : rectFrom(ue, un, u0, ru, v0, v1);
  if (armA.b < 1 || armB.b < 1) return [];
  return fitsRing([armA, armB], ring);
}

/** Keeps the rectangles only if their corners lie on or inside the ring (within 15 cm). */
function fitsRing(rects: RoofRect[], ring: readonly EN[]): RoofRect[] {
  for (const r of rects) {
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const e = r.ce + r.ue * r.a * su - r.un * r.b * sv;
      const n = r.cn + r.un * r.a * su + r.ue * r.b * sv;
      if (!pointInRing(e, n, ring) && distToRing(e, n, ring) > 0.15) return [];
    }
  }
  return rects;
}

/** Chooses the architectural form of a building from its measured roof or illustrative fallback. */
export function planBuilding(b: DetailBuilding, index: number): BuildingPlan {
  const floor = b.top - b.storeys * STOREY_M - PARAPET_M;
  if (b.roof?.status === 'measured') {
    return {
      kind: 'measured',
      floor,
      wallTop: b.top,
      roofTop: b.top,
      rects: [],
      wall: CORRIDOR_WALL,
      roof: b.roof.pitched ? CORRIDOR_PITCHED_ROOF : CORRIDOR_FLAT_ROOF,
      fitting: 'none',
    };
  }
  if (b.roof?.status === 'estimate') {
    return {
      kind: 'flat',
      floor,
      wallTop: b.top,
      roofTop: b.top,
      rects: [],
      wall: CORRIDOR_WALL,
      roof: CORRIDOR_FLAT_ROOF,
      fitting: 'none',
    };
  }
  const wall = WALLS[Math.floor(hash(index * 3 + 7) * WALLS.length)]!;
  const rects = b.area < 600 ? roofRects(b.ring) : [];
  const pick = hash(index * 5 + 11);
  if (rects.length && pick < 0.72) {
    const minHalf = Math.min(...rects.map((r) => r.b));
    const eave = Math.max(floor + MIN_EAVE_ABOVE_FLOOR_M, b.top - minHalf * ROOF_PITCH);
    if (b.top - eave >= 0.45) {
      return {
        kind: hash(index * 7 + 3) < 0.62 ? 'hip' : 'gable',
        floor,
        wallTop: eave,
        roofTop: b.top,
        rects,
        wall,
        roof: PITCHED_ROOFS[Math.floor(hash(index * 11 + 5) * PITCHED_ROOFS.length)]!,
        fitting: 'none',
      };
    }
  }
  const f = hash(index * 13 + 17);
  return {
    kind: 'flat',
    floor,
    wallTop: b.top,
    roofTop: b.top,
    rects: [],
    wall,
    roof: FLAT_ROOFS[Math.floor(hash(index * 17 + 19) * FLAT_ROOFS.length)]!,
    fitting: b.area >= 600 ? 'unit' : f < 0.35 ? 'tank' : f < 0.55 ? 'solar' : f < 0.7 ? 'unit' : 'none',
  };
}

/** Polygon inset by `d` (mitred), or null when the result is degenerate. */
export function insetRing(ring: readonly EN[], d: number): EN[] | null {
  const ccw = signedArea(ring) > 0;
  const n = ring.length;
  const out: EN[] = [];
  for (let i = 0; i < n; i += 1) {
    const p = ring[(i + n - 1) % n]!;
    const c = ring[i]!;
    const q = ring[(i + 1) % n]!;
    const inward = (a: EN, b: EN): [number, number] => {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1;
      return ccw ? [-dy / l, dx / l] : [dy / l, -dx / l];
    };
    const n0 = inward(p, c);
    const n1 = inward(c, q);
    const bx = n0[0] + n1[0];
    const by = n0[1] + n1[1];
    const bl = Math.hypot(bx, by);
    if (bl < 0.2) return null;
    const scale = d / ((bx * n1[0] + by * n1[1]) / bl) / bl;
    if (!Number.isFinite(scale) || Math.abs(scale * bl) > d * 4) return null;
    out.push([c[0] + bx * scale, c[1] + by * scale]);
  }
  const a0 = signedArea(ring);
  const a1 = signedArea(out);
  if (Math.sign(a0) !== Math.sign(a1) || Math.abs(a1) < Math.abs(a0) * 0.3) return null;
  return out;
}

class Builder {
  readonly pos: number[] = [];
  readonly col: number[] = [];
  readonly uv: number[] = [];
  // One range per footprint, including empty soffit ranges. A single material
  // keeps the batch in one draw call while retaining building boundaries.
  readonly ends: number[] = [];
  private readonly flatUv: readonly [number, number];
  private textured = false;
  private uvOffU = 0;
  private uvOffV = 0;

  constructor(flatUv: readonly [number, number] = [0.5, 0.5]) {
    this.flatUv = flatUv;
  }

  setTextured(on: boolean, offU = 0, offV = 0): void {
    this.textured = on;
    this.uvOffU = offU;
    this.uvOffV = offV;
  }

  finishBuilding(): void {
    this.ends.push(this.pos.length / 3);
  }

  private pushUv(p: V3, facing: V3, useTexture: boolean): void {
    if (!useTexture) {
      this.uv.push(this.flatUv[0], this.flatUv[1]);
      return;
    }
    if (Math.abs(facing[1]) > 0.5) {
      this.uv.push(p[0] / 4.2 + this.uvOffU, p[2] / 4.2 + this.uvOffV);
      return;
    }
    const hLen = Math.hypot(facing[0], facing[2]) || 1;
    const tx = -facing[2] / hLen;
    const tz = facing[0] / hLen;
    this.uv.push((p[0] * tx + p[2] * tz) / 3.4 + this.uvOffU, p[1] / 3.4 + this.uvOffV);
  }

  /** Triangle wound so its face normal points along `facing` (local x, y, z). */
  tri(a: V3, b: V3, c: V3, color: Color, facing: V3, flat = false): void {
    this.triCols(a, b, c, color, color, color, facing, flat);
  }

  triCols(a: V3, b: V3, c: V3, ca: Color, cb: Color, cc: Color, facing: V3, flat = false): void {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const flip = nx * facing[0] + ny * facing[1] + nz * facing[2] < 0;
    const p1 = flip ? c : b;
    const p2 = flip ? b : c;
    const c1 = flip ? cc : cb;
    const c2 = flip ? cb : cc;
    this.pos.push(...a, ...p1, ...p2);
    this.col.push(ca.r, ca.g, ca.b, c1.r, c1.g, c1.b, c2.r, c2.g, c2.b);
    const useTex = this.textured && !flat;
    this.pushUv(a, facing, useTex);
    this.pushUv(p1, facing, useTex);
    this.pushUv(p2, facing, useTex);
  }

  quad(a: V3, b: V3, c: V3, d: V3, color: Color, facing: V3, flat = false): void {
    this.tri(a, b, c, color, facing, flat);
    this.tri(a, c, d, color, facing, flat);
  }

  quadGrad(a: V3, b: V3, c: V3, d: V3, bottomColor: Color, topColor: Color, facing: V3, flat = false): void {
    this.triCols(a, b, c, bottomColor, bottomColor, topColor, facing, flat);
    this.triCols(a, c, d, bottomColor, topColor, topColor, facing, flat);
  }

  geometry(): BufferGeometry {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    geom.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    geom.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    let start = 0;
    for (const end of this.ends) {
      geom.addGroup(start, end - start, 0);
      start = end;
    }
    geom.computeVertexNormals();
    return geom;
  }
}

const UP: V3 = [0, 1, 0];
const DOWN: V3 = [0, -1, 0];

export interface ArchitectureOptions {
  /** Height of the drawn ground at (e, n), used to sink wall bottoms below it. */
  readonly groundAt: (e: number, n: number) => number;
  /** Fewer details for software rendering. */
  readonly lite?: boolean;
  /** Neutral flat UV texel for outside-corridor illustrative buildings. */
  readonly concreteFlatUv?: readonly [number, number];
}

export interface BuildingGeometries {
  /** Walls, roofs and fittings: every horizontal face points up. */
  readonly buildings: BufferGeometry;
  /** Downward faces under eaves and window hoods, seen from the street. */
  readonly undersides: BufferGeometry;
}

/** All buildings as two batched, vertex-coloured meshes. */
export function buildingsGeometry(frame: LocalOrigin, buildings: readonly DetailBuilding[], opts: ArchitectureOptions): BuildingGeometries {
  const out = new Builder(opts.concreteFlatUv);
  const under = new Builder(opts.concreteFlatUv);
  const L = (e: number, n: number, h: number): V3 => epsg8693ToLocal(e, n, h, frame);
  const c = new Color();
  const cBot = new Color();
  const cTop = new Color();
  const plinthBot = PLINTH.clone().multiplyScalar(0.84);
  const plinthTopCol = PLINTH.clone().multiplyScalar(0.98);
  buildings.forEach((b, bi) => {
    const plan = planBuilding(b, bi);
    const corridor = Boolean(b.roof);
    out.setTextured(corridor, hash(bi * 29 + 1) * 3, hash(bi * 43 + 7) * 3);
    under.setTextured(false);
    const wall = new Color(plan.wall);
    const roof = new Color(plan.roof);
    const ring = b.ring;
    const ccw = signedArea(ring) > 0;
    const bottomAt = (e: number, n: number) => Math.min(b.base, opts.groundAt(e, n) - 0.6);

    if (b.roof?.status === 'measured') {
      measuredBuilding(out, L, b, bi, b.roof, wall, bottomAt, opts);
      out.finishBuilding();
      under.finishBuilding();
      return;
    }

    const plinthTop = plan.floor + 0.3;

    // Walls with a concrete plinth showing wherever the ground falls away.
    for (let i = 0; i < ring.length; i += 1) {
      const [e0, n0] = ring[i]!;
      const [e1, n1] = ring[(i + 1) % ring.length]!;
      const len = Math.hypot(e1 - e0, n1 - n0);
      if (len < 1e-3) continue;
      const oe = (ccw ? n1 - n0 : n0 - n1) / len;
      const on = (ccw ? e0 - e1 : e1 - e0) / len;
      const out3: V3 = [oe, 0, -on];
      const b0 = bottomAt(e0, n0);
      const b1 = bottomAt(e1, n1);
      if (corridor) {
        out.quadGrad(L(e0, n0, b0), L(e1, n1, b1), L(e1, n1, plinthTop), L(e0, n0, plinthTop), plinthBot, plinthTopCol, out3);
      } else {
        out.quad(L(e0, n0, b0), L(e1, n1, b1), L(e1, n1, plinthTop), L(e0, n0, plinthTop), PLINTH, out3);
      }
      const shade = 0.96 + 0.04 * hash(bi * 31 + i);
      c.copy(wall).multiplyScalar(shade);
      if (corridor) {
        cBot.copy(c).multiplyScalar(0.91);
        cTop.copy(c).multiplyScalar(0.95);
        out.quadGrad(L(e0, n0, plinthTop), L(e1, n1, plinthTop), L(e1, n1, plan.wallTop), L(e0, n0, plan.wallTop), cBot, cTop, out3);
      } else {
        out.quad(L(e0, n0, plinthTop), L(e1, n1, plinthTop), L(e1, n1, plan.wallTop), L(e0, n0, plan.wallTop), c, out3);
      }
      windowsOnWall(out, under, L, b, bi, i, plan, [e0, n0], [e1, n1], [oe, on], wall, opts);
    }

    if (plan.kind === 'flat') flatRoof(out, L, b, bi, plan, roof, wall, opts);
    else for (const r of plan.rects) pitchedRoof(out, under, L, r, plan, roof, wall);
    out.finishBuilding();
    under.finishBuilding();
  });
  return { buildings: out.geometry(), undersides: under.geometry() };
}

/** Intervals of y in [yLo, yHi] along x = xLine that lie inside `ring`. */
function clipVerticalSegmentToRing(xLine: number, yLo: number, yHi: number, ring: readonly EN[]): [number, number][] {
  const ys: number[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[(i + 1) % ring.length]!;
    if ((ax <= xLine && bx > xLine) || (bx <= xLine && ax > xLine)) {
      const t = (xLine - ax) / (bx - ax);
      ys.push(ay + (by - ay) * t);
    }
  }
  ys.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < ys.length; i += 2) {
    const lo = Math.max(yLo, ys[i]!);
    const hi = Math.min(yHi, ys[i + 1]!);
    if (hi - lo > 1e-4) out.push([lo, hi]);
  }
  return out;
}

/** Intervals of x in [xLo, xHi] along y = yLine that lie inside `ring`. */
function clipHorizontalSegmentToRing(yLine: number, xLo: number, xHi: number, ring: readonly EN[]): [number, number][] {
  const xs: number[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[(i + 1) % ring.length]!;
    if ((ay <= yLine && by > yLine) || (by <= yLine && ay > yLine)) {
      const t = (yLine - ay) / (by - ay);
      xs.push(ax + (bx - ax) * t);
    }
  }
  xs.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const lo = Math.max(xLo, xs[i]!);
    const hi = Math.min(xHi, xs[i + 1]!);
    if (hi - lo > 1e-4) out.push([lo, hi]);
  }
  return out;
}

/** Emits a closed vertical riser wall between two facets along 2D segment (e0,n0)->(e1,n1). */
function emitStepWall(
  out: Builder,
  L: (e: number, n: number, h: number) => V3,
  e0: number,
  n0: number,
  e1: number,
  n1: number,
  z1a: number,
  z1b: number,
  z2a: number,
  z2b: number,
  normal1to2: V3,
  color: Color,
): void {
  const da = z1a - z2a;
  const db = z1b - z2b;
  if (Math.abs(da) < 1e-4 && Math.abs(db) < 1e-4) return;
  const normal2to1: V3 = [-normal1to2[0], 0, -normal1to2[2]];
  if (da * db >= 0) {
    const facing = da + db >= 0 ? normal1to2 : normal2to1;
    const loA = Math.min(z1a, z2a);
    const hiA = Math.max(z1a, z2a);
    const loB = Math.min(z1b, z2b);
    const hiB = Math.max(z1b, z2b);
    out.quad(L(e0, n0, loA), L(e1, n1, loB), L(e1, n1, hiB), L(e0, n0, hiA), color, facing);
    return;
  }
  // Planes cross along the segment: emit two closed triangles meeting at the crossing.
  const t = da / (da - db);
  const em = e0 + (e1 - e0) * t;
  const nm = n0 + (n1 - n0) * t;
  const zm = z1a + (z1b - z1a) * t;
  const pm = L(em, nm, zm);
  if (Math.abs(da) >= 1e-4) {
    out.tri(L(e0, n0, Math.min(z1a, z2a)), pm, L(e0, n0, Math.max(z1a, z2a)), color, da > 0 ? normal1to2 : normal2to1);
  }
  if (Math.abs(db) >= 1e-4) {
    out.tri(L(e1, n1, Math.min(z1b, z2b)), pm, L(e1, n1, Math.max(z1b, z2b)), color, db > 0 ? normal1to2 : normal2to1);
  }
}

/**
 * Watertight measured corridor building: outer walls follow the exact canonical
 * outline up to the measured roof edge, multi-facet roofs triangulate each facet
 * region clipped to the outline, and every height step between facets is closed.
 * Identical roof profile in both full and lite graphics modes.
 */
function measuredBuilding(
  out: Builder,
  L: (e: number, n: number, h: number) => V3,
  b: DetailBuilding,
  bi: number,
  measured: MeasuredRoof,
  wall: Color,
  bottomAt: (e: number, n: number) => number,
  opts: ArchitectureOptions,
): void {
  const ring = b.ring;
  const ccw = signedArea(ring) > 0;
  const [ox, oy] = measured.origin;
  const { facets, grid } = measured;
  const { e0, n0, cell, cols, rows } = grid;
  const labels = smoothLabels(decodeLabels(grid.labels, cols, rows), cols, rows);
  const roofBase = new Color(measured.pitched ? CORRIDOR_PITCHED_ROOF : CORRIDOR_FLAT_ROOF);
  const facetColors = facets.map((_facet, k) => {
    const shade = 0.97 + 0.03 * hash(bi * 17 + k * 7 + 3);
    return roofBase.clone().multiplyScalar(shade);
  });
  const evalFacet = (k: number, e: number, n: number): number => {
    const [a, bf, c] = facets[k]!;
    return Math.min(b.top, a * (e - ox) + bf * (n - oy) + c);
  };
  const stepWallColor = wall.clone().multiplyScalar(0.93);
  const groundMax = Math.max(...ring.map(([e, n]) => opts.groundAt(e, n)));

  // Collect perimeter wall sub-segments (split at grid crossings for multi-facet roofs)
  // so every outer wall meets the roof edge with zero gaps.
  interface WallSeg {
    readonly ea: number;
    readonly na: number;
    readonly eb: number;
    readonly nb: number;
    readonly za: number;
    readonly zb: number;
    readonly oe: number;
    readonly on: number;
    readonly wi: number;
  }
  const wallSegs: WallSeg[] = [];
  let minEdgeZ = Infinity;

  for (let i = 0; i < ring.length; i += 1) {
    const [ae, an] = ring[i]!;
    const [be, bn] = ring[(i + 1) % ring.length]!;
    const de = be - ae;
    const dn = bn - an;
    const len = Math.hypot(de, dn);
    if (len < 1e-3) continue;
    const oe = (ccw ? dn : -dn) / len;
    const on = (ccw ? -de : de) / len;
    if (facets.length === 1) {
      const za = evalFacet(0, ae, an);
      const zb = evalFacet(0, be, bn);
      minEdgeZ = Math.min(minEdgeZ, za, zb);
      wallSegs.push({ ea: ae, na: an, eb: be, nb: bn, za, zb, oe, on, wi: i });
      continue;
    }
    const ts: number[] = [0, 1];
    if (Math.abs(de) > 1e-9) {
      const cLo = Math.max(0, Math.floor((Math.min(ae, be) - e0) / cell));
      const cHi = Math.min(cols, Math.ceil((Math.max(ae, be) - e0) / cell));
      for (let col = cLo; col <= cHi; col += 1) {
        const t = (e0 + col * cell - ae) / de;
        if (t > 1e-7 && t < 1 - 1e-7) ts.push(t);
      }
    }
    if (Math.abs(dn) > 1e-9) {
      const rLo = Math.max(0, Math.floor((Math.min(an, bn) - n0) / cell));
      const rHi = Math.min(rows, Math.ceil((Math.max(an, bn) - n0) / cell));
      for (let row = rLo; row <= rHi; row += 1) {
        const t = (n0 + row * cell - an) / dn;
        if (t > 1e-7 && t < 1 - 1e-7) ts.push(t);
      }
    }
    ts.sort((a, bVal) => a - bVal);
    // Deduplicate near-equal t values and merge consecutive sub-segments with the same facet.
    const runs: { t0: number; t1: number; k: number }[] = [];
    for (let s = 0; s + 1 < ts.length; s += 1) {
      const t0 = ts[s]!;
      const t1 = ts[s + 1]!;
      if (t1 - t0 < 1e-6) continue;
      const tm = 0.5 * (t0 + t1);
      // Nudge slightly inward so edges lying on a grid line pick the interior cell.
      const em = ae + de * tm - oe * 1e-5;
      const nm = an + dn * tm - on * 1e-5;
      const col = Math.max(0, Math.min(cols - 1, Math.floor((em - e0) / cell)));
      const row = Math.max(0, Math.min(rows - 1, Math.floor((nm - n0) / cell)));
      const k = labels[row * cols + col]!;
      const prev = runs[runs.length - 1];
      if (prev && prev.k === k) prev.t1 = t1;
      else runs.push({ t0, t1, k });
    }
    for (const run of runs) {
      const ea = ae + de * run.t0;
      const na = an + dn * run.t0;
      const eb = ae + de * run.t1;
      const nb = an + dn * run.t1;
      const za = evalFacet(run.k, ea, na);
      const zb = evalFacet(run.k, eb, nb);
      minEdgeZ = Math.min(minEdgeZ, za, zb);
      wallSegs.push({ ea, na, eb, nb, za, zb, oe, on, wi: i });
    }
  }

  const floor = Math.min(groundMax, minEdgeZ - 2.3);
  const plinthTop = Math.min(floor + 0.3, minEdgeZ - 0.4);
  const wallColor = new Color();
  const wallBot = new Color();
  const wallTopCol = new Color();
  const plinthBot = PLINTH.clone().multiplyScalar(0.84);
  const plinthTopCol = PLINTH.clone().multiplyScalar(0.98);
  const frameColor = FRAME.clone().lerp(wall, 0.3);
  const glassBot = new Color('#2b3840');
  const glassTop = new Color('#475c68');

  for (const seg of wallSegs) {
    const out3: V3 = [seg.oe, 0, -seg.on];
    const b0 = bottomAt(seg.ea, seg.na);
    const b1 = bottomAt(seg.eb, seg.nb);
    const p0 = Math.max(b0 + 0.05, Math.min(plinthTop, seg.za - 0.05));
    const p1 = Math.max(b1 + 0.05, Math.min(plinthTop, seg.zb - 0.05));
    out.quadGrad(L(seg.ea, seg.na, b0), L(seg.eb, seg.nb, b1), L(seg.eb, seg.nb, p1), L(seg.ea, seg.na, p0), plinthBot, plinthTopCol, out3);
    const shade = 0.96 + 0.04 * hash(bi * 31 + seg.wi);
    wallColor.copy(wall).multiplyScalar(shade);
    wallBot.copy(wallColor).multiplyScalar(0.91);
    wallTopCol.copy(wallColor).multiplyScalar(0.95);
    out.quadGrad(L(seg.ea, seg.na, p0), L(seg.eb, seg.nb, p1), L(seg.eb, seg.nb, seg.zb), L(seg.ea, seg.na, seg.za), wallBot, wallTopCol, out3);

    // Subtle generic windows (no hoods or projections beyond 3 cm glass/frame) when wall height allows.
    const len = Math.hypot(seg.eb - seg.ea, seg.nb - seg.na);
    const minTop = Math.min(seg.za, seg.zb);
    const sill = floor + 0.95;
    const head = sill + 1.1;
    if (len >= 2.8 && head <= minTop - 0.35) {
      const te = (seg.eb - seg.ea) / len;
      const tn = (seg.nb - seg.na) / len;
      const count = Math.min(opts.lite ? 3 : 6, Math.max(1, Math.floor((len - 0.6) / 3.2)));
      const width = 1.0 + hash(bi * 23 + seg.wi) * 0.4;
      for (let k = 0; k < count; k += 1) {
        if (hash(bi * 97 + seg.wi * 13 + k * 7) < 0.22) continue;
        const centre = (len * (k + 0.5)) / count;
        const half = Math.min(width / 2, len / count / 2 - 0.35);
        if (half < 0.35) continue;
        const ea = seg.ea + te * (centre - half);
        const na = seg.na + tn * (centre - half);
        const eb = seg.ea + te * (centre + half);
        const nb = seg.na + tn * (centre + half);
        if (Math.max(opts.groundAt(ea, na), opts.groundAt(eb, nb)) > sill - 0.25) continue;
        const at = (e: number, n: number, h: number, off: number) => L(e + seg.oe * off, n + seg.on * off, h);
        const f = 0.07;
        out.quad(at(ea - te * f, na - tn * f, sill - f, 0.015), at(eb + te * f, nb + tn * f, sill - f, 0.015),
          at(eb + te * f, nb + tn * f, head + f, 0.015), at(ea - te * f, na - tn * f, head + f, 0.015), frameColor, out3, true);
        out.quadGrad(at(ea, na, sill, 0.03), at(eb, nb, sill, 0.03), at(eb, nb, head, 0.03), at(ea, na, head, 0.03), glassBot, glassTop, out3, true);
      }
    }
  }

  // Roof surface
  const tris = triangulate(ring);
  if (facets.length === 1) {
    const roofCol = facetColors[0]!;
    for (const [ia, ib, ic] of tris) {
      const a = ring[ia!]!;
      const cPt = ring[ib!]!;
      const d = ring[ic!]!;
      out.tri(
        L(a[0], a[1], evalFacet(0, a[0], a[1])),
        L(cPt[0], cPt[1], evalFacet(0, cPt[0], cPt[1])),
        L(d[0], d[1], evalFacet(0, d[0], d[1])),
        roofCol,
        UP,
      );
    }
    return;
  }

  // Precompute 2D bounding boxes for each footprint triangle.
  const triBoxes = tris.map(([ia, ib, ic]) => {
    const a = ring[ia!]!;
    const cPt = ring[ib!]!;
    const d = ring[ic!]!;
    return {
      pts: [a, cPt, d] as readonly EN[],
      minE: Math.min(a[0], cPt[0], d[0]),
      maxE: Math.max(a[0], cPt[0], d[0]),
      minN: Math.min(a[1], cPt[1], d[1]),
      maxN: Math.max(a[1], cPt[1], d[1]),
    };
  });

  // 1. Emit roof triangles by clipping each footprint triangle against each horizontal facet run.
  for (let row = 0; row < rows; row += 1) {
    const y0 = n0 + row * cell;
    const y1 = y0 + cell;
    let col = 0;
    while (col < cols) {
      const k = labels[row * cols + col]!;
      let end = col + 1;
      while (end < cols && labels[row * cols + end] === k) end += 1;
      const x0 = e0 + col * cell;
      const x1 = e0 + end * cell;
      const roofCol = facetColors[k]!;
      for (const tb of triBoxes) {
        if (tb.maxE <= x0 || tb.minE >= x1 || tb.maxN <= y0 || tb.minN >= y1) continue;
        const clipped = clipToRect(tb.pts, x0, x1, y0, y1);
        if (clipped.length < 3) continue;
        const p0 = clipped[0]!;
        const v0 = L(p0[0], p0[1], evalFacet(k, p0[0], p0[1]));
        for (let m = 1; m + 1 < clipped.length; m += 1) {
          const p1 = clipped[m]!;
          const p2 = clipped[m + 1]!;
          const area2 = Math.abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]));
          if (area2 < 1e-8) continue;
          out.tri(
            v0,
            L(p1[0], p1[1], evalFacet(k, p1[0], p1[1])),
            L(p2[0], p2[1], evalFacet(k, p2[0], p2[1])),
            roofCol,
            UP,
          );
        }
      }
      // 2a. Vertical internal step wall between k (left) and next facet (right).
      if (end < cols) {
        const kRight = labels[row * cols + end]!;
        const xLine = e0 + end * cell;
        for (const [ya, yb] of clipVerticalSegmentToRing(xLine, y0, y1, ring)) {
          emitStepWall(
            out,
            L,
            xLine,
            ya,
            xLine,
            yb,
            evalFacet(k, xLine, ya),
            evalFacet(k, xLine, yb),
            evalFacet(kRight, xLine, ya),
            evalFacet(kRight, xLine, yb),
            [1, 0, 0],
            stepWallColor,
          );
        }
      }
      col = end;
    }

    // 2b. Horizontal internal step walls between row (south) and row + 1 (north).
    if (row + 1 < rows) {
      const yLine = n0 + (row + 1) * cell;
      let cIdx = 0;
      while (cIdx < cols) {
        const kSouth = labels[row * cols + cIdx]!;
        const kNorth = labels[(row + 1) * cols + cIdx]!;
        if (kSouth === kNorth) {
          cIdx += 1;
          continue;
        }
        let cEnd = cIdx + 1;
        while (cEnd < cols
          && labels[row * cols + cEnd] === kSouth
          && labels[(row + 1) * cols + cEnd] === kNorth) {
          cEnd += 1;
        }
        const xLo = e0 + cIdx * cell;
        const xHi = e0 + cEnd * cell;
        for (const [xa, xb] of clipHorizontalSegmentToRing(yLine, xLo, xHi, ring)) {
          emitStepWall(
            out,
            L,
            xa,
            yLine,
            xb,
            yLine,
            evalFacet(kSouth, xa, yLine),
            evalFacet(kSouth, xb, yLine),
            evalFacet(kNorth, xa, yLine),
            evalFacet(kNorth, xb, yLine),
            [0, 0, -1],
            stepWallColor,
          );
        }
        cIdx = cEnd;
      }
    }
  }
}

function windowsOnWall(
  out: Builder,
  under: Builder,
  L: (e: number, n: number, h: number) => V3,
  b: DetailBuilding,
  bi: number,
  wi: number,
  plan: BuildingPlan,
  p0: EN,
  p1: EN,
  outward: readonly [number, number],
  wall: Color,
  opts: ArchitectureOptions,
): void {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  if (len < 2.6) return;
  const te = (p1[0] - p0[0]) / len;
  const tn = (p1[1] - p0[1]) / len;
  const [oe, on] = outward;
  const out3: V3 = [oe, 0, -on];
  const count = Math.min(opts.lite ? 3 : 6, Math.max(1, Math.floor((len - 0.6) / 3)));
  const hooded = !b.roof && plan.kind === 'flat' && hash(bi * 19 + 1) < 0.6;
  const width = 1.0 + hash(bi * 23 + wi) * 0.5;
  const frameColor = FRAME.clone().lerp(wall, 0.3);
  for (let s = 0; s < b.storeys; s += 1) {
    const sill = plan.floor + 0.95 + s * STOREY_M;
    const head = sill + 1.15;
    if (head > plan.wallTop - 0.3) continue;
    for (let k = 0; k < count; k += 1) {
      if (hash(bi * 97 + wi * 13 + k * 7 + s) < 0.18) continue;
      const centre = (len * (k + 0.5)) / count;
      const half = Math.min(width / 2, len / count / 2 - 0.35);
      if (half < 0.35) continue;
      const ca = centre - half;
      const cb = centre + half;
      const ea = p0[0] + te * ca;
      const na = p0[1] + tn * ca;
      const eb = p0[0] + te * cb;
      const nb = p0[1] + tn * cb;
      // Skip windows the hillside would bury.
      if (Math.max(opts.groundAt(ea, na), opts.groundAt(eb, nb)) > sill - 0.25) continue;
      const at = (e: number, n: number, h: number, off: number) => L(e + oe * off, n + on * off, h);
      const f = 0.08;
      out.quad(at(ea - te * f, na - tn * f, sill - f, 0.015), at(eb + te * f, nb + tn * f, sill - f, 0.015),
        at(eb + te * f, nb + tn * f, head + f, 0.015), at(ea - te * f, na - tn * f, head + f, 0.015), frameColor, out3, true);
      out.quad(at(ea, na, sill, 0.03), at(eb, nb, sill, 0.03), at(eb, nb, head, 0.03), at(ea, na, head, 0.03), GLASS, out3, true);
      if (hooded && !opts.lite) {
        const y0 = head + 0.12;
        const y1 = y0 + 0.1;
        const w = 0.18;
        const a0 = at(ea - te * w, na - tn * w, y0, 0);
        const b0 = at(eb + te * w, nb + tn * w, y0, 0);
        const a1 = at(ea - te * w, na - tn * w, y0, HOOD_DEPTH_M);
        const b1 = at(eb + te * w, nb + tn * w, y0, HOOD_DEPTH_M);
        const a2 = at(ea - te * w, na - tn * w, y1, HOOD_DEPTH_M);
        const b2 = at(eb + te * w, nb + tn * w, y1, HOOD_DEPTH_M);
        const a3 = at(ea - te * w, na - tn * w, y1, 0);
        const b3 = at(eb + te * w, nb + tn * w, y1, 0);
        under.quad(a0, b0, b1, a1, wall, DOWN);
        out.quad(a1, b1, b2, a2, wall, out3);
        out.quad(a2, b2, b3, a3, wall, UP);
      }
    }
  }
}

function triangulate(ring: readonly EN[]): number[][] {
  return ShapeUtils.triangulateShape(ring.map(([e, n]) => new Vector2(e, n)), []);
}

function flatRoof(
  out: Builder,
  L: (e: number, n: number, h: number) => V3,
  b: DetailBuilding,
  bi: number,
  plan: BuildingPlan,
  roof: Color,
  wall: Color,
  opts: ArchitectureOptions,
): void {
  const inner = insetRing(b.ring, PARAPET_INSET_M);
  const cap = wall.clone().lerp(new Color('#ffffff'), 0.25);
  if (!inner) {
    for (const t of triangulate(b.ring)) {
      const [a, c, d] = t.map((i) => b.ring[i]!);
      out.tri(L(a![0], a![1], plan.wallTop), L(c![0], c![1], plan.wallTop), L(d![0], d![1], plan.wallTop), roof, UP);
    }
    return;
  }
  const deck = plan.wallTop - DECK_BELOW_TOP_M;
  for (let i = 0; i < b.ring.length; i += 1) {
    const j = (i + 1) % b.ring.length;
    const [oe0, on0] = b.ring[i]!;
    const [oe1, on1] = b.ring[j]!;
    const [ie0, in0] = inner[i]!;
    const [ie1, in1] = inner[j]!;
    out.quad(L(oe0, on0, plan.wallTop), L(oe1, on1, plan.wallTop), L(ie1, in1, plan.wallTop), L(ie0, in0, plan.wallTop), cap, UP);
    // Inner face of the parapet points toward the footprint centre.
    const facing: V3 = [ie0 - oe0, 0, -(in0 - on0)];
    out.quad(L(ie0, in0, deck), L(ie1, in1, deck), L(ie1, in1, plan.wallTop), L(ie0, in0, plan.wallTop), wall.clone().multiplyScalar(0.9), facing);
  }
  for (const t of triangulate(inner)) {
    const [a, c, d] = t.map((i) => inner[i]!);
    out.tri(L(a![0], a![1], deck), L(c![0], c![1], deck), L(d![0], d![1], deck), roof, UP);
  }
  if (plan.fitting === 'none' || (opts.lite && plan.fitting !== 'tank')) return;
  // Roof fittings sit on the deck, away from the parapet, and stay below the solid's top.
  const spot = fittingSpot(inner, bi);
  if (!spot) return;
  const [se, sn] = spot;
  const maxH = plan.roofTop - 0.05;
  if (plan.fitting === 'tank') {
    const r = 0.75;
    const h = Math.min(maxH, deck + 0.8);
    const sides = opts.lite ? 6 : 10;
    for (let k = 0; k < sides; k += 1) {
      const a0 = (k / sides) * Math.PI * 2;
      const a1 = ((k + 1) / sides) * Math.PI * 2;
      const p = (a: number, y: number) => L(se + Math.cos(a) * r, sn + Math.sin(a) * r, y);
      out.quad(p(a0, deck), p(a1, deck), p(a1, h), p(a0, h), TANK, [Math.cos((a0 + a1) / 2), 0, -Math.sin((a0 + a1) / 2)]);
      out.tri(L(se, sn, h), p(a0, h), p(a1, h), TANK.clone().multiplyScalar(1.15), UP);
    }
  } else if (plan.fitting === 'unit') {
    box(out, L, se, sn, 0.6, 0.45, deck, Math.min(maxH, deck + 0.65), UNIT);
  } else {
    // Solar array tilted 10 degrees toward the south.
    const w = 1.6;
    const d = 1.1;
    const lo = deck + 0.25;
    const hi = Math.min(maxH, lo + 2 * d * Math.tan((10 * Math.PI) / 180) + 0.05);
    for (const off of [-w - 0.05, w + 0.05]) {
      const e0 = se + off - w;
      const e1 = se + off + w;
      if (!pointInRing(e0, sn - d, inner) || !pointInRing(e1, sn + d, inner) || !pointInRing(e0, sn + d, inner) || !pointInRing(e1, sn - d, inner)) continue;
      out.quad(L(e0, sn - d, lo), L(e1, sn - d, lo), L(e1, sn + d, hi), L(e0, sn + d, hi), SOLAR, UP);
      out.quad(L(e0, sn - d, deck), L(e1, sn - d, deck), L(e1, sn - d, lo), L(e0, sn - d, lo), UNIT, [0, 0, 1]);
    }
  }
}

function box(out: Builder, L: (e: number, n: number, h: number) => V3, ce: number, cn: number, he: number, hn: number, y0: number, y1: number, color: Color): void {
  const c = [[ce - he, cn - hn], [ce + he, cn - hn], [ce + he, cn + hn], [ce - he, cn + hn]] as const;
  for (let i = 0; i < 4; i += 1) {
    const [ea, na] = c[i]!;
    const [eb, nb] = c[(i + 1) % 4]!;
    out.quad(L(ea, na, y0), L(eb, nb, y0), L(eb, nb, y1), L(ea, na, y1), color, [(ea + eb) / 2 - ce, 0, -((na + nb) / 2 - cn)]);
  }
  out.quad(L(c[0][0], c[0][1], y1), L(c[1][0], c[1][1], y1), L(c[2][0], c[2][1], y1), L(c[3][0], c[3][1], y1), color, UP);
}

function distToRing(e: number, n: number, ring: readonly EN[]): number {
  return Math.min(distanceToPath(e, n, ring), distanceToSegment(e, n, ring[ring.length - 1]!, ring[0]!));
}

/** A deck point at least 2 m inside the parapet, or null. */
function fittingSpot(inner: readonly EN[], bi: number): EN | null {
  const es = inner.map((p) => p[0]);
  const ns = inner.map((p) => p[1]);
  const minE = Math.min(...es);
  const maxE = Math.max(...es);
  const minN = Math.min(...ns);
  const maxN = Math.max(...ns);
  for (let k = 0; k < 24; k += 1) {
    const e = minE + (maxE - minE) * hash(bi * 41 + k * 3);
    const n = minN + (maxN - minN) * hash(bi * 43 + k * 5 + 1);
    if (pointInRing(e, n, inner) && distToRing(e, n, inner) >= 2) return [e, n];
  }
  return null;
}

function pitchedRoof(out: Builder, under: Builder, L: (e: number, n: number, h: number) => V3, r: RoofRect, plan: BuildingPlan, roof: Color, wall: Color): void {
  const ridge = Math.min(plan.roofTop, plan.wallTop + r.b * ROOF_PITCH);
  const slope = (ridge - plan.wallTop) / r.b;
  const ve = -r.un;
  const vn = r.ue;
  const P = (u: number, v: number, h: number) => L(r.ce + r.ue * u + ve * v, r.cn + r.un * u + vn * v, h);
  const side = roof.clone().multiplyScalar(0.92);
  const soffit = wall.clone().multiplyScalar(0.8);
  const vOut = (s: number): V3 => [ve * s, 0, -vn * s];
  const uOut = (s: number): V3 => [r.ue * s, 0, -r.un * s];
  if (plan.kind === 'hip') {
    const a2 = r.a + EAVE_OVERHANG_M;
    const b2 = r.b + EAVE_OVERHANG_M;
    const low = plan.wallTop - EAVE_OVERHANG_M * slope;
    const ridgeHalf = Math.max(0, r.a - r.b);
    for (const s of [-1, 1]) {
      out.quad(P(-a2, s * b2, low), P(a2, s * b2, low), P(ridgeHalf, 0, ridge), P(-ridgeHalf, 0, ridge), roof, [vOut(s)[0], 0.8, vOut(s)[2]]);
      out.tri(P(s * a2, -b2, low), P(s * a2, b2, low), P(s * ridgeHalf, 0, ridge), side, [uOut(s)[0], 0.8, uOut(s)[2]]);
    }
    under.quad(P(-a2, -b2, low), P(a2, -b2, low), P(a2, b2, low), P(-a2, b2, low), soffit, DOWN);
  } else {
    const a2 = r.a + GABLE_END_OVERHANG_M;
    const b2 = r.b + EAVE_OVERHANG_M;
    const low = plan.wallTop - EAVE_OVERHANG_M * slope;
    for (const s of [-1, 1]) {
      out.quad(P(-a2, s * b2, low), P(a2, s * b2, low), P(a2, 0, ridge), P(-a2, 0, ridge), roof, [vOut(s)[0], 0.8, vOut(s)[2]]);
      // Gable end wall closes the triangle under the roof.
      out.tri(P(s * r.a, -r.b, plan.wallTop), P(s * r.a, r.b, plan.wallTop), P(s * r.a, 0, ridge), wall, uOut(s));
      // Barge edge so the roof reads as a slab from the end.
      out.quad(P(s * a2, -b2, low), P(s * a2, 0, ridge), P(s * a2, 0, ridge - 0.12), P(s * a2, -b2, low - 0.12), side, uOut(s));
      out.quad(P(s * a2, b2, low), P(s * a2, 0, ridge), P(s * a2, 0, ridge - 0.12), P(s * a2, b2, low - 0.12), side, uOut(s));
    }
    under.quad(P(-a2, -b2, low), P(a2, -b2, low), P(a2, b2, low), P(-a2, b2, low), soffit, DOWN);
  }
}
