import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
  type Material,
} from 'three';
import type { DetailBuilding, DetailManifest, EN } from '../types';
import { epsg8693ToLocal, type LocalOrigin } from '../../graphics/threeRenderer';
import { distanceToPath, distanceToSegment, pointInRing } from '../walkModel';
import { kerbRadius } from './roads';
import { MAX_PROJECTION_M } from './architecture';
import { distanceToFlatCorridor } from './canopy';
import { hash, seeded } from './random';

/**
 * Procedural tropical planting: coconut palms, broadleaf shade trees (some in
 * flame-tree bloom), flowering shrubs and, outside the sample, low-detail canopy
 * clumps. Positions are illustrative, not mapped trees.
 */

/** Tallest plant anywhere in the scene, in metres above the ground at its trunk. For flight integration (#5). */
export const MAX_PLANT_HEIGHT_M = 11;
/** Check taller crowns against downhill terrain under their outer branches. */
const SLOPE_CHECK_HEIGHT_M = 7;
/** Clear gap between any canopy and the drawn kerb edge. */
export const ROAD_CANOPY_GAP_M = 1;
/** No plant stands within this distance of a mapped junction. */
export const JUNCTION_CLEARANCE_M = 14;
/** No plant stands within this distance of the walk start. */
export const START_CLEARANCE_M = 15;
/** Clear gap between procedural crowns and the flat-ended measured Lirio corridor. */
export const CORRIDOR_PLANT_GAP_M = 0.5;
/** Corridor kept clear beyond each road that leaves the sample, so the road's line of sight continues. */
export const EXIT_CORRIDOR_HALF_WIDTH_M = 14;

export type PlantKind = 'palm' | 'broadleaf' | 'flame' | 'shrub' | 'clump';

export interface Plant {
  readonly kind: PlantKind;
  readonly e: number;
  readonly n: number;
  /** Drawn ground height at the trunk. */
  readonly ground: number;
  /** Canopy radius in metres. */
  readonly radius: number;
  /** Furthest horizontal reach of any part of the plant from its trunk base, in metres. */
  readonly reach: number;
  /** Top of the plant (GUVD04 metres). */
  readonly top: number;
  /** Trunk height in metres (0 for shrubs and clumps). */
  readonly trunk: number;
  readonly yaw: number;
  readonly tint: number;
  /** Inside the sample (true) or part of the backdrop. */
  readonly inSample: boolean;
}

export interface PlacementOptions {
  readonly lite?: boolean;
  /** Drawn ground height inside the sample. */
  readonly groundAt: (e: number, n: number) => number;
  /** Drawn backdrop height outside the sample. */
  readonly backdropAt: (e: number, n: number) => number;
  /** Half width (E–W) of the backdrop rectangle around the sample centre. */
  readonly backdropHalfE: number;
  /** Half height (N–S) of the backdrop rectangle around the sample centre. */
  readonly backdropHalfN: number;
  readonly stitchWidth: number;
}

/** Distance from the drawn kerb edge of the nearest road (negative on the road). */
export function roadEdgeDistance(manifest: Pick<DetailManifest, 'roads'>, e: number, n: number): number {
  let best = Infinity;
  for (const r of manifest.roads) best = Math.min(best, distanceToPath(e, n, r.path) - kerbRadius(r));
  return best;
}

interface Footprint {
  readonly b: DetailBuilding;
  readonly minE: number;
  readonly maxE: number;
  readonly minN: number;
  readonly maxN: number;
}

/** Distance to the nearest footprint (0 inside one). */
function nearestBuilding(fps: readonly Footprint[], e: number, n: number, within: number): number {
  let d = Infinity;
  for (const f of fps) {
    if (e < f.minE - within || e > f.maxE + within || n < f.minN - within || n > f.maxN + within) continue;
    const ring = f.b.ring;
    let dd = pointInRing(e, n, ring) ? 0 : Infinity;
    if (dd > 0) for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) dd = Math.min(dd, distanceToSegment(e, n, ring[j]!, ring[i]!));
    d = Math.min(d, dd);
  }
  return d;
}

