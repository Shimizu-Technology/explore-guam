import { BufferAttribute, BufferGeometry, Color, ShapeUtils, Vector2 } from 'three';
import { epsg8693ToLocal, type LocalOrigin } from '../graphics/threeRenderer';
import { decodeLabels, smoothLabels } from './roofGrid';
import type { DetailBuilding, DetailDataset, EN, MeasuredRoof } from './types';
import { distanceToPath, distanceToSegment, pointInRing, WALKER_RADIUS_M } from './walkModel';

export const LOCAL_MODEL_FORMAT = 'explore-guam.local-exterior.v1' as const;
export const LOCAL_MODEL_SCHEMA_VERSION = 1 as const;
/** Checked before reading the file into memory. */
export const MAX_LOCAL_MODEL_BYTES = 256 * 1024;
export const MAX_LOCAL_MODEL_PARTS = 256;
export const MAX_LOCAL_MODEL_TRIANGLES = 4096;
export const MAX_LOCAL_MODEL_VERTICES = 12288;
const MAX_FOOTPRINT_VERTICES = 64;
const MAX_PRISM_VERTICES = 32;
const MAX_FACE_VERTICES = 512;
const MAX_FACE_TRIANGLES = 512;
const MIN_DIMENSION_M = 0.02;
const MAX_DIMENSION_M = 60;
const MAX_HEIGHT_SPAN_M = 40;
const MIN_RING_AREA_SQM = 0.01;
const MIN_TRIANGLE_AREA_SQM = 1e-4;
const RING_TOLERANCE_M = 1e-3;
const FOOTPRINT_MATCH_EPS_M = 1e-6;
const BASE_TOLERANCE_M = 0.05;
const TOP_TOLERANCE_M = 0.02;
const ROOF_SURFACE_TOLERANCE_M = 0.05;

/** Closed allowlist of neutral architectural surface finishes (no textures or external links). */
export const LOCAL_MODEL_PALETTE = {
  'stucco-warm': '#e8dfd1',
  'stucco-light': '#f0ece3',
  concrete: '#b8b4aa',
  plinth: '#9a9589',
  'roof-flat': '#c8c3b8',
  'roof-metal': '#8f959a',
  'roof-tile': '#9f634c',
  trim: '#f3efe7',
  glass: '#31424c',
  wood: '#7c5b40',
  shutter: '#5b6970',
  'accent-dark': '#3f4950',
} as const;

export type LocalModelMaterialKey = keyof typeof LOCAL_MODEL_PALETTE;

export type LocalModelErrorCode =
  | 'empty-file'
  | 'oversized-file'
  | 'invalid-format'
  | 'unsafe-content'
  | 'invalid-schema'
  | 'stale-manifest'
  | 'no-footprint-match'
  | 'ambiguous-footprint'
  | 'unmeasured-building'
  | 'invalid-material'
  | 'invalid-geometry'
  | 'excessive-complexity'
  | 'out-of-solid'
  | 'roof-overrun'
  | 'road-intrusion'
  | 'planting-intrusion'
  | 'camera-intrusion'
  | 'read-failed';

const ERROR_MESSAGES: Record<LocalModelErrorCode, string> = {
  'empty-file': 'The selected file is empty. Choose a local exterior model file.',
  'oversized-file': 'That file is too large for a local exterior model. Choose a smaller model file.',
  'invalid-format': 'That file isn’t a supported local exterior model. Choose a valid JSON model file.',
  'unsafe-content': 'That file includes unsupported links or script-like content and couldn’t be used.',
  'invalid-schema': 'That file doesn’t match the local exterior model format.',
  'stale-manifest': 'That model doesn’t match this version of the street map.',
  'no-footprint-match': 'That model doesn’t match a building outline on this street.',
  'ambiguous-footprint': 'That model matches more than one building outline and couldn’t be placed safely.',
  'unmeasured-building': 'That model can only replace a building with a measured roof in this street.',
  'invalid-material': 'That model uses an unsupported surface finish.',
  'invalid-geometry': 'That model contains invalid dimensions or shapes and couldn’t be placed.',
  'excessive-complexity': 'That model has too many parts or faces to display safely.',
  'out-of-solid': 'Part of that model extends outside the building’s measured footprint or base.',
  'roof-overrun': 'Part of that model rises above the building’s measured roof.',
  'road-intrusion': 'Part of that model reaches into a street and couldn’t be placed.',
  'planting-intrusion': 'Part of that model overlaps nearby trees or planting and couldn’t be placed.',
  'camera-intrusion': 'Part of that model overlaps your current view position and couldn’t be placed.',
  'read-failed': 'We couldn’t read that file. Try choosing it again.',
};

