import { BufferAttribute, BufferGeometry } from 'three';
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

export function roadSurface(frame: LocalOrigin, grid: HeightGrid, roads: readonly DetailRoad[], layer: 'kerb' | 'asphalt' | 'paint'): BufferGeometry {
  const positions: number[] = [];
  const step = grid.step * GROUND_STRIDE;
  const lift = { kerb: 0.05, asphalt: 0.1, paint: 0.13 }[layer];

  function emit(poly: EN[]) {
    if (poly.length < 3) return;
    const vertices = poly.map(([e, n]) => epsg8693ToLocal(e, n, drawnHeight(grid, GROUND_STRIDE, e, n) + lift, frame));
    for (let i = 2; i < vertices.length; i++) {
      positions.push(...vertices[0]!, ...vertices[i - 1]!, ...vertices[i]!);
    }
  }

  // The ground mesh splits each cell from southeast to northwest. Cutting
  // along that same diagonal keeps the entire surface at the intended lift.
  function drape(poly: EN[]) {
    strips(poly, 1, grid.minN, step, grid.rows, (row, south) => {
      strips(row, 0, grid.minE, step, grid.cols, (cell, west) => {
        const diagonal = west + south + step;
        emit(clip(cell, ([e, n]) => diagonal - (e + n)));
        emit(clip(cell, ([e, n]) => e + n - diagonal));
      });
    });
  }

  function ribbon(path: readonly EN[], radius: number) {
    for (let i = 1; i < path.length; i++) {
      const [e, n] = path[i - 1]!;
      const [x, y] = path[i]!;
      const length = Math.hypot(x - e, y - n);
      if (!length) continue;
      const de = (n - y) * radius / length;
      const dn = (x - e) * radius / length;
      drape([[e + de, n + dn], [e - de, n - dn], [x - de, y - dn], [x + de, y + dn]]);
    }
  }

  for (const road of roads) {
    if (layer === 'paint') {
      if (road.class !== 'secondary') continue;
      for (let s = 4; s + 3 < road.length - 2; s += 9) ribbon(subPath(road.path, s, s + 3), 0.07);
      continue;
    }
    const radius = layer === 'kerb' ? kerbRadius(road) : road.width / 2;
    ribbon(road.path, radius);
    // Rounded joins and end caps also follow the mesh right up to the boundary.
    for (const [e, n] of road.path) {
      drape(Array.from({ length: 18 }, (_, i) => {
        const angle = i * Math.PI / 9;
        return [e + Math.cos(angle) * radius, n + Math.sin(angle) * radius];
      }));
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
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