/** Rays beyond each road end that touches the sample edge. */
function exitRays(manifest: DetailManifest): { o: EN; dir: EN }[] {
  const b = manifest.bounds;
  const rays: { o: EN; dir: EN }[] = [];
  for (const r of manifest.roads) {
    for (const [end, prev] of [[r.path[0]!, r.path[1]!], [r.path[r.path.length - 1]!, r.path[r.path.length - 2]!]] as const) {
      const onEdge = Math.min(Math.abs(end[0] - b.minE), Math.abs(end[0] - b.maxE), Math.abs(end[1] - b.minN), Math.abs(end[1] - b.maxN)) < 0.5;
      if (!onEdge) continue;
      const dx = end[0] - prev[0];
      const dy = end[1] - prev[1];
      const l = Math.hypot(dx, dy) || 1;
      rays.push({ o: end, dir: [dx / l, dy / l] });
    }
  }
  return rays;
}

function inCorridor(rays: readonly { o: EN; dir: EN }[], e: number, n: number): boolean {
  for (const { o, dir } of rays) {
    const t = (e - o[0]) * dir[0] + (n - o[1]) * dir[1];
    if (t < -5 || t > 400) continue;
    const perp = Math.abs((e - o[0]) * dir[1] - (n - o[1]) * dir[0]);
    if (perp < EXIT_CORRIDOR_HALF_WIDTH_M + t * 0.05) return true;
  }
  return false;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Smooth value noise on a 90 m lattice, in [0, 1]. */
function patch(e: number, n: number): number {
  const s = 90;
  const fx = e / s;
  const fy = n / s;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = smoothstep(0, 1, fx - x0);
  const ty = smoothstep(0, 1, fy - y0);
  const v = (x: number, y: number) => hash(x * 157 + y * 311);
  const a = v(x0, y0) * (1 - tx) + v(x0 + 1, y0) * tx;
  const b = v(x0, y0 + 1) * (1 - tx) + v(x0 + 1, y0 + 1) * tx;
  return a * (1 - ty) + b * ty;
}

const PALM_CROWN_RADIUS = 2.6;
const PALM_LEAN_M = 0.9;

/** Places the plants deterministically, keeping every road, junction and the start clear. */
export function placeVegetation(manifest: DetailManifest, opts: PlacementOptions): Plant[] {
  const rand = seeded(9203);
  const b = manifest.bounds;
  const fps: Footprint[] = manifest.buildings.map((bd) => {
    const es = bd.ring.map((p) => p[0]);
    const ns = bd.ring.map((p) => p[1]);
    return { b: bd, minE: Math.min(...es), maxE: Math.max(...es), minN: Math.min(...ns), maxN: Math.max(...ns) };
  });
  const keepOut: EN[] = manifest.junctions.map((j) => [j.e, j.n] as const);
  const start: EN = [manifest.start.e, manifest.start.n];
  const rays = exitRays(manifest);
  const corridor = manifest.canopy;
  const plants: Plant[] = [];

  const spacing = opts.lite ? 10.5 : 7.8;
  for (let n = b.minN + spacing / 2; n < b.maxN; n += spacing) {
    for (let e = b.minE + spacing / 2; e < b.maxE; e += spacing) {
      const pe = e + (rand() - 0.5) * spacing * 0.9;
      const pn = n + (rand() - 0.5) * spacing * 0.9;
      const roll = rand();
      const sizeRoll = rand();
      const yaw = rand() * Math.PI * 2;
      const tint = rand();
      if (pe < b.minE + 1 || pe > b.maxE - 1 || pn < b.minN + 1 || pn > b.maxN - 1) continue;
      const near = nearestBuilding(fps, pe, pn, 12);
      if (near === 0) continue;
      const yard = near < 7;
      // Open lawns and denser groves instead of an even orchard.
      if (!yard && rand() > 0.25 + 0.85 * smoothstep(0.25, 0.7, patch(pe + 4000, pn))) continue;
      let kind: PlantKind | 'none';
      if (yard) kind = roll < 0.3 ? 'palm' : roll < 0.62 ? 'shrub' : roll < 0.8 ? 'broadleaf' : roll < 0.84 ? 'flame' : 'shrub';
      else kind = roll < 0.18 ? 'palm' : roll < 0.62 ? 'broadleaf' : roll < 0.7 ? 'flame' : roll < 0.82 ? 'shrub' : 'none';
      if (kind === 'none') continue;
      const plant = makePlant(kind, pe, pn, opts.groundAt(pe, pn), sizeRoll, yaw, tint, true);
      // Canopy and trunk stay off every road, kerb, junction, start and the measured Lirio corridor.
      if (corridor && distanceToFlatCorridor(pe, pn, corridor.route, corridor.corridorHalfWidth) < plant.reach + CORRIDOR_PLANT_GAP_M) continue;
      if (roadEdgeDistance(manifest, pe, pn) < plant.reach + ROAD_CANOPY_GAP_M) continue;
      if (keepOut.some(([je, jn]) => Math.hypot(pe - je, pn - jn) < JUNCTION_CLEARANCE_M + plant.reach)) continue;
      if (Math.hypot(pe - start[0], pn - start[1]) < START_CLEARANCE_M + plant.reach) continue;
      // Reserve the crown (including palm lean) and overhanging architecture.
      if (near < plant.reach + MAX_PROJECTION_M) continue;
      if (pe - plant.reach < b.minE || pe + plant.reach > b.maxE || pn - plant.reach < b.minN || pn + plant.reach > b.maxN) continue;
      // On steep slopes, ensure the canopy stays within MAX_PLANT_HEIGHT_M of the downhill ground under its reach.
      if (plant.top - plant.ground > SLOPE_CHECK_HEIGHT_M) {
        const r = plant.reach + 1;
        let minNearby = plant.ground;
        for (let k = 0; k < 8; k += 1) {
          const a = (k * Math.PI) / 4;
          const ge = Math.min(b.maxE, Math.max(b.minE, pe + Math.cos(a) * r));
          const gn = Math.min(b.maxN, Math.max(b.minN, pn + Math.sin(a) * r));
          minNearby = Math.min(minNearby, opts.groundAt(ge, gn));
        }
        if (plant.top - minNearby > MAX_PLANT_HEIGHT_M) continue;
      }
      plants.push(plant);
    }
  }

  // Backdrop: the same mix near the sample, fading to low-detail canopy clumps.
  const halfE = opts.backdropHalfE;
  const halfN = opts.backdropHalfN;
  const maxHalf = Math.max(halfE, halfN);
  const cE = (b.minE + b.maxE) / 2;
  const cN = (b.minN + b.maxN) / 2;
  const step = opts.lite ? 24 : 16;
  for (let n = cN - halfN + step / 2; n < cN + halfN; n += step) {
    for (let e = cE - halfE + step / 2; e < cE + halfE; e += step) {
      const pe = e + (rand() - 0.5) * step * 0.9;
      const pn = n + (rand() - 0.5) * step * 0.9;
      const roll = rand();
      const sizeRoll = rand();
      const yaw = rand() * Math.PI * 2;
      const tint = rand();
      const dx = Math.max(b.minE - pe, 0, pe - b.maxE);
      const dy = Math.max(b.minN - pn, 0, pn - b.maxN);
      const d = Math.hypot(dx, dy);
      // Stay off the stitched strip (10 m) so every trunk stands on the plain backdrop.
      if (Math.max(dx, dy) < opts.stitchWidth + 2) continue;
      if (Math.abs(pe - cE) > halfE - 12 || Math.abs(pn - cN) > halfN - 12) continue;
      // Patchy woodland: dense groves, open fields, thinning with distance.
      const grove = smoothstep(0.3, 0.72, patch(pe, pn));
      const density = (d < 60 ? 0.55 : 0) + grove * 0.9 * (1 - d / (maxHalf * 1.6));
      if (roll > density) continue;
      if (inCorridor(rays, pe, pn)) continue;
      const kindRoll = rand();
      const kind: PlantKind = d < 70 && !opts.lite ? (kindRoll < 0.15 ? 'palm' : kindRoll < 0.35 ? 'flame' : 'broadleaf') : 'clump';
      const plant = makePlant(kind, pe, pn, opts.backdropAt(pe, pn), sizeRoll, yaw, tint, false);
      // Nothing from the backdrop leans over the sample edge or into the measured Lirio corridor.
      if (d < plant.reach + 1) continue;
      if (corridor && distanceToFlatCorridor(pe, pn, corridor.route, corridor.corridorHalfWidth) < plant.reach + CORRIDOR_PLANT_GAP_M) continue;
      // Edge footprints extend beyond the tile, even past the stitched strip.
      const clearance = plant.reach + MAX_PROJECTION_M;
      if (nearestBuilding(fps, pe, pn, clearance) < clearance) continue;
      plants.push(plant);
    }
  }
  return plants;
}

function makePlant(kind: PlantKind, e: number, n: number, ground: number, s: number, yaw: number, tint: number, inSample: boolean): Plant {
  const plant = shapePlant(kind, e, n, ground, s, yaw, tint, inSample);
  // Blobs reach about 1.15 radii; a palm's crown also sits over its leaning trunk.
  const lean = plant.kind === 'palm' ? PALM_LEAN_M * (plant.radius / PALM_CROWN_RADIUS) : 0;
  return { ...plant, reach: plant.radius * REACH_FACTOR + lean };
}

const REACH_FACTOR = 1.2;

function shapePlant(kind: PlantKind, e: number, n: number, ground: number, s: number, yaw: number, tint: number, inSample: boolean): Omit<Plant, 'reach'> {
  switch (kind) {
    case 'palm': {
      const trunk = 6 + s * 3.6;
      return { kind, e, n, ground, radius: PALM_CROWN_RADIUS * (0.85 + s * 0.3), trunk, top: ground + trunk + 0.5, yaw, tint, inSample };
    }
    case 'broadleaf': {
      const radius = 2.2 + s * 2.2;
      const trunk = 2.2 + s * 1.4;
      const crown = radius * 1.25;
      return { kind, e, n, ground, radius, trunk, top: ground + trunk + crown * (CANOPY_TOP.round - CANOPY_BASE), yaw, tint, inSample };
    }
    case 'flame': {
      const radius = 3 + s * 2;
      const trunk = 2.2 + s * 1;
      const crown = radius * UMBRELLA_HEIGHT;
      return { kind, e, n, ground, radius, trunk, top: ground + trunk + crown * (CANOPY_TOP.umbrella - UMBRELLA_BASE), yaw, tint, inSample };
    }
    case 'shrub': {
      const radius = 0.6 + s * 0.8;
      return { kind, e, n, ground, radius, trunk: 0, top: ground + radius * SHRUB_TOP, yaw, tint, inSample };
    }
    default: {
      const radius = 3.5 + s * 3.5;
      return { kind: 'clump', e, n, ground, radius, trunk: 0, top: ground + radius * SHRUB_TOP, yaw, tint, inSample };
    }
  }
}

// Top of each canopy geometry in its own units (set when the geometry is built).
// Upper bounds checked against the built geometry in tests/unit/scenery.test.ts.
const CANOPY_TOP = { round: 1.07, umbrella: 0.95 };
const SHRUB_TOP = 1.25;
// Lowest point of each canopy geometry, so the crown starts at the trunk top.
const CANOPY_BASE = 0.22;
const UMBRELLA_BASE = 0.42;
const UMBRELLA_HEIGHT = 0.85;

type Geo = { pos: number[]; col: number[]; idx: number[] };

function appendBlob(out: Geo, detail: number, centre: readonly [number, number, number], scale: readonly [number, number, number], seed: number, light: Color, dark: Color): void {
  const ico = new IcosahedronGeometry(1, detail);
  // Merge duplicate seam vertices so the jitter keeps the blob closed.
  const src = ico.getAttribute('position');
  const map = new Map<string, number>();
  const verts: number[][] = [];
  const remap: number[] = [];
  for (let i = 0; i < src.count; i += 1) {
    const key = `${src.getX(i).toFixed(4)},${src.getY(i).toFixed(4)},${src.getZ(i).toFixed(4)}`;
    let k = map.get(key);
    if (k === undefined) {
      k = verts.length;
      map.set(key, k);
      verts.push([src.getX(i), src.getY(i), src.getZ(i)]);
    }
    remap.push(k);
  }
  ico.dispose();
  const base = out.pos.length / 3;
  const c = new Color();
  verts.forEach(([x, y, z], i) => {
    const j = 0.86 + hash(seed * 31 + i * 7) * 0.26;
    const yy = y! < 0 ? y! * 0.55 : y!;
    out.pos.push(centre[0] + x! * j * scale[0], centre[1] + yy * j * scale[1], centre[2] + z! * j * scale[2]);
    c.copy(dark).lerp(light, Math.min(1, Math.max(0, (y! + 1) / 2 + (hash(seed + i) - 0.5) * 0.2)));
    out.col.push(c.r, c.g, c.b);
  });
  for (const k of remap) out.idx.push(base + k);
}

function geoFrom(g: Geo, grounded = false): BufferGeometry {
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(g.pos), 3));
  geom.setAttribute('color', new BufferAttribute(new Float32Array(g.col), 3));
  geom.setIndex(g.idx);
  geom.computeVertexNormals();
  if (grounded) {
    // Shrubs and clumps rest on their lowest point so none floats on a slope.
    geom.computeBoundingBox();
    geom.translate(0, -geom.boundingBox!.min.y, 0);
  }
  return geom;
}