export interface LocalModelPlantObstacle {
  readonly e: number;
  readonly n: number;
  readonly ground: number;
  readonly top: number;
  readonly radius: number;
  readonly inSample?: boolean;
}

export interface LocalModelTrunkObstacle {
  readonly e: number;
  readonly n: number;
  readonly ground: number;
  readonly top: number;
  readonly radius: number;
}

export interface LocalModelCameraPose {
  readonly e: number;
  readonly n: number;
  readonly alt: number;
}

export interface LocalModelValidationContext {
  readonly dataset: DetailDataset;
  readonly plants?: readonly LocalModelPlantObstacle[];
  readonly canopyTrunks?: readonly LocalModelTrunkObstacle[];
  readonly cameraPose?: LocalModelCameraPose;
}

export interface PreparedLocalModel {
  readonly buildingIndex: number;
  readonly geometry: BufferGeometry;
  readonly partCount: number;
  readonly triangleCount: number;
}

export type LocalModelResult =
  | { readonly ok: true; readonly model: PreparedLocalModel }
  | { readonly ok: false; readonly code: LocalModelErrorCode; readonly message: string };

type V3 = readonly [number, number, number];

interface ParsedBoxPart {
  readonly kind: 'box';
  readonly ring: readonly EN[];
  readonly base: number;
  readonly top: number;
  readonly material: LocalModelMaterialKey;
}

interface ParsedPrismPart {
  readonly kind: 'prism';
  readonly ring: readonly EN[];
  readonly base: number;
  readonly top: number;
  readonly material: LocalModelMaterialKey;
}

interface ParsedFacesPart {
  readonly kind: 'faces';
  readonly vertices: readonly V3[];
  readonly triangles: readonly (readonly [number, number, number])[];
  readonly material: LocalModelMaterialKey;
}

type ParsedPart = ParsedBoxPart | ParsedPrismPart | ParsedFacesPart;

const TOP_LEVEL_KEYS = new Set(['format', 'schemaVersion', 'manifestSha256', 'footprint', 'parts']);
const BOX_KEYS = new Set(['kind', 'center', 'size', 'base', 'top', 'material', 'yawDeg']);
const PRISM_KEYS = new Set(['kind', 'ring', 'base', 'top', 'material']);
const FACES_KEYS = new Set(['kind', 'vertices', 'triangles', 'material']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const UNSAFE_STRING_RE = /(?:https?:|data:|blob:|file:|ftp:|javascript:|vbscript:|\/\/|<script|<\/script|<svg|<iframe|on[a-z]+\s*=|\beval\s*\(|\bFunction\s*\(|\bimport\s*\()/i;

function fail(code: LocalModelErrorCode): LocalModelResult {
  return { ok: false, code, message: ERROR_MESSAGES[code] };
}

export function localModelErrorMessage(code: LocalModelErrorCode): string {
  return ERROR_MESSAGES[code];
}

/** Pre-read file size guard so oversized or empty files are rejected before allocating memory. */
export function validateLocalModelFileSize(size: number): LocalModelErrorCode | null {
  if (!Number.isFinite(size) || size <= 0) return 'empty-file';
  if (size > MAX_LOCAL_MODEL_BYTES) return 'oversized-file';
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) return false;
  }
  return true;
}

function hasForbiddenKeysOrUnsafeStrings(value: unknown, depth = 0): LocalModelErrorCode | null {
  if (depth > 16) return 'invalid-schema';
  if (typeof value === 'string') {
    if (UNSAFE_STRING_RE.test(value)) return 'unsafe-content';
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = hasForbiddenKeysOrUnsafeStrings(item, depth + 1);
      if (err) return err;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key)) return 'unsafe-content';
      if (UNSAFE_STRING_RE.test(key)) return 'unsafe-content';
      const err = hasForbiddenKeysOrUnsafeStrings((value as Record<string, unknown>)[key], depth + 1);
      if (err) return err;
    }
  }
  return null;
}

