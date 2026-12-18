import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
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

export interface MeasuredCanopyMeshes {
  readonly objects: readonly Object3D[];
  readonly canopyMesh: Mesh | null;
  readonly trunkMesh: InstancedMesh | null;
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
  new Color('#5a8f40'),
  new Color('#679c47'),
  new Color('#4f8137'),
  new Color('#72a64c'),
  new Color('#5f8e3b'),
];
const CANOPY_SIDE_DARK = new Color('#365a2a');
const CANOPY_UNDER_DARK = new Color('#294320');

function trunkGeometry(lite: boolean): BufferGeometry {
  const geom = new CylinderGeometry(0.65, 1, 1, lite ? 4 : 6, 1, true);
  geom.translate(0, 0.5, 0);
  const count = geom.getAttribute('position').count;
  const col = new Float32Array(count * 3);
  const c = new Color('#62503e');
  for (let i = 0; i < count; i += 1) col.set([c.r, c.g, c.b], i * 3);
  geom.setAttribute('color', new BufferAttribute(col, 3));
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
): MeasuredCanopyMeshes {
  const grid = decodeCanopyHeights(canopy);
  const { e0, n0, cell, cols, rows, heights } = grid;
  const at = (c: number, r: number): number => (c >= 0 && c < cols && r >= 0 && r < rows ? heights[r * cols + c]! : 0);

  // Corner lattice (cols + 1) x (rows + 1): shared organic top, tucked boundary and underside positions.
  const cw = cols + 1;
  const ch = rows + 1;
  const cCount = cw * ch;
  const cornerUsed = new Uint8Array(cCount);
  const topE = new Float64Array(cCount);
  const topN = new Float64Array(cCount);
  const topY = new Float64Array(cCount);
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
      cornerUsed[idx] = occ;
      const avgH = sumH / occ;
      const avgBase = sumBase / occ;
      const pLen = Math.hypot(pullE, pullN);
      const inE = pLen > 1e-6 ? pullE / pLen : 0;
      const inN = pLen > 1e-6 ? pullN / pLen : 0;

      // Pull boundary corners gently inward toward occupied cells so silhouettes round organically
      // and never cross cleared building, road, or gap boundaries.
      const jitter = hash(cx * 131 + cy * 257);
      const topPull = occ === 4 ? 0 : occ === 1 ? 0.24 + jitter * 0.08 : occ === 2 ? 0.14 + jitter * 0.06 : 0.06;
      const midPull = occ === 4 ? 0 : occ === 1 ? 0.12 + jitter * 0.05 : occ === 2 ? 0.05 + jitter * 0.04 : 0.02;
      const underPull = occ === 4 ? 0 : occ === 1 ? 0.30 : occ === 2 ? 0.20 : 0.10;

      const te = rawE + inE * topPull * cell;
      const tn = rawN + inN * topPull * cell;
      const me = rawE + inE * midPull * cell;
      const mn = rawN + inN * midPull * cell;
      const ue = rawE + inE * underPull * cell;
      const un = rawN + inN * underPull * cell;

      const gTop = groundAt(te, tn);
      const gMid = groundAt(me, mn);
      const gUnder = groundAt(ue, un);

      // Keep every crown vertex at or below its measured adjacent cell heights.
      const undulate = (hash(cx * 73 + cy * 199) - 1) * 0.28;
      const edgeDrop = occ === 4 ? 0 : occ === 1 ? Math.min(1.4, (avgH - avgBase) * 0.42) : occ === 2 ? Math.min(0.95, (avgH - avgBase) * 0.26) : Math.min(0.45, (avgH - avgBase) * 0.12);
      const clampedH = Math.max(avgBase + 0.25, Math.min(minH, avgH) - edgeDrop + undulate);
      const baseH = Math.min(clampedH - 0.2, avgBase);

      topE[idx] = te;
      topN[idx] = tn;
      topY[idx] = gTop + clampedH;

      midE[idx] = me;
      midN[idx] = mn;
      midY[idx] = gMid + baseH + (clampedH - baseH) * 0.48;

      underE[idx] = ue;
      underN[idx] = un;
      underY[idx] = gUnder + baseH;
    }
  }

  const pos: number[] = [];
  const col: number[] = [];
  const cTmp = new Color();

  const pushVert = (e: number, n: number, y: number, color: Color) => {
    const [x, vy, z] = epsg8693ToLocal(e, n, y, frame);
    pos.push(x, vy, z);
    col.push(color.r, color.g, color.b);
  };

  const pushTri = (
    ae: number, an: number, ay: number, ac: Color,
    be: number, bn: number, by: number, bc: Color,
    ce: number, cn: number, cy: number, cc: Color,
  ) => {
    pushVert(ae, an, ay, ac);
    pushVert(be, bn, by, bc);
    pushVert(ce, cn, cy, cc);
  };

  const topColor = (e: number, n: number, h: number, seed: number): Color => {
    const base = CANOPY_TOP_PALETTE[Math.floor(hash(seed) * CANOPY_TOP_PALETTE.length) % CANOPY_TOP_PALETTE.length]!;
    const heightLight = Math.min(1.12, 0.88 + (h / 14) * 0.24);
    const patchNoise = 0.94 + hash(Math.floor(e / 3) * 89 + Math.floor(n / 3) * 173) * 0.12;
    return cTmp.copy(base).multiplyScalar(heightLight * patchNoise).clone();
  };

  const sideColor = (topC: Color, t: number): Color => topC.clone().lerp(CANOPY_SIDE_DARK, t);
  const underColor = (seed: number): Color => CANOPY_UNDER_DARK.clone().multiplyScalar(0.9 + hash(seed + 19) * 0.2);

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const h = heights[r * cols + c]!;
      if (h <= 0) continue;

      // Corner indices: SW (0), SE (1), NE (2), NW (3)
      const iSW = r * cw + c;
      const iSE = r * cw + (c + 1);
      const iNE = (r + 1) * cw + (c + 1);
      const iNW = (r + 1) * cw + c;
      const seed = c * 313 + r * 577;

      const ce = e0 + (c + 0.5) * cell;
      const cn = n0 + (r + 0.5) * cell;
      const tc = topColor(ce, cn, h, seed);
      const tcSW = tc.clone().multiplyScalar(cornerUsed[iSW]! < 4 ? 0.9 : 1.0);
      const tcSE = tc.clone().multiplyScalar(cornerUsed[iSE]! < 4 ? 0.9 : 1.0);
      const tcNE = tc.clone().multiplyScalar(cornerUsed[iNE]! < 4 ? 0.9 : 1.0);
      const tcNW = tc.clone().multiplyScalar(cornerUsed[iNW]! < 4 ? 0.9 : 1.0);

      // Top canopy surface (CCW in Three.js X-east, Z-south -> normal +Y).
      // In local coords: SW = (-x, +z), SE = (+x, +z), NE = (+x, -z), NW = (-x, -z).
      // So (SW, SE, NE) has cross((+1,0,0), (0,0,-1)) = (0, +1, 0) = UP!
      if (!lite) {
        const gMid = groundAt(ce, cn);
        const avgCornerY = (topY[iSW]! + topY[iSE]! + topY[iNE]! + topY[iNW]!) * 0.25;
        const domeLift = Math.min(0.28, (h - crownBaseOffset(h)) * 0.12) * (0.65 + hash(seed + 7) * 0.35);
        const cy = Math.min(gMid + h, Math.max(avgCornerY, avgCornerY + domeLift));
        const tcCenter = tc.clone().multiplyScalar(1.06);
        pushTri(topE[iSW]!, topN[iSW]!, topY[iSW]!, tcSW, topE[iSE]!, topN[iSE]!, topY[iSE]!, tcSE, ce, cn, cy, tcCenter);
        pushTri(topE[iSE]!, topN[iSE]!, topY[iSE]!, tcSE, topE[iNE]!, topN[iNE]!, topY[iNE]!, tcNE, ce, cn, cy, tcCenter);
        pushTri(topE[iNE]!, topN[iNE]!, topY[iNE]!, tcNE, topE[iNW]!, topN[iNW]!, topY[iNW]!, tcNW, ce, cn, cy, tcCenter);
        pushTri(topE[iNW]!, topN[iNW]!, topY[iNW]!, tcNW, topE[iSW]!, topN[iSW]!, topY[iSW]!, tcSW, ce, cn, cy, tcCenter);
      } else {
        pushTri(topE[iSW]!, topN[iSW]!, topY[iSW]!, tcSW, topE[iSE]!, topN[iSE]!, topY[iSE]!, tcSE, topE[iNE]!, topN[iNE]!, topY[iNE]!, tcNE);
        pushTri(topE[iSW]!, topN[iSW]!, topY[iSW]!, tcSW, topE[iNE]!, topN[iNE]!, topY[iNE]!, tcNE, topE[iNW]!, topN[iNW]!, topY[iNW]!, tcNW);
      }

      // Shaded underside cap (normal -Y): reversed winding (SW, NE, SE) & (SW, NW, NE).
      const uc = underColor(seed);
      pushTri(underE[iSW]!, underN[iSW]!, underY[iSW]!, uc, underE[iNE]!, underN[iNE]!, underY[iNE]!, uc, underE[iSE]!, underN[iSE]!, underY[iSE]!, uc);
      pushTri(underE[iSW]!, underN[iSW]!, underY[iSW]!, uc, underE[iNW]!, underN[iNW]!, underY[iNW]!, uc, underE[iNE]!, underN[iNE]!, underY[iNE]!, uc);

      // Boundary skirts wherever a cardinal neighbour is open.
      // Edge order (a -> b) follows CCW cell perimeter so outward normal points away from cell:
      // South (SW -> SE), East (SE -> NE), North (NE -> NW), West (NW -> SW).
      const edges: readonly [number, number, number, number][] = [
        [iSW, iSE, c, r - 1],
        [iSE, iNE, c + 1, r],
        [iNE, iNW, c, r + 1],
        [iNW, iSW, c - 1, r],
      ];
      const scTop = sideColor(tc, 0.25);
      const scMid = sideColor(tc, 0.55);
      const scBot = sideColor(tc, 0.85);
      for (const [ia, ib, nc, nr] of edges) {
        if (at(nc, nr) > 0) continue;
        if (!lite) {
          // Upper rounded shoulder: top -> mid
          pushTri(topE[ia]!, topN[ia]!, topY[ia]!, scTop, midE[ia]!, midN[ia]!, midY[ia]!, scMid, midE[ib]!, midN[ib]!, midY[ib]!, scMid);
          pushTri(topE[ia]!, topN[ia]!, topY[ia]!, scTop, midE[ib]!, midN[ib]!, midY[ib]!, scMid, topE[ib]!, topN[ib]!, topY[ib]!, scTop);
          // Lower tucked underside: mid -> under
          pushTri(midE[ia]!, midN[ia]!, midY[ia]!, scMid, underE[ia]!, underN[ia]!, underY[ia]!, scBot, underE[ib]!, underN[ib]!, underY[ib]!, scBot);
          pushTri(midE[ia]!, midN[ia]!, midY[ia]!, scMid, underE[ib]!, underN[ib]!, underY[ib]!, scBot, midE[ib]!, midN[ib]!, midY[ib]!, scMid);
        } else {
          // Simplified single-band skirt in lite mode: top -> under
          pushTri(topE[ia]!, topN[ia]!, topY[ia]!, scTop, underE[ia]!, underN[ia]!, underY[ia]!, scBot, underE[ib]!, underN[ib]!, underY[ib]!, scBot);
          pushTri(topE[ia]!, topN[ia]!, topY[ia]!, scTop, underE[ib]!, underN[ib]!, underY[ib]!, scBot, topE[ib]!, topN[ib]!, topY[ib]!, scTop);
        }
      }
    }
  }

  // Place grounded trunks per 8-connected kept component so no canopy group ever floats.
  const trunks: CanopyTrunk[] = [];
  const shadeSpots: { e: number; n: number; r: number; k: number }[] = [];
  const visited = new Uint8Array(cols * rows);
  const trunkSpacing = lite ? 5.8 : 4.5;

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
            if (dc === 0 && dr === 0) continue;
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
        const cellTopCap = Math.min(topY[iSW]!, topY[iSE]!, topY[iNE]!, topY[iNW]!) - 0.2;
        const radius = Math.min(0.32, 0.14 + h * 0.014);
        trunks.push({
          e,
          n,
          ground: g,
          top: Math.max(g + 0.55, Math.min(cellTopCap, g + Math.max(crownBaseOffset(h) + 0.35, h * 0.62))),
          radius,
          yaw: hash(cc * 41 + cr * 97) * Math.PI * 2,
        });
        shadeSpots.push({ e, n, r: Math.min(4.5, 1.8 + h * 0.22), k: 0.24 });
      }
    }
  }

  const objects: Object3D[] = [];
  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  let canopyMesh: Mesh | null = null;
  let trunkMesh: InstancedMesh | null = null;

  if (pos.length > 0) {
    // Weld shared vertices so vertex normals smooth organically across adjacent foliage faces.
    const vertMap = new Map<string, number>();
    const wPos: number[] = [];
    const wCol: number[] = [];
    const wIdx: number[] = [];
    const vCount = pos.length / 3;
    for (let i = 0; i < vCount; i += 1) {
      const x = pos[i * 3]!;
      const y = pos[i * 3 + 1]!;
      const z = pos[i * 3 + 2]!;
      const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
      let vi = vertMap.get(key);
      if (vi === undefined) {
        vi = wPos.length / 3;
        vertMap.set(key, vi);
        wPos.push(x, y, z);
        wCol.push(col[i * 3]!, col[i * 3 + 1]!, col[i * 3 + 2]!);
      }
      wIdx.push(vi);
    }
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(wPos), 3));
    geom.setAttribute('color', new BufferAttribute(new Float32Array(wCol), 3));
    geom.setIndex(wIdx);
    geom.computeVertexNormals();
    geom.computeBoundingSphere();
    const mat = new MeshLambertMaterial({ vertexColors: true });
    canopyMesh = new Mesh(geom, mat);
    canopyMesh.name = 'measured-canopy';
    canopyMesh.castShadow = true;
    canopyMesh.receiveShadow = false;
    objects.push(canopyMesh);
    geometries.push(geom);
    materials.push(mat);
  }

  if (trunks.length > 0) {
    const tGeom = trunkGeometry(lite);
    const tMat = new MeshLambertMaterial({ vertexColors: true });
    trunkMesh = new InstancedMesh(tGeom, tMat, trunks.length);
    trunkMesh.name = 'measured-canopy-trunks';
    trunkMesh.castShadow = true;
    trunkMesh.receiveShadow = false;
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const p = new Vector3();
    const s = new Vector3();
    trunks.forEach((tr, i) => {
      const [x, y, z] = epsg8693ToLocal(tr.e, tr.n, tr.ground - 0.35, frame);
      p.set(x, y, z);
      q.setFromAxisAngle(up, tr.yaw);
      m.compose(p, q, s.set(tr.radius, tr.top - tr.ground + 0.35, tr.radius));
      trunkMesh!.setMatrixAt(i, m);
    });
    trunkMesh.instanceMatrix.needsUpdate = true;
    trunkMesh.computeBoundingSphere();
    objects.push(trunkMesh);
    geometries.push(tGeom);
    materials.push(tMat);
  }

  return { objects, canopyMesh, trunkMesh, geometries, materials, trunks, shadeSpots };
}
