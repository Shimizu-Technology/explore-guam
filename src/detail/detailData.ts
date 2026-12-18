import { clipToRect, decodeLabels, smoothLabels } from './roofGrid';
import type {
  DetailDataset,
  DetailManifest,
  EN,
  GridSpec,
  HeightGrid,
  RoofFacet,
} from './types';

/** Approved sample: Barrigada Heights 500 m × 750 m area (EPSG:8693). */
export const DETAIL_BOUNDS = { minE: 264000, maxE: 264500, minN: 1491750, maxN: 1492500 } as const;
export const DETAIL_MANIFEST_URL = '/data/barrigada-detail.json';

/** Thrown when the data is well formed but holds nothing to walk. */
export class EmptyDetailError extends Error {
  constructor() {
    super('The street data has no roads or buildings.');
    this.name = 'EmptyDetailError';
  }
}

export class InvalidDetailError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'InvalidDetailError';
  }
}

export interface DetailProgress {
  readonly loaded: number;
  readonly total: number;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isEN(v: unknown): v is EN {
  return Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);
}

function isGrid(v: unknown): v is GridSpec {
  if (!v || typeof v !== 'object') return false;
  const g = v as Record<string, unknown>;
  return isNum(g.minE) && isNum(g.minN) && isNum(g.step) && g.step > 0
    && Number.isInteger(g.cols) && Number.isInteger(g.rows)
    && (g.cols as number) >= 2 && (g.rows as number) >= 2;
}

function validateRoof(roof: unknown, ring: readonly EN[], base: number, top: number): string | null {
  if (!roof || typeof roof !== 'object') return 'Malformed building roof';
  const r = roof as Record<string, unknown>;
  if (r.status === 'estimate') {
    if (typeof r.reason !== 'string' || r.reason.trim().length === 0) return 'Malformed estimated roof';
    return null;
  }
  if (r.status !== 'measured') return 'Unknown building roof status';
  if (!isEN(r.origin) || typeof r.pitched !== 'boolean') return 'Malformed measured roof';
  if (!Array.isArray(r.facets) || r.facets.length < 1 || r.facets.length > 16) {
    return 'Malformed measured roof facets';
  }
  for (const facet of r.facets) {
    if (!Array.isArray(facet) || facet.length !== 3 || !facet.every(isNum)) {
      return 'Malformed measured roof facet';
    }
    if (Math.hypot(facet[0] as number, facet[1] as number) > 2.0) {
      return 'Measured roof slope exceeds safe limit';
    }
  }
  const g = r.grid as Record<string, unknown> | undefined;
  if (!g || typeof g !== 'object'
    || !isNum(g.e0) || !isNum(g.n0) || !isNum(g.cell) || g.cell <= 0 || g.cell > 5
    || !Number.isInteger(g.cols) || (g.cols as number) < 1 || (g.cols as number) > 512
    || !Number.isInteger(g.rows) || (g.rows as number) < 1 || (g.rows as number) > 512
    || !Array.isArray(g.labels) || g.labels.length < 2 || g.labels.length % 2 !== 0) {
    return 'Malformed measured roof grid';
  }
  const cols = g.cols as number;
  const rows = g.rows as number;
  const cell = g.cell as number;
  const e0 = g.e0 as number;
  const n0 = g.n0 as number;
  const e1 = e0 + cols * cell;
  const n1 = n0 + rows * cell;
  for (const [e, n] of ring) {
    if (e < e0 - 1e-6 || e > e1 + 1e-6 || n < n0 - 1e-6 || n > n1 + 1e-6) {
      return 'Measured roof grid does not cover building outline';
    }
  }
  const facetCount = r.facets.length;
  let total = 0;
  for (let i = 0; i < g.labels.length; i += 2) {
    const label = g.labels[i];
    const run = g.labels[i + 1];
    if (!Number.isInteger(label) || (label as number) < 0 || (label as number) >= facetCount
      || !Number.isInteger(run) || (run as number) <= 0) {
      return 'Malformed measured roof label run';
    }
    total += run as number;
  }
  if (total !== cols * rows) return 'Measured roof label count does not match grid';
  // A label used only inside the outline can be invisible at every ring vertex.
  // A planar facet reaches its extrema at the vertices of its clipped region.
  const [ox, oy] = r.origin;
  const facets = r.facets as readonly RoofFacet[];
  const raw = decodeLabels(g.labels as number[], cols, rows);
  const rendered = smoothLabels(raw, cols, rows);
  let peak = -Infinity;
  for (let row = 0; row < rows; row++) {
    const y = n0 + row * cell;
    for (let col = 0; col < cols;) {
      const start = row * cols + col;
      let end = col + 1;
      while (end < cols && raw[row * cols + end] === raw[start] && rendered[row * cols + end] === rendered[start]) end++;
      const points = clipToRect(ring, e0 + col * cell, e0 + end * cell, y, y + cell);
      col = end;
      if (points.length < 3) continue;
      for (const label of new Set([raw[start]!, rendered[start]!])) {
        const [a, b, c] = facets[label]!;
        for (const [e, n] of points) {
          const h = a * (e - ox) + b * (n - oy) + c;
          if (!Number.isFinite(h) || h <= base + 1 || h > top + 0.05) {
            return 'Measured roof height is incompatible with building solid';
          }
          peak = Math.max(peak, h);
        }
      }
    }
  }
  if (peak < top - 0.05) return 'Measured roof peak does not match building top';
  return null;
}

