import { BufferAttribute, BufferGeometry, Color, ShapeUtils, Vector2 } from 'three';
import type { DetailBuilding, EN } from '../types';
import { epsg8693ToLocal, type LocalOrigin } from '../../graphics/threeRenderer';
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

export type RoofKind = 'flat' | 'hip' | 'gable';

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
      if (!pointIn(e, n, ring) && distToRing(e, n, ring) > 0.15) return [];
    }
  }
  return rects;
}

/** Chooses the illustrative form of a building from its footprint and estimated top. */
export function planBuilding(b: DetailBuilding, index: number): BuildingPlan {
  const floor = b.top - b.storeys * STOREY_M - PARAPET_M;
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
  // One range per footprint, including empty soffit ranges. A single material
  // keeps the batch in one draw call while retaining building boundaries.
  readonly ends: number[] = [];

  finishBuilding(): void {
    this.ends.push(this.pos.length / 3);
  }

  /** Triangle wound so its face normal points along `facing` (local x, y, z). */
  tri(a: V3, b: V3, c: V3, color: Color, facing: V3): void {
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
    this.pos.push(...a, ...(flip ? c : b), ...(flip ? b : c));
    for (let k = 0; k < 3; k += 1) this.col.push(color.r, color.g, color.b);
  }

  quad(a: V3, b: V3, c: V3, d: V3, color: Color, facing: V3): void {
    this.tri(a, b, c, color, facing);
    this.tri(a, c, d, color, facing);
  }

  geometry(): BufferGeometry {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    geom.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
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
}

export interface BuildingGeometries {
  /** Walls, roofs and fittings: every horizontal face points up. */
  readonly buildings: BufferGeometry;
  /** Downward faces under eaves and window hoods, seen from the street. */
  readonly undersides: BufferGeometry;
}

/** All buildings as two batched, vertex-coloured meshes. */
export function buildingsGeometry(frame: LocalOrigin, buildings: readonly DetailBuilding[], opts: ArchitectureOptions): BuildingGeometries {
  const out = new Builder();
  const under = new Builder();
  const L = (e: number, n: number, h: number): V3 => epsg8693ToLocal(e, n, h, frame);
  const c = new Color();
  buildings.forEach((b, bi) => {
    const plan = planBuilding(b, bi);
    const wall = new Color(plan.wall);
    const roof = new Color(plan.roof);
    const ring = b.ring;
    const ccw = signedArea(ring) > 0;
    const bottomAt = (e: number, n: number) => Math.min(b.base, opts.groundAt(e, n) - 0.6);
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
      out.quad(L(e0, n0, b0), L(e1, n1, b1), L(e1, n1, plinthTop), L(e0, n0, plinthTop), PLINTH, out3);
      const shade = 0.96 + 0.04 * hash(bi * 31 + i);
      c.copy(wall).multiplyScalar(shade);
      out.quad(L(e0, n0, plinthTop), L(e1, n1, plinthTop), L(e1, n1, plan.wallTop), L(e0, n0, plan.wallTop), c, out3);
      windowsOnWall(out, under, L, b, bi, i, plan, [e0, n0], [e1, n1], [oe, on], wall, opts);
    }

    if (plan.kind === 'flat') flatRoof(out, L, b, bi, plan, roof, wall, opts);
    else for (const r of plan.rects) pitchedRoof(out, under, L, r, plan, roof, wall);
    out.finishBuilding();
    under.finishBuilding();
  });
  return { buildings: out.geometry(), undersides: under.geometry() };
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
  const hooded = plan.kind === 'flat' && hash(bi * 19 + 1) < 0.6;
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
        at(eb + te * f, nb + tn * f, head + f, 0.015), at(ea - te * f, na - tn * f, head + f, 0.015), frameColor, out3);
      out.quad(at(ea, na, sill, 0.03), at(eb, nb, sill, 0.03), at(eb, nb, head, 0.03), at(ea, na, head, 0.03), GLASS, out3);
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
      if (!pointIn(e0, sn - d, inner) || !pointIn(e1, sn + d, inner) || !pointIn(e0, sn + d, inner) || !pointIn(e1, sn - d, inner)) continue;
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

function pointIn(e: number, n: number, ring: readonly EN[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if ((yi > n) !== (yj > n) && e < ((xj - xi) * (n - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distToRing(e: number, n: number, ring: readonly EN[]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [ax, ay] = ring[j]!;
    const [bx, by] = ring[i]!;
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((e - ax) * dx + (n - ay) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(e - ax - t * dx, n - ay - t * dy));
  }
  return best;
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
    if (pointIn(e, n, inner) && distToRing(e, n, inner) >= 2) return [e, n];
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
