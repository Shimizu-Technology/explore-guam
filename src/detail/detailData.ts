import type {
  DetailDataset,
  DetailManifest,
  EN,
  GridSpec,
  HeightGrid,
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

/** Loads the local street data. Never contacts anything but this origin. */
export const fetchDetailDataset: DetailLoaderFn = async (signal, onProgress) => {
  let loaded = 0;
  let total = 0;
  const manifestResponse = await fetch(DETAIL_MANIFEST_URL, { signal, cache: 'no-cache', credentials: 'same-origin' });
  if (!manifestResponse.ok) throw new Error(`Street data returned HTTP ${manifestResponse.status}`);
  const manifestText = await manifestResponse.text();
  loaded += manifestText.length;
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
  return { manifest, ground, backdrop, bytes: manifestText.length + buffer.byteLength };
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