function validateCanopy(canopy: unknown): string | null {
  if (!canopy || typeof canopy !== 'object') return 'Malformed measured canopy';
  const c = canopy as Record<string, unknown>;
  if (c.corridorHalfWidth !== 30 || c.corridorCaps !== 'flat') {
    return 'Invalid measured canopy corridor specification';
  }
  if (!Array.isArray(c.route) || c.route.length < 2 || !c.route.every(isEN)) {
    return 'Malformed measured canopy route';
  }
  const route = c.route as readonly EN[];
  let routeLength = 0;
  for (const [i, [e, n]] of route.entries()) {
    const previous = route[i - 1];
    if (previous) routeLength += Math.hypot(e - previous[0], n - previous[1]);
    if (e < DETAIL_BOUNDS.minE || e > DETAIL_BOUNDS.maxE || n < DETAIL_BOUNDS.minN || n > DETAIL_BOUNDS.maxN) {
      return 'Measured canopy route extends outside sample bounds';
    }
  }
  if (!Number.isInteger(c.e0) || !Number.isInteger(c.n0) || c.cell !== 1 || c.unit !== 0.2
    || !Number.isInteger(c.cols) || (c.cols as number) < 1 || (c.cols as number) > 1024
    || !Number.isInteger(c.rows) || (c.rows as number) < 1 || (c.rows as number) > 1024
    || !Array.isArray(c.heights) || c.heights.length < 2 || c.heights.length % 2 !== 0) {
    return 'Malformed measured canopy grid';
  }
  const cols = c.cols as number;
  const rows = c.rows as number;
  const cell = c.cell as number;
  const unit = c.unit as number;
  const e0 = c.e0 as number;
  const n0 = c.n0 as number;
  if (e0 < DETAIL_BOUNDS.minE || n0 < DETAIL_BOUNDS.minN
    || e0 + cols * cell > DETAIL_BOUNDS.maxE || n0 + rows * cell > DETAIL_BOUNDS.maxN) {
    return 'Measured canopy grid extends outside sample bounds';
  }
  let total = 0;
  let keptCount = 0;
  for (let i = 0; i < c.heights.length; i += 2) {
    const step = c.heights[i];
    const run = c.heights[i + 1];
    if (!Number.isInteger(step) || (step as number) < 0 || (step as number) > 255
      || !Number.isInteger(run) || (run as number) <= 0) {
      return 'Malformed measured canopy height run';
    }
    if ((step as number) * unit > 30) {
      return 'Measured canopy height exceeds safe limit';
    }
    total += run as number;
    if ((step as number) > 0) keptCount += run as number;
  }
  if (total !== cols * rows) return 'Measured canopy height count does not match grid';
  if (!Array.isArray(c.gaps)) return 'Malformed measured canopy gaps';
  // The final partial metre is a station too. Gap ends are exclusive.
  const stationCount = Math.ceil(routeLength);
  for (const gap of c.gaps as unknown[]) {
    if (!gap || typeof gap !== 'object') return 'Malformed measured canopy gap';
    const g = gap as Record<string, unknown>;
    if ((g.side !== 'east' && g.side !== 'west') || !isNum(g.from) || !isNum(g.to)
      || !Number.isInteger(g.from) || !Number.isInteger(g.to) || g.from < 0 || g.to > stationCount || g.to - g.from < 5) {
      return 'Malformed measured canopy gap';
    }
  }
  const cl = c.clipping as Record<string, unknown> | undefined;
  if (!cl || typeof cl !== 'object'
    || !Number.isInteger(cl.rawCells) || !Number.isInteger(cl.keptCells)
    || !Number.isInteger(cl.buildingClipped) || !Number.isInteger(cl.roadClipped)
    || !Number.isInteger(cl.junctionClipped) || !Number.isInteger(cl.rawGroups)
    || !Number.isInteger(cl.renderedGroups)
    || (cl.rawCells as number) > cols * rows || keptCount === 0
    || (cl.buildingClipped as number) < 0 || (cl.roadClipped as number) < 0 || (cl.junctionClipped as number) < 0
    || (cl.keptCells as number) !== keptCount
    || (cl.rawCells as number) !== (cl.keptCells as number) + (cl.buildingClipped as number) + (cl.roadClipped as number) + (cl.junctionClipped as number)
    || (cl.renderedGroups as number) < 0 || (cl.renderedGroups as number) > (cl.rawGroups as number)) {
    return 'Malformed measured canopy clipping summary';
  }
  return null;
}

