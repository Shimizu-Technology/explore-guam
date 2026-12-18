import {
  AmbientLight,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Fog,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Scene,
  ShapeUtils,
  SphereGeometry,
  Vector2,
  type Material,
} from 'three';
import { sampleGrid } from './detailData';
import type { DetailDataset, DetailRoad, EN, HeightGrid } from './types';
import { epsg8693ToLocal, type LocalOrigin as LocalFrame } from '../graphics/threeRenderer';

const SKY_TOP = new Color('#6fa9cc');
const SKY_HORIZON = new Color('#e4efe9');
const FOG_COLOR = '#d9e7e4';

const BUILDING_WALLS = ['#ece4d2', '#e0d8c6', '#efe7d6', '#d6ddd6', '#e8dacb', '#dcd4c8'];
const BUILDING_ROOF = ['#a9a296', '#9c9a90', '#b3a593', '#8f9a95'];

function hash(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Terrain from a height grid, sampled every `stride` posts, with ground colours from slope. */
function terrainGeometry(frame: LocalFrame, grid: HeightGrid, stride: number, opts: {
  sink?: (e: number, n: number) => number;
  muted?: boolean;
}): BufferGeometry {
  const cols = Math.floor((grid.cols - 1) / stride) + 1;
  const rows = Math.floor((grid.rows - 1) / stride) + 1;
  const positions = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const low = new Color(opts.muted ? '#7d906b' : '#6f9a58');
  const high = new Color(opts.muted ? '#94a184' : '#8db06a');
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
      positions[k] = x;
      positions[k + 1] = y;
      positions[k + 2] = z;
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
  geom.setIndex(index);
  geom.computeVertexNormals();
  return geom;
}

/** Vertical soil skirt under the sample edge so the boundary never shows a gap. */
function skirtGeometry(frame: LocalFrame, grid: HeightGrid, depth: number): BufferGeometry {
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

/** Translucent curtain along the sample boundary: the visible limit. */
function boundaryGeometry(frame: LocalFrame, grid: HeightGrid, height: number): BufferGeometry {
  const pos: number[] = [];
  const alpha: number[] = [];
  const maxE = grid.minE + (grid.cols - 1) * grid.step;
  const maxN = grid.minN + (grid.rows - 1) * grid.step;
  const corners: EN[] = [[grid.minE, grid.minN], [maxE, grid.minN], [maxE, maxN], [grid.minE, maxN], [grid.minE, grid.minN]];
  for (let k = 0; k < 4; k += 1) {
    const [e0, n0] = corners[k]!;
    const [e1, n1] = corners[k + 1]!;
    const steps = Math.round(Math.hypot(e1 - e0, n1 - n0) / 4);
    for (let i = 0; i < steps; i += 1) {
      const ea = e0 + ((e1 - e0) * i) / steps;
      const na = n0 + ((n1 - n0) * i) / steps;
      const eb = e0 + ((e1 - e0) * (i + 1)) / steps;
      const nb = n0 + ((n1 - n0) * (i + 1)) / steps;
      const ha = sampleGrid(grid, ea, na) + 0.05;
      const hb = sampleGrid(grid, eb, nb) + 0.05;
      pos.push(...epsg8693ToLocal(ea, na, ha, frame), ...epsg8693ToLocal(ea, na, ha + height, frame), ...epsg8693ToLocal(eb, nb, hb, frame));
      pos.push(...epsg8693ToLocal(eb, nb, hb, frame), ...epsg8693ToLocal(ea, na, ha + height, frame), ...epsg8693ToLocal(eb, nb, hb + height, frame));
      alpha.push(1, 0, 1, 1, 0, 0);
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const colors = new Float32Array(alpha.length * 3);
  const base = new Color('#f2a541');
  const top = new Color('#fff1d6');
  alpha.forEach((a, i) => {
    const c = top.clone().lerp(base, a);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  });
  geom.setAttribute('color', new BufferAttribute(colors, 3));
  return geom;
}

function densify(path: readonly EN[], spacing: number): EN[] {
  const out: EN[] = [path[0]!];
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(d / spacing));
    for (let k = 1; k <= steps; k += 1) out.push([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]);
  }
  return out;
}

/** Draped ribbon of the given width that follows ground across and along the road. */
function ribbon(frame: LocalFrame, grid: HeightGrid, path: readonly EN[], width: number, lift: number, out: number[]): void {
  const pts = densify(path, 1.5);
  const half = width / 2;
  const left: (readonly [number, number, number])[] = [];
  const right: (readonly [number, number, number])[] = [];
  for (let i = 0; i < pts.length; i += 1) {
    const prev = pts[Math.max(0, i - 1)]!;
    const next = pts[Math.min(pts.length - 1, i + 1)]!;
    const te = next[0] - prev[0];
    const tn = next[1] - prev[1];
    const tl = Math.hypot(te, tn) || 1;
    const ne = -tn / tl;
    const nn = te / tl;
    const [e, n] = pts[i]!;
    const le = e + ne * half;
    const ln = n + nn * half;
    const re = e - ne * half;
    const rn = n - nn * half;
    left.push(epsg8693ToLocal(le, ln, sampleGrid(grid, le, ln) + lift, frame));
    right.push(epsg8693ToLocal(re, rn, sampleGrid(grid, re, rn) + lift, frame));
  }
  for (let i = 1; i < pts.length; i += 1) {
    out.push(...left[i - 1]!, ...right[i - 1]!, ...left[i]!, ...left[i]!, ...right[i - 1]!, ...right[i]!);
  }
}

/** Round draped cap so joins and dead ends never show a notch. */
function disc(frame: LocalFrame, grid: HeightGrid, centre: EN, radius: number, lift: number, out: number[]): void {
  const segments = 18;
  const c = epsg8693ToLocal(centre[0], centre[1], sampleGrid(grid, centre[0], centre[1]) + lift, frame);
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const e0 = centre[0] + Math.cos(a0) * radius;
    const n0 = centre[1] + Math.sin(a0) * radius;
    const e1 = centre[0] + Math.cos(a1) * radius;
    const n1 = centre[1] + Math.sin(a1) * radius;
    out.push(...c, ...epsg8693ToLocal(e0, n0, sampleGrid(grid, e0, n0) + lift, frame), ...epsg8693ToLocal(e1, n1, sampleGrid(grid, e1, n1) + lift, frame));
  }
}

function roadsGeometry(frame: LocalFrame, grid: HeightGrid, roads: readonly DetailRoad[], extraWidth: number, lift: number): BufferGeometry {
  const pos: number[] = [];
  for (const road of roads) {
    // Fit the kerb inside the nearest footprint clearance, allowing 5 cm for rounding.
    const roomPerSide = Math.max(0, road.minBuildingClearance - road.width / 2 - 0.05);
    const w = road.width + Math.min(extraWidth, 2 * roomPerSide);
    ribbon(frame, grid, road.path, w, lift, pos);
    disc(frame, grid, road.path[0]!, w / 2, lift, pos);
    disc(frame, grid, road.path[road.path.length - 1]!, w / 2, lift, pos);
    for (let i = 1; i < road.path.length - 1; i += 1) disc(frame, grid, road.path[i]!, w / 2, lift, pos);
  }
  // Ribbon winding depends on direction; the material renders both faces.
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geom.setAttribute('normal', new BufferAttribute(normals, 3));
  return geom;
}

function buildingsGeometry(frame: LocalFrame, dataset: DetailDataset): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const c = new Color();
  dataset.manifest.buildings.forEach((b, bi) => {
    const wall = c.set(BUILDING_WALLS[Math.floor(hash(bi + 7) * BUILDING_WALLS.length)]!).clone();
    const roof = c.set(BUILDING_ROOF[Math.floor(hash(bi + 13) * BUILDING_ROOF.length)]!).clone();
    const ring = b.ring; // counter-clockwise in E/N
    for (let i = 0; i < ring.length; i += 1) {
      const [e0, n0] = ring[i]!;
      const [e1, n1] = ring[(i + 1) % ring.length]!;
      const a = epsg8693ToLocal(e0, n0, b.base, frame);
      const bb = epsg8693ToLocal(e1, n1, b.base, frame);
      const at = epsg8693ToLocal(e0, n0, b.top, frame);
      const bt = epsg8693ToLocal(e1, n1, b.top, frame);
      pos.push(...a, ...bb, ...at, ...at, ...bb, ...bt);
      // Slight darkening for walls that face away from the morning sun.
      const shade = 0.92 + 0.08 * Math.max(0, (n1 - n0) / (Math.hypot(e1 - e0, n1 - n0) || 1));
      for (let k = 0; k < 6; k += 1) col.push(wall.r * shade, wall.g * shade, wall.b * shade);
    }
    const contour = ring.map(([e, n]) => new Vector2(e, n));
    const tris = ShapeUtils.triangulateShape(contour, []);
    for (const tri of tris) {
      const i0 = tri[0]!;
      const i1 = tri[1]!;
      const i2 = tri[2]!;
      const [ea, na] = ring[i0]!;
      const [eb, nb] = ring[i1]!;
      const [ec, nc] = ring[i2]!;
      // With x = east and z = -north, positive E/N signed area gives a +Y normal.
      const ccw = (eb - ea) * (nc - na) - (ec - ea) * (nb - na) > 0;
      for (const idx of ccw ? [i0, i1, i2] : [i0, i2, i1]) {
        const [e, n] = ring[idx]!;
        pos.push(...epsg8693ToLocal(e, n, b.top, frame));
        col.push(roof.r, roof.g, roof.b);
      }
    }
  });
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geom.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  geom.computeVertexNormals();
  return geom;
}

