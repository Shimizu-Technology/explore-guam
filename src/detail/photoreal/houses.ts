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
const WALL_PAINTS = ['#f4f2ec', '#f1ebdc', '#efe6d2', '#f3ead6', '#efe2d2', '#f6f4ef', '#ece6da', '#f7f6f2', '#eeeadf', '#ead9b0', '#e2c9a6', '#d3dfd2', '#d8e2e6', '#ecd0bb', '#dccfbd', '#e7dcc0', '#c9d6c4', '#f0dfb8'];
const TRIM_PAINTS = ['#f6f4ef', '#d9d2c3', '#8f8a7e', '#6e7b71', '#7d6b5a', '#f2efe6'];
const METAL_ROOFS = ['#7a3a2e', '#3f5d4c', '#4e6577', '#8c8b86', '#a85d3e'];
const DOORS = ['#6b4a33', '#ece8df', '#4a5560', '#7d5b3f', '#d8d2c4', '#5a3d2b'];

function hash(i: number, k: number): number {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function pick<T>(list: readonly T[], i: number, k: number): T {
  return list[Math.floor(hash(i, k) * list.length) % list.length]!;
}

class Builder {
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
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('prHag', new BufferAttribute(new Float32Array(this.hag), 1));
    g.setAttribute('prBelow', new BufferAttribute(new Float32Array(this.below), 1));
    g.computeBoundingSphere();
    return g;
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
}

/** A place a car can stand: centre (EPSG:8693), ground height, unit vector the nose points along. */
export interface ParkingSpot { e: number; n: number; g: number; dirE: number; dirN: number }

export interface HouseMeshes {
  readonly meshes: Mesh[];
  readonly parking: ParkingSpot[];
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
  const L = (e: number, n: number, h: number): V3 => [e - frame.originE, h, frame.originN - n];
  const roadPts: EN[] = [];
  const parking: ParkingSpot[] = [];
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

  buildings.forEach((b, bi) => {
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
    const wall = new Color(pick(WALL_PAINTS, bi, 1)).convertSRGBToLinear();
    const trim = new Color(pick(TRIM_PAINTS, bi, 2)).convertSRGBToLinear();
    const splash = wall.clone().multiplyScalar(0.94).lerp(new Color('#b4afa4').convertSRGBToLinear(), 0.15);
    const roofBright = fit ? 0.45 + fit.bright * 0.55 : 0.75;
    const slab = new Color('#d8d4cb').convertSRGBToLinear().multiplyScalar(roofBright);
    const hasParapet = kind === 'flat' && hash(bi, 3) < 0.4;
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
      const fascia = trim.clone().lerp(wall, 0.5);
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
        const tankCol = new Color(hash(bi, 10) < 0.6 ? '#1f2222' : '#d9d4c4').convertSRGBToLinear();
        cylinder(M, L(te, tn, top + 0.06), 0.7 + hash(bi, 11) * 0.25, 1.5, tankCol, 12);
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
        const tankCol = new Color(hash(bi, 10) < 0.6 ? '#1f2222' : '#d9d4c4').convertSRGBToLinear();
        cylinder(M, L(te, tn, deck), 0.7 + hash(bi, 11) * 0.25, 1.5, tankCol, 12);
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
      const roofCol = new Color(pick(METAL_ROOFS, bi, 4)).convertSRGBToLinear().multiplyScalar(0.6 + roofBright * 0.5);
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
      const pitch = winW + 1.6 + hash(bi, 24) * 1.6;
      for (let s = 0.9; s + winW < ed.len - 0.7; s += pitch) {
        const clash = openings.some((op) => op.kind !== 'win' && s < op.s1 + 0.5 && s + winW > op.s0 - 0.5);
        if (clash) continue;
        if (hash(bi * 31 + ei, Math.floor(s)) < 0.18) continue;
        for (const y of rows) {
          if (y + winH > top - Math.max(parapetH, 0.22) - 0.3) continue;
          openings.push({ s0: s, s1: s + winW, y0: y, y1: y + winH, kind: 'win' });
        }
      }
      const frameCol = new Color(hash(bi, 25) < 0.6 ? '#e9e7e2' : '#9aa0a3').convertSRGBToLinear();
      const grilleCol = new Color(hash(bi, 26) < 0.5 ? '#f0eee8' : '#2a2b2b').convertSRGBToLinear();
      const doorCol = new Color(pick(DOORS, bi, 27)).convertSRGBToLinear();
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
          G.poly([at(op.s0, -depth, op.y0), at(op.s1, -depth, op.y0), at(op.s1, -depth, op.y1), at(op.s0, -depth, op.y1)], o, new Color(1, 1, 1));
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
        } else if (op.kind === 'door') {
          M.poly([at(op.s0, -depth, op.y0), at(op.s1, -depth, op.y0), at(op.s1, -depth, op.y1), at(op.s0, -depth, op.y1)], o, doorCol);
          // Step down to the yard.
          const gs = Math.min(g0, g1);
          if (floor - gs > 0.12) M.box(at((op.s0 + op.s1) / 2, 0.45, 0), [al.x, 0, -al.y], o, 0.75, 0.45, gs - 0.2, floor - 0.02, new Color('#b9b4aa').convertSRGBToLinear());
        } else {
          // Roll-up door: horizontal slats via alternating shades.
          const slats = 14;
          for (let k = 0; k < slats; k += 1) {
            const y0 = op.y0 + ((op.y1 - op.y0) * k) / slats;
            const y1 = op.y0 + ((op.y1 - op.y0) * (k + 1)) / slats;
            const c = new Color('#cfd1cf').convertSRGBToLinear().multiplyScalar(k % 2 ? 0.86 : 1);
            M.poly([at(op.s0, -depth, y0), at(op.s1, -depth, y0), at(op.s1, -depth, y1), at(op.s0, -depth, y1)], o, c);
          }
          // Driveway apron slab in front.
          const gs = Math.min(g0, g1);
          const sm = (op.s0 + op.s1) / 2;
          const pe = ed.a[0] + al.x * sm + ed.out.x * 3.1;
          const pn = ed.a[1] + al.y * sm + ed.out.y * 3.1;
          if (hash(bi, 41) < 0.6 && roadClearance(pe + ed.out.x * 2.6, pn + ed.out.y * 2.6) > 0.4) {
            parking.push({ e: pe, n: pn, g: opts.groundAt(pe, pn), dirE: -ed.out.x, dirN: -ed.out.y });
          }
          S.poly([at(op.s0 - 0.3, 0, gs + 0.06), at(op.s1 + 0.3, 0, gs + 0.06), at(op.s1 + 0.3, 5.5, gs + 0.06), at(op.s0 - 0.3, 5.5, gs + 0.06)], [0, 1, 0], new Color('#c9c5bb').convertSRGBToLinear(), [0, 0, 0, 0]);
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
          // One or two cars under it, nose in.
          for (const [f, k] of (w > 5 ? [[0.28, 42], [0.72, 43]] : [[0.5, 42]]) as [number, number][]) {
            if (hash(bi, k) > 0.75) continue;
            const ce = ed.a[0] + al.x * (s0 + w * f) + ed.out.x * (depth * 0.5);
            const cn = ed.a[1] + al.y * (s0 + w * f) + ed.out.y * (depth * 0.5);
            parking.push({ e: ce, n: cn, g: opts.groundAt(ce, cn), dirE: -ed.out.x, dirN: -ed.out.y });
          }
          // Concrete pad under it and out toward the street.
          const pad = new Color('#bdb8ae').convertSRGBToLinear();
          const gp = Math.min(gA, gB, floor);
          S.poly([at(s0, 0, floor - 0.02), at(s0 + w, 0, floor - 0.02), at(s0 + w, depth, Math.max(gp, Math.min(gA, gB)) + 0.04), at(s0, depth, Math.max(gp, Math.min(gA, gB)) + 0.04)], [0, 1, 0], pad, [0, 0, 0, 0]);
        }
      }
      // Split-unit AC compressor at the foot of a side wall.
      if (!isFront && ed.len > 3 && hash(bi * 13 + ei, 30) < 0.22) {
        const s = ed.len * (0.3 + hash(bi, ei) * 0.4);
        const gy = opts.groundAt(ed.a[0] + al.x * s, ed.a[1] + al.y * s);
        M.box(at(s, 0.35, 0), [al.x, 0, -al.y], o, 0.42, 0.17, gy, gy + 0.62, new Color('#d7d8d3').convertSRGBToLinear(), true);
        M.poly([at(s - 0.3, 0.522, gy + 0.08), at(s + 0.3, 0.522, gy + 0.08), at(s + 0.3, 0.522, gy + 0.54), at(s - 0.3, 0.522, gy + 0.54)], o, new Color('#4a4d4d').convertSRGBToLinear());
      }
    });
  });

  // The scene's environment intensity is small (the physical sky is very bright); glass mirrors the sky at full strength.
  const glassMat = new MeshStandardMaterial({ color: '#10161a', roughness: 0.04, metalness: 0.15, envMapIntensity: 13 });
  const metalMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05, side: DoubleSide });
  const roofMat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.55 });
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
  add(G, glassMat, 'pr-house-glass');
  add(M, metalMat, 'pr-house-fittings');
  add(R, roofMat, 'pr-house-roofs');
  return {
    meshes,
    parking,
    dispose() {
      for (const m of meshes) m.geometry.dispose();
      glassMat.dispose();
      metalMat.dispose();
      roofMat.dispose();
    },
  };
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