/**
 * Checks the manifest shape and the approved bounds. Returns the reason it fails, or null.
 */
export function validateDetailManifest(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return 'Not an object';
  const m = payload as Record<string, unknown>;
  if (m.schemaVersion !== 1) return 'Unknown schema version';
  if (m.crs !== 'EPSG:8693') return 'Wrong coordinate system';
  const b = m.bounds as Record<string, unknown> | undefined;
  if (!b || b.minE !== DETAIL_BOUNDS.minE || b.maxE !== DETAIL_BOUNDS.maxE
    || b.minN !== DETAIL_BOUNDS.minN || b.maxN !== DETAIL_BOUNDS.maxN) {
    return 'Bounds differ from the approved sample';
  }
  const origin = m.origin as Record<string, unknown> | undefined;
  if (!origin || !isNum(origin.e) || !isNum(origin.n)) return 'Missing origin';
  const ground = m.ground as Record<string, unknown> | undefined;
  if (!ground || typeof ground.file !== 'string' || !ground.file.startsWith('/data/')
    || !isNum(ground.baseHeight) || !isGrid(ground.detail) || !isGrid(ground.backdrop)) {
    return 'Missing ground grid';
  }
  const d = ground.detail;
  // Version 1 uses a centred 1.5 km × 1.75 km backdrop (500 m margin on all sides).
  // The apron and stitched edge depend on aligned 10 m cells around the entire 1 m sample.
  const bg = ground.backdrop;
  const margin = 500;
  if (bg.step !== 10 || bg.minE !== DETAIL_BOUNDS.minE - margin || bg.minN !== DETAIL_BOUNDS.minN - margin
    || bg.minE + bg.step * (bg.cols - 1) !== DETAIL_BOUNDS.maxE + margin
    || bg.minN + bg.step * (bg.rows - 1) !== DETAIL_BOUNDS.maxN + margin) {
    return 'Invalid backdrop grid';
  }
  const expectedBytes = (gridCells(d) + gridCells(ground.backdrop)) * Uint16Array.BYTES_PER_ELEMENT;
  if (!Number.isSafeInteger(ground.bytes) || ground.bytes !== expectedBytes) {
    return 'Ground bytes do not match the grids';
  }
  if (d.step !== 1 || d.minE !== DETAIL_BOUNDS.minE || d.minN !== DETAIL_BOUNDS.minN
    || d.minE + d.step * (d.cols - 1) !== DETAIL_BOUNDS.maxE
    || d.minN + d.step * (d.rows - 1) !== DETAIL_BOUNDS.maxN) {
    return 'Ground grid does not cover the sample';
  }
  if (!Array.isArray(m.roads) || !Array.isArray(m.buildings) || !Array.isArray(m.junctions)) {
    return 'Missing roads, buildings or junctions';
  }
  for (const junction of m.junctions as unknown[]) {
    if (!junction || typeof junction !== 'object') return 'Malformed junction';
    const j = junction as Record<string, unknown>;
    if (typeof j.id !== 'string' || typeof j.label !== 'string' || !isNum(j.e) || !isNum(j.n)
      || !isNum(j.ground) || !isNum(j.reference) || j.e < DETAIL_BOUNDS.minE || j.e > DETAIL_BOUNDS.maxE
      || j.n < DETAIL_BOUNDS.minN || j.n > DETAIL_BOUNDS.maxN) return 'Malformed junction';
  }
  for (const road of m.roads as unknown[]) {
    if (!road || typeof road !== 'object') return 'Malformed road';
    const r = road as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.label !== 'string' || !isNum(r.width) || r.width <= 0
      || !Array.isArray(r.sourceNames) || !r.sourceNames.every((name) => typeof name === 'string')
      || (r.class !== 'local' && r.class !== 'secondary') || !isNum(r.length) || r.length <= 0
      || !isNum(r.minBuildingClearance) || r.minBuildingClearance <= r.width / 2
      || !Array.isArray(r.path) || r.path.length < 2 || !r.path.every(isEN)) {
      return 'Malformed road';
    }
    // The stripe generator advances along this length. The exporter rounds
    // the length of the clipped, rounded path to the nearest decimetre.
    let length = 0;
    for (const [i, [e, n]] of r.path.entries()) {
      if (e < DETAIL_BOUNDS.minE || e > DETAIL_BOUNDS.maxE
        || n < DETAIL_BOUNDS.minN || n > DETAIL_BOUNDS.maxN) return 'Malformed road';
      const previous = r.path[i - 1];
      if (previous) length += Math.hypot(e - previous[0], n - previous[1]);
    }
    if (!length || Math.abs(length - r.length) > 0.05 + 1e-6) return 'Malformed road length';
  }
  for (const building of m.buildings as unknown[]) {
    if (!building || typeof building !== 'object') return 'Malformed building';
    const bl = building as Record<string, unknown>;
    if (typeof bl.id !== 'string' || !isNum(bl.base) || !isNum(bl.top) || bl.top <= bl.base
      || (bl.storeys !== 1 && bl.storeys !== 2) || !isNum(bl.area) || bl.area <= 0
      || !Array.isArray(bl.ring) || bl.ring.length < 3 || !bl.ring.every(isEN)) {
      return 'Malformed building';
    }
    if (bl.roof !== undefined) {
      const roofErr = validateRoof(bl.roof, bl.ring, bl.base, bl.top);
      if (roofErr) return roofErr;
    }
  }
  if (m.canopy !== undefined) {
    const canopyErr = validateCanopy(m.canopy);
    if (canopyErr) return canopyErr;
    const route = (m.canopy as { route: EN[] }).route;
    const matches = (m.roads as { sourceNames: string[]; path: EN[] }[]).some((road) =>
      road.sourceNames.includes('Lirio Ave') && road.path.length === route.length &&
      road.path.every(([e, n], i) => e === route[i]![0] && n === route[i]![1]));
    if (m.roads.length && !matches) return 'Measured canopy route must match the Lirio road';
  }
  const start = m.start as Record<string, unknown> | undefined;
  if (!start || !isNum(start.e) || !isNum(start.n) || !isNum(start.heading)
    || start.e <= DETAIL_BOUNDS.minE || start.e >= DETAIL_BOUNDS.maxE
    || start.n <= DETAIL_BOUNDS.minN || start.n >= DETAIL_BOUNDS.maxN) {
    return 'Start lies outside the sample';
  }
  return null;
}

