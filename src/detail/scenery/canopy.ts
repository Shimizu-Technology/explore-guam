import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
  type Material,
  type Object3D,
} from 'three';
import { epsg8693ToLocal, type LocalOrigin } from '../../graphics/threeRenderer';
import type { EN, MeasuredCanopy } from '../types';
import { hash } from './random';

/** Decoded 1 m measured canopy height grid (metres above ground, 0 = open). */
export interface DecodedCanopyGrid {
  readonly e0: number;
  readonly n0: number;
  readonly cell: number;
  readonly cols: number;
  readonly rows: number;
  /** Height above ground in metres for each cell (row-major, south to north). */
  readonly heights: Float32Array;
}

export interface CanopyTrunk {
  readonly e: number;
  readonly n: number;
  readonly ground: number;
  readonly top: number;
  readonly radius: number;
  readonly yaw: number;
}

export interface MeasuredCanopyMaterials {
  readonly canopy: Material;
  readonly bark: Material;
}

export interface MeasuredCanopyOptions {
  /** Include baked foliage cluster tufts on crown boundaries (omitted in software fallback). */
  readonly clusters?: boolean;
  /** Project triplanar leaf UVs and seam-averaged normals (omitted when untextured). */
  readonly textured?: boolean;
}

export interface MeasuredCanopyMeshes {
  readonly objects: readonly Object3D[];
  readonly canopyMesh: Mesh | null;
  readonly trunkMesh: InstancedMesh | null;
  readonly clusterMesh: Mesh | null;
  readonly clusterCount: number;
  readonly geometries: readonly BufferGeometry[];
  readonly materials: readonly Material[];
  readonly trunks: readonly CanopyTrunk[];
  readonly shadeSpots: readonly { readonly e: number; readonly n: number; readonly r: number; readonly k: number }[];
}

/** Decodes run-length encoded measured canopy height steps into metres above ground. */
export function decodeCanopyHeights(canopy: MeasuredCanopy): DecodedCanopyGrid {
  const total = canopy.cols * canopy.rows;
  const heights = new Float32Array(total);
  let cursor = 0;
  for (let i = 0; i < canopy.heights.length; i += 2) {
    const step = canopy.heights[i]!;
    const run = canopy.heights[i + 1]!;
    if (step > 0) {
      heights.fill(step * canopy.unit, cursor, cursor + run);
    }
    cursor += run;
  }
  return {
    e0: canopy.e0,
    n0: canopy.n0,
    cell: canopy.cell,
    cols: canopy.cols,
    rows: canopy.rows,
    heights,
  };
}

/**
 * Signed distance from (e, n) to the flat-ended corridor of half-width `halfWidth`
 * around `route`. Negative inside the corridor, 0 on the boundary, positive outside.
 */
export function distanceToFlatCorridor(
  e: number,
  n: number,
  route: readonly EN[],
  halfWidth: number,
): number {
  let best = Infinity;
  const lastSeg = route.length - 2;
  for (let i = 0; i <= lastSeg; i += 1) {
    const a = route[i]!;
    const b = route[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const tx = dx / len;
    const ty = dy / len;
    const rx = e - a[0];
    const ry = n - a[1];
    const along = rx * tx + ry * ty;
    const perp = Math.abs(rx * ty - ry * tx);
    let dist: number;
    if (along >= 0 && along <= len) {
      dist = perp - halfWidth;
    } else if (along < 0) {
      dist = i === 0
        ? Math.hypot(-along, Math.max(0, perp - halfWidth))
        : Math.hypot(rx, ry) - halfWidth;
    } else {
      dist = i === lastSeg
        ? Math.hypot(along - len, Math.max(0, perp - halfWidth))
        : Math.hypot(e - b[0], n - b[1]) - halfWidth;
    }
    if (dist < best) best = dist;
  }
  return best;
}

/** Crown underside height above ground: low hedges reach near ground, tall trees open underneath. */
function crownBaseOffset(h: number): number {
  if (h <= 3.6) return Math.max(0.45, h * 0.22);
  return Math.max(1.75, Math.min(4.6, h * 0.36));
}

const CANOPY_TOP_PALETTE = [
  new Color('#6d9e46'),
  new Color('#7cad50'),
  new Color('#5a8c3c'),
  new Color('#85b254'),
  new Color('#64943f'),
  new Color('#739f49'),
];
const CANOPY_SIDE_DARK = new Color('#36582a');
const CANOPY_UNDER_DARK = new Color('#263f1e');
const CLUSTER_PALETTE = [
  new Color('#86b355'),
  new Color('#75a649'),
  new Color('#64953f'),
  new Color('#8db85d'),
  new Color('#5a8838'),
];
const TRUNK_PALETTE = [
  new Color('#7c6a58'),
  new Color('#6e5c4a'),
  new Color('#867664'),
  new Color('#655546'),
];

function trunkGeometry(lite: boolean): BufferGeometry {
  const geom = new CylinderGeometry(0.32, 1, 1, lite ? 5 : 7, 1, true);
  geom.translate(0, 0.5, 0);
  const pos = geom.getAttribute('position');
  const uv = geom.getAttribute('uv');
  const count = pos.count;
  const col = new Float32Array(count * 3);
  const c = new Color();
  for (let i = 0; i < count; i += 1) {
    const y = pos.getY(i);
    // Subtle ground-contact and under-canopy darkening on bark.
    const shade = y < 0.25 ? 0.80 + y * 0.8 : y > 0.75 ? 1.0 - (y - 0.75) * 0.75 : 1.0;
    c.setRGB(shade, shade, shade);
    col.set([c.r, c.g, c.b], i * 3);
    // A whole number of repeats around the trunk, so the closing edge matches.
    if (uv) uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * 2.5);
  }
  geom.setAttribute('color', new BufferAttribute(col, 3));
  return geom;
}

