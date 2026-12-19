import { BufferAttribute, BufferGeometry, Color } from 'three';
import { sampleGrid } from '../detailData';
import type { EN, HeightGrid } from '../types';
import { epsg8693ToLocal, type LocalOrigin } from '../../graphics/threeRenderer';
import { hash } from './random';

/**
 * Ground, backdrop and distant landscape as one watertight surface.
 *
 * The walkable ground keeps its 2 m mesh. The 10 m backdrop leaves out every cell
 * within 10 m of the sample, and a stitched strip joins the ground's exact edge
 * vertices to the backdrop's, so there is no step, gap or seam at the boundary.
 * Beyond the 1.5 km backdrop an apron eases the last measured heights toward a
 * smoothed regional level under the fog, so the crop never shows as a cliff.
 */

export const GROUND_STRIDE = 2;
/** Backdrop outside the sample sits this far below its measured height. */
export const BACKDROP_SINK_M = 0.15;
/** Distances beyond the backdrop edge of each apron row, in metres. */
export const APRON_ROWS_M = [0, 80, 200, 400, 800, 1500, 2600] as const;

/** Height of the drawn triangle mesh over `grid` sampled every `stride` posts. */
export function drawnHeight(grid: HeightGrid, stride: number, e: number, n: number): number {
  const step = grid.step * stride;
  const cols = Math.floor((grid.cols - 1) / stride) + 1;
  const rows = Math.floor((grid.rows - 1) / stride) + 1;
  const fx = Math.min(Math.max((e - grid.minE) / step, 0), cols - 1);
  const fy = Math.min(Math.max((n - grid.minN) / step, 0), rows - 1);
  const c0 = Math.min(Math.floor(fx), cols - 2);
  const r0 = Math.min(Math.floor(fy), rows - 2);
  const tx = fx - c0;
  const ty = fy - r0;
  const h = (c: number, r: number) => grid.heights[r * stride * grid.cols + c * stride]!;
  const a = h(c0, r0);
  const b = h(c0 + 1, r0);
  const d = h(c0, r0 + 1);
  const f = h(c0 + 1, r0 + 1);
  // Matches the index order in terrainGeometry: triangles (a, b, d) and (b, f, d).
  if (tx + ty <= 1) return a + (b - a) * tx + (d - a) * ty;
  return f + (d - f) * (1 - tx) + (b - f) * (1 - ty);
}

export interface TerrainOptions {
  readonly sink?: (e: number, n: number) => number;
  readonly muted?: boolean;
  /** Leave out the cell whose south-west post is (col, row), in stride units. */
  readonly skipCell?: (col: number, row: number) => boolean;
}