/** Canopy of unit radius, from y≈0 to y≈1 (round) or a flat umbrella. */
function canopyGeometry(shape: 'round' | 'umbrella', lite: boolean): BufferGeometry {
  const g: Geo = { pos: [], col: [], idx: [] };
  const light = new Color('#ffffff');
  const dark = new Color('#93a588');
  const d = lite ? 0 : 1;
  if (shape === 'round') {
    appendBlob(g, d, [0, 0.55, 0], [0.8, 0.45, 0.8], 1, light, dark);
    for (let k = 0; k < (lite ? 2 : 3); k += 1) {
      const a = (k / 3) * Math.PI * 2 + 0.4;
      appendBlob(g, 0, [Math.cos(a) * 0.45, 0.45 + 0.1 * (k % 2), Math.sin(a) * 0.45], [0.5, 0.36, 0.5], 10 + k, light, dark);
    }
  } else {
    appendBlob(g, d, [0, 0.62, 0], [1, 0.28, 1], 3, light, dark);
    for (let k = 0; k < (lite ? 2 : 4); k += 1) {
      const a = (k / 4) * Math.PI * 2 + 0.3;
      appendBlob(g, 0, [Math.cos(a) * 0.62, 0.55, Math.sin(a) * 0.62], [0.45, 0.22, 0.45], 20 + k, light, dark);
    }
  }
  return geoFrom(g);
}

