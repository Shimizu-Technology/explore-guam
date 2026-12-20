import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Mesh,
  MeshStandardMaterial,
  ShapeUtils,
  Vector2,
  Vector3,
  type Material,
} from 'three';
import type { DetailBuilding, DetailRoad, EN } from '../types';
import type { Frame } from './foliage';
import { metalRoofMaterial } from './surfaces';

/** Lidar roof fit per manifest building (scripts/photoreal/prepare.py). */
export interface RoofFit {
  readonly kind: 'flat' | 'hip' | 'gable';
  readonly eave: number;
  readonly peak: number;
  readonly angle: number;
  readonly bright: number;
  readonly ground: number;
  readonly measured: boolean;
}

type V3 = [number, number, number];

// Guam house paints: whites, creams, sands, pastels.
// Mostly white and cream, with the pastel yellows, peaches, mints and tans common on island homes.
// About half the street is white or cream; the rest island pastels: sand, butter, peach, mint,
// sage, powder blue and the odd terracotta.
const WALL_PAINTS = ['#f4f2ec', '#f1ebdc', '#efe6d2', '#f3ead6', '#f6f4ef', '#ece6da', '#f7f6f2', '#eeeadf', '#f0e6cf',
  '#e8d3a0', '#e2c9a6', '#d9c09a', '#f0e2a8', '#e9c4b0', '#ecd0bb', '#cfe0cf', '#c7d3b8', '#bcd2dc', '#d3dfd2', '#d8b89a'];
const TRIM_PAINTS = ['#f6f4ef', '#d9d2c3', '#8f8a7e', '#6e7b71', '#7d6b5a', '#f2efe6'];
const METAL_ROOFS = ['#7a3a2e', '#3f5d4c', '#4e6577', '#8c8b86', '#a85d3e'];
const CURTAINS = ['#e9e2d0', '#f1ede4', '#d8c9a8', '#c9d3d8', '#e3c7b0', '#bfcab5', '#f3f0ea'];
const DOORS = ['#6b4a33', '#ece8df', '#4a5560', '#7d5b3f', '#d8d2c4', '#5a3d2b'];