function skyDome(): Mesh {
  const geom = new SphereGeometry(2600, 24, 12);
  const pos = geom.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const c = new Color();
  for (let i = 0; i < pos.count; i += 1) {
    const t = Math.max(0, pos.getY(i) / 2600);
    c.copy(SKY_HORIZON).lerp(SKY_TOP, Math.pow(t, 0.6));
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geom.setAttribute('color', new BufferAttribute(colors, 3));
  const mesh = new Mesh(geom, new MeshBasicMaterial({ vertexColors: true, side: BackSide, fog: false, depthWrite: false }));
  mesh.name = 'sky';
  mesh.renderOrder = -1;
  return mesh;
}

export interface StreetScene {
  readonly scene: Scene;
  readonly sky: Mesh;
  dispose(): void;
}

/** Builds the Barrigada Heights street scene (plain solids, true-scale ground). */
export function buildStreetScene(dataset: DetailDataset): StreetScene {
  const { manifest, ground, backdrop } = dataset;
  const frame: LocalFrame = { originE: manifest.origin.e, originN: manifest.origin.n };
  const scene = new Scene();
  scene.background = SKY_HORIZON.clone();
  scene.fog = new Fog(FOG_COLOR, 220, 1100);
  const materials: Material[] = [];
  const geometries: BufferGeometry[] = [];
  const add = (geom: BufferGeometry, mat: Material, name: string, parent: Group | Scene = scene) => {
    geometries.push(geom);
    materials.push(mat);
    const mesh = new Mesh(geom, mat);
    mesh.name = name;
    parent.add(mesh);
    return mesh;
  };

  scene.add(new HemisphereLight('#dceef7', '#5d6b45', 1.1));
  scene.add(new AmbientLight('#ffffff', 0.55));
  const sun = new DirectionalLight('#fff4de', 1.7);
  sun.position.set(220, 380, -160);
  scene.add(sun);

  const b = manifest.bounds;
  const inside = (e: number, n: number) => e > b.minE && e < b.maxE && n > b.minN && n < b.maxN;
  add(terrainGeometry(frame, backdrop, 1, { muted: true, sink: (e, n) => (inside(e, n) ? 3 : 0.15) }),
    new MeshLambertMaterial({ vertexColors: true }), 'backdrop');
  add(terrainGeometry(frame, ground, 2, {}), new MeshLambertMaterial({ vertexColors: true }), 'ground');
  add(skirtGeometry(frame, ground, 4), new MeshLambertMaterial({ color: '#8b7a5a', side: DoubleSide }), 'skirt');

  // Kerbs draw first without writing depth, so every road surface covers every
  // kerb where roads overlap at junctions and splits.
  const curb = new MeshLambertMaterial({ color: '#c9c3b4', side: DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const asphalt = new MeshLambertMaterial({ color: '#4a4e52', side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  add(roadsGeometry(frame, ground, manifest.roads, 1.0, 0.05), curb, 'road-edges').renderOrder = 1;
  add(roadsGeometry(frame, ground, manifest.roads, 0, 0.1), asphalt, 'roads').renderOrder = 2;

  add(buildingsGeometry(frame, dataset), new MeshLambertMaterial({ vertexColors: true }), 'buildings').renderOrder = 3;

  // Below eye height, so the limit reads as a low fence that never hides the view.
  add(boundaryGeometry(frame, ground, 1.1),
    new MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.6, side: DoubleSide, depthWrite: false }),
    'boundary');

  const sky = skyDome();
  geometries.push(sky.geometry);
  materials.push(sky.material as Material);
  scene.add(sky);

  return {
    scene,
    sky,
    dispose() {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      scene.clear();
    },
  };
}