function hasBinarySignatureOrNul(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return true;
  // Check common binary headers (PNG, JPEG, PDF, ZIP/glTF, glTF binary, ELF, Mach-O, WASM).
  if (bytes.byteLength >= 4) {
    const b0 = bytes[0]!;
    const b1 = bytes[1]!;
    const b2 = bytes[2]!;
    const b3 = bytes[3]!;
    if (
      (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) ||
      (b0 === 0xff && b1 === 0xd8) ||
      (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46) ||
      (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) ||
      (b0 === 0x67 && b1 === 0x6c && b2 === 0x54 && b3 === 0x46) ||
      (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) ||
      (b0 === 0x00 && b1 === 0x61 && b2 === 0x73 && b3 === 0x6d)
    ) {
      return true;
    }
  }
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function isEN(value: unknown): value is EN {
  return Array.isArray(value) && value.length === 2 && isFiniteNum(value[0]) && isFiniteNum(value[1]);
}

function isV3(value: unknown): value is V3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    isFiniteNum(value[0]) &&
    isFiniteNum(value[1]) &&
    isFiniteNum(value[2])
  );
}

function signedArea(ring: readonly EN[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, y0] = ring[i]!;
    const [x1, y1] = ring[(i + 1) % ring.length]!;
    area += x0 * y1 - x1 * y0;
  }
  return area / 2;
}

function distToRing(e: number, n: number, ring: readonly EN[]): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    best = Math.min(best, distanceToSegment(e, n, ring[j]!, ring[i]!));
  }
  return best;
}

function pointInsideOrOnRing(e: number, n: number, ring: readonly EN[], tol = RING_TOLERANCE_M): boolean {
  return pointInRing(e, n, ring) || distToRing(e, n, ring) <= tol;
}

function cross2(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/** True when open segments (a, b) and (c, d) properly cross each other. */
function segmentsProperlyIntersect(a: EN, b: EN, c: EN, d: EN): boolean {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const cdx = d[0] - c[0];
  const cdy = d[1] - c[1];
  const eps = 1e-7;
  const o1 = cross2(abx, aby, c[0] - a[0], c[1] - a[1]);
  const o2 = cross2(abx, aby, d[0] - a[0], d[1] - a[1]);
  if ((o1 >= -eps && o2 >= -eps) || (o1 <= eps && o2 <= eps)) return false;
  const o3 = cross2(cdx, cdy, a[0] - c[0], a[1] - c[1]);
  const o4 = cross2(cdx, cdy, b[0] - c[0], b[1] - c[1]);
  return (o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps);
}

/** True when the entire closed segment (a, b) stays inside or on `ring`, even for concave rings. */
function segmentInsideOrOnRing(a: EN, b: EN, ring: readonly EN[]): boolean {
  if (!pointInsideOrOnRing(a[0], a[1], ring) || !pointInsideOrOnRing(b[0], b[1], ring)) return false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    if (segmentsProperlyIntersect(a, b, ring[j]!, ring[i]!)) return false;
  }
  for (const t of [0.25, 0.5, 0.75]) {
    const pe = a[0] + (b[0] - a[0]) * t;
    const pn = a[1] + (b[1] - a[1]) * t;
    if (!pointInsideOrOnRing(pe, pn, ring)) return false;
  }
  return true;
}

function ringSelfIntersects(ring: readonly EN[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      const c = ring[j]!;
      const d = ring[(j + 1) % n]!;
      if (segmentsProperlyIntersect(a, b, c, d)) return true;
    }
  }
  return false;
}

function polygonInsideOrOnRing(partRing: readonly EN[], buildingRing: readonly EN[]): boolean {
  for (let i = 0; i < partRing.length; i += 1) {
    const a = partRing[i]!;
    const b = partRing[(i + 1) % partRing.length]!;
    if (!segmentInsideOrOnRing(a, b, buildingRing)) return false;
  }
  // Ensure no reflex/notch vertex of the building outline falls strictly inside the part polygon.
  for (const [re, rn] of buildingRing) {
    if (pointInRing(re, rn, partRing) && distToRing(re, rn, partRing) > RING_TOLERANCE_M) {
      return false;
    }
  }
  return true;
}

function exactRingMatch(candidate: readonly EN[], target: readonly EN[]): boolean {
  if (candidate.length !== target.length) return false;
  for (let i = 0; i < candidate.length; i += 1) {
    if (
      Math.abs(candidate[i]![0] - target[i]![0]) > FOOTPRINT_MATCH_EPS_M ||
      Math.abs(candidate[i]![1] - target[i]![1]) > FOOTPRINT_MATCH_EPS_M
    ) {
      return false;
    }
  }
  return true;
}

