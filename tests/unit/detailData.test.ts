import crypto from 'node:crypto';
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decodeGround,
  DETAIL_BOUNDS,
  EmptyDetailError,
  fetchDetailDataset,
  InvalidDetailError,
  sampleGrid,
  validateDetailManifest,
} from '../../src/detail/detailData';
import { decodeCanopyHeights } from '../../src/detail/scenery/canopy';
import { distanceToPath, pointInRing } from '../../src/detail/walkModel';
import type { DetailRoad, EN, MeasuredCanopyGap } from '../../src/detail/types';
import { groundPath, loadShippedDetail, manifestPath, readGroundBuffer, readManifestJson } from './detailFixture';

const data = loadShippedDetail();
const { manifest } = data;
const byLabel = (label: string): DetailRoad[] => manifest.roads.filter((r) => r.label === label);
const sameVertex = (a: EN, b: EN) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;
const hasVertex = (road: DetailRoad, p: EN) => road.path.some((v) => sameVertex(v, p));

describe('Barrigada Heights street data (EPSG:8693)', () => {
  it('uses the approved 500 m × 750 m bounds, a 1 m ground grid, 10 m backdrop and the stored checksum', () => {
    expect(manifest.bounds).toEqual(DETAIL_BOUNDS);
    expect(manifest.crs).toBe('EPSG:8693');
    expect(manifest.ground.detail).toMatchObject({ minE: 264000, minN: 1491750, step: 1, cols: 501, rows: 751 });
    expect(manifest.ground.backdrop).toMatchObject({ minE: 263500, minN: 1491250, step: 10, cols: 151, rows: 176 });
    const sha = crypto.createHash('sha256').update(fs.readFileSync(groundPath)).digest('hex');
    expect(sha).toBe(manifest.ground.sha256);
    expect(fs.statSync(groundPath).size).toBe(manifest.ground.bytes);
    expect(validateDetailManifest(manifest)).toBeNull();
  });

  it('matches the original references and new ground regression values within 1 m and climbs from Route 16 to Lirio and S Sabana', () => {
    const refs: Record<string, number> = {
      'route-16': 125.0,
      carinoso: 136.5,
      lirio: 155.5,
      'flores-rosa-north': 160.2,
      'flores-rosa-south': 164.1,
      's-sabana': 166.1,
    };
    expect(manifest.junctions.map((j) => j.id)).toEqual(Object.keys(refs));
    for (const j of manifest.junctions) {
      const ground = sampleGrid(data.ground, j.e, j.n);
      expect(Math.abs(ground - refs[j.id]!)).toBeLessThan(1.0);
      expect(Math.abs(ground - j.ground)).toBeLessThan(0.05);
    }
    const r16 = manifest.junctions.find((j) => j.id === 'route-16')!;
    const lirio = manifest.junctions.find((j) => j.id === 'lirio')!;
    const sSabana = manifest.junctions.find((j) => j.id === 's-sabana')!;
    const rise = sampleGrid(data.ground, lirio.e, lirio.n) - sampleGrid(data.ground, r16.e, r16.n);
    expect(rise).toBeGreaterThan(28);
    expect(rise).toBeLessThan(33);
    expect(sampleGrid(data.ground, sSabana.e, sSabana.n)).toBeGreaterThan(sampleGrid(data.ground, lirio.e, lirio.n) + 9);
  });

  it('keeps the backdrop continuous with the detail ground at all sample edges and across the former boundary', () => {
    for (const [e, n] of [
      [264000, 1492125],
      [264500, 1491900],
      [264200, 1491750],
      [264300, 1492500],
      [264350, 1492000],
    ] as EN[]) {
      expect(Math.abs(sampleGrid(data.backdrop, e, n) - sampleGrid(data.ground, e, n))).toBeLessThan(1.5);
    }
  });

  it('represents Route 16 once per physical path, with both split carriageways and Army Drive kept as an alias', () => {
    const route16 = byLabel('Route 16 (Army Drive)');
    expect(route16).toHaveLength(4);
    const total = route16.reduce((s, r) => s + r.length, 0);
    expect(total).toBeCloseTo(458.2, 0);
    for (const r of route16) expect(r.sourceNames).toEqual(['Rte 16', 'Army Dr']);
    // Two carriageways join the same split points but follow different paths.
    const split: EN = [264022.9, 1492222.4];
    const merge: EN = [264052.9, 1492309.6];
    const carriageways = route16.filter((r) => hasVertex(r, split) && hasVertex(r, merge));
    expect(carriageways).toHaveLength(2);
    expect(JSON.stringify(carriageways[0]!.path)).not.toBe(JSON.stringify([...carriageways[1]!.path].reverse()));
    const mid = carriageways.map((r) => r.path[Math.floor(r.path.length / 2)]!);
    expect(distanceToPath(mid[0]![0], mid[0]![1], carriageways[1]!.path)).toBeGreaterThan(3);
    // West and north exits reach the sample edge.
    expect(route16.some((r) => r.path.some(([e]) => e === 264000))).toBe(true);
    expect(route16.some((r) => r.path.some(([, n]) => n === 1492500))).toBe(true);
  });

  it('has no duplicate alias geometry anywhere', () => {
    const keys = manifest.roads.map((r) => {
      const fwd = JSON.stringify(r.path);
      const rev = JSON.stringify([...r.path].reverse());
      return fwd < rev ? fwd : rev;
    });
    expect(new Set(keys).size).toBe(keys.length);
    expect(byLabel('Carinoso')).toHaveLength(1);
    expect([...byLabel('Carinoso')[0]!.sourceNames].sort()).toEqual(['Carinoso Ave', 'Carinoso St']);
  });

  it('connects N Sabana, Lirio, both Flores Rosa Loop junctions and S Sabana at shared vertices', () => {
    const [sabana] = byLabel('N Sabana Barrigada Drive');
    const [lirio] = byLabel('Lirio Avenue');
    const [floresRosa] = byLabel('Flores Rosa Loop');
    const [sSabana] = byLabel('S Sabana Barrigada Drive');
    expect(sabana!.length).toBeGreaterThanOrEqual(250);
    expect(sabana!.length).toBeCloseTo(500.3, 0);
    expect(byLabel('Carinoso')[0]!.length).toBeCloseTo(411.1, 0);
    expect(lirio!.length).toBeCloseTo(475.0, 0);
    // Lirio runs north to south from N Sabana to S Sabana across the former 1492000 N boundary.
    expect(lirio!.path[0]![1]).toBeGreaterThan(1492200);
    expect(lirio!.path.at(-1)![1]).toBeLessThan(1491900);
    expect(floresRosa!.length).toBeCloseTo(322.0, 0);
    expect(sSabana!.length).toBeCloseTo(500.4, 0);

    const byId = (id: string) => manifest.junctions.find((j) => j.id === id)!;
    for (const id of ['route-16', 'carinoso', 'lirio']) {
      const j = byId(id);
      expect(hasVertex(sabana!, [j.e, j.n])).toBe(true);
    }
    for (const id of ['lirio', 'flores-rosa-north', 'flores-rosa-south', 's-sabana']) {
      const j = byId(id);
      expect(hasVertex(lirio!, [j.e, j.n])).toBe(true);
    }
    const r16 = byLabel('Route 16 (Army Drive)');
    expect(r16.some((r) => hasVertex(r, sabana!.path[0]!))).toBe(true);
    expect(hasVertex(byLabel('Carinoso')[0]!, [264260.3, 1492225.1])).toBe(true);
    expect(hasVertex(floresRosa!, [264388.8, 1492081.9])).toBe(true);
    expect(hasVertex(floresRosa!, [264342.1, 1491947.3])).toBe(true);
    expect(hasVertex(sSabana!, [264332.3, 1491823.5])).toBe(true);
    // The west junction sits 18.4 m inside the edge.
    expect(sabana!.path[0]![0] - DETAIL_BOUNDS.minE).toBeCloseTo(18.4, 1);
  });

  it('keeps 180 credited canonical outlines, 167 centred inside, with no attributes and no floating solids', () => {
    expect(manifest.buildings).toHaveLength(180);
    expect(manifest.buildings.filter((b) => b.centreInside)).toHaveLength(167);
    const raw = fs.readFileSync(manifestPath, 'utf-8');
    expect(raw).not.toMatch(/IMAGE_NAME|ADDRESS|PARCEL|OBJECTID|BUILD_ID|attributes|outlineResidualShift|holdout/i);
    const seenRings = new Set<string>();
    let northCount = 0;
    let southCount = 0;
    let measuredCount = 0;
    let corridorEstimateCount = 0;
    const estimateTops: number[] = [];
    for (const b of manifest.buildings) {
      const expectedKeys = b.roof
        ? ['area', 'base', 'centreInside', 'id', 'ring', 'roof', 'storeys', 'top']
        : ['area', 'base', 'centreInside', 'id', 'ring', 'storeys', 'top'];
      expect(Object.keys(b).sort()).toEqual(expectedKeys);
      if (b.roof?.status === 'measured') measuredCount += 1;
      if (b.roof?.status === 'estimate') {
        corridorEstimateCount += 1;
        estimateTops.push(b.top);
      }
      // Canonical ring rule (matches p1.09): 0.1 m rounded, no closure/consecutive dupes, CCW, rotated to lex-min.
      const ring = b.ring;
      expect(ring.length).toBeGreaterThanOrEqual(3);
      expect(ring[0]).not.toEqual(ring.at(-1));
      let signedArea = 0;
      for (let i = 0; i < ring.length; i += 1) {
        const [e, n] = ring[i]!;
        const [ne, nn] = ring[(i + 1) % ring.length]!;
        expect(Math.round(e * 10) / 10).toBe(e);
        expect(Math.round(n * 10) / 10).toBe(n);
        expect(e === ne && n === nn).toBe(false);
        signedArea += e * nn - ne * n;
        if (i > 0) {
          const [mE, mN] = ring[0]!;
          expect(mE < e || (mE === e && mN < n)).toBe(true);
        }
        if (e < DETAIL_BOUNDS.minE || e > DETAIL_BOUNDS.maxE || n < DETAIL_BOUNDS.minN || n > DETAIL_BOUNDS.maxN) continue;
        const ground = sampleGrid(data.ground, e, n);
        expect(b.base).toBeLessThan(ground);
        expect(b.top - ground).toBeGreaterThan(b.roof?.status === 'measured' ? 2.0 : 3.2);
      }
      expect(signedArea / 2).toBeGreaterThan(1);
      const key = JSON.stringify(ring);
      expect(seenRings.has(key)).toBe(false);
      seenRings.add(key);
      if (ring[0]![1] >= 1492000) northCount += 1;
      else southCount += 1;
    }
    expect(measuredCount).toBe(29);
    expect(corridorEstimateCount).toBe(4);
    expect(estimateTops.sort((a, bVal) => a - bVal)).toEqual([166.2, 166.9, 168.8, 169.73]);
    expect(northCount).toBeGreaterThan(90);
    expect(southCount).toBeGreaterThan(50);
  });

  it('keeps every road centreline clear of footprints (block buildings, not roads)', () => {
    for (const road of manifest.roads) {
      expect(road.minBuildingClearance).toBeGreaterThan(2.4);
      for (const b of manifest.buildings) {
        for (const p of road.path) expect(pointInRing(p[0], p[1], b.ring)).toBe(false);
      }
      expect(road.width / 2).toBeLessThan(road.minBuildingClearance);
    }
    // Regression values for the expanded road and footprint set.
    expect(byLabel('N Sabana Barrigada Drive')[0]!.minBuildingClearance).toBeCloseTo(5.4, 0);
    expect(byLabel('Lirio Avenue')[0]!.minBuildingClearance).toBeCloseTo(5.3, 0);
    expect(byLabel('Carinoso')[0]!.minBuildingClearance).toBeCloseTo(10.6, 0);
    expect(Math.min(...byLabel('Route 16 (Army Drive)').map((r) => r.minBuildingClearance))).toBeCloseTo(17.2, 0);
  });

  it('holds no home pin, address or parcel data', () => {
    const raw = fs.readFileSync(manifestPath, 'utf-8');
    expect(raw).not.toMatch(/home|parcel|address|owner|lot\b/i);
  });
});