function gridCells(spec: GridSpec): number {
  return spec.cols * spec.rows;
}

/** Decodes the Uint16 centimetre grid file into detail and backdrop heights. */
export function decodeGround(manifest: DetailManifest, buffer: ArrayBuffer): { ground: HeightGrid; backdrop: HeightGrid } {
  const { detail, backdrop, baseHeight } = manifest.ground;
  const expected = (gridCells(detail) + gridCells(backdrop)) * 2;
  if (buffer.byteLength !== expected) {
    throw new InvalidDetailError(`Ground file has ${buffer.byteLength} bytes, expected ${expected}`);
  }
  const view = new DataView(buffer);
  const read = (spec: GridSpec, offsetCells: number): HeightGrid => {
    const heights = new Float32Array(gridCells(spec));
    for (let i = 0; i < heights.length; i += 1) {
      heights[i] = baseHeight + view.getUint16((offsetCells + i) * 2, true) / 100;
    }
    return { ...spec, heights };
  };
  return { ground: read(detail, 0), backdrop: read(backdrop, gridCells(detail)) };
}

async function readWithProgress(
  response: Response,
  onChunk: (bytes: number) => void,
): Promise<ArrayBuffer> {
  if (!response.body) {
    const buf = await response.arrayBuffer();
    onChunk(buf.byteLength);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    onChunk(value.byteLength);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

export type DetailLoaderFn = (
  signal: AbortSignal,
  onProgress: (progress: DetailProgress) => void,
) => Promise<DetailDataset>;

/** Computes lowercase hex SHA-256 over the exact raw bytes. */
export async function computeSha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The file contains no map coordinates. A reference is a binding, not encryption. */
export async function outlineReferences(manifest: DetailManifest, digest: string): Promise<ReadonlyMap<string, string>> {
  const encoder = new TextEncoder();
  const refs = await Promise.all(manifest.buildings.map(async ({ ring }) => {
    const key = JSON.stringify(ring);
    const ref = await computeSha256Hex(encoder.encode(JSON.stringify([digest, ring])));
    return [key, ref] as const;
  }));
  return new Map(refs);
}

/** Loads the local street data. Never contacts anything but this origin. */
export const fetchDetailDataset: DetailLoaderFn = async (signal, onProgress) => {
  let loaded = 0;
  let total = 0;
  const manifestResponse = await fetch(DETAIL_MANIFEST_URL, { signal, cache: 'no-cache', credentials: 'same-origin' });
  if (!manifestResponse.ok) throw new Error(`Street data returned HTTP ${manifestResponse.status}`);
  const manifestBytes = await manifestResponse.arrayBuffer();
  loaded += manifestBytes.byteLength;
  const manifestSha256 = await computeSha256Hex(manifestBytes);
  let manifestText: string;
  try {
    manifestText = new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes);
  } catch {
    throw new InvalidDetailError('Street data is not valid UTF-8');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(manifestText);
  } catch {
    throw new InvalidDetailError('Street data is not JSON');
  }
  const invalid = validateDetailManifest(payload);
  if (invalid) throw new InvalidDetailError(invalid);
  const manifest = payload as DetailManifest;
  if (manifest.roads.length === 0 || manifest.buildings.length === 0) throw new EmptyDetailError();
  total = loaded + manifest.ground.bytes;
  onProgress({ loaded, total });

  const groundResponse = await fetch(manifest.ground.file, { signal, cache: 'no-cache', credentials: 'same-origin' });
  if (!groundResponse.ok) throw new Error(`Ground data returned HTTP ${groundResponse.status}`);
  const buffer = await readWithProgress(groundResponse, (bytes) => {
    loaded += bytes;
    onProgress({ loaded, total: Math.max(total, loaded) });
  });
  const { ground, backdrop } = decodeGround(manifest, buffer);
  return {
    manifest,
    ground,
    backdrop,
    bytes: manifestBytes.byteLength + buffer.byteLength,
    manifestSha256,
    outlineRefs: await outlineReferences(manifest, manifestSha256),
  };
};

/** Bilinear ground height at (e, n), clamped to the grid. */
export function sampleGrid(grid: HeightGrid, e: number, n: number): number {
  const fx = Math.min(Math.max((e - grid.minE) / grid.step, 0), grid.cols - 1);
  const fy = Math.min(Math.max((n - grid.minN) / grid.step, 0), grid.rows - 1);
  const c0 = Math.min(Math.floor(fx), grid.cols - 2);
  const r0 = Math.min(Math.floor(fy), grid.rows - 2);
  const tx = fx - c0;
  const ty = fy - r0;
  const h = grid.heights;
  const i = r0 * grid.cols + c0;
  const a = h[i]!;
  const b = h[i + 1]!;
  const c = h[i + grid.cols]!;
  const d = h[i + grid.cols + 1]!;
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}