/**
 * Irregular faceted foliage puff with unit max radius (<= 1.0 horizontally,
 * <= 0.85 vertically). Normals are smoothed on the welded shape, then each face
 * is projected onto the plane it faces most, as the crowns do, so no face spans
 * a wrap-around seam.
 */
function foliageClusterGeometry(lite: boolean): BufferGeometry {
  const ico = new IcosahedronGeometry(1, lite ? 0 : 1);
  const src = ico.getAttribute('position');
  const map = new Map<string, number>();
  const verts: [number, number, number][] = [];
  const remap: number[] = [];
  for (let i = 0; i < src.count; i += 1) {
    const x = src.getX(i);
    const y = src.getY(i);
    const z = src.getZ(i);
    const key = `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}`;
    let k = map.get(key);
    if (k === undefined) {
      k = verts.length;
      map.set(key, k);
      verts.push([x, y, z]);
    }
    remap.push(k);
  }
  ico.dispose();

  const pos = new Float32Array(verts.length * 3);
  const col = new Float32Array(verts.length * 3);
  const light = new Color('#ffffff');
  const dark = new Color('#5c7c48');
  const c = new Color();
  verts.forEach(([vx, vy, vz], i) => {
    // Irregular organic lobe displacement strictly <= 1.0 horizontally and <= 0.85 vertically.
    const jitter = 0.74 + hash(i * 47 + 13) * 0.26;
    const px = vx * jitter;
    const py = vy * jitter * 0.84;
    const pz = vz * jitter;
    pos[i * 3] = px;
    pos[i * 3 + 1] = py;
    pos[i * 3 + 2] = pz;
    const t = Math.min(1, Math.max(0, (vy + 1) * 0.5 + (hash(i * 19 + 5) - 0.5) * 0.24));
    c.copy(dark).lerp(light, t);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  });

  const welded = new BufferGeometry();
  welded.setAttribute('position', new BufferAttribute(pos, 3));
  welded.setAttribute('color', new BufferAttribute(col, 3));
  welded.setIndex(remap);
  welded.computeVertexNormals();
  const geom = welded.toNonIndexed();
  welded.dispose();

  const p = geom.getAttribute('position');
  const uv = new Float32Array(p.count * 2);
  const scale = 0.5;
  for (let t = 0; t < p.count; t += 3) {
    const ax = p.getX(t + 1) - p.getX(t);
    const ay = p.getY(t + 1) - p.getY(t);
    const az = p.getZ(t + 1) - p.getZ(t);
    const bx = p.getX(t + 2) - p.getX(t);
    const by = p.getY(t + 2) - p.getY(t);
    const bz = p.getZ(t + 2) - p.getZ(t);
    const nx = Math.abs(ay * bz - az * by);
    const ny = Math.abs(az * bx - ax * bz);
    const nz = Math.abs(ax * by - ay * bx);
    for (let k = t; k < t + 3; k += 1) {
      const x = p.getX(k);
      const y = p.getY(k);
      const z = p.getZ(k);
      const [s0, s1] = ny >= nx && ny >= nz ? [x, z] : nx >= nz ? [z, y] : [x, y];
      uv[k * 2] = s0 * scale + 0.5;
      uv[k * 2 + 1] = s1 * scale + 0.5;
    }
  }
  geom.setAttribute('uv', new BufferAttribute(uv, 2));
  return geom;
}

/**
 * Builds continuous organic crowns and grounded trunks directly from the measured
 * 1 m corridor canopy grid. Every vertex stays strictly inside the occupied cell
 * footprint and at or below the measured cell top height, in both full and lite modes.
 */