/** Terrain from a height grid, sampled every `stride` posts, with ground colours from slope. */
export function terrainGeometry(frame: LocalOrigin, grid: HeightGrid, stride: number, opts: TerrainOptions): BufferGeometry {
  const cols = Math.floor((grid.cols - 1) / stride) + 1;
  const rows = Math.floor((grid.rows - 1) / stride) + 1;
  const positions = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const low = new Color(opts.muted ? '#71895d' : '#6f9a58');
  const high = new Color(opts.muted ? '#8c9f78' : '#8db06a');
  const soil = new Color(opts.muted ? '#a59a7f' : '#a8946a');
  const c = new Color();
  for (let r = 0; r < rows; r += 1) {
    for (let col = 0; col < cols; col += 1) {
      const gi = r * stride * grid.cols + col * stride;
      const e = grid.minE + col * stride * grid.step;
      const n = grid.minN + r * stride * grid.step;
      let h = grid.heights[gi]!;
      if (opts.sink) h -= opts.sink(e, n);
      const [x, y, z] = epsg8693ToLocal(e, n, h, frame);
      const k = (r * cols + col) * 3;
      const uvIdx = (r * cols + col) * 2;
      positions[k] = x;
      positions[k + 1] = y;
      positions[k + 2] = z;
      uvs[uvIdx] = x / 4.8;
      uvs[uvIdx + 1] = z / 4.8;
      // Slope from neighbours: steeper ground shows more soil.
      // At the edge take the inward difference on that axis, never a different row.
      const adjacentCol = col + 1 < cols ? col + 1 : Math.max(0, col - 1);
      const adjacentRow = r + 1 < rows ? r + 1 : Math.max(0, r - 1);
      const he = grid.heights[(r * grid.cols + adjacentCol) * stride]!;
      const hn = grid.heights[(adjacentRow * grid.cols + col) * stride]!;
      const slope = Math.hypot(he - grid.heights[gi]!, hn - grid.heights[gi]!) / (stride * grid.step);
      const noise = hash(gi) * 0.18;
      c.copy(low).lerp(high, Math.min(1, noise + 0.35)).lerp(soil, Math.min(0.7, slope * 1.4));
      colors[k] = c.r;
      colors[k + 1] = c.g;
      colors[k + 2] = c.b;
    }
  }
  const index: number[] = [];
  for (let r = 0; r < rows - 1; r += 1) {
    for (let col = 0; col < cols - 1; col += 1) {
      if (opts.skipCell?.(col, r)) continue;
      const a = r * cols + col;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      // East crossed with north points up in the local frame.
      index.push(a, b, d, b, e, d);
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(positions, 3));
  geom.setAttribute('color', new BufferAttribute(colors, 3));
  geom.setAttribute('uv', new BufferAttribute(uvs, 2));
  geom.setIndex(index);
  geom.computeVertexNormals();
  return geom;
}

/** Vertical soil skirt under the sample edge, a second guard against any gap. */
export function skirtGeometry(frame: LocalOrigin, grid: HeightGrid, depth: number): BufferGeometry {
  const pos: number[] = [];
  const maxE = grid.minE + (grid.cols - 1) * grid.step;
  const maxN = grid.minN + (grid.rows - 1) * grid.step;
  const edges: [number, number, number, number][] = [
    [grid.minE, grid.minN, maxE, grid.minN],
    [maxE, grid.minN, maxE, maxN],
    [maxE, maxN, grid.minE, maxN],
    [grid.minE, maxN, grid.minE, grid.minN],
  ];
  for (const [e0, n0, e1, n1] of edges) {
    const steps = Math.round(Math.hypot(e1 - e0, n1 - n0) / 2);
    for (let i = 0; i < steps; i += 1) {
      const ea = e0 + ((e1 - e0) * i) / steps;
      const na = n0 + ((n1 - n0) * i) / steps;
      const eb = e0 + ((e1 - e0) * (i + 1)) / steps;
      const nb = n0 + ((n1 - n0) * (i + 1)) / steps;
      const ha = sampleGrid(grid, ea, na);
      const hb = sampleGrid(grid, eb, nb);
      const a = epsg8693ToLocal(ea, na, ha, frame);
      const b = epsg8693ToLocal(eb, nb, hb, frame);
      const a2 = epsg8693ToLocal(ea, na, ha - depth, frame);
      const b2 = epsg8693ToLocal(eb, nb, hb - depth, frame);
      pos.push(...a, ...a2, ...b, ...b, ...a2, ...b2);
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geom.computeVertexNormals();
  return geom;
}

interface Loop {
  /** Vertex indices into the source geometry, counter-clockwise from the south-west corner. */
  readonly index: number[];
  /** Perimeter parameter in [0, 4): side number plus fraction along it. */
  readonly t: number[];
}

/** Counter-clockwise loop of grid posts around the rectangle of posts c0..c1 × r0..r1. */
function postLoop(cols: number, c0: number, r0: number, c1: number, r1: number): Loop {
  const index: number[] = [];
  const t: number[] = [];
  const w = c1 - c0;
  const h = r1 - r0;
  for (let k = 0; k < w; k += 1) { index.push(r0 * cols + c0 + k); t.push(k / w); }
  for (let k = 0; k < h; k += 1) { index.push((r0 + k) * cols + c1); t.push(1 + k / h); }
  for (let k = 0; k < w; k += 1) { index.push(r1 * cols + c1 - k); t.push(2 + k / w); }
  for (let k = 0; k < h; k += 1) { index.push((r1 - k) * cols + c0); t.push(3 + k / h); }
  return { index, t };
}

/** Triangles joining two closed loops (inner and outer) by their perimeter parameter. */
function zip(inner: number, nIn: number, tIn: (i: number) => number, outer: number, nOut: number, tOut: (i: number) => number): [number, number, number][] {
  const tris: [number, number, number][] = [];
  let i = 0;
  let o = 0;
  while (i < nIn || o < nOut) {
    const ti = i < nIn ? (i + 1 < nIn ? tIn(i + 1) : 4) : Infinity;
    const to = o < nOut ? (o + 1 < nOut ? tOut(o + 1) : 4) : Infinity;
    if (ti <= to) {
      tris.push([inner + i, inner + ((i + 1) % nIn), outer + (o % nOut)]);
      i += 1;
    } else {
      tris.push([inner + (i % nIn), outer + ((o + 1) % nOut), outer + o]);
      o += 1;
    }
  }
  return tris;
}

function copyVertex(src: BufferGeometry, i: number, out: { pos: number[]; col: number[]; nrm: number[] }): void {
  const p = src.getAttribute('position');
  const c = src.getAttribute('color');
  const nm = src.getAttribute('normal');
  out.pos.push(p.getX(i), p.getY(i), p.getZ(i));
  out.col.push(c.getX(i), c.getY(i), c.getZ(i));
  out.nrm.push(nm.getX(i), nm.getY(i), nm.getZ(i));
}

/** Upward winding for every triangle (local y up). */
function upward(pos: readonly number[], tris: readonly [number, number, number][]): number[] {
  const index: number[] = [];
  for (const [a, b, c] of tris) {
    const ax = pos[a * 3]!;
    const az = pos[a * 3 + 2]!;
    const cross = (pos[b * 3]! - ax) * (pos[c * 3 + 2]! - az) - (pos[b * 3 + 2]! - az) * (pos[c * 3]! - ax);
    // y component of (b - a) × (c - a) is -cross in a right-handed x, y, z frame.
    if (-cross >= 0) index.push(a, b, c);
    else index.push(a, c, b);
  }
  return index;
}

/**
 * The strip between the ground's edge (every 2 m) and the backdrop posts 10 m
 * outside it. Inner and outer vertices copy position, colour and normal from the
 * meshes they meet, so lighting and colour continue across both joins.
 */
export function edgeStripGeometry(ground: BufferGeometry, groundGrid: HeightGrid, backdrop: BufferGeometry, backdropGrid: HeightGrid, hole: { c0: number; r0: number; c1: number; r1: number }): BufferGeometry {
  const gCols = Math.floor((groundGrid.cols - 1) / GROUND_STRIDE) + 1;
  const gRows = Math.floor((groundGrid.rows - 1) / GROUND_STRIDE) + 1;
  const inner = postLoop(gCols, 0, 0, gCols - 1, gRows - 1);
  const outer = postLoop(backdropGrid.cols, hole.c0, hole.r0, hole.c1, hole.r1);
  const out = { pos: [] as number[], col: [] as number[], nrm: [] as number[] };
  for (const i of inner.index) copyVertex(ground, i, out);
  for (const i of outer.index) copyVertex(backdrop, i, out);
  const tris = zip(0, inner.index.length, (i) => inner.t[i]!, inner.index.length, outer.index.length, (i) => outer.t[i]!);
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(out.pos), 3));
  geom.setAttribute('color', new BufferAttribute(new Float32Array(out.col), 3));
  geom.setAttribute('normal', new BufferAttribute(new Float32Array(out.nrm), 3));
  geom.setIndex(upward(out.pos, tris));
  return geom;
}

/**
 * Apron from the backdrop's outer edge to 2.6 km beyond it. The first row copies
 * the backdrop edge exactly; later rows smooth the edge heights along the
 * perimeter and ease them toward the regional mean, fading into the fog colour.
 */
export function apronGeometry(frame: LocalOrigin, backdrop: BufferGeometry, grid: HeightGrid, fog: Color): BufferGeometry {
  const loop = postLoop(grid.cols, 0, 0, grid.cols - 1, grid.rows - 1);
  const m = loop.index.length;
  const edgeH = loop.index.map((i) => backdrop.getAttribute('position').getY(i));
  const mean = edgeH.reduce((a, b) => a + b, 0) / m;
  const cE = grid.minE + ((grid.cols - 1) * grid.step) / 2;
  const cN = grid.minN + ((grid.rows - 1) * grid.step) / 2;
  const halfE0 = ((grid.cols - 1) * grid.step) / 2;
  const halfN0 = ((grid.rows - 1) * grid.step) / 2;
  const out = { pos: [] as number[], col: [] as number[], nrm: [] as number[] };
  for (const i of loop.index) copyVertex(backdrop, i, out);
  const tint = new Color('#7f9470');
  const c = new Color();
  for (let r = 1; r < APRON_ROWS_M.length; r += 1) {
    const d = APRON_ROWS_M[r]!;
    const halfE = halfE0 + d;
    const halfN = halfN0 + d;
    const window = Math.max(1, Math.round((d / 10) * 0.6));
    const blend = Math.min(1, d / 1200);
    for (let k = 0; k < m; k += 1) {
      let sum = 0;
      for (let w = -window; w <= window; w += 1) sum += edgeH[(k + w + m * 4) % m]!;
      const smooth = sum / (2 * window + 1);
      const h = smooth * (1 - blend) + mean * blend - d * 0.02;
      const t = loop.t[k]!;
      const side = Math.floor(t);
      const f = t - side;
      const [ue, un]: EN = side === 0 ? [-1 + 2 * f, -1] : side === 1 ? [1, -1 + 2 * f] : side === 2 ? [1 - 2 * f, 1] : [-1, 1 - 2 * f];
      out.pos.push(...epsg8693ToLocal(cE + ue * halfE, cN + un * halfN, h, frame));
      c.copy(tint).lerp(fog, Math.min(0.85, d / 2600));
      out.col.push(c.r, c.g, c.b);
      out.nrm.push(0, 1, 0);
    }
  }
  const tris: [number, number, number][] = [];
  for (let r = 0; r + 1 < APRON_ROWS_M.length; r += 1) {
    const a0 = r * m;
    const b0 = (r + 1) * m;
    for (let k = 0; k < m; k += 1) {
      const k1 = (k + 1) % m;
      tris.push([a0 + k, a0 + k1, b0 + k], [a0 + k1, b0 + k1, b0 + k]);
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(out.pos), 3));
  geom.setAttribute('color', new BufferAttribute(new Float32Array(out.col), 3));
  geom.setAttribute('normal', new BufferAttribute(new Float32Array(out.nrm), 3));
  geom.setIndex(upward(out.pos, tris));
  // Recompute normals for the far rows only; the first row keeps the backdrop's.
  const keep = out.nrm.slice(0, m * 3);
  geom.computeVertexNormals();
  const normal = geom.getAttribute('normal') as BufferAttribute;
  for (let i = 0; i < m; i += 1) normal.setXYZ(i, keep[i * 3]!, keep[i * 3 + 1]!, keep[i * 3 + 2]!);
  return geom;
}

/** Darkens ground colours under canopies and at wall feet: static contact shading. */
export function shadeGround(
  ground: BufferGeometry,
  grid: HeightGrid,
  spots: readonly { e: number; n: number; r: number; k: number }[],
): void {
  const cols = Math.floor((grid.cols - 1) / GROUND_STRIDE) + 1;
  const rows = Math.floor((grid.rows - 1) / GROUND_STRIDE) + 1;
  const color = ground.getAttribute('color') as BufferAttribute;
  const factor = new Float32Array(cols * rows).fill(1);
  const step = grid.step * GROUND_STRIDE;
  for (const s of spots) {
    const c0 = Math.max(0, Math.floor((s.e - s.r - grid.minE) / step));
    const c1 = Math.min(cols - 1, Math.ceil((s.e + s.r - grid.minE) / step));
    const r0 = Math.max(0, Math.floor((s.n - s.r - grid.minN) / step));
    const r1 = Math.min(rows - 1, Math.ceil((s.n + s.r - grid.minN) / step));
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        const d = Math.hypot(grid.minE + c * step - s.e, grid.minN + r * step - s.n) / s.r;
        if (d >= 1) continue;
        const i = r * cols + c;
        factor[i] = Math.min(factor[i]!, 1 - s.k * (1 - d * d));
      }
    }
  }
  for (let i = 0; i < factor.length; i += 1) {
    const f = factor[i]!;
    if (f < 1) color.setXYZ(i, color.getX(i) * f, color.getY(i) * f, color.getZ(i) * f);
  }
  color.needsUpdate = true;
}