function evaluateMeasuredRoofAt(
  building: DetailBuilding,
  measured: MeasuredRoof,
  labels: Uint8Array,
  e: number,
  n: number,
): number {
  const [ox, oy] = measured.origin;
  const { e0, n0, cell, cols, rows } = measured.grid;
  const fx = (e - e0) / cell;
  const fy = (n - n0) / cell;
  const c0 = Math.max(0, Math.min(cols - 1, Math.floor(fx)));
  const r0 = Math.max(0, Math.min(rows - 1, Math.floor(fy)));
  const evalCell = (col: number, row: number): number => {
    const k = labels[row * cols + col]!;
    const [a, b, c] = measured.facets[k]!;
    return Math.min(building.top, a * (e - ox) + b * (n - oy) + c);
  };
  let maxZ = evalCell(c0, r0);
  // If a point sits right on a grid line between two facets, allow up to the higher adjacent facet.
  const eps = 1e-4;
  if (Math.abs(fx - Math.round(fx)) < eps) {
    const altCol = Math.max(0, Math.min(cols - 1, Math.round(fx) - (c0 === Math.round(fx) ? 1 : 0)));
    maxZ = Math.max(maxZ, evalCell(altCol, r0));
  }
  if (Math.abs(fy - Math.round(fy)) < eps) {
    const altRow = Math.max(0, Math.min(rows - 1, Math.round(fy) - (r0 === Math.round(fy) ? 1 : 0)));
    maxZ = Math.max(maxZ, evalCell(c0, altRow));
  }
  return maxZ;
}