function hash(i: number, k: number): number {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function pick<T>(list: readonly T[], i: number, k: number): T {
  return list[Math.floor(hash(i, k) * list.length) % list.length]!;
}

export class Builder {
  readonly starts: number[] = [];
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly col: number[] = [];
  readonly hag: number[] = [];
  readonly below: number[] = [];
  /** Wall top for the polygons being added (mildew streaks run down from it). */
  topY = 0;

  /** Planar polygon (convex, in order), oriented so its normal faces `out`. */
  poly(pts: readonly V3[], out: V3, color: Color, hags?: readonly number[]): void {
    const a = new Vector3(...pts[0]!);
    const b = new Vector3(...pts[1]!);
    const c = new Vector3(...pts[2]!);
    const n = b.clone().sub(a).cross(c.clone().sub(a));
    const flip = n.dot(new Vector3(...out)) < 0;
    const o = new Vector3(...out).normalize();
    for (let i = 1; i + 1 < pts.length; i += 1) {
      const tri = flip ? [0, i + 1, i] : [0, i, i + 1];
      for (const t of tri) {
        const p = pts[t]!;
        this.pos.push(p[0], p[1], p[2]);
        this.nrm.push(o.x, o.y, o.z);
        this.col.push(color.r, color.g, color.b);
        this.hag.push(hags ? hags[t]! : 5);
        this.below.push(this.topY - p[1]);
      }
    }
  }

  /** Axis box from a base centre, oriented by unit vectors along (u) and across (w). */
  box(c: V3, u: V3, w: V3, hu: number, hw: number, y0: number, y1: number, color: Color, skipBottom = true): void {
    const p = (su: number, sw: number, y: number): V3 => [c[0] + u[0] * su * hu + w[0] * sw * hw, y, c[2] + u[2] * su * hu + w[2] * sw * hw];
    const faces: [V3[], V3][] = [
      [[p(-1, -1, y0), p(1, -1, y0), p(1, -1, y1), p(-1, -1, y1)], [-w[0], 0, -w[2]]],
      [[p(-1, 1, y0), p(1, 1, y0), p(1, 1, y1), p(-1, 1, y1)], [w[0], 0, w[2]]],
      [[p(-1, -1, y0), p(-1, 1, y0), p(-1, 1, y1), p(-1, -1, y1)], [-u[0], 0, -u[2]]],
      [[p(1, -1, y0), p(1, 1, y0), p(1, 1, y1), p(1, -1, y1)], [u[0], 0, u[2]]],
      [[p(-1, -1, y1), p(1, -1, y1), p(1, 1, y1), p(-1, 1, y1)], [0, 1, 0]],
    ];
    if (!skipBottom) faces.push([[p(-1, -1, y0), p(1, -1, y0), p(1, 1, y0), p(-1, 1, y0)], [0, -1, 0]]);
    for (const [pts, out] of faces) this.poly(pts, out, color);
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    // One material still draws as a single batch. Keep empty slices so the
    // building index is identical in the shell, glazing, fittings and roofs.
    this.starts.forEach((start, i) => {
      g.addGroup(start, (this.starts[i + 1] ?? this.pos.length / 3) - start, 0);
    });
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('prHag', new BufferAttribute(new Float32Array(this.hag), 1));
    g.setAttribute('prBelow', new BufferAttribute(new Float32Array(this.below), 1));
    g.computeBoundingSphere();
    return g;
  }
}

function insideRing(ring: readonly EN[], e: number, n: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if ((yi > n) !== (yj > n) && e < ((xj - xi) * (n - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Rooftop solar: rows of panels on low racks along the roof's long axis, tilted toward the
 * equator side; dark glass (G) over grey rails (M). Skipped where the array would overhang.
 */
const PANEL = new Color('#0b1220');
const POST = new Color('#a3a7a8');

function solarArray(G: Builder, M: Builder, ring: readonly EN[], deck: number, cE: number, cN: number, seed: number, L: (e: number, n: number, h: number) => V3): void {
  let best = 0;
  let ax = new Vector2(1, 0);
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const c = ring[(i + 1) % ring.length]!;
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (len > best) {
      best = len;
      ax = new Vector2((c[0] - a[0]) / len, (c[1] - a[1]) / len);
    }
  }
  let ay = new Vector2(-ax.y, ax.x);
  if (ay.y > 0) ay = ay.negate(); // rows rise toward the north; panels face south
  const safe = inset(ring, 0.7);
  const pw = 1.05, pl = 1.72, gap = 0.03;
  const cols = Math.max(2, Math.min(9, Math.floor(best * 0.55 / (pw + gap))));
  const rows = 2 + Math.floor(hash(seed, 1) * 2);
  const W = cols * (pw + gap), H = rows * (pl + gap);
  const oE = cE + (hash(seed, 2) - 0.5) * 2, oN = cN + (hash(seed, 3) - 0.5) * 2;
  const at = (u: number, v: number): EN => [oE + ax.x * u + ay.x * v, oN + ax.y * u + ay.y * v];
  for (const [u, v] of [[-W / 2, -H / 2], [W / 2, -H / 2], [W / 2, H / 2], [-W / 2, H / 2]] as const) {
    const [e, n] = at(u, v);
    if (!insideRing(safe, e, n)) return;
  }
  const tilt = Math.tan((10 * Math.PI) / 180);
  const rail = new Color('#8d9091');
  const z = (v: number) => deck + 0.18 + (H / 2 - v) * tilt;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const u0 = -W / 2 + c * (pw + gap), v0 = -H / 2 + r * (pl + gap);
      const pts = [[u0, v0], [u0 + pw, v0], [u0 + pw, v0 + pl], [u0, v0 + pl]].map(([u, v]) => {
        const [e, n] = at(u!, v!);
        return L(e, n, z(v!));
      });
      G.poly(pts, [ay.x * tilt, 1, -ay.y * tilt], PANEL);
    }
  }
  // Rails and the shaded gap under the low edge.
  for (const v of [-H / 2 + 0.3, H / 2 - 0.3]) {
    const [e0, n0] = at(-W / 2, v);
    const [e1, n1] = at(W / 2, v);
    M.poly([L(e0, n0, deck), L(e1, n1, deck), L(e1, n1, z(v) - 0.01), L(e0, n0, z(v) - 0.01)], [ay.x, 0, -ay.y], rail);
  }
}

function signedArea(ring: readonly EN[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [a, b] = ring[i]!;
    const [c, d] = ring[(i + 1) % ring.length]!;
    s += a * d - c * b;
  }
  return s / 2;
}

/** Inward offset of a simple ring by d metres (miter joins, clamped). */
function inset(ring: readonly EN[], d: number): EN[] {
  const ccw = signedArea(ring) > 0 ? 1 : -1;
  const n = ring.length;
  const out: EN[] = [];
  for (let i = 0; i < n; i += 1) {
    const p0 = ring[(i - 1 + n) % n]!;
    const p1 = ring[i]!;
    const p2 = ring[(i + 1) % n]!;
    const e1 = new Vector2(p1[0] - p0[0], p1[1] - p0[1]).normalize();
    const e2 = new Vector2(p2[0] - p1[0], p2[1] - p1[1]).normalize();
    // Inward normals (left of travel for CCW).
    const n1 = new Vector2(-e1.y, e1.x).multiplyScalar(ccw);
    const n2 = new Vector2(-e2.y, e2.x).multiplyScalar(ccw);
    const bis = n1.clone().add(n2);
    const len = bis.length();
    if (len < 1e-6) {
      out.push([p1[0] + n1.x * d, p1[1] + n1.y * d]);
      continue;
    }
    bis.divideScalar(len);
    const k = Math.min(3, 1 / Math.max(0.3, bis.dot(n1)));
    out.push([p1[0] + bis.x * d * k, p1[1] + bis.y * d * k]);
  }
  return out;
}

export interface HouseOptions {
  readonly groundAt: (e: number, n: number) => number;
  readonly roads: readonly DetailRoad[];
  /** Material for block yard walls; the shell material when absent. */
  readonly blockMaterial?: Material;
}

/** A place a car can stand: centre (EPSG:8693), pad height, nose direction and rise per metre toward the house. */
export interface ParkingSpot { e: number; n: number; g: number; dirE: number; dirN: number; grade: number; crossGrade: number }

export interface HouseMeshes {
  readonly meshes: Mesh[];
  readonly parking: ParkingSpot[];
  /** Ground slabs (driveway aprons, carport pads) as E/N quads: no lawn grows on them. */
  readonly pads: EN[][];
  dispose(): void;
}

/**
 * Concrete Guam houses on the mapped outlines: painted walls with a splash band, parapets and
 * flat slabs (or hip/gable metal roofs) at lidar heights, recessed windows with frames and
 * security grilles, a door and often a roll-up door toward the street, split-unit AC compressors
 * and roof water tanks.
 */
export function buildHouses(frame: Frame, buildings: readonly DetailBuilding[], roofs: readonly (RoofFit | null)[], shell: Material, opts: HouseOptions): HouseMeshes {
  const S = new Builder(); // walls, parapets, roofs, slabs (plaster/concrete material)
  const G = new Builder(); // glass
  const M = new Builder(); // frames, grilles, doors, fittings (painted metal)
  const R = new Builder(); // metal roofs
  const P = new Builder(); // paving stays in place when a local house replaces its shell
  const F = new Builder(); // block yard walls (concrete-block material)
  const L = (e: number, n: number, h: number): V3 => [e - frame.originE, h, frame.originN - n];
  const roadPts: EN[] = [];
  const parking: ParkingSpot[] = [];
  // Slabs inferred from a hillside roof can be too steep for a parked car.
  // Omit the prop instead of leaving a vehicle tipped up against a wall.
  const park = (spot: ParkingSpot) => {
    if (Math.hypot(spot.grade, spot.crossGrade) <= 0.12) parking.push(spot);
  };
  const pads: EN[][] = [];
  const toEN = (v: V3): EN => [v[0] + frame.originE, frame.originN - v[2]];
  /** Chain-link panels [eA, nA, gA, eB, nB, gB, height]. */
  const chain: [number, number, number, number, number, number, number][] = [];
  const insideAnyBuilding = (e: number, n: number) => buildings.some((bb) => {
    const r = bb.ring;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return e > x0 - 0.3 && e < x1 + 0.3 && n > y0 - 0.3 && n < y1 + 0.3 && insideRing(r, e, n);
  });
  const roadSegs: [EN, EN, number][] = [];
  for (const r of opts.roads) {
    for (let i = 0; i + 1 < r.path.length; i += 1) {
      roadSegs.push([r.path[i]!, r.path[i + 1]!, r.width / 2]);
      // Densify so "nearest road point" follows the road, not its sparse vertices.
      const [a0, a1] = r.path[i]!;
      const [b0, b1] = r.path[i + 1]!;
      const steps = Math.ceil(Math.hypot(b0 - a0, b1 - a1) / 4);
      for (let k = 0; k <= steps; k += 1) roadPts.push([a0 + ((b0 - a0) * k) / steps, a1 + ((b1 - a1) * k) / steps]);
    }
  }
  /** Clearance from a point to the nearest road edge (negative inside the carriageway). */
  const roadClearance = (e: number, n: number): number => {
    let best = Infinity;
    for (const [[a0, a1], [b0, b1], hw] of roadSegs) {
      const dx = b0 - a0, dy = b1 - a1;
      const t = Math.max(0, Math.min(1, ((e - a0) * dx + (n - a1) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(e - a0 - dx * t, n - a1 - dy * t) - hw);
    }
    return best;
  };
  const DRIVE = new Color('#c4c0b6');
  /** Concrete driveway from a slab's far edge (a→b, EN) straight out to the road edge, draped on the ground. */
  const driveway = (a: EN, b: EN, oe: number, on: number) => {
    const me = (a[0] + b[0]) / 2, mn = (a[1] + b[1]) / 2;
    let len = -1;
    for (let t = 0; t <= 24; t += 0.25) {
      if (roadClearance(me + oe * t, mn + on * t) < 0.2) {
        len = t + 0.3;
        break;
      }
    }
    if (len < 0.4) return;
    const steps = Math.max(1, Math.ceil(len / 2));
    for (let k = 0; k < steps; k += 1) {
      const t0 = (len * k) / steps, t1 = (len * (k + 1)) / steps;
      const q = (p: EN, t: number): V3 => {
        const e = p[0] + oe * t, n = p[1] + on * t;
        return L(e, n, opts.groundAt(e, n) + 0.05);
      };
      P.poly([q(a, t0), q(b, t0), q(b, t1), q(a, t1)], [0, 1, 0], DRIVE, [0, 0, 0, 0]);
    }
    pads.push([a, b, [b[0] + oe * len, b[1] + on * len], [a[0] + oe * len, a[1] + on * len]]);
  };

  buildings.forEach((b, bi) => {
    for (const batch of [S, G, M, R]) batch.starts.push(batch.pos.length / 3);
    const fit = roofs[bi];
    let ring = b.ring.slice() as EN[];
    if (signedArea(ring) < 0) ring = ring.reverse();
    const n = ring.length;
    const groundMax = Math.max(...ring.map(([e, nn]) => opts.groundAt(e, nn)));
    const groundMin = Math.min(...ring.map(([e, nn]) => opts.groundAt(e, nn)));
    const kind = fit?.kind ?? 'flat';
    const top0 = fit ? (kind === 'flat' ? fit.peak : fit.eave) : b.top - 0.2;
    // Pad level from the measured roof: one storey (or two) below it, never under the low
    // corner. On hillside lots the low side shows the concrete foundation.
    const twoStorey = top0 - groundMin > 7.6;
    const storeyH = kind === 'flat' ? 3.75 : 3.0;
    const floor = Math.min(groundMax + 0.25, Math.max(groundMin + 0.15, top0 - storeyH - (twoStorey ? 3.1 : 0)));
    const top = Math.max(top0, floor + 2.7);
    S.topY = top;
    const wall = new Color(pick(WALL_PAINTS, bi, 1));
    const trim = new Color(pick(TRIM_PAINTS, bi, 2));
    const splash = wall.clone().multiplyScalar(0.83).lerp(new Color('#b4afa4'), 0.15);
    const roofBright = fit ? 0.45 + fit.bright * 0.55 : 0.75;
    // Roof coat from the lidar return brightness: white elastomeric coatings read bright, bare and
    // mildewed slabs darker; a few painted roofs.
    const coat = fit && fit.bright > 0.62 ? '#efede7' : hash(bi, 44) < 0.1 ? pick(['#8fb1aa', '#a7b79a', '#b8846c', '#9fb0bf'], bi, 45) : '#cfcbc2';
    const slab = new Color(coat).multiplyScalar(roofBright);
    const hasParapet = kind === 'flat' && hash(bi, 3) < 0.4;
    const jalousie = hash(bi, 47) < 0.45;
    const eyebrow = hash(bi, 48) < 0.6;
    const eyebrowD = 0.35 + hash(bi, 49) * 0.3;
    const parapetH = hasParapet ? 0.3 + hash(bi, 5) * 0.3 : 0;
    const base = b.base;
    const cE = ring.reduce((s, p) => s + p[0], 0) / n;
    const cN = ring.reduce((s, p) => s + p[1], 0) / n;
    // Facade facing the nearest road gets the doors.
    let roadDir = new Vector2(1, 0);
    let best = Infinity;
    for (const [e, nn] of roadPts) {
      const d = Math.hypot(e - cE, nn - cN);
      if (d < best) {
        best = d;
        roadDir = new Vector2(e - cE, nn - cN).normalize();
      }
    }
    let frontEdge = 0;
    let frontScore = -Infinity;

    // ---- walls
    const edges: { a: EN; b: EN; len: number; out: Vector2; along: Vector2 }[] = [];
    for (let i = 0; i < n; i += 1) {
      const a = ring[i]!;
      const c = ring[(i + 1) % n]!;
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len < 0.05) continue;
      const along = new Vector2((c[0] - a[0]) / len, (c[1] - a[1]) / len);
      const out = new Vector2(along.y, -along.x);
      edges.push({ a, b: c, len, out, along });
      const score = out.dot(roadDir) * Math.min(1, len / 6);
      if (score > frontScore) {
        frontScore = score;
        frontEdge = edges.length - 1;
      }
      const o: V3 = [out.x, 0, -out.y];
      // Splash band and wall above it.
      const ga = opts.groundAt(a[0], a[1]);
      const gc = opts.groundAt(c[0], c[1]);
      const band = floor + 0.05;
      S.poly([L(a[0], a[1], base), L(c[0], c[1], base), L(c[0], c[1], band), L(a[0], a[1], band)], o, splash, [base - ga, base - gc, band - gc, band - ga]);
    }

    // ---- roof
    if (kind === 'flat' && !hasParapet) {
      // Cantilevered slab: the typhoon-proof concrete roof overhangs every wall.
      const ov = 0.35 + hash(bi, 6) * 0.35;
      const outer = inset(ring, -ov);
      const th = 0.22;
      const fascia = trim.clone().lerp(wall, 0.22);
      for (let i = 0; i < n; i += 1) {
        const a = outer[i]!;
        const c = outer[(i + 1) % n]!;
        const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (len < 0.01) continue;
        const o: V3 = [(c[1] - a[1]) / len, 0, (c[0] - a[0]) / len];
        S.poly([L(a[0], a[1], top - th), L(c[0], c[1], top - th), L(c[0], c[1], top + 0.06), L(a[0], a[1], top + 0.06)], o, fascia, [9, 9, 9, 9]);
      }
      const ctr = outer.map(([e, nn]) => new Vector2(e, nn));
      for (const tri of ShapeUtils.triangulateShape(ctr, [])) {
        const p = [outer[tri[0]!]!, outer[tri[1]!]!, outer[tri[2]!]!];
        S.poly(p.map(([e, nn]) => L(e, nn, top + 0.06)), [0, 1, 0], slab, [9, 9, 9]);
        S.poly(p.map(([e, nn]) => L(e, nn, top - th)), [0, -1, 0], wall.clone().multiplyScalar(0.9), [9, 9, 9]);
      }
      if (hash(bi, 7) < 0.38 && b.area > 60) {
        const te = cE + (hash(bi, 8) - 0.5) * 3;
        const tn = cN + (hash(bi, 9) - 0.5) * 3;
        const tankCol = new Color(hash(bi, 10) < 0.6 ? '#1f2222' : '#d9d4c4');
        cylinder(M, L(te, tn, top + 0.06), 0.7 + hash(bi, 11) * 0.25, 1.5, tankCol, 12);
      } else if (hash(bi, 46) < 0.3 && b.area > 70) {
        solarArray(G, M, ring, top + 0.06, cE, cN, bi, L);
      }
    } else if (kind === 'flat') {
      const inner = inset(ring, 0.2);
      const deck = top - parapetH;
      // Parapet cap and inner face.
      for (let i = 0; i < n; i += 1) {
        const a = ring[i]!;
        const c = ring[(i + 1) % n]!;
        const ia = inner[i]!;
        const ic = inner[(i + 1) % n]!;
        S.poly([L(a[0], a[1], top), L(c[0], c[1], top), L(ic[0], ic[1], top), L(ia[0], ia[1], top)], [0, 1, 0], trim.clone().lerp(slab, 0.5), [9, 9, 9, 9]);
        const len = Math.hypot(ic[0] - ia[0], ic[1] - ia[1]);
        if (len > 0.01) {
          const inw: V3 = [-(ic[1] - ia[1]) / len, 0, -(ic[0] - ia[0]) / len];
          S.poly([L(ia[0], ia[1], deck), L(ic[0], ic[1], deck), L(ic[0], ic[1], top), L(ia[0], ia[1], top)], inw, wall.clone().multiplyScalar(0.85), [9, 9, 9, 9]);
        }
      }
      const contour = inner.map(([e, nn]) => new Vector2(e, nn));
      const tris = ShapeUtils.triangulateShape(contour, []);
      for (const tri of tris) {
        const p = [inner[tri[0]!]!, inner[tri[1]!]!, inner[tri[2]!]!];
        S.poly(p.map(([e, nn]) => L(e, nn, deck)), [0, 1, 0], slab, [9, 9, 9]);
      }
      // Water tank on about a third of roofs.
      if (hash(bi, 7) < 0.38 && b.area > 60) {
        const te = cE + (hash(bi, 8) - 0.5) * 3;
        const tn = cN + (hash(bi, 9) - 0.5) * 3;
        const tankCol = new Color(hash(bi, 10) < 0.6 ? '#1f2222' : '#d9d4c4');
        cylinder(M, L(te, tn, deck), 0.7 + hash(bi, 11) * 0.25, 1.5, tankCol, 12);
      } else if (hash(bi, 46) < 0.3 && b.area > 70) {
        solarArray(G, M, ring, deck, cE, cN, bi, L);
      }
    } else {
      const ca = Math.cos(fit!.angle);
      const sa = Math.sin(fit!.angle);
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const [e, nn] of ring) {
        const u = (e - cE) * ca + (nn - cN) * sa;
        const v = -(e - cE) * sa + (nn - cN) * ca;
        u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
      }
      const ov = 0.55;
      u0 -= ov; u1 += ov; v0 -= ov; v1 += ov;
      const P = (u: number, v: number, h: number) => L(cE + u * ca - v * sa, cN + u * sa + v * ca, h);
      const eave = top - 0.15;
      const peak = Math.max(fit!.peak, eave + 0.8);
      const vm = (v0 + v1) / 2;
      const hu = (u1 - u0) / 2;
      const hv = (v1 - v0) / 2;
      const roofCol = new Color(pick(METAL_ROOFS, bi, 4)).multiplyScalar(0.6 + roofBright * 0.5);
      const ridgeInset = kind === 'hip' ? Math.min(hv, hu) : 0;
      const um = (u0 + u1) / 2;
      const ra = um - (hu - ridgeInset);
      const rb = um + (hu - ridgeInset);
      const up = (dx: number, dz: number): V3 => [dx, 1.4, dz];
      const sideN = (s: number): V3 => { const v = new Vector2(-sa * s, ca * s); return up(v.x, -v.y); };
      const endN = (s: number): V3 => { const v = new Vector2(ca * s, sa * s); return up(v.x, -v.y); };
      R.poly([P(u0, v0, eave), P(u1, v0, eave), P(rb, vm, peak), P(ra, vm, peak)], sideN(-1), roofCol);
      R.poly([P(u1, v1, eave), P(u0, v1, eave), P(ra, vm, peak), P(rb, vm, peak)], sideN(1), roofCol);
      if (kind === 'hip') {
        R.poly([P(u0, v1, eave), P(u0, v0, eave), P(ra, vm, peak)], endN(-1), roofCol);
        R.poly([P(u1, v0, eave), P(u1, v1, eave), P(rb, vm, peak)], endN(1), roofCol);
      } else {
        // Gable ends close the wall up to the ridge.
        S.poly([P(u0 + ov, v0 + ov, eave), P(u0 + ov, v1 - ov, eave), P(u0 + ov, vm, peak)], endN(-1).map((x, i) => (i === 1 ? 0 : x)) as V3, wall);
        S.poly([P(u1 - ov, v1 - ov, eave), P(u1 - ov, v0 + ov, eave), P(u1 - ov, vm, peak)], endN(1).map((x, i) => (i === 1 ? 0 : x)) as V3, wall);
      }
      // Soffit under the overhang and a fascia board.
      const soffit = trim.clone().multiplyScalar(0.8);
      R.poly([P(u0, v0, eave), P(u1, v0, eave), P(u1, v1, eave), P(u0, v1, eave)], [0, -1, 0], soffit);
      // Flat ceiling over the walls so the eave line reads.
      const inner = ring.map(([e, nn]) => L(e, nn, top));
      void inner;
    }

    // ---- openings
    const drive: [number, number][] = [];
    edges.forEach((ed, ei) => {
      const o: V3 = [ed.out.x, 0, -ed.out.y];
      const al = ed.along;
      const at = (s: number, off: number, h: number): V3 => L(ed.a[0] + al.x * s + ed.out.x * off, ed.a[1] + al.y * s + ed.out.y * off, h);
      const openings: { s0: number; s1: number; y0: number; y1: number; kind: 'win' | 'door' | 'roll' }[] = [];
      const isFront = ei === frontEdge;
      let cursor = 0.8;
      if (isFront && ed.len > 4) {
        if (ed.len > 9 && hash(bi, 20) < 0.55) {
          const w = 2.7;
          openings.push({ s0: 0.9, s1: 0.9 + w, y0: floor + 0.05, y1: floor + 2.3, kind: 'roll' });
          cursor = 0.9 + w + 1.0;
        }
        const dw = 0.95;
        const ds = Math.min(ed.len - dw - 0.8, cursor + 0.6 + hash(bi, 21) * 1.5);
        openings.push({ s0: ds, s1: ds + dw, y0: floor, y1: floor + 2.1, kind: 'door' });
      }
      // Windows in the remaining spans.
      const rows = twoStorey ? [floor + 0.95, floor + 3.95] : [floor + 0.95];
      const winW = 1.3 + hash(bi, 22) * 0.8;
      const winH = 1.25 + hash(bi, 23) * 0.35;
      // Island houses are well windowed for cross-ventilation: about a window per 3 m of wall.
      const pitch = winW + 0.9 + hash(bi, 24) * 1.2;
      for (let s = 0.9; s + winW < ed.len - 0.7; s += pitch) {
        const clash = openings.some((op) => op.kind !== 'win' && s < op.s1 + 0.5 && s + winW > op.s0 - 0.5);
        if (clash) continue;
        if (hash(bi * 31 + ei, Math.floor(s)) < 0.1) continue;
        for (const y of rows) {
          if (y + winH > top - Math.max(parapetH, 0.22) - 0.3) continue;
          openings.push({ s0: s, s1: s + winW, y0: y, y1: y + winH, kind: 'win' });
        }
      }
      // Split air-conditioner condenser on a side wall: on brackets, with a drain stain below.
      const cs = ed.len - 1.3;
      if (!isFront && ed.len > 3 && hash(bi * 7 + ei, 72) < 0.35 && !openings.some((q) => cs + 0.6 > q.s0 && cs - 0.6 < q.s1)) {
        const cy = floor + 0.35 + (hash(bi, 73) < 0.5 ? 1.3 : 0);
        const cCol = new Color('#e4e2dc');
        M.box(at(cs, 0.2, 0), [al.x, 0, -al.y], o, 0.42, 0.15, cy, cy + 0.58, cCol, false);
        M.poly([at(cs - 0.36, 0.352, cy + 0.06), at(cs + 0.1, 0.352, cy + 0.06), at(cs + 0.1, 0.352, cy + 0.52), at(cs - 0.36, 0.352, cy + 0.52)], o, new Color('#3a3d3e'));
        for (const ds of [-0.3, 0.3]) M.box(at(cs + ds, 0.2, 0), [al.x, 0, -al.y], o, 0.02, 0.2, cy - 0.05, cy, new Color('#5d5f5e'), false);
        // Refrigerant line running up the wall into the house.
        M.box(at(cs + 0.5, 0.04, 0), [al.x, 0, -al.y], o, 0.035, 0.035, cy + 0.2, Math.min(top - 0.4, cy + 1.6), new Color('#d7d3c8'), false);
      }
      const frameCol = new Color(hash(bi, 25) < 0.6 ? '#e9e7e2' : '#9aa0a3');
      const grilleCol = new Color(hash(bi, 26) < 0.5 ? '#f0eee8' : '#2a2b2b');
      const doorCol = new Color(pick(DOORS, bi, 27));
      const gAt = (sv: number) => opts.groundAt(ed.a[0] + al.x * sv, ed.a[1] + al.y * sv);
      const valid = openings.filter((op) => op.kind !== 'win' || op.y0 >= Math.max(gAt(op.s0), gAt(op.s1)) + 0.1);
      // Wall above the splash band, sliced around every opening.
      const band = floor + 0.05;
      const xs = [...new Set([0, ed.len, ...valid.flatMap((op) => [op.s0, op.s1])])].sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 1) {
        const x0 = xs[k]!;
        const x1 = xs[k + 1]!;
        if (x1 - x0 < 1e-4) continue;
        const g0 = gAt(x0);
        const g1 = gAt(x1);
        const holes = valid.filter((op) => op.s0 <= x0 + 1e-6 && op.s1 >= x1 - 1e-6).sort((p, q) => p.y0 - q.y0);
        let y = band;
        const slab = (ya: number, yb: number) => {
          if (yb - ya < 1e-3) return;
          S.poly([at(x0, 0, ya), at(x1, 0, ya), at(x1, 0, yb), at(x0, 0, yb)], o, wall, [ya - g0, ya - g1, yb - g1, yb - g0]);
        };
        for (const h of holes) {
          slab(y, h.y0);
          y = Math.max(y, h.y1);
        }
        slab(y, top);
      }
      for (const op of valid) {
        const g0 = gAt(op.s0);
        const g1 = gAt(op.s1);
        const depth = op.kind === 'win' ? 0.14 : 0.08;
        // Reveal: sill, head and jambs.
        const rev = wall.clone().multiplyScalar(0.8);
        S.poly([at(op.s0, 0.005, op.y0), at(op.s1, 0.005, op.y0), at(op.s1, -depth, op.y0), at(op.s0, -depth, op.y0)], [0, 1, 0], rev);
        S.poly([at(op.s0, 0.005, op.y1), at(op.s1, 0.005, op.y1), at(op.s1, -depth, op.y1), at(op.s0, -depth, op.y1)], [0, -1, 0], rev);
        S.poly([at(op.s0, 0.005, op.y0), at(op.s0, -depth, op.y0), at(op.s0, -depth, op.y1), at(op.s0, 0.005, op.y1)], [al.x, 0, -al.y], rev);
        S.poly([at(op.s1, 0.005, op.y0), at(op.s1, -depth, op.y0), at(op.s1, -depth, op.y1), at(op.s1, 0.005, op.y1)], [-al.x, 0, al.y], rev);
        if (op.kind === 'win') {
          // Glass tinted by what hangs behind it: dark room, or a curtain drawn across part of
          // the pane. Jalousie houses split the pane into louvres that catch the sky unevenly.
          const wh = hash(bi * 97 + ei, Math.floor(op.s0 * 3));
          const curtain = new Color(pick(CURTAINS, bi * 5 + ei, Math.floor(op.s0))).multiplyScalar(0.11);
          const room = new Color('#0d0f10');
          const cover = wh < 0.35 ? 1 : wh < 0.75 ? 0.35 + hash(bi, ei + 50) * 0.3 : 0;
          const split = op.s0 + (op.s1 - op.s0) * cover;
          const pane = (s0: number, s1: number, y0: number, y1: number, c: Color) => {
            if (s1 - s0 > 1e-3) G.poly([at(s0, -depth, y0), at(s1, -depth, y0), at(s1, -depth, y1), at(s0, -depth, y1)], o, c);
          };
          const louvres = jalousie ? Math.max(4, Math.round((op.y1 - op.y0) / 0.11)) : 1;
          for (let k = 0; k < louvres; k += 1) {
            const y0 = op.y0 + ((op.y1 - op.y0) * k) / louvres;
            const y1 = op.y0 + ((op.y1 - op.y0) * (k + 1)) / louvres;
            const lift = jalousie ? 1 + 0.9 * ((k % 2) * 0.5 + 0.25) : 1;
            pane(op.s0, split, y0, y1, curtain.clone().multiplyScalar(lift));
            pane(split, op.s1, y0, y1, room.clone().multiplyScalar(lift));
          }
          // Frame: border and a middle mullion.
          const f = 0.05;
          const fo = -depth + 0.01;
          const fr = (s0: number, s1: number, y0: number, y1: number) => M.poly([at(s0, fo, y0), at(s1, fo, y0), at(s1, fo, y1), at(s0, fo, y1)], o, frameCol);
          fr(op.s0, op.s1, op.y0, op.y0 + f);
          fr(op.s0, op.s1, op.y1 - f, op.y1);
          fr(op.s0, op.s0 + f, op.y0, op.y1);
          fr(op.s1 - f, op.s1, op.y0, op.y1);
          const mid = (op.s0 + op.s1) / 2;
          fr(mid - f / 2, mid + f / 2, op.y0, op.y1);
          // Sill projecting slightly.
          M.box(at((op.s0 + op.s1) / 2, 0.04, 0), [al.x, 0, -al.y], o, (op.s1 - op.s0) / 2 + 0.05, 0.07, op.y0 - 0.06, op.y0, wall.clone().multiplyScalar(0.92));
          // Concrete eyebrow hood over the window: rain and sun shade on island houses.
          if (eyebrow && op.y1 + 0.35 < top - 0.3) {
            const hy = op.y1 + 0.12;
            S.box(at((op.s0 + op.s1) / 2, eyebrowD / 2, 0), [al.x, 0, -al.y], o, (op.s1 - op.s0) / 2 + 0.25, eyebrowD / 2, hy, hy + 0.11, trim.clone().lerp(wall, 0.6), false);
          }
          // Security grille on most windows: vertical bars and two rails, just proud of the wall.
          if (hash(bi, 28) < 0.42) {
            const go = 0.05;
            const bars = Math.max(3, Math.round((op.s1 - op.s0) / 0.13));
            for (let k = 0; k <= bars; k += 1) {
              const s = op.s0 + ((op.s1 - op.s0) * k) / bars;
              M.poly([at(s - 0.012, go, op.y0), at(s + 0.012, go, op.y0), at(s + 0.012, go, op.y1), at(s - 0.012, go, op.y1)], o, grilleCol);
            }
            for (const y of [op.y0 + 0.02, (op.y0 + op.y1) / 2, op.y1 - 0.02]) {
              M.poly([at(op.s0, go + 0.005, y - 0.018), at(op.s1, go + 0.005, y - 0.018), at(op.s1, go + 0.005, y + 0.018), at(op.s0, go + 0.005, y + 0.018)], o, grilleCol);
            }
          }
          // Window air-conditioner set into the bottom of the opening, jutting out over the yard.
          if (hash(bi * 13 + ei, Math.floor(op.s0 * 2)) < 0.26) {
            const sAc = op.s0 + 0.12 + (op.s1 - op.s0 - 0.9) * hash(bi, ei + 70);
            const acCol = new Color(hash(bi, 71) < 0.5 ? '#d8d4c8' : '#c4c2bb');
            M.box(at(sAc + 0.33, 0.1, 0), [al.x, 0, -al.y], o, 0.33, 0.26, op.y0 + 0.02, op.y0 + 0.44, acCol, false);
            // Intake louvres on the outer face, and a rust drip down the wall below.
            M.poly([at(sAc + 0.06, 0.365, op.y0 + 0.08), at(sAc + 0.6, 0.365, op.y0 + 0.08), at(sAc + 0.6, 0.365, op.y0 + 0.38), at(sAc + 0.06, 0.365, op.y0 + 0.38)], o, acCol.clone().multiplyScalar(0.55));
            M.poly([at(sAc + 0.3, 0.004, Math.max(floor, op.y0 - 0.9)), at(sAc + 0.4, 0.004, Math.max(floor, op.y0 - 0.9)), at(sAc + 0.38, 0.004, op.y0 - 0.06), at(sAc + 0.32, 0.004, op.y0 - 0.06)], o, wall.clone().multiplyScalar(0.62).lerp(new Color('#6b4a2c'), 0.25));
          }
        } else if (op.kind === 'door') {
          M.poly([at(op.s0, -depth, op.y0), at(op.s1, -depth, op.y0), at(op.s1, -depth, op.y1), at(op.s0, -depth, op.y1)], o, doorCol);
          // Porch light beside the door, and the power meter box on the same wall.
          M.box(at(op.s1 + 0.25, 0.06, 0), [al.x, 0, -al.y], o, 0.07, 0.06, op.y1 - 0.1, op.y1 + 0.16, new Color('#2b2a28'), false);
          M.poly([at(op.s1 + 0.2, 0.125, op.y1 - 0.06), at(op.s1 + 0.3, 0.125, op.y1 - 0.06), at(op.s1 + 0.3, 0.125, op.y1 + 0.1), at(op.s1 + 0.2, 0.125, op.y1 + 0.1)], o, new Color('#e8e0c8'));
          const sm = op.s0 - 0.75;
          if (sm > 0.3 && !openings.some((q) => q !== op && sm + 0.2 > q.s0 && sm - 0.2 < q.s1)) {
            M.box(at(sm, 0.08, 0), [al.x, 0, -al.y], o, 0.16, 0.08, floor + 1.25, floor + 1.7, new Color('#8e918f'), false);
            M.poly([at(sm - 0.08, 0.165, floor + 1.45), at(sm + 0.08, 0.165, floor + 1.45), at(sm + 0.08, 0.165, floor + 1.62), at(sm - 0.08, 0.165, floor + 1.62)], o, new Color('#1c2022'));
          }
          // Step down to the yard.
          const gs = Math.min(g0, g1);
          if (floor - gs > 0.12) M.box(at((op.s0 + op.s1) / 2, 0.45, 0), [al.x, 0, -al.y], o, 0.75, 0.45, gs - 0.2, floor - 0.02, new Color('#b9b4aa'));
        } else {
          // Roll-up door: horizontal slats via alternating shades.
          const slats = 14;
          for (let k = 0; k < slats; k += 1) {
            const y0 = op.y0 + ((op.y1 - op.y0) * k) / slats;
            const y1 = op.y0 + ((op.y1 - op.y0) * (k + 1)) / slats;
            const c = new Color('#cfd1cf').multiplyScalar(k % 2 ? 0.86 : 1);
            M.poly([at(op.s0, -depth, y0), at(op.s1, -depth, y0), at(op.s1, -depth, y1), at(op.s0, -depth, y1)], o, c);
          }
          // Driveway apron slab in front.
          drive.push([op.s0 - 0.6, op.s1 + 0.6]);
          const gs = Math.min(g0, g1);
          const sm = (op.s0 + op.s1) / 2;
          const pe = ed.a[0] + al.x * sm + ed.out.x * 3.1;
          const pn = ed.a[1] + al.y * sm + ed.out.y * 3.1;
          // Draped on the ground (lots slope), never below the door sill.
          const apron = [at(op.s0 - 0.3, 0, 0), at(op.s1 + 0.3, 0, 0), at(op.s1 + 0.3, 5.5, 0), at(op.s0 - 0.3, 5.5, 0)].map((v, k) => {
            const [e, n] = toEN(v);
            return [v[0], Math.max(opts.groundAt(e, n), k < 2 ? gs : -Infinity) + 0.06, v[2]] as V3;
          });
          if (hash(bi, 41) < 0.6 && roadClearance(pe + ed.out.x * 2.6, pn + ed.out.y * 2.6) > 0.4) {
            const near = (apron[0]![1] + apron[1]![1]) / 2;
            const far = (apron[2]![1] + apron[3]![1]) / 2;
            const grade = (near - far) / 5.5;
            const across = (apron[1]![1] - apron[0]![1] + apron[2]![1] - apron[3]![1]) / 2;
            const crossGrade = across / (op.s1 - op.s0 + 0.6) * (ed.out.x * al.y - ed.out.y * al.x);
            park({ e: pe, n: pn, g: near - 3.1 * grade, dirE: -ed.out.x, dirN: -ed.out.y, grade, crossGrade });
          }
          P.poly(apron, [0, 1, 0], new Color('#c9c5bb'), [0, 0, 0, 0]);
          pads.push(apron.map(toEN));
          driveway(toEN(apron[3]!), toEN(apron[2]!), ed.out.x, ed.out.y);
        }
      }
      // Carport: the slab carried out over the driveway on square columns.
      if (isFront && ed.len > 7 && kind === 'flat' && hash(bi, 40) < 0.55) {
        const w = Math.min(6, ed.len * 0.5);
        const s0 = ed.len - w - 0.2;
        const depth = 5.4;
        const farA = [ed.a[0] + al.x * s0 + ed.out.x * depth, ed.a[1] + al.y * s0 + ed.out.y * depth];
        const farB = [ed.a[0] + al.x * (s0 + w) + ed.out.x * depth, ed.a[1] + al.y * (s0 + w) + ed.out.y * depth];
        if (roadClearance(farA[0]!, farA[1]!) > 1.2 && roadClearance(farB[0]!, farB[1]!) > 1.2) {
          drive.push([s0 - 0.4, s0 + w + 0.4]);
          const gA = opts.groundAt(farA[0]!, farA[1]!);
          const gB = opts.groundAt(farB[0]!, farB[1]!);
          const slabTop = Math.min(top, floor + 2.9);
          const slabCol = slab;
          // Roof slab with fascia.
          S.poly([at(s0, 0, slabTop), at(s0 + w, 0, slabTop), at(s0 + w, depth + 0.3, slabTop), at(s0, depth + 0.3, slabTop)], [0, 1, 0], slabCol, [9, 9, 9, 9]);
          S.poly([at(s0, 0, slabTop - 0.25), at(s0 + w, 0, slabTop - 0.25), at(s0 + w, depth + 0.3, slabTop - 0.25), at(s0, depth + 0.3, slabTop - 0.25)], [0, -1, 0], wall.clone().multiplyScalar(0.92), [9, 9, 9, 9]);
          S.poly([at(s0, depth + 0.3, slabTop - 0.25), at(s0 + w, depth + 0.3, slabTop - 0.25), at(s0 + w, depth + 0.3, slabTop), at(s0, depth + 0.3, slabTop)], o, trim.clone().lerp(wall, 0.5), [9, 9, 9, 9]);
          S.poly([at(s0, 0, slabTop - 0.25), at(s0, depth + 0.3, slabTop - 0.25), at(s0, depth + 0.3, slabTop), at(s0, 0, slabTop)], [-al.x, 0, al.y], trim.clone().lerp(wall, 0.5), [9, 9, 9, 9]);
          S.poly([at(s0 + w, 0, slabTop - 0.25), at(s0 + w, depth + 0.3, slabTop - 0.25), at(s0 + w, depth + 0.3, slabTop), at(s0 + w, 0, slabTop)], [al.x, 0, -al.y], trim.clone().lerp(wall, 0.5), [9, 9, 9, 9]);
          // Columns at the outer corners.
          for (const [sc, gc] of [[s0 + 0.2, gA], [s0 + w - 0.2, gB]] as const) {
            S.box(at(sc, depth, 0), [al.x, 0, -al.y], o, 0.16, 0.16, Math.min(gc, floor) - 0.3, slabTop - 0.25, wall);
          }
          const outerHeight = Math.min(gA, gB) + 0.04;
          const innerHeight = floor - 0.02;
          // One or two cars under it, nose in.
          for (const [f, k] of (w > 5 ? [[0.28, 42], [0.72, 43]] : [[0.5, 42]]) as [number, number][]) {
            if (hash(bi, k) > 0.75) continue;
            const ce = ed.a[0] + al.x * (s0 + w * f) + ed.out.x * (depth * 0.5);
            const cn = ed.a[1] + al.y * (s0 + w * f) + ed.out.y * (depth * 0.5);
            park({ e: ce, n: cn, g: (innerHeight + outerHeight) / 2, dirE: -ed.out.x, dirN: -ed.out.y, grade: (innerHeight - outerHeight) / depth, crossGrade: 0 });
          }
          // Concrete pad under it and out toward the street.
          const pad = new Color('#bdb8ae');
          const padPts = [at(s0, 0, innerHeight), at(s0 + w, 0, innerHeight), at(s0 + w, depth, outerHeight), at(s0, depth, outerHeight)];
          P.poly(padPts, [0, 1, 0], pad, [0, 0, 0, 0]);
          pads.push(padPts.map(toEN));
          driveway(toEN(padPts[3]!), toEN(padPts[2]!), ed.out.x, ed.out.y);
        }
      }
      // Split-unit AC compressor at the foot of a side wall.
      if (!isFront && ed.len > 3 && hash(bi * 13 + ei, 30) < 0.22) {
        const s = ed.len * (0.3 + hash(bi, ei) * 0.4);
        const gy = opts.groundAt(ed.a[0] + al.x * s, ed.a[1] + al.y * s);
        M.box(at(s, 0.35, 0), [al.x, 0, -al.y], o, 0.42, 0.17, gy, gy + 0.62, new Color('#d7d8d3'), true);
        M.poly([at(s - 0.3, 0.522, gy + 0.08), at(s + 0.3, 0.522, gy + 0.08), at(s + 0.3, 0.522, gy + 0.54), at(s - 0.3, 0.522, gy + 0.54)], o, new Color('#4a4d4d'));
      }
    });

    // ---- front fence: painted block wall or chain-link along the street side of the lot.
    const fenceKind = hash(bi, 60);
    const fe = edges[frontEdge];
    if (!b.roof && fe && fenceKind < 0.55 && fe.len > 5) {
      const midE = fe.a[0] + fe.along.x * fe.len / 2, midN = fe.a[1] + fe.along.y * fe.len / 2;
      let off = -1;
      for (let t = 2; t <= 12; t += 0.5) {
        if (roadClearance(midE + fe.out.x * t, midN + fe.out.y * t) < 1.1) {
          off = t - 0.6;
          break;
        }
      }
      if (off > 2) {
        const block = fenceKind < 0.3;
        const fh = block ? 1.1 + hash(bi, 61) * 0.5 : 1.2;
        const s0 = -2 - hash(bi, 62) * 3, s1 = fe.len + 2 + hash(bi, 63) * 3;
        const gate = (() => {
          const d = Math.min(fe.len - 1, Math.max(1, fe.len * 0.5));
          return [d - 0.6, d + 0.6] as [number, number];
        })();
        const gaps = [...drive, ...(drive.length ? [] : [gate])];
        const P = (sv: number): EN => [fe.a[0] + fe.along.x * sv + fe.out.x * off, fe.a[1] + fe.along.y * sv + fe.out.y * off];
        const fo: V3 = [fe.out.x, 0, -fe.out.y];
        const fcol = block ? (hash(bi, 64) < 0.5 ? wall.clone().lerp(new Color('#ebe7dd'), 0.45) : new Color('#c9c5bb')) : wall;
        for (let sv = s0; sv < s1 - 0.01; sv += 1) {
          const sb = Math.min(s1, sv + 1);
          const smid = (sv + sb) / 2;
          if (gaps.some(([g0, g1]) => smid > g0 && smid < g1)) continue;
          const [ea, na] = P(sv), [eb, nb] = P(sb);
          if (roadClearance(ea, na) < 0.6 || roadClearance(eb, nb) < 0.6) continue;
          if (insideAnyBuilding(ea, na) || insideAnyBuilding(eb, nb)) continue;
          const ga = opts.groundAt(ea, na), gb = opts.groundAt(eb, nb);
          if (block) {
            const tk = 0.1;
            const q = (e: number, n: number, d: number, h: number): V3 => L(e + fe.out.x * d, n + fe.out.y * d, h);
            F.topY = Math.max(ga, gb) + fh + 0.08;
            F.poly([q(ea, na, tk, ga - 0.2), q(eb, nb, tk, gb - 0.2), q(eb, nb, tk, gb + fh), q(ea, na, tk, ga + fh)], fo, fcol, [0, 0, fh, fh]);
            F.poly([q(eb, nb, -tk, gb - 0.2), q(ea, na, -tk, ga - 0.2), q(ea, na, -tk, ga + fh), q(eb, nb, -tk, gb + fh)], [-fo[0], 0, -fo[2]], fcol, [0, 0, fh, fh]);
            F.poly([q(ea, na, -tk - 0.03, ga + fh), q(eb, nb, -tk - 0.03, gb + fh), q(eb, nb, tk + 0.03, gb + fh + 0.08), q(ea, na, tk + 0.03, ga + fh + 0.08)], [0, 1, 0], fcol.clone().multiplyScalar(0.95), [9, 9, 9, 9]);
          } else {
            chain.push([ea, na, ga, eb, nb, gb, fh]);
            if (Math.abs(sv - s0) < 1e-6 || Math.round(sv - s0) % 3 === 0) cylinder(M, L(ea, na, ga - 0.1), 0.03, fh + 0.15, POST, 6);
          }
        }
      }
    }
  });

  // The scene's environment intensity is small (the physical sky is very bright); glass mirrors the sky at full strength.
  const glassMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.04, metalness: 0.15, envMapIntensity: 13 });
  const metalMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05, side: DoubleSide });
  const roofMat = metalRoofMaterial();
  const meshes: Mesh[] = [];
  const add = (b: Builder, m: Material, name: string) => {
    if (!b.pos.length) return;
    const mesh = new Mesh(b.geometry(), m);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    meshes.push(mesh);
  };
  add(S, shell, 'pr-house-shell');
  add(P, shell, 'pr-paving');
  if (opts.blockMaterial) add(F, opts.blockMaterial, 'pr-block-walls');
  else add(F, shell, 'pr-block-walls');
  add(G, glassMat, 'pr-house-glass');
  add(M, metalMat, 'pr-house-fittings');
  add(R, roofMat, 'pr-house-roofs');
  let chainMat: Material | null = null;
  if (chain.length) {
    const pos: number[] = [];
    const uv: number[] = [];
    let u = 0;
    for (const [ea, na, ga, eb, nb, gb, h] of chain) {
      const len = Math.hypot(eb - ea, nb - na);
      const A = L(ea, na, ga), B = L(eb, nb, gb), At = L(ea, na, ga + h), Bt = L(eb, nb, gb + h);
      pos.push(...A, ...B, ...Bt, ...A, ...Bt, ...At);
      uv.push(u, 0, u + len, 0, u + len, h, u, 0, u + len, h, u, h);
      u += len;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
    g.computeVertexNormals();
    chainMat = chainLinkMaterial();
    const mesh = new Mesh(g, chainMat);
    mesh.name = 'pr-chain-link';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    meshes.push(mesh);
  }
  return {
    meshes,
    parking,
    pads,
    dispose() {
      for (const m of meshes) m.geometry.dispose();
      glassMat.dispose();
      metalMat.dispose();
      roofMat.dispose();
      chainMat?.dispose();
    },
  };
}