export function buildMeasuredCanopyMeshes(
  frame: LocalOrigin,
  canopy: MeasuredCanopy,
  groundAt: (e: number, n: number) => number,
  lite: boolean,
  customMaterials?: MeasuredCanopyMaterials,
  options: MeasuredCanopyOptions = {},
): MeasuredCanopyMeshes {
  const includeClusters = options.clusters ?? true;
  const textured = options.textured ?? true;
  const grid = decodeCanopyHeights(canopy);
  const { e0, n0, cell, cols, rows, heights } = grid;
  const at = (c: number, r: number): number => (c >= 0 && c < cols && r >= 0 && r < rows ? heights[r * cols + c]! : 0);

  // Corner lattice (cols + 1) x (rows + 1): shared organic top, multi-tier sculpted sides, tucked underside.
  const cw = cols + 1;
  const ch = rows + 1;
  const cCount = cw * ch;
  const topE = new Float64Array(cCount);
  const topN = new Float64Array(cCount);
  const topY = new Float64Array(cCount);
  const upMidE = new Float64Array(cCount);
  const upMidN = new Float64Array(cCount);
  const upMidY = new Float64Array(cCount);
  const midE = new Float64Array(cCount);
  const midN = new Float64Array(cCount);
  const midY = new Float64Array(cCount);
  const underE = new Float64Array(cCount);
  const underN = new Float64Array(cCount);
  const underY = new Float64Array(cCount);

  for (let cy = 0; cy < ch; cy += 1) {
    const rawN = n0 + cy * cell;
    for (let cx = 0; cx < cw; cx += 1) {
      const rawE = e0 + cx * cell;
      let occ = 0;
      let sumH = 0;
      let minH = Infinity;
      let sumBase = 0;
      let pullE = 0;
      let pullN = 0;
      for (const [dc, dr] of [[-1, -1], [0, -1], [-1, 0], [0, 0]] as const) {
        const h = at(cx + dc, cy + dr);
        if (h > 0) {
          occ += 1;
          sumH += h;
          if (h < minH) minH = h;
          sumBase += crownBaseOffset(h);
          pullE += dc === 0 ? 0.5 : -0.5;
          pullN += dr === 0 ? 0.5 : -0.5;
        }
      }
      if (occ === 0) continue;
      const idx = cy * cw + cx;
      const avgH = sumH / occ;
      const avgBase = sumBase / occ;
      const pLen = Math.hypot(pullE, pullN);
      const inE = pLen > 1e-6 ? pullE / pLen : 0;
      const inN = pLen > 1e-6 ? pullN / pLen : 0;

      // Pull boundary corners gently inward toward occupied cells so silhouettes round organically
      // and never cross cleared building, road, or gap boundaries.
      const jitter = hash(cx * 131 + cy * 257);
      const jitter2 = hash(cx * 193 + cy * 389);
      const jitter3 = hash(cx * 277 + cy * 149);
      const topPull = occ === 4 ? 0 : occ === 1 ? 0.24 + jitter * 0.09 : occ === 2 ? 0.14 + jitter * 0.07 : 0.06;
      // Sculpted multi-tier foliage lobes strictly inward of the cell boundary so tall crowns
      // read as layered clusters rather than smooth vertical pillars.
      const upMidPull = occ === 4 ? 0 : 0.02 + jitter2 * 0.14;
      const midPull = occ === 4 ? 0 : Math.min(0.42, (occ === 1 ? 0.14 : 0.07) + jitter3 * 0.16);
      const underPull = occ === 4 ? 0 : occ === 1 ? 0.48 : occ === 2 ? 0.32 : 0.13;

      // The survey stops at 30 m. Round the exposed silhouette towards
      // the centre of the last occupied cell without inventing cover beyond it.
      const edge = occ < 4 && pLen > 0
        ? Math.max(0, Math.min(1, 1 + distanceToFlatCorridor(rawE, rawN, canopy.route, canopy.corridorHalfWidth) / 1.5))
        : 0;
      const shoulder = topPull + (0.42 - topPull) * edge;
      const tuck = underPull + (0.44 - underPull) * edge;
      const te = rawE + inE * shoulder * cell;
      const tn = rawN + inN * shoulder * cell;
      const ume = rawE + inE * (upMidPull + (0.34 - upMidPull) * edge * 0.6) * cell;
      const umn = rawN + inN * (upMidPull + (0.34 - upMidPull) * edge * 0.6) * cell;
      const me = rawE + inE * (midPull + (0.38 - midPull) * edge * 0.6) * cell;
      const mn = rawN + inN * (midPull + (0.38 - midPull) * edge * 0.6) * cell;
      const ue = rawE + inE * tuck * cell;
      const un = rawN + inN * tuck * cell;

      const gTop = groundAt(te, tn);
      const gUpMid = groundAt(ume, umn);
      const gMid = groundAt(me, mn);
      const gUnder = groundAt(ue, un);

      // Keep every crown vertex at or below its measured adjacent cell heights.
      const undulate = (hash(cx * 73 + cy * 199) - 1) * 0.28;
      const edgeDrop = occ === 4 ? 0 : occ === 1 ? Math.min(1.4, (avgH - avgBase) * 0.42) : occ === 2 ? Math.min(0.95, (avgH - avgBase) * 0.26) : Math.min(0.45, (avgH - avgBase) * 0.12);
      const naturalH = Math.max(minH * 0.72, minH - edgeDrop + undulate);
      const clampedH = naturalH - edge * Math.max(0, naturalH - avgBase) * (0.28 + 0.12 * jitter);
      const baseH = Math.min(minH * 0.65, clampedH - 0.2, avgBase);
      const thickness = Math.max(0.1, clampedH - baseH);

      topE[idx] = te;
      topN[idx] = tn;
      topY[idx] = gTop + clampedH;

      upMidE[idx] = ume;
      upMidN[idx] = umn;
      upMidY[idx] = gUpMid + baseH + thickness * (0.66 + (jitter2 - 0.5) * 0.14);

      midE[idx] = me;
      midN[idx] = mn;
      midY[idx] = gMid + baseH + thickness * (lite ? (0.44 + (jitter3 - 0.5) * 0.18) : (0.32 + (jitter3 - 0.5) * 0.14));

      underE[idx] = ue;
      underN[idx] = un;
      underY[idx] = gUnder + baseH;
    }
  }

  const pos: number[] = [];
  const col: number[] = [];
  const uvArr: number[] = [];
  const regions: number[] = [];
  const cTmp = new Color();
  const UV_SCALE = 1.35;

  const pushTri = (
    ae: number, an: number, ay: number, ac: Color,
    be: number, bn: number, by: number, bc: Color,
    ce: number, cn: number, cy: number, cc: Color,
  ) => {
    const [ax, aly, az] = epsg8693ToLocal(ae, an, ay, frame);
    const [bx, bly, bz] = epsg8693ToLocal(be, bn, by, frame);
    const [cx, cly, cz] = epsg8693ToLocal(ce, cn, cy, frame);
    pos.push(ax, aly, az, bx, bly, bz, cx, cly, cz);
    col.push(ac.r, ac.g, ac.b, bc.r, bc.g, bc.b, cc.r, cc.g, cc.b);
    if (!textured) return;
    // Choose triplanar projection from the actual triangle face normal so steep
    // crown shoulders never stretch horizontal UVs into vertical stripes.
    const ux = bx - ax;
    const uy = bly - aly;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cly - aly;
    const vz = cz - az;
    const nx = Math.abs(uy * vz - uz * vy);
    const ny = Math.abs(uz * vx - ux * vz);
    const nz = Math.abs(ux * vy - uy * vx);
    const proj = ny >= nx && ny >= nz ? 0 : nx >= nz ? 1 : 2;
    if (proj === 0) {
      uvArr.push(ax / UV_SCALE, az / UV_SCALE, bx / UV_SCALE, bz / UV_SCALE, cx / UV_SCALE, cz / UV_SCALE);
    } else if (proj === 1) {
      uvArr.push(az / UV_SCALE, aly / UV_SCALE, bz / UV_SCALE, bly / UV_SCALE, cz / UV_SCALE, cly / UV_SCALE);
    } else {
      uvArr.push(ax / UV_SCALE, aly / UV_SCALE, bx / UV_SCALE, bly / UV_SCALE, cx / UV_SCALE, cly / UV_SCALE);
    }
    regions.push(proj, proj, proj);
  };

  const topColor = (e: number, n: number, h: number, ao: number, seed: number): Color => {
    const base = CANOPY_TOP_PALETTE[Math.floor(hash(seed) * CANOPY_TOP_PALETTE.length) % CANOPY_TOP_PALETTE.length]!;
    const heightLight = Math.min(1.14, 0.88 + (h / 13) * 0.26);
    const patchNoise = 0.90 + hash(Math.floor(e / 2.5) * 89 + Math.floor(n / 2.5) * 173) * 0.20;
    return cTmp.copy(base).multiplyScalar(heightLight * patchNoise * ao).clone();
  };

  const sideColor = (topC: Color, t: number, sunBoost: number): Color => topC.clone().lerp(CANOPY_SIDE_DARK, t).multiplyScalar(sunBoost);
  const underColor = (seed: number): Color => CANOPY_UNDER_DARK.clone().multiplyScalar(0.86 + hash(seed + 19) * 0.26);

  // Collect dimensional leaf-cluster tufts strictly inside occupied boundary/peak cells.
  interface ClusterSeed {
    readonly e: number;
    readonly n: number;
    readonly y: number;
    readonly rx: number;
    readonly ry: number;
    readonly rz: number;
    readonly yaw: number;
    readonly tint: number;
    readonly shade: number;
  }
  const clusterSeeds: ClusterSeed[] = [];

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const h = heights[r * cols + c]!;
      if (h <= 0) continue;

      // Neighbor-height ambient occlusion: cells surrounded by taller crowns sit deeper in shadow.
      let tallerNeighbors = 0;
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dc === 0 && dr === 0) continue;
          if (at(c + dc, r + dr) > h + 0.5) tallerNeighbors += 1;
        }
      }
      const ao = 1 - tallerNeighbors * 0.022;

      // Corner indices: SW (0), SE (1), NE (2), NW (3)
      const iSW = r * cw + c;
      const iSE = r * cw + (c + 1);
      const iNE = (r + 1) * cw + (c + 1);
      const iNW = (r + 1) * cw + c;
      const seed = c * 313 + r * 577;

      const ce = e0 + (c + 0.5) * cell;
      const cn = n0 + (r + 0.5) * cell;
      const tc = topColor(ce, cn, h, ao, seed);
      // Form a rounded shoulder around each survey sample. A simple fan
      // makes steep changes between neighbouring samples look like spikes.
      // Both modes keep the centre at exactly the measured height.
      const groundH = groundAt(ce, cn);
      const cy = groundH + h;
      const center = tc.clone().multiplyScalar(1.08);
      const corners = [iSW, iSE, iNE, iNW];
      const bevel = !lite || corners.some(i => cy - topY[i]! > 1.45);
      const rim = bevel ? corners.map(i => {
        const t = 0.56 + hash(i + seed) * 0.17;
        const drop = cy - topY[i]!;
        return {
          e: ce + (topE[i]! - ce) * t,
          n: cn + (topN[i]! - cn) * t,
          y: cy - Math.min(0.28, drop * 0.32),
          color: tc.clone().multiplyScalar(0.84 + hash(i * 19 + seed) * 0.26),
        };
      }) : null;
      for (let k = 0; k < 4; k++) {
        const j = (k + 1) % 4;
        const a = corners[k]!, b = corners[j]!;
        if (!rim) {
          pushTri(topE[a]!, topN[a]!, topY[a]!, tc, topE[b]!, topN[b]!, topY[b]!, tc, ce, cn, cy, center);
          continue;
        }
        const u = rim[k]!, v = rim[j]!;
        pushTri(topE[a]!, topN[a]!, topY[a]!, tc, topE[b]!, topN[b]!, topY[b]!, tc, v.e, v.n, v.y, v.color);
        pushTri(topE[a]!, topN[a]!, topY[a]!, tc, v.e, v.n, v.y, v.color, u.e, u.n, u.y, u.color);
        pushTri(u.e, u.n, u.y, u.color, v.e, v.n, v.y, v.color, ce, cn, cy, center);
      }

      // Shaded underside cap (normal -Y): reversed winding (SW, NE, SE) & (SW, NW, NE).
      const uc = underColor(seed);
      if (lite) {
        pushTri(underE[iSW]!, underN[iSW]!, underY[iSW]!, uc, underE[iNE]!, underN[iNE]!, underY[iNE]!, uc, underE[iSE]!, underN[iSE]!, underY[iSE]!, uc);
        pushTri(underE[iSW]!, underN[iSW]!, underY[iSW]!, uc, underE[iNW]!, underN[iNW]!, underY[iNW]!, uc, underE[iNE]!, underN[iNE]!, underY[iNE]!, uc);
      } else {
        // Round the shadowed underside down towards the branches, without
        // dropping below the ground in a shallow shrub.
        const bottom = (underY[iSW]! + underY[iSE]! + underY[iNE]! + underY[iNW]!) / 4;
        const belly = Math.max(groundH + 0.25, bottom - 0.18);
        for (const [a, b] of [[iSW, iNW], [iNW, iNE], [iNE, iSE], [iSE, iSW]] as const) {
          pushTri(underE[a]!, underN[a]!, underY[a]!, uc, underE[b]!, underN[b]!, underY[b]!, uc, ce, cn, belly, uc);
        }
      }

      // Boundary skirts wherever a cardinal neighbour is open.
      // Edge order (a -> b) follows CCW cell perimeter so outward normal points away from cell:
      // South (SW -> SE), East (SE -> NE), North (NE -> NW), West (NW -> SW).
      const edges: readonly [number, number, number, number, number][] = [
        [iSW, iSE, c, r - 1, 1.02], // South (catches morning sun)
        [iSE, iNE, c + 1, r, 1.04], // East (sun-facing side)
        [iNE, iNW, c, r + 1, 0.94], // North (shaded side)
        [iNW, iSW, c - 1, r, 0.92], // West (shaded side)
      ];
      let openEdges = 0;
      let outE = 0;
      let outN = 0;
      for (const [ia, ib, nc, nr, sunBoost] of edges) {
        if (at(nc, nr) > 0) continue;
        openEdges += 1;
        outE += nc - c;
        outN += nr - r;
        const scTop = sideColor(tc, 0.18, sunBoost);
        const scUp = sideColor(tc, 0.28 + hash(seed + ia) * 0.22, sunBoost);
        const scMid = sideColor(tc, 0.42 + hash(seed + ib + 2) * 0.24, sunBoost * 0.96);
        const scBot = sideColor(tc, 0.82, sunBoost * 0.9);
        if (!lite && h > 3.6) {
          // 3-tier sculpted foliage skirt in full mode for tall crowns.
          pushTri(topE[ia]!, topN[ia]!, topY[ia]!, scTop, upMidE[ia]!, upMidN[ia]!, upMidY[ia]!, scUp, upMidE[ib]!, upMidN[ib]!, upMidY[ib]!, scUp);
          pushTri(topE[ia]!, topN[ia]!, topY[ia]!, scTop, upMidE[ib]!, upMidN[ib]!, upMidY[ib]!, scUp, topE[ib]!, topN[ib]!, topY[ib]!, scTop);
          pushTri(upMidE[ia]!, upMidN[ia]!, upMidY[ia]!, scUp, midE[ia]!, midN[ia]!, midY[ia]!, scMid, midE[ib]!, midN[ib]!, midY[ib]!, scMid);
          pushTri(upMidE[ia]!, upMidN[ia]!, upMidY[ia]!, scUp, midE[ib]!, midN[ib]!, midY[ib]!, scMid, upMidE[ib]!, upMidN[ib]!, upMidY[ib]!, scUp);
          pushTri(midE[ia]!, midN[ia]!, midY[ia]!, scMid, underE[ia]!, underN[ia]!, underY[ia]!, scBot, underE[ib]!, underN[ib]!, underY[ib]!, scBot);
          pushTri(midE[ia]!, midN[ia]!, midY[ia]!, scMid, underE[ib]!, underN[ib]!, underY[ib]!, scBot, midE[ib]!, midN[ib]!, midY[ib]!, scMid);
        } else {
          // 2-tier sculpted foliage skirt in lite mode and low shrubs.
          pushTri(topE[ia]!, topN[ia]!, topY[ia]!, scTop, midE[ia]!, midN[ia]!, midY[ia]!, scMid, midE[ib]!, midN[ib]!, midY[ib]!, scMid);
          pushTri(topE[ia]!, topN[ia]!, topY[ia]!, scTop, midE[ib]!, midN[ib]!, midY[ib]!, scMid, topE[ib]!, topN[ib]!, topY[ib]!, scTop);
          pushTri(midE[ia]!, midN[ia]!, midY[ia]!, scMid, underE[ia]!, underN[ia]!, underY[ia]!, scBot, underE[ib]!, underN[ib]!, underY[ib]!, scBot);
          pushTri(midE[ia]!, midN[ia]!, midY[ia]!, scMid, underE[ib]!, underN[ib]!, underY[ib]!, scBot, midE[ib]!, midN[ib]!, midY[ib]!, scMid);
        }
      }

      // Add fuller overlapping leaf-cluster tufts strictly inside boundary cells to soften
      // vertical silhouettes on both full and lite quality settings.
      const baseH = crownBaseOffset(h);
      const span = h - baseH;
      if (includeClusters && openEdges > 0 && span > 1.3 && (lite ? hash(seed + 41) < 0.55 : hash(seed + 41) < 0.85)) {
        const count = !lite && span > 4.0 ? 2 : 1;
        const oLen = Math.hypot(outE, outN) || 1;
        for (let k = 0; k < count; k += 1) {
          const s = seed + k * 97;
          const rx = 0.35 + hash(s + 3) * 0.11;
          const rz = 0.35 + hash(s + 7) * 0.11;
          const maxOff = Math.max(0, 0.47 - Math.max(rx, rz));
          const offE = (outE / oLen) * maxOff * (0.35 + hash(s + 11) * 0.55) + (hash(s + 13) - 0.5) * maxOff * 0.35;
          const offN = (outN / oLen) * maxOff * (0.35 + hash(s + 17) * 0.55) + (hash(s + 19) - 0.5) * maxOff * 0.35;
          const clampedOffE = Math.max(-maxOff, Math.min(maxOff, offE));
          const clampedOffN = Math.max(-maxOff, Math.min(maxOff, offN));
          const ry = Math.min(0.58, Math.max(0.30, span * 0.16 + hash(s + 23) * 0.22));
          const frac = count === 2 ? (k === 0 ? 0.36 + hash(s + 29) * 0.18 : 0.68 + hash(s + 29) * 0.14) : 0.46 + hash(s + 29) * 0.30;
          const yRaw = groundH + baseH + span * frac;
          const yMax = cy - ry * 0.85 - 0.12;
          const yMin = groundH + baseH + ry * 0.85;
          if (yMax <= yMin) continue;
          clusterSeeds.push({
            e: ce + clampedOffE,
            n: cn + clampedOffN,
            y: Math.max(yMin, Math.min(yMax, yRaw)),
            rx,
            ry,
            rz,
            yaw: hash(s + 31) * Math.PI * 2,
            tint: hash(s + 37),
            shade: ao * (0.86 + frac * 0.20),
          });
        }
      }
    }
  }

  // Place grounded trunks per edge-connected component so no canopy group ever floats.
  const trunks: CanopyTrunk[] = [];
  const shadeSpots: { e: number; n: number; r: number; k: number }[] = [];
  const visited = new Uint8Array(cols * rows);
  const trunkSpacing = 4.5;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const startIdx = r * cols + c;
      if (heights[startIdx]! <= 0 || visited[startIdx]) continue;
      const cells: [number, number, number][] = [];
      const stack: [number, number][] = [[c, r]];
      visited[startIdx] = 1;
      while (stack.length) {
        const [cc, cr] = stack.pop()!;
        cells.push([cc, cr, heights[cr * cols + cc]!]);
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            if (Math.abs(dc) + Math.abs(dr) !== 1) continue;
            const nc = cc + dc;
            const nr = cr + dr;
            if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
            const nIdx = nr * cols + nc;
            if (heights[nIdx]! > 0 && !visited[nIdx]) {
              visited[nIdx] = 1;
              stack.push([nc, nr]);
            }
          }
        }
      }

      // Sort tallest cells first so trunks anchor the highest crown peaks first.
      cells.sort((a, b) => b[2] - a[2]);
      const placed: [number, number][] = [];
      for (const [cc, cr, h] of cells) {
        const e = e0 + (cc + 0.5) * cell;
        const n = n0 + (cr + 0.5) * cell;
        if (placed.some(([pe, pn]) => Math.hypot(e - pe, n - pn) < trunkSpacing)) continue;
        placed.push([e, n]);
        const g = groundAt(e, n);
        const iSW = cr * cw + cc;
        const iSE = cr * cw + (cc + 1);
        const iNE = (cr + 1) * cw + (cc + 1);
        const iNW = (cr + 1) * cw + cc;
        // Use the actual underside. A low neighbour can pull one corner
        // down well below the underside at the centre of this cell.
        const underside = Math.max(underY[iSW]!, underY[iSE]!, underY[iNE]!, underY[iNW]!);
        const radius = Math.min(0.32, 0.14 + h * 0.014);
        trunks.push({
          e,
          n,
          ground: g,
          top: Math.min(g + h - 0.5, Math.max(underside + 0.15, g + h * 0.62)),
          radius,
          yaw: hash(cc * 41 + cr * 97) * Math.PI * 2,
        });
        shadeSpots.push({ e, n, r: Math.min(4.8, 2.0 + h * 0.24), k: 0.30 });
      }
    }
  }

  const objects: Object3D[] = [];
  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  let canopyMesh: Mesh | null = null;
  let trunkMesh: InstancedMesh | null = null;
  let clusterMesh: Mesh | null = null;

  const canopyMat = customMaterials?.canopy ?? new MeshLambertMaterial({ vertexColors: true });
  const barkMat = customMaterials?.bark ?? new MeshLambertMaterial({ vertexColors: true });
  if (!customMaterials) materials.push(canopyMat, barkMat);

  if (pos.length > 0) {
    // Weld shared vertices within the same projection region so normals smooth
    // organically across adjacent foliage faces without smearing UVs across seams.
    const posKey = (x: number, y: number, z: number) =>
      ((Math.round(x * 100) + 65536) * 131072 + (Math.round(z * 100) + 65536)) * 65536
      + (Math.round(y * 100) + 8192);
    const vertMap = new Map<number, number>();
    const wPos: number[] = [];
    const wCol: number[] = [];
    const wUv: number[] = [];
    const wIdx: number[] = [];
    const vCount = pos.length / 3;
    for (let i = 0; i < vCount; i += 1) {
      const x = pos[i * 3]!;
      const y = pos[i * 3 + 1]!;
      const z = pos[i * 3 + 2]!;
      const key = textured ? posKey(x, y, z) * 4 + regions[i]! : posKey(x, y, z);
      let vi = vertMap.get(key);
      if (vi === undefined) {
        vi = wPos.length / 3;
        vertMap.set(key, vi);
        wPos.push(x, y, z);
        wCol.push(col[i * 3]!, col[i * 3 + 1]!, col[i * 3 + 2]!);
        if (textured) wUv.push(uvArr[i * 2]!, uvArr[i * 2 + 1]!);
      }
      wIdx.push(vi);
    }
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(wPos), 3));
    geom.setAttribute('color', new BufferAttribute(new Float32Array(wCol), 3));
    if (textured) geom.setAttribute('uv', new BufferAttribute(new Float32Array(wUv), 2));
    geom.setIndex(wIdx);
    geom.computeVertexNormals();
    if (textured) {
      // Average vertex normals across shared 3D positions so triplanar UV seams
      // never produce hard boxy lighting creases on curved crowns.
      const normAttr = geom.getAttribute('normal') as BufferAttribute;
      const posSums = new Map<number, [number, number, number]>();
      const vertPosKeys = new Float64Array(wPos.length / 3);
      for (let i = 0; i < vertPosKeys.length; i += 1) {
        const pk = posKey(wPos[i * 3]!, wPos[i * 3 + 1]!, wPos[i * 3 + 2]!);
        vertPosKeys[i] = pk;
        const acc = posSums.get(pk);
        if (acc) {
          acc[0] += normAttr.getX(i);
          acc[1] += normAttr.getY(i);
          acc[2] += normAttr.getZ(i);
        } else {
          posSums.set(pk, [normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i)]);
        }
      }
      for (let i = 0; i < vertPosKeys.length; i += 1) {
        const acc = posSums.get(vertPosKeys[i]!)!;
        const len = Math.hypot(acc[0], acc[1], acc[2]) || 1;
        normAttr.setXYZ(i, acc[0] / len, acc[1] / len, acc[2] / len);
      }
      normAttr.needsUpdate = true;
    }
    geom.computeBoundingSphere();
    canopyMesh = new Mesh(geom, canopyMat);
    canopyMesh.name = 'measured-canopy';
    canopyMesh.castShadow = true;
    canopyMesh.receiveShadow = false;
    objects.push(canopyMesh);
    geometries.push(geom);
  }

  if (clusterSeeds.length > 0) {
    // Bake cluster puffs into one static mesh rather than an InstancedMesh:
    // this eliminates per-frame instanced matrix/normal math in software WebGL
    // and shares the non-instanced canopy shader program. The measured canopy
    // hull underneath already casts the measured shadows.
    const unit = foliageClusterGeometry(lite);
    const uPos = unit.getAttribute('position');
    const uNorm = unit.getAttribute('normal');
    const uUv = unit.getAttribute('uv');
    const uCol = unit.getAttribute('color');
    const vc = uPos.count;
    const totalVerts = clusterSeeds.length * vc;
    const outPos = new Float32Array(totalVerts * 3);
    const outNorm = new Float32Array(totalVerts * 3);
    const outUv = new Float32Array(totalVerts * 2);
    const outCol = new Float32Array(totalVerts * 3);
    const instCol = new Color();
    for (let i = 0; i < clusterSeeds.length; i += 1) {
      const cl = clusterSeeds[i]!;
      const [ox, oy, oz] = epsg8693ToLocal(cl.e, cl.n, cl.y, frame);
      const cy = Math.cos(cl.yaw);
      const sy = Math.sin(cl.yaw);
      const invRx = 1 / cl.rx;
      const invRy = 1 / cl.ry;
      const invRz = 1 / cl.rz;
      const base = CLUSTER_PALETTE[Math.floor(cl.tint * CLUSTER_PALETTE.length) % CLUSTER_PALETTE.length]!;
      instCol.copy(base).multiplyScalar(cl.shade);
      const baseV = i * vc;
      for (let k = 0; k < vc; k += 1) {
        const sx = uPos.getX(k) * cl.rx;
        const sly = uPos.getY(k) * cl.ry;
        const sz = uPos.getZ(k) * cl.rz;
        const vi = baseV + k;
        outPos[vi * 3] = ox + sx * cy + sz * sy;
        outPos[vi * 3 + 1] = oy + sly;
        outPos[vi * 3 + 2] = oz - sx * sy + sz * cy;

        const nx0 = uNorm.getX(k) * invRx;
        const ny0 = uNorm.getY(k) * invRy;
        const nz0 = uNorm.getZ(k) * invRz;
        const rnx = nx0 * cy + nz0 * sy;
        const rnz = -nx0 * sy + nz0 * cy;
        const nLen = Math.hypot(rnx, ny0, rnz) || 1;
        outNorm[vi * 3] = rnx / nLen;
        outNorm[vi * 3 + 1] = ny0 / nLen;
        outNorm[vi * 3 + 2] = rnz / nLen;

        outUv[vi * 2] = uUv.getX(k);
        outUv[vi * 2 + 1] = uUv.getY(k);

        outCol[vi * 3] = uCol.getX(k) * instCol.r;
        outCol[vi * 3 + 1] = uCol.getY(k) * instCol.g;
        outCol[vi * 3 + 2] = uCol.getZ(k) * instCol.b;
      }
    }
    unit.dispose();
    const cGeom = new BufferGeometry();
    cGeom.setAttribute('position', new BufferAttribute(outPos, 3));
    cGeom.setAttribute('normal', new BufferAttribute(outNorm, 3));
    cGeom.setAttribute('uv', new BufferAttribute(outUv, 2));
    cGeom.setAttribute('color', new BufferAttribute(outCol, 3));
    cGeom.computeBoundingSphere();
    clusterMesh = new Mesh(cGeom, canopyMat);
    clusterMesh.name = 'measured-canopy-clusters';
    clusterMesh.castShadow = false;
    clusterMesh.receiveShadow = false;
    objects.push(clusterMesh);
    geometries.push(cGeom);
  }

  if (trunks.length > 0) {
    const tGeom = trunkGeometry(lite);
    trunkMesh = new InstancedMesh(tGeom, barkMat, trunks.length);
    trunkMesh.name = 'measured-canopy-trunks';
    trunkMesh.castShadow = true;
    trunkMesh.receiveShadow = false;
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const p = new Vector3();
    const s = new Vector3();
    const tCol = new Color();
    trunks.forEach((tr, i) => {
      const [x, y, z] = epsg8693ToLocal(tr.e, tr.n, tr.ground - 0.35, frame);
      p.set(x, y, z);
      q.setFromAxisAngle(up, tr.yaw);
      m.compose(p, q, s.set(tr.radius, tr.top - tr.ground + 0.35, tr.radius));
      trunkMesh!.setMatrixAt(i, m);
      const base = TRUNK_PALETTE[Math.floor(hash(i * 37 + 11) * TRUNK_PALETTE.length) % TRUNK_PALETTE.length]!;
      tCol.copy(base);
      trunkMesh!.setColorAt(i, tCol);
    });
    trunkMesh.instanceMatrix.needsUpdate = true;
    if (trunkMesh.instanceColor) trunkMesh.instanceColor.needsUpdate = true;
    trunkMesh.computeBoundingSphere();
    objects.push(trunkMesh);
    geometries.push(tGeom);
  }

  return { objects, canopyMesh, trunkMesh, clusterMesh, clusterCount: clusterSeeds.length, geometries, materials, trunks, shadeSpots };
}