function boxCorners(center: EN, size: readonly [number, number], yawDeg: number): EN[] {
  const [ce, cn] = center;
  const hw = size[0] / 2;
  const hd = size[1] / 2;
  const rad = (yawDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const local: readonly (readonly [number, number])[] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return local.map(([x, y]) => [ce + x * cos - y * sin, cn + x * sin + y * cos]);
}

function triangleArea3D(a: V3, b: V3, c: V3): number {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  return 0.5 * Math.hypot(nx, ny, nz);
}

function checkPointObstacles(
  e: number,
  n: number,
  zMin: number,
  zMax: number,
  ctx: LocalModelValidationContext,
): LocalModelErrorCode | null {
  for (const road of ctx.dataset.manifest.roads) {
    if (distanceToPath(e, n, road.path) < road.width / 2) {
      return 'road-intrusion';
    }
  }
  if (ctx.plants) {
    for (const plant of ctx.plants) {
      if (plant.inSample === false) continue;
      if (zMax <= plant.ground || zMin >= plant.top) continue;
      const coreRadius = Math.min(plant.radius * 0.5, 0.5);
      if (Math.hypot(e - plant.e, n - plant.n) < coreRadius) {
        return 'planting-intrusion';
      }
    }
  }
  if (ctx.canopyTrunks) {
    for (const trunk of ctx.canopyTrunks) {
      if (zMax <= trunk.ground || zMin >= trunk.top) continue;
      if (Math.hypot(e - trunk.e, n - trunk.n) < trunk.radius) {
        return 'planting-intrusion';
      }
    }
  }
  if (ctx.cameraPose) {
    const cam = ctx.cameraPose;
    if (cam.alt >= zMin - 0.5 && cam.alt <= zMax + 0.5) {
      if (Math.hypot(e - cam.e, n - cam.n) < WALKER_RADIUS_M) {
        return 'camera-intrusion';
      }
    }
  }
  return null;
}

function checkPolygonObstacles(
  ring: readonly EN[],
  base: number,
  top: number,
  ctx: LocalModelValidationContext,
): LocalModelErrorCode | null {
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const errA = checkPointObstacles(a[0], a[1], base, top, ctx);
    if (errA) return errA;
    const errMid = checkPointObstacles((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, base, top, ctx);
    if (errMid) return errMid;
  }
  if (ctx.cameraPose) {
    const cam = ctx.cameraPose;
    if (cam.alt >= base - 0.5 && cam.alt <= top + 0.5) {
      if (pointInRing(cam.e, cam.n, ring) || distToRing(cam.e, cam.n, ring) < WALKER_RADIUS_M) {
        return 'camera-intrusion';
      }
    }
  }
  if (ctx.plants) {
    for (const plant of ctx.plants) {
      if (plant.inSample === false) continue;
      if (top <= plant.ground || base >= plant.top) continue;
      if (pointInRing(plant.e, plant.n, ring)) return 'planting-intrusion';
    }
  }
  if (ctx.canopyTrunks) {
    for (const trunk of ctx.canopyTrunks) {
      if (top <= trunk.ground || base >= trunk.top) continue;
      if (pointInRing(trunk.e, trunk.n, ring)) return 'planting-intrusion';
    }
  }
  return null;
}

class LocalGeometryBuilder {
  readonly pos: number[] = [];
  readonly col: number[] = [];

  tri(a: V3, b: V3, c: V3, color: Color, facing?: V3): void {
    let p1 = b;
    let p2 = c;
    if (facing) {
      const ux = b[0] - a[0];
      const uy = b[1] - a[1];
      const uz = b[2] - a[2];
      const vx = c[0] - a[0];
      const vy = c[1] - a[1];
      const vz = c[2] - a[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      if (nx * facing[0] + ny * facing[1] + nz * facing[2] < 0) {
        p1 = c;
        p2 = b;
      }
    }
    this.pos.push(...a, ...p1, ...p2);
    for (let k = 0; k < 3; k += 1) {
      this.col.push(color.r, color.g, color.b);
    }
  }

  quad(a: V3, b: V3, c: V3, d: V3, color: Color, facing: V3): void {
    this.tri(a, b, c, color, facing);
    this.tri(a, c, d, color, facing);
  }

  build(): BufferGeometry {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    geom.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    geom.computeVertexNormals();
    geom.computeBoundingSphere();
    return geom;
  }
}

const UP: V3 = [0, 1, 0];
const DOWN: V3 = [0, -1, 0];

function buildLocalModelGeometry(parts: readonly ParsedPart[], frame: LocalOrigin): BufferGeometry {
  const builder = new LocalGeometryBuilder();
  const L = (e: number, n: number, h: number): V3 => epsg8693ToLocal(e, n, h, frame);

  for (const part of parts) {
    const color = new Color(LOCAL_MODEL_PALETTE[part.material]);
    if (part.kind === 'box' || part.kind === 'prism') {
      const ring = part.ring;
      const ccw = signedArea(ring) > 0;
      const wallShade = color.clone().multiplyScalar(0.97);
      for (let i = 0; i < ring.length; i += 1) {
        const [e0, n0] = ring[i]!;
        const [e1, n1] = ring[(i + 1) % ring.length]!;
        const len = Math.hypot(e1 - e0, n1 - n0);
        if (len < 1e-4) continue;
        const oe = (ccw ? n1 - n0 : n0 - n1) / len;
        const on = (ccw ? e0 - e1 : e1 - e0) / len;
        const out3: V3 = [oe, 0, -on];
        builder.quad(
          L(e0, n0, part.base),
          L(e1, n1, part.base),
          L(e1, n1, part.top),
          L(e0, n0, part.top),
          wallShade,
          out3,
        );
      }
      const tris = ShapeUtils.triangulateShape(
        ring.map(([e, n]) => new Vector2(e, n)),
        [],
      );
      for (const [ia, ib, ic] of tris) {
        const a = ring[ia!]!;
        const b = ring[ib!]!;
        const c = ring[ic!]!;
        builder.tri(L(a[0], a[1], part.top), L(b[0], b[1], part.top), L(c[0], c[1], part.top), color, UP);
        builder.tri(L(a[0], a[1], part.base), L(b[0], b[1], part.base), L(c[0], c[1], part.base), color, DOWN);
      }
    } else {
      for (const [i0, i1, i2] of part.triangles) {
        const v0 = part.vertices[i0]!;
        const v1 = part.vertices[i1]!;
        const v2 = part.vertices[i2]!;
        builder.tri(L(v0[0], v0[1], v0[2]), L(v1[0], v1[1], v1[2]), L(v2[0], v2[1], v2[2]), color);
      }
    }
  }
  return builder.build();
}

/**
 * Strictly validates raw bytes of a device-local exterior model file and builds
 * its off-screen geometry without mutating the active scene.
 */
export function parseAndBuildLocalModel(
  rawBytes: ArrayBuffer | Uint8Array,
  ctx: LocalModelValidationContext,
): LocalModelResult {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const sizeErr = validateLocalModelFileSize(bytes.byteLength);
  if (sizeErr) return fail(sizeErr);
  if (hasBinarySignatureOrNul(bytes)) return fail('invalid-format');

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail('invalid-format');
  }
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return fail('invalid-format');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return fail('invalid-format');
  }
  if (!isPlainObject(parsed)) return fail('invalid-schema');

  const safetyErr = hasForbiddenKeysOrUnsafeStrings(parsed);
  if (safetyErr) return fail(safetyErr);

  if (!hasOnlyAllowedKeys(parsed, TOP_LEVEL_KEYS)) return fail('invalid-schema');
  if (parsed.format !== LOCAL_MODEL_FORMAT || parsed.schemaVersion !== LOCAL_MODEL_SCHEMA_VERSION) {
    return fail('invalid-schema');
  }
  if (typeof parsed.manifestSha256 !== 'string' || !SHA256_HEX_RE.test(parsed.manifestSha256)) {
    return fail('invalid-schema');
  }
  if (!ctx.dataset.manifestSha256 || parsed.manifestSha256 !== ctx.dataset.manifestSha256) {
    return fail('stale-manifest');
  }

  if (
    !Array.isArray(parsed.footprint) ||
    parsed.footprint.length < 3 ||
    parsed.footprint.length > MAX_FOOTPRINT_VERTICES ||
    !parsed.footprint.every(isEN)
  ) {
    return fail('invalid-schema');
  }
  const footprint = parsed.footprint as readonly EN[];

  // Unique canonical outline binding (exact vertex order, no positional ID matching).
  const matchedIndices: number[] = [];
  const { buildings } = ctx.dataset.manifest;
  for (let i = 0; i < buildings.length; i += 1) {
    if (exactRingMatch(footprint, buildings[i]!.ring)) {
      matchedIndices.push(i);
    }
  }
  if (matchedIndices.length === 0) return fail('no-footprint-match');
  if (matchedIndices.length > 1) return fail('ambiguous-footprint');

  const buildingIndex = matchedIndices[0]!;
  const building = buildings[buildingIndex]!;
  if (building.roof?.status !== 'measured') {
    return fail('unmeasured-building');
  }
  const measuredRoof = building.roof;
  const roofLabels = smoothLabels(
    decodeLabels(measuredRoof.grid.labels, measuredRoof.grid.cols, measuredRoof.grid.rows),
    measuredRoof.grid.cols,
    measuredRoof.grid.rows,
  );

  if (!Array.isArray(parsed.parts) || parsed.parts.length < 1) {
    return fail('invalid-schema');
  }
  if (parsed.parts.length > MAX_LOCAL_MODEL_PARTS) {
    return fail('excessive-complexity');
  }

  const parsedParts: ParsedPart[] = [];
  let totalTriangles = 0;
  let totalVertices = 0;

  for (const rawPart of parsed.parts as unknown[]) {
    if (!isPlainObject(rawPart) || typeof rawPart.kind !== 'string') {
      return fail('invalid-schema');
    }
    if (typeof rawPart.material !== 'string' || !Object.prototype.hasOwnProperty.call(LOCAL_MODEL_PALETTE, rawPart.material)) {
      return fail('invalid-material');
    }
    const material = rawPart.material as LocalModelMaterialKey;

    if (rawPart.kind === 'box') {
      if (!hasOnlyAllowedKeys(rawPart, BOX_KEYS)) return fail('invalid-schema');
      if (!isEN(rawPart.center) || !isEN(rawPart.size) || !isFiniteNum(rawPart.base) || !isFiniteNum(rawPart.top)) {
        return fail('invalid-geometry');
      }
      const yawDeg = rawPart.yawDeg === undefined ? 0 : rawPart.yawDeg;
      if (!isFiniteNum(yawDeg) || yawDeg < -360 || yawDeg > 360) return fail('invalid-geometry');
      const [w, d] = rawPart.size;
      if (w < MIN_DIMENSION_M || w > MAX_DIMENSION_M || d < MIN_DIMENSION_M || d > MAX_DIMENSION_M) {
        return fail('invalid-geometry');
      }
      const h = rawPart.top - rawPart.base;
      if (h < MIN_DIMENSION_M || h > MAX_HEIGHT_SPAN_M) return fail('invalid-geometry');

      const corners = boxCorners(rawPart.center, rawPart.size, yawDeg);
      if (!polygonInsideOrOnRing(corners, building.ring)) return fail('out-of-solid');
      if (rawPart.base < building.base - BASE_TOLERANCE_M) return fail('out-of-solid');
      if (rawPart.top > building.top + TOP_TOLERANCE_M) return fail('roof-overrun');

      for (let i = 0; i < corners.length; i += 1) {
        const a = corners[i]!;
        const b = corners[(i + 1) % corners.length]!;
        if (rawPart.top > evaluateMeasuredRoofAt(building, measuredRoof, roofLabels, a[0], a[1]) + ROOF_SURFACE_TOLERANCE_M) {
          return fail('roof-overrun');
        }
        if (
          rawPart.top >
          evaluateMeasuredRoofAt(building, measuredRoof, roofLabels, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2) +
            ROOF_SURFACE_TOLERANCE_M
        ) {
          return fail('roof-overrun');
        }
      }
      if (
        rawPart.top >
        evaluateMeasuredRoofAt(building, measuredRoof, roofLabels, rawPart.center[0], rawPart.center[1]) +
          ROOF_SURFACE_TOLERANCE_M
      ) {
        return fail('roof-overrun');
      }

      const obstacleErr = checkPolygonObstacles(corners, rawPart.base, rawPart.top, ctx);
      if (obstacleErr) return fail(obstacleErr);

      totalTriangles += 12;
      totalVertices += 36;
      if (totalTriangles > MAX_LOCAL_MODEL_TRIANGLES || totalVertices > MAX_LOCAL_MODEL_VERTICES) {
        return fail('excessive-complexity');
      }
      parsedParts.push({ kind: 'box', ring: corners, base: rawPart.base, top: rawPart.top, material });
    } else if (rawPart.kind === 'prism') {
      if (!hasOnlyAllowedKeys(rawPart, PRISM_KEYS)) return fail('invalid-schema');
      if (
        !Array.isArray(rawPart.ring) ||
        rawPart.ring.length < 3 ||
        rawPart.ring.length > MAX_PRISM_VERTICES ||
        !rawPart.ring.every(isEN) ||
        !isFiniteNum(rawPart.base) ||
        !isFiniteNum(rawPart.top)
      ) {
        return fail('invalid-geometry');
      }
      const h = rawPart.top - rawPart.base;
      if (h < MIN_DIMENSION_M || h > MAX_HEIGHT_SPAN_M) return fail('invalid-geometry');
      const ring = rawPart.ring as readonly EN[];
      for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.01) return fail('invalid-geometry');
      }
      if (Math.abs(signedArea(ring)) < MIN_RING_AREA_SQM || ringSelfIntersects(ring)) {
        return fail('invalid-geometry');
      }
      const tris = ShapeUtils.triangulateShape(
        ring.map(([e, n]) => new Vector2(e, n)),
        [],
      );
      if (tris.length === 0) return fail('invalid-geometry');

      if (!polygonInsideOrOnRing(ring, building.ring)) return fail('out-of-solid');
      if (rawPart.base < building.base - BASE_TOLERANCE_M) return fail('out-of-solid');
      if (rawPart.top > building.top + TOP_TOLERANCE_M) return fail('roof-overrun');

      for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        if (rawPart.top > evaluateMeasuredRoofAt(building, measuredRoof, roofLabels, a[0], a[1]) + ROOF_SURFACE_TOLERANCE_M) {
          return fail('roof-overrun');
        }
        if (
          rawPart.top >
          evaluateMeasuredRoofAt(building, measuredRoof, roofLabels, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2) +
            ROOF_SURFACE_TOLERANCE_M
        ) {
          return fail('roof-overrun');
        }
      }

      const obstacleErr = checkPolygonObstacles(ring, rawPart.base, rawPart.top, ctx);
      if (obstacleErr) return fail(obstacleErr);

      const partTris = ring.length * 2 + tris.length * 2;
      totalTriangles += partTris;
      totalVertices += partTris * 3;
      if (totalTriangles > MAX_LOCAL_MODEL_TRIANGLES || totalVertices > MAX_LOCAL_MODEL_VERTICES) {
        return fail('excessive-complexity');
      }
      parsedParts.push({ kind: 'prism', ring, base: rawPart.base, top: rawPart.top, material });
    } else if (rawPart.kind === 'faces') {
      if (!hasOnlyAllowedKeys(rawPart, FACES_KEYS)) return fail('invalid-schema');
      if (
        !Array.isArray(rawPart.vertices) ||
        rawPart.vertices.length < 3 ||
        rawPart.vertices.length > MAX_FACE_VERTICES ||
        !rawPart.vertices.every(isV3) ||
        !Array.isArray(rawPart.triangles) ||
        rawPart.triangles.length < 1 ||
        rawPart.triangles.length > MAX_FACE_TRIANGLES
      ) {
        return fail('invalid-geometry');
      }
      const vertices = rawPart.vertices as readonly V3[];
      const triangles: (readonly [number, number, number])[] = [];

      for (const v of vertices) {
        if (!pointInsideOrOnRing(v[0], v[1], building.ring)) return fail('out-of-solid');
        if (v[2] < building.base - BASE_TOLERANCE_M) return fail('out-of-solid');
        if (v[2] > building.top + TOP_TOLERANCE_M) return fail('roof-overrun');
        if (v[2] > evaluateMeasuredRoofAt(building, measuredRoof, roofLabels, v[0], v[1]) + ROOF_SURFACE_TOLERANCE_M) {
          return fail('roof-overrun');
        }
      }

      for (const rawTri of rawPart.triangles as unknown[]) {
        if (
          !Array.isArray(rawTri) ||
          rawTri.length !== 3 ||
          !rawTri.every((idx) => typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < vertices.length)
        ) {
          return fail('invalid-geometry');
        }
        const [i0, i1, i2] = rawTri as [number, number, number];
        if (i0 === i1 || i1 === i2 || i0 === i2) return fail('invalid-geometry');
        const v0 = vertices[i0]!;
        const v1 = vertices[i1]!;
        const v2 = vertices[i2]!;
        if (triangleArea3D(v0, v1, v2) < MIN_TRIANGLE_AREA_SQM) return fail('invalid-geometry');

        const edges: readonly (readonly [V3, V3])[] = [
          [v0, v1],
          [v1, v2],
          [v2, v0],
        ];
        for (const [a, b] of edges) {
          if (!segmentInsideOrOnRing([a[0], a[1]], [b[0], b[1]], building.ring)) {
            return fail('out-of-solid');
          }
          const me = (a[0] + b[0]) / 2;
          const mn = (a[1] + b[1]) / 2;
          const mz = (a[2] + b[2]) / 2;
          if (mz > evaluateMeasuredRoofAt(building, measuredRoof, roofLabels, me, mn) + ROOF_SURFACE_TOLERANCE_M) {
            return fail('roof-overrun');
          }
        }
        const ce = (v0[0] + v1[0] + v2[0]) / 3;
        const cn = (v0[1] + v1[1] + v2[1]) / 3;
        const cz = (v0[2] + v1[2] + v2[2]) / 3;
        if (!pointInsideOrOnRing(ce, cn, building.ring)) return fail('out-of-solid');
        if (cz > evaluateMeasuredRoofAt(building, measuredRoof, roofLabels, ce, cn) + ROOF_SURFACE_TOLERANCE_M) {
          return fail('roof-overrun');
        }

        const zMin = Math.min(v0[2], v1[2], v2[2]);
        const zMax = Math.max(v0[2], v1[2], v2[2]);
        const triErr =
          checkPointObstacles(v0[0], v0[1], zMin, zMax, ctx) ??
          checkPointObstacles(v1[0], v1[1], zMin, zMax, ctx) ??
          checkPointObstacles(v2[0], v2[1], zMin, zMax, ctx) ??
          checkPointObstacles(ce, cn, zMin, zMax, ctx);
        if (triErr) return fail(triErr);

        triangles.push([i0, i1, i2]);
      }

      totalTriangles += triangles.length;
      totalVertices += triangles.length * 3;
      if (totalTriangles > MAX_LOCAL_MODEL_TRIANGLES || totalVertices > MAX_LOCAL_MODEL_VERTICES) {
        return fail('excessive-complexity');
      }
      parsedParts.push({ kind: 'faces', vertices, triangles, material });
    } else {
      return fail('invalid-schema');
    }
  }

  const frame: LocalOrigin = {
    originE: ctx.dataset.manifest.origin.e,
    originN: ctx.dataset.manifest.origin.n,
  };
  const geometry = buildLocalModelGeometry(parsedParts, frame);
  return {
    ok: true,
    model: {
      buildingIndex,
      geometry,
      partCount: parsedParts.length,
      triangleCount: totalTriangles,
    },
  };
}
