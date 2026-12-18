import { decodeLabels, smoothLabels } from './roofGrid';
import type { MeasuredRoof } from './types';

type Vertex = readonly [number, number, number];

// Keep elevation when slicing even a vertical face along a grid boundary.
function clip(points: readonly Vertex[], axis: 0 | 1, limit: number, lower: boolean): Vertex[] {
  const result: Vertex[] = [];
  let a = points.at(-1);
  if (!a) return result;
  for (const b of points) {
    const inside = (v: Vertex) => lower ? v[axis] >= limit : v[axis] <= limit;
    if (inside(a) !== inside(b)) {
      const t = (limit - a[axis]) / (b[axis] - a[axis]);
      result.push([
        a[0] + t * (b[0] - a[0]),
        a[1] + t * (b[1] - a[1]),
        a[2] + t * (b[2] - a[2]),
      ]);
    }
    if (inside(b)) result.push(b);
    a = b;
  }
  return result;
}

/** Both surfaces are planar within each clipped piece, so their maximum
 * difference is attained at a vertex. Checking just the input vertices misses
 * low steps entirely enclosed by a triangle. */
export function roofContains(roof: MeasuredRoof) {
  const { e0, n0, cell, cols, rows } = roof.grid;
  const labels = smoothLabels(decodeLabels(roof.grid.labels, cols, rows), cols, rows);
  const [ox, oy] = roof.origin;
  return (face: readonly Vertex[]): boolean => {
    const fits = (v: Vertex, label: number) => {
      const [a, b, c] = roof.facets[label]!;
      return v[2] <= a * (v[0] - ox) + b * (v[1] - oy) + c + 1e-7;
    };
    if (roof.facets.length === 1) return face.every(v => fits(v, 0));
    const xs = face.map(v => (v[0] - e0) / cell);
    const ys = face.map(v => (v[1] - n0) / cell);
    const left = Math.max(0, Math.floor(Math.min(...xs)));
    const right = Math.min(cols - 1, Math.floor(Math.max(...xs)));
    const bottom = Math.max(0, Math.floor(Math.min(...ys)));
    const top = Math.min(rows - 1, Math.floor(Math.max(...ys)));
    if (left > right || bottom > top) return false;
    for (let r = bottom; r <= top; r++) {
      const y = n0 + cell * r;
      const strip = clip(clip(face, 1, y, true), 1, y + cell, false);
      if (!strip.length) continue;
      for (let c = left; c <= right;) {
        const start = c;
        const label = labels[r * cols + c]!;
        while (c <= right && labels[r * cols + c] === label) c++;
        const piece = clip(clip(strip, 0, e0 + start * cell, true), 0, e0 + c * cell, false);
        if (piece.some(v => !fits(v, label))) return false;
      }
    }
    return true;
  };
}