/** Galvanised chain-link: a diamond wire pattern cut by alpha, fading to a haze of wire at distance. */
function chainLinkMaterial(): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: '#a9adae', roughness: 0.5, metalness: 0.6, side: DoubleSide, alphaTest: 0.5, alphaToCoverage: true });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vCl;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvCl = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vCl;')
      .replace('#include <alphatest_fragment>', `
        vec2 dq = mat2(0.7071, -0.7071, 0.7071, 0.7071) * vCl / 0.05;
        vec2 fq = abs(fract(dq) - 0.5);
        float wire = 1.0 - smoothstep(0.0, 0.08, 0.5 - max(fq.x, fq.y));
        float px = length(fwidth(dq));
        // Unresolvable at distance: partial coverage instead of shimmering wires.
        diffuseColor.a = mix(wire, 0.32, smoothstep(0.15, 0.6, px));
        #include <alphatest_fragment>
      `);
  };
  mat.customProgramCacheKey = () => 'pr-chain-link';
  return mat;
}

function cylinder(B: Builder, base: V3, r: number, h: number, color: Color, seg: number): void {
  for (let i = 0; i < seg; i += 1) {
    const a0 = (i / seg) * Math.PI * 2;
    const a1 = ((i + 1) / seg) * Math.PI * 2;
    const p = (a: number, y: number): V3 => [base[0] + Math.cos(a) * r, y, base[2] + Math.sin(a) * r];
    const am = (a0 + a1) / 2;
    B.poly([p(a0, base[1]), p(a1, base[1]), p(a1, base[1] + h), p(a0, base[1] + h)], [Math.cos(am), 0, Math.sin(am)], color);
    B.poly([[base[0], base[1] + h + 0.08, base[2]], p(a0, base[1] + h), p(a1, base[1] + h)], [0, 1, 0], color);
  }
}