function shrubGeometry(lite: boolean): BufferGeometry {
  const g: Geo = { pos: [], col: [], idx: [] };
  appendBlob(g, 0, [0, 0.55, 0], [1, 0.6, 1], 5, new Color('#ffffff'), new Color('#8a9a80'));
  if (!lite) appendBlob(g, 0, [0.45, 0.4, 0.2], [0.6, 0.45, 0.6], 6, new Color('#ffffff'), new Color('#8a9a80'));
  return geoFrom(g, true);
}

function clumpGeometry(): BufferGeometry {
  const g: Geo = { pos: [], col: [], idx: [] };
  appendBlob(g, 0, [0, 0.55, 0], [1, 0.62, 1], 8, new Color('#ffffff'), new Color('#86947c'));
  appendBlob(g, 0, [0.5, 0.45, -0.3], [0.6, 0.45, 0.6], 9, new Color('#ffffff'), new Color('#86947c'));
  return geoFrom(g, true);
}

/** Palm trunk, 1 unit tall, leaning +x by PALM_LEAN_M at the top. */
function palmTrunkGeometry(lite: boolean): BufferGeometry {
  const sides = lite ? 4 : 5;
  const rings = lite ? 3 : 4;
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const base = new Color('#8a7a62');
  const topC = new Color('#b3a487');
  const c = new Color();
  for (let r = 0; r <= rings; r += 1) {
    const t = r / rings;
    const radius = 0.19 - 0.07 * t;
    const off = PALM_LEAN_M * t * t;
    for (let s = 0; s < sides; s += 1) {
      const a = (s / sides) * Math.PI * 2;
      pos.push(off + Math.cos(a) * radius, t, Math.sin(a) * radius);
      c.copy(base).lerp(topC, t).multiplyScalar(r % 2 ? 0.94 : 1);
      col.push(c.r, c.g, c.b);
    }
  }
  for (let r = 0; r < rings; r += 1) {
    for (let s = 0; s < sides; s += 1) {
      const a = r * sides + s;
      const b = r * sides + ((s + 1) % sides);
      idx.push(a, a + sides, b, b, a + sides, b + sides);
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geom.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  geom.setIndex(idx);
  geom.computeVertexNormals();
  return geom;
}

/** Drooping folded fronds radiating from the origin, about 2.6 m long. */
function palmCrownGeometry(lite: boolean): BufferGeometry {
  const fronds = lite ? 7 : 9;
  const segs = lite ? 3 : 4;
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const baseC = new Color('#3f6b2a');
  const tipC = new Color('#93ad4c');
  const c = new Color();
  for (let f = 0; f < fronds; f += 1) {
    const a = (f / fronds) * Math.PI * 2 + (hash(f + 3) - 0.5) * 0.3;
    const up = f % 3 === 0 ? 0.25 : 0;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const start = pos.length / 3;
    for (let k = 0; k <= segs; k += 1) {
      const t = k / segs;
      const r = PALM_CROWN_RADIUS * t * (up ? 0.85 : 1);
      const y = (0.45 + up) * t - (1.35 - up * 2) * t * t;
      const w = 0.55 * Math.sin(Math.PI * Math.min(1, t * 1.05)) + 0.04;
      const drop = 0.16 * w;
      // Left edge, spine, right edge: a shallow V so both sides catch light.
      pos.push(ca * r - sa * w, y - drop, sa * r + ca * w);
      pos.push(ca * r, y, sa * r);
      pos.push(ca * r + sa * w, y - drop, sa * r - ca * w);
      c.copy(baseC).lerp(tipC, t * 0.9 + hash(f) * 0.1);
      for (let q = 0; q < 3; q += 1) col.push(c.r * (q === 1 ? 0.85 : 1), c.g * (q === 1 ? 0.85 : 1), c.b * (q === 1 ? 0.85 : 1));
    }
    for (let k = 0; k < segs; k += 1) {
      const p = start + k * 3;
      const q = p + 3;
      idx.push(p, p + 1, q, q, p + 1, q + 1, p + 1, p + 2, q + 1, q + 1, p + 2, q + 2);
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geom.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  geom.setIndex(idx);
  geom.computeVertexNormals();
  return geom;
}

function trunkGeometry(lite: boolean): BufferGeometry {
  const geom = new CylinderGeometry(0.7, 1, 1, lite ? 4 : 6, 1, true);
  geom.translate(0, 0.5, 0);
  const count = geom.getAttribute('position').count;
  const col = new Float32Array(count * 3);
  const c = new Color('#6e5a46');
  for (let i = 0; i < count; i += 1) col.set([c.r, c.g, c.b], i * 3);
  geom.setAttribute('color', new BufferAttribute(col, 3));
  return geom;
}

const LEAF = ['#5f9444', '#6ea64a', '#55863d', '#7aaf4f', '#68953c', '#74a043'];
const PALM_LEAF = ['#e6f0c8', '#f2f5d6', '#d7e6b4', '#fff6d0'];
const FLAME = ['#c8553a', '#d3683b', '#b8492f'];
const FLOWER = ['#b8457a', '#c43c3c', '#d77a3a', '#c95a9a'];
const CLUMP = ['#5f8a48', '#6b8f4f', '#577f42', '#76955a', '#668c46'];

export interface VegetationMeshes {
  readonly meshes: readonly InstancedMesh[];
  readonly geometries: readonly BufferGeometry[];
  readonly materials: readonly Material[];
}

/** Batches the plants into a few instanced meshes. */
export function vegetationMeshes(frame: LocalOrigin, plants: readonly Plant[], lite: boolean): VegetationMeshes {
  const leaf = new MeshLambertMaterial({ vertexColors: true });
  const frond = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
  const materials: Material[] = [leaf, frond];
  const geometries: BufferGeometry[] = [];
  const meshes: InstancedMesh[] = [];
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const s = new Vector3();
  const p = new Vector3();
  const c = new Color();

  const group = (name: string, geom: BufferGeometry, mat: Material, list: readonly Plant[], fill: (pl: Plant, i: number) => void, cast: boolean) => {
    geometries.push(geom);
    if (!list.length) return;
    const mesh = new InstancedMesh(geom, mat, list.length);
    mesh.name = name;
    mesh.castShadow = cast;
    mesh.receiveShadow = false;
    list.forEach((pl, i) => {
      fill(pl, i);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, c);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    meshes.push(mesh);
  };
  const at = (pl: Plant, lift: number) => {
    const [x, y, z] = epsg8693ToLocal(pl.e, pl.n, pl.ground + lift, frame);
    p.set(x, y, z);
  };
  const pick = (list: readonly string[], t: number) => c.set(list[Math.floor(t * list.length) % list.length]!);

  const palms = plants.filter((pl) => pl.kind === 'palm');
  const broad = plants.filter((pl) => pl.kind === 'broadleaf');
  const flame = plants.filter((pl) => pl.kind === 'flame');
  const shrubs = plants.filter((pl) => pl.kind === 'shrub');
  const clumps = plants.filter((pl) => pl.kind === 'clump');

  group('palm-trunks', palmTrunkGeometry(lite), leaf, palms, (pl) => {
    at(pl, -0.3);
    q.setFromAxisAngle(up, pl.yaw);
    const r = pl.radius / PALM_CROWN_RADIUS;
    m.compose(p, q, s.set(r, pl.trunk + 0.3, r));
    c.set('#ffffff');
  }, true);
  group('palm-crowns', palmCrownGeometry(lite), frond, palms, (pl) => {
    const r = pl.radius / PALM_CROWN_RADIUS;
    const [x, y, z] = epsg8693ToLocal(pl.e, pl.n, pl.ground + pl.trunk, frame);
    // Follow the trunk's lean to its top.
    p.set(x + Math.cos(pl.yaw) * PALM_LEAN_M * r, y, z - Math.sin(pl.yaw) * PALM_LEAN_M * r);
    q.setFromAxisAngle(up, pl.yaw * 1.7);
    m.compose(p, q, s.set(r, r, r));
    pick(PALM_LEAF, pl.tint);
  }, true);
  const trees = [...broad, ...flame];
  group('tree-trunks', trunkGeometry(lite), leaf, trees, (pl) => {
    at(pl, -0.3);
    q.setFromAxisAngle(up, pl.yaw);
    const w = 0.16 + pl.radius * 0.035;
    // The trunk rises into the canopy so no crown floats.
    m.compose(p, q, s.set(w, pl.trunk + 0.3 + pl.radius * 0.35, w));
    c.set('#ffffff');
  }, true);
  group('canopy-round', canopyGeometry('round', lite), leaf, broad, (pl) => {
    at(pl, pl.trunk - pl.radius * 1.25 * CANOPY_BASE);
    q.setFromAxisAngle(up, pl.yaw);
    m.compose(p, q, s.set(pl.radius, pl.radius * 1.25, pl.radius * (0.8 + pl.tint * 0.2)));
    pick(LEAF, pl.tint);
  }, true);
  group('canopy-umbrella', canopyGeometry('umbrella', lite), leaf, flame, (pl) => {
    at(pl, pl.trunk - pl.radius * UMBRELLA_HEIGHT * UMBRELLA_BASE);
    q.setFromAxisAngle(up, pl.yaw);
    m.compose(p, q, s.set(pl.radius, pl.radius * UMBRELLA_HEIGHT, pl.radius * (0.82 + pl.tint * 0.18)));
    // About one in three is in bloom; the rest are in leaf.
    if (pl.tint < 0.3) pick(FLAME, pl.tint / 0.3);
    else pick(LEAF, pl.tint);
  }, true);
  group('shrubs', shrubGeometry(lite), leaf, shrubs, (pl) => {
    at(pl, -0.15);
    q.setFromAxisAngle(up, pl.yaw);
    m.compose(p, q, s.set(pl.radius, pl.radius, pl.radius));
    if (pl.tint < 0.25) pick(FLOWER, pl.tint / 0.25);
    else pick(LEAF, pl.tint);
  }, false);
  group('canopy-clumps', clumpGeometry(), leaf, clumps, (pl) => {
    at(pl, -0.5);
    q.setFromAxisAngle(up, pl.yaw);
    m.compose(p, q, s.set(pl.radius, pl.radius, pl.radius));
    pick(CLUMP, pl.tint);
  }, false);
  return { meshes, geometries, materials };
}

/** Upper bounds of the unit plant geometries, for height checks. */
export const PLANT_GEOMETRY_TOPS = { round: CANOPY_TOP.round, umbrella: CANOPY_TOP.umbrella, shrub: SHRUB_TOP, clump: SHRUB_TOP } as const;
