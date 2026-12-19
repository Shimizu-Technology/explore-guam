import { BufferAttribute, BufferGeometry, Color } from 'three';
import { epsg8693ToLocal, type LocalOrigin } from '../../graphics/threeRenderer';
import type { DetailRoad, EN, HeightGrid } from '../types';
import { drawnHeight, GROUND_STRIDE } from './landscape';

// Clip a convex polygon to a half-plane. Positive distances are inside.
function clip(points: EN[], distance: (p: EN) => number): EN[] {
  const result: EN[] = [];
  if (!points.length) return result;
  let a = points[points.length - 1]!;
  let da = distance(a);
  for (const b of points) {
    const db = distance(b);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      result.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
    if (db >= 0) result.push(b);
    a = b;
    da = db;
  }
  return result;
}

// Visit only the columns touched by each clipped row, even on long diagonals.
function strips(points: EN[], axis: 0 | 1, start: number, step: number, posts: number, visit: (poly: EN[], edge: number) => void) {
  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    min = Math.min(min, p[axis]);
    max = Math.max(max, p[axis]);
  }
  const first = Math.max(0, Math.floor((min - start) / step));
  const end = Math.min(Math.floor((posts - 1) / GROUND_STRIDE), Math.ceil((max - start) / step));
  for (let i = first; i < end; i++) {
    const edge = start + i * step;
    const section = clip(clip(points, p => p[axis] - edge), p => edge + step - p[axis]);
    if (section.length >= 3) visit(section, edge);
  }
}

// Leave 5 cm next to a close building, including along the narrow road.
export function kerbRadius(road: DetailRoad): number {
  const half = road.width / 2;
  return half + Math.max(0, Math.min(0.5, road.minBuildingClearance - half - 0.05));
}

const ASPHALT_CROWN = new Color('#626668');
const ASPHALT_TRACK = new Color('#515558');
const ASPHALT_SHOULDER = new Color('#6a6963');
const ASPHALT_GUTTER = new Color('#4c4f4d');
const KERB_INNER = new Color('#d0c8b6');
const KERB_OUTER = new Color('#ada690');
const PAINT_COLOR = new Color('#ebe4d0');

/** Smooth low-frequency weathering variation in [0.94, 1.06] so long roads never look repetitive. */
function macroWeather(e: number, n: number): number {
  const w1 = Math.sin(e * 0.085 + n * 0.052) * Math.cos(e * 0.041 - n * 0.073);
  const w2 = Math.sin(e * 0.21 - n * 0.16) * 0.5;
  return 1 + (w1 * 0.045 + w2 * 0.025);
}