it('reconstructs roadside openings from the clipped cells and accounts for every surveyed opening', () => {
  const canopy = manifest.canopy!;
  const grid = decodeCanopyHeights(canopy);
  const { route } = canopy;
  const length = route.slice(1).reduce((d, [e, n], i) => d + Math.hypot(e - route[i]![0], n - route[i]![1]), 0);
  const stations = { east: new Uint8Array(Math.ceil(length)), west: new Uint8Array(Math.ceil(length)) };
  grid.heights.forEach((height, i) => {
    if (!height) return;
    const e = grid.e0 + i % grid.cols + 0.5;
    const n = grid.n0 + Math.floor(i / grid.cols) + 0.5;
    let walked = 0, closest = Infinity, along = 0, cross = 0;
    for (let j = 1; j < route.length; j++) {
      const [x, y] = route[j - 1]!;
      const dx = route[j]![0] - x, dy = route[j]![1] - y;
      const len = Math.hypot(dx, dy);
      const offset = Math.max(0, Math.min(len, ((e - x) * dx + (n - y) * dy) / len));
      const distance = Math.hypot(e - x - dx * offset / len, n - y - dy * offset / len);
      if (distance < closest) {
        closest = distance;
        along = walked + offset;
        cross = dx * (n - y) - dy * (e - x);
      }
      walked += len;
    }
    if (closest > 0 && closest <= 12) {
      stations[cross >= 0 ? 'east' : 'west'][Math.min(Math.floor(along), Math.ceil(length) - 1)] = 1;
    }
  });
  const gaps: MeasuredCanopyGap[] = [];
  for (const side of ['east', 'west'] as const) {
    const cells = stations[side];
    for (let i = 0; i < cells.length;) {
      if (cells[i]) { i++; continue; }
      const from = i;
      while (i < cells.length && !cells[i]) i++;
      if (i - from >= 5) gaps.push({ side, from, to: i });
    }
  }
  expect(gaps).toEqual(canopy.gaps);
  const source = JSON.parse(fs.readFileSync('evidence/p1-09/survey-surfaces.json', 'utf8'));
  const surveyed = source.canopy.gaps as MeasuredCanopyGap[];
  expect(surveyed).toHaveLength(20);
  for (const gap of surveyed) {
    expect(gaps.some(g => g.side === gap.side && g.from <= gap.from && g.to >= gap.to)).toBe(true);
  }
  expect(gaps).toContainEqual({ side: 'east', from: 15, to: 139 });
});

describe('Street data validation and bad data', () => {
  const good = readManifestJson();
  afterEach(() => vi.unstubAllGlobals());

  it('reports invalid records and byte counts before any renderer starts', () => {
    for (const key of ['roads', 'buildings', 'junctions']) {
      expect(validateDetailManifest({ ...good, [key]: [null] })).toBeTruthy();
    }
    for (const minBuildingClearance of [undefined, NaN, 0, 1]) {
      const road = { ...good.roads[0], minBuildingClearance };
      expect(validateDetailManifest({ ...good, roads: [road] })).toBe('Malformed road');
    }
    for (const field of ['e', 'n', 'label', 'id', 'reference', 'ground']) {
      const bad = { ...good.junctions[0], [field]: null };
      expect(validateDetailManifest({ ...good, junctions: [bad] })).toMatch(/junction/);
    }
    for (const bytes of [undefined, -1, NaN, 0, good.ground.bytes - 2]) {
      expect(validateDetailManifest({ ...good, ground: { ...good.ground, bytes } })).toMatch(/bytes/);
    }
  });
  it('rejects invalid road aliases before resolving the Lirio start', () => {
    for (const sourceNames of [undefined, null, 'Lirio Ave', [null], [42]]) {
      const road = { ...good.roads[0], sourceNames };
      expect(validateDetailManifest({ ...good, roads: [road] })).toMatch(/road/i);
    }
  });

  it('matches all surveyed outlines and roof surfaces without relying on building IDs', () => {
    const source = fs.readFileSync('evidence/p1-09/survey-surfaces.json', 'utf8');
    const survey = JSON.parse(source) as { roofs: Array<{
      ring: EN[]; status: 'estimate' | 'measured'; estimatedTop?: number;
      origin?: EN; facets?: number[][]; grid?: object; pitched?: boolean;
    }> };
    const remaining = new Map(manifest.buildings.filter(b => b.roof).map(b => [JSON.stringify(b.ring), b]));
    expect(remaining.size).toBe(33);
    for (const { ring, status, estimatedTop, origin, facets, grid, pitched } of survey.roofs) {
      const key = JSON.stringify(ring);
      const building = remaining.get(key);
      expect(remaining.delete(key)).toBe(true);
      if (status === 'estimate') {
        expect(building?.roof?.status).toBe(status);
        expect(building?.top).toBe(estimatedTop);
      } else {
        expect(building?.roof).toEqual({ status, origin, facets, grid, pitched });
      }
    }
    expect(remaining.size).toBe(0);
  });

  it('rejects incompatible interior roof facets even when every outline vertex is valid', () => {
    const b = good.buildings[0]!;
    const ring = [[0, 0], [3, 0], [3, 3], [0, 3]];
    const grid = { e0: 0, n0: 0, cols: 3, rows: 3, cell: 1, labels: [0, 4, 1, 1, 0, 4] };
    const manifest = (height: number) => ({
      ...good,
      buildings: [{ ...b, ring, base: 100, top: 105, roof: {
        status: 'measured', origin: [0, 0], pitched: false, grid,
        facets: [[0, 0, 105], [0, 0, height]],
      } }],
    });
    expect(validateDetailManifest(manifest(104))).toBeNull();
    expect(validateDetailManifest(manifest(101.01))).toBeNull();
    for (const height of [98, 100.6, 101, 120]) expect(validateDetailManifest(manifest(height))).toMatch(/roof/i);
  });

  it('accepts the final partial metre of Lirio but rejects gaps beyond it', () => {
    const canopy = manifest.canopy!;
    const withEnd = (to: number) => ({
      ...manifest, canopy: { ...canopy, gaps: [{ side: 'east', from: 467, to }] },
    });
    // The unrounded route is just over 475 m, even though its label rounds to 475.
    expect(validateDetailManifest(withEnd(476))).toBeNull();
    expect(validateDetailManifest(withEnd(477))).toMatch(/canopy gap/i);
  });

  it('rejects malformed scenery inputs before building any meshes', () => {
    for (const patch of [{ length: undefined }, { length: -1 }, { length: 1e20 }, { path: [[264150, 1492150], [264150, 1492501]] }, { class: 'unknown' }]) {
      expect(validateDetailManifest({ ...good, roads: [{ ...good.roads[0], ...patch }] })).toMatch(/road/);
    }
    for (const patch of [{ storeys: 0 }, { storeys: 1.5 }, { storeys: 1e20 }, { area: -1 }, { area: NaN }]) {
      expect(validateDetailManifest({ ...good, buildings: [{ ...good.buildings[0], ...patch }] })).toMatch(/building/);
    }
    const measuredBldg = good.buildings.find((b) => b.roof?.status === 'measured')!;
    const measuredRoof = measuredBldg.roof!;
    if (measuredRoof.status !== 'measured') throw new Error('expected measured roof');
    for (const badRoof of [
      null,
      { status: 'invented' },
      { status: 'estimate', reason: '' },
      { ...measuredRoof, facets: [] },
      { ...measuredRoof, facets: Array(17).fill([0, 0, measuredBldg.top]) },
      { ...measuredRoof, facets: [[3.5, 0, measuredBldg.top]] },
      { ...measuredRoof, grid: { ...measuredRoof.grid, e0: measuredRoof.grid.e0 + 50 } },
      { ...measuredRoof, grid: { ...measuredRoof.grid, labels: [99, measuredRoof.grid.cols * measuredRoof.grid.rows] } },
      { ...measuredRoof, grid: { ...measuredRoof.grid, labels: [0, 1] } },
      { ...measuredRoof, facets: measuredRoof.facets.map(([a, bVal]) => [a, bVal, measuredBldg.base - 1]) },
      { ...measuredRoof, facets: measuredRoof.facets.map(([a, bVal]) => [a, bVal, measuredBldg.top + 5]) },
    ]) {
      expect(validateDetailManifest({ ...good, buildings: [{ ...measuredBldg, roof: badRoof }] })).toMatch(/roof/i);
    }
    const canopy = good.canopy!;
    expect(canopy).toBeDefined();
    expect(canopy.corridorHalfWidth).toBe(30);
    expect(canopy.corridorCaps).toBe('flat');
    expect(canopy.gaps).toHaveLength(27);
    expect(canopy.clipping.rawGroups).toBe(46);
    expect(canopy.clipping.renderedGroups).toBe(41);
    expect(canopy.clipping.keptCells).toBe(3262);
    expect(canopy.clipping.rawCells).toBe(
      canopy.clipping.keptCells + canopy.clipping.buildingClipped + canopy.clipping.roadClipped + canopy.clipping.junctionClipped,
    );
    for (const badCanopy of [
      null,
      { ...canopy, corridorHalfWidth: 25 },
      { ...canopy, corridorCaps: 'round' },
      { ...canopy, route: [[264300, 1492000]] },
      { ...canopy, e0: 263900 },
      { ...canopy, n0: canopy.n0 + 0.1 },
      { ...canopy, cell: 0.5 },
      { ...canopy, unit: 0.1 },
      { ...canopy, route: canopy.route.slice(1) },
      { ...canopy, clipping: { ...canopy.clipping, junctionClipped: -1, roadClipped: 127 } },
      { ...canopy, heights: [0, 1] },
      { ...canopy, heights: [200, canopy.cols * canopy.rows] },
      { ...canopy, gaps: [{ side: 'north', from: 0, to: 10 }] },
      { ...canopy, clipping: { ...canopy.clipping, keptCells: canopy.clipping.keptCells + 1 } },
    ]) {
      expect(validateDetailManifest({ ...good, canopy: badCanopy })).toMatch(/canopy/i);
    }
    const { detail, backdrop } = good.ground;
    for (const patch of [{ cols: 150 }, { rows: 151 }, { cols: 176, rows: 151 }, { minN: backdrop.minN + 1 }, { step: 20 }]) {
      const grid = { ...backdrop, ...patch };
      const bytes = 2 * (detail.rows * detail.cols + grid.rows * grid.cols);
      expect(validateDetailManifest({ ...good, ground: { ...good.ground, backdrop: grid, bytes } })).toMatch(/backdrop/i);
    }
    for (const patch of [{ rows: 501 }, { cols: 751, rows: 501 }, { cols: 500 }, { minN: 1492000 }]) {
      const grid = { ...detail, ...patch };
      const bytes = 2 * (grid.rows * grid.cols + backdrop.rows * backdrop.cols);
      expect(validateDetailManifest({ ...good, ground: { ...good.ground, detail: grid, bytes } })).toMatch(/Ground grid/i);
    }
  });

  const clone = () => JSON.parse(JSON.stringify(good)) as Record<string, unknown>;

  it('rejects shifted bounds, wrong CRS, malformed roads and buildings, and a start outside the sample', () => {
    const shifted = clone();
    (shifted.bounds as Record<string, number>).minN = 1492500;
    expect(validateDetailManifest(shifted)).toMatch(/Bounds/);
    const crs = clone();
    crs.crs = 'EPSG:4326';
    expect(validateDetailManifest(crs)).toMatch(/coordinate/);
    const road = clone();
    (road.roads as Record<string, unknown>[])[0]!.path = [[264100, Number.NaN], [264110, 1492100]];
    expect(validateDetailManifest(road)).toMatch(/road/);
    const bldg = clone();
    (bldg.buildings as Record<string, unknown>[])[0]!.top = 0;
    expect(validateDetailManifest(bldg)).toMatch(/building/);
    const start = clone();
    (start.start as Record<string, number>).e = 263990;
    expect(validateDetailManifest(start)).toMatch(/Start/);
    expect(validateDetailManifest(null)).toBeTruthy();
    expect(validateDetailManifest({ schemaVersion: 2 })).toBeTruthy();
  });

  it('rejects a truncated ground file', () => {
    const buf = readGroundBuffer();
    expect(() => decodeGround(good, buf.slice(0, buf.byteLength - 2))).toThrow(InvalidDetailError);
  });

  const mockFetch = (manifest: unknown, ground: ArrayBuffer | null, status = 200) =>
    vi.fn(async (url: string) => {
      if (url.endsWith('.json')) return new Response(JSON.stringify(manifest), { status });
      return ground ? new Response(ground) : new Response('missing', { status: 404 });
    });

  it('loads through fetch with progress, and reports empty, invalid and missing data distinctly', async () => {
    const progress: number[] = [];
    vi.stubGlobal('fetch', mockFetch(good, readGroundBuffer()));
    const ok = await fetchDetailDataset(new AbortController().signal, (p) => progress.push(p.loaded / p.total));
    expect(ok.ground.heights).toHaveLength(501 * 751);
    expect(progress.at(-1)).toBe(1);

    const empty = clone();
    empty.roads = [];
    vi.stubGlobal('fetch', mockFetch(empty, readGroundBuffer()));
    await expect(fetchDetailDataset(new AbortController().signal, () => {})).rejects.toBeInstanceOf(EmptyDetailError);

    const bad = clone();
    bad.crs = 'EPSG:3857';
    vi.stubGlobal('fetch', mockFetch(bad, readGroundBuffer()));
    await expect(fetchDetailDataset(new AbortController().signal, () => {})).rejects.toBeInstanceOf(InvalidDetailError);

    vi.stubGlobal('fetch', mockFetch(good, null));
    await expect(fetchDetailDataset(new AbortController().signal, () => {})).rejects.toThrow(/HTTP 404/);
  });
});