export function roadSurface(frame: LocalOrigin, grid: HeightGrid, roads: readonly DetailRoad[], layer: 'kerb' | 'asphalt' | 'paint'): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  // Per vertex: signed offset from the centre line (m), half width (m), and distance to the
  // nearest end of the road (m); 0 half width means no lane (paint). The photoreal asphalt
  // places wheel tracks and edge dust with it.
  const across: number[] = [];
  const step = grid.step * GROUND_STRIDE;
  const lift = { kerb: 0.05, asphalt: 0.1, paint: 0.13 }[layer];
  const uvScale = layer === 'kerb' ? 2.4 : layer === 'asphalt' ? 3.2 : 2.0;
  const cTmp = new Color();

  function shadeVertex(e: number, n: number, edgeT: number): readonly [number, number, number] {
    if (layer === 'paint') return [PAINT_COLOR.r, PAINT_COLOR.g, PAINT_COLOR.b];
    const macro = macroWeather(e, n);
    if (layer === 'kerb') {
      const t = Math.max(0, Math.min(1, (edgeT - 0.72) / 0.28));
      cTmp.copy(KERB_INNER).lerp(KERB_OUTER, t * t).multiplyScalar(macro);
      return [cTmp.r, cTmp.g, cTmp.b];
    }
    // Asphalt: lighter sunlit crown, darker worn tire tracks, dusty warm shoulder & subtle kerb gutter shadow.
    const t = Math.max(0, Math.min(1, edgeT));
    if (t < 0.55) {
      const track = Math.sin((t / 0.55) * Math.PI);
      cTmp.copy(ASPHALT_CROWN).lerp(ASPHALT_TRACK, track * 0.75);
    } else if (t < 0.88) {
      const u = (t - 0.55) / 0.33;
      cTmp.copy(ASPHALT_TRACK).lerp(ASPHALT_SHOULDER, u * 0.65);
    } else {
      const u = (t - 0.88) / 0.12;
      cTmp.copy(ASPHALT_SHOULDER).lerp(ASPHALT_GUTTER, u);
    }
    cTmp.multiplyScalar(macro);
    return [cTmp.r, cTmp.g, cTmp.b];
  }

  type Lane = { half: number; end: (e: number, n: number) => number };
  let lane: Lane = { half: 0, end: () => 0 };
  function emit(poly: EN[], edgeRatio: (e: number, n: number) => number) {
    if (poly.length < 3) return;
    const vertices = poly.map(([e, n]) => {
      const signed = edgeRatio(e, n);
      const end = lane.end(e, n);
      const p = epsg8693ToLocal(e, n, drawnHeight(grid, GROUND_STRIDE, e, n) + lift, frame);
      const col = shadeVertex(e, n, Math.abs(signed));
      return { p, u: p[0] / uvScale, v: p[2] / uvScale, col, a: [signed * lane.half, lane.half, end] as const };
    });
    const v0 = vertices[0]!;
    for (let i = 2; i < vertices.length; i++) {
      const va = vertices[i - 1]!;
      const vb = vertices[i]!;
      // Wind every road triangle upward (+Y normal) so asphalt and kerbs can
      // render FrontSide and share the textured terrain/building shader program.
      const cross = (va.p[0] - v0.p[0]) * (vb.p[2] - v0.p[2]) - (va.p[2] - v0.p[2]) * (vb.p[0] - v0.p[0]);
      if (-cross >= 0) {
        positions.push(...v0.p, ...va.p, ...vb.p);
        uvs.push(v0.u, v0.v, va.u, va.v, vb.u, vb.v);
        colors.push(...v0.col, ...va.col, ...vb.col);
        across.push(...v0.a, ...va.a, ...vb.a);
      } else {
        positions.push(...v0.p, ...vb.p, ...va.p);
        uvs.push(v0.u, v0.v, vb.u, vb.v, va.u, va.v);
        colors.push(...v0.col, ...vb.col, ...va.col);
        across.push(...v0.a, ...vb.a, ...va.a);
      }
    }
  }

  // The ground mesh splits each cell from southeast to northwest. Cutting
  // along that same diagonal keeps the entire surface at the intended lift.
  function drape(poly: EN[], edgeRatio: (e: number, n: number) => number) {
    strips(poly, 1, grid.minN, step, grid.rows, (row, south) => {
      strips(row, 0, grid.minE, step, grid.cols, (cell, west) => {
        const diagonal = west + south + step;
        emit(clip(cell, ([e, n]) => diagonal - (e + n)), edgeRatio);
        emit(clip(cell, ([e, n]) => e + n - diagonal), edgeRatio);
      });
    });
  }

  function ribbon(path: readonly EN[], radius: number) {
    for (let i = 1; i < path.length; i++) {
      const [e, n] = path[i - 1]!;
      const [x, y] = path[i]!;
      const length = Math.hypot(x - e, y - n);
      if (!length) continue;
      const nx = (n - y) / length;
      const ny = (x - e) / length;
      const de = nx * radius;
      const dn = ny * radius;
      const edgeRatio = (pe: number, pn: number) => ((pe - e) * nx + (pn - n) * ny) / (radius || 1);
      drape([[e + de, n + dn], [e - de, n - dn], [x - de, y - dn], [x + de, y + dn]], edgeRatio);
    }
  }

  for (const road of roads) {
    if (layer === 'paint') {
      if (road.class !== 'secondary') continue;
      for (let s = 4; s + 3 < road.length - 2; s += 9) ribbon(subPath(road.path, s, s + 3), 0.07);
      continue;
    }
    const radius = layer === 'kerb' ? kerbRadius(road) : road.width / 2;
    const first = road.path[0]!;
    const last = road.path[road.path.length - 1]!;
    // Straight-line distance to the nearer end: close enough to arclength near the ends, where it matters.
    const end = (e: number, n: number) => Math.min(Math.hypot(e - first[0], n - first[1]), Math.hypot(e - last[0], n - last[1]));
    lane = { half: radius, end };
    ribbon(road.path, radius);
    // Rounded joins and end caps also follow the mesh right up to the boundary. They carry the
    // same signed offset as the ribbons around them (across the mean direction of travel), so
    // the lane markings they overlap agree.
    road.path.forEach(([e, n], i) => {
      const a = road.path[Math.max(0, i - 1)]!;
      const b = road.path[Math.min(road.path.length - 1, i + 1)]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = (a[1] - b[1]) / len;
      const ny = (b[0] - a[0]) / len;
      const edgeRatio = (pe: number, pn: number) => ((pe - e) * nx + (pn - n) * ny) / (radius || 1);
      drape(Array.from({ length: 18 }, (_, k) => {
        const angle = k * Math.PI / 9;
        return [e + Math.cos(angle) * radius, n + Math.sin(angle) * radius];
      }), edgeRatio);
    });
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  geometry.setAttribute('prRoad', new BufferAttribute(new Float32Array(across), 3));
  const normals = new Float32Array(positions.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  return geometry;
}

/** Pieces of `path` between arclengths [s0, s1]. */
function subPath(path: readonly EN[], s0: number, s1: number): EN[] {
  const out: EN[] = [];
  let acc = 0;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const lo = Math.max(s0, acc);
    const hi = Math.min(s1, acc + len);
    if (hi > lo && len > 0) {
      const p0: EN = [a[0] + ((b[0] - a[0]) * (lo - acc)) / len, a[1] + ((b[1] - a[1]) * (lo - acc)) / len];
      const p1: EN = [a[0] + ((b[0] - a[0]) * (hi - acc)) / len, a[1] + ((b[1] - a[1]) * (hi - acc)) / len];
      if (!out.length) out.push(p0);
      out.push(p1);
    }
    acc += len;
  }
  return out;
}
