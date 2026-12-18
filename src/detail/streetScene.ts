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
  Object3D,
  Scene,
  SphereGeometry,
  type Material,
} from 'three';
import { sampleGrid } from './detailData';
import type { DetailDataset, DetailRoad, EN, HeightGrid } from './types';
import { epsg8693ToLocal, type LocalOrigin as LocalFrame } from '../graphics/threeRenderer';
import { buildingsGeometry } from './scenery/architecture';
import {
  apronGeometry,
  BACKDROP_SINK_M,
  drawnHeight,
  edgeStripGeometry,
  GROUND_STRIDE,
  shadeGround,
  skirtGeometry,
  terrainGeometry,
} from './scenery/landscape';
import { placeVegetation, vegetationMeshes, type Plant } from './scenery/vegetation';

export { MAX_PLANT_HEIGHT_M } from './scenery/vegetation';

const SKY_TOP = new Color('#5f9fcb');
const SKY_HORIZON = new Color('#e4efe9');
const FOG_COLOR = '#d9e7e4';
/** Direction toward the sun: east-southeast, 52 degrees above the horizon (local x east, y up, z south). */
const SUN_DIR = { x: 0.58, y: 0.79, z: 0.2 };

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

type HeightAt = (e: number, n: number) => number;
type Clamp = (e: number, n: number) => EN;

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

/** Draped ribbon of the given width that follows the drawn ground across and along the road. */
function ribbon(frame: LocalFrame, heightAt: HeightAt, clamp: Clamp, path: readonly EN[], width: number, lift: number, out: number[]): void {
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
    // Roads end flush with the sample edge instead of hanging over the backdrop.
    const [le, ln] = clamp(e + ne * half, n + nn * half);
    const [re, rn] = clamp(e - ne * half, n - nn * half);
    left.push(epsg8693ToLocal(le, ln, heightAt(le, ln) + lift, frame));
    right.push(epsg8693ToLocal(re, rn, heightAt(re, rn) + lift, frame));
  }
  for (let i = 1; i < pts.length; i += 1) {
    out.push(...left[i - 1]!, ...right[i - 1]!, ...left[i]!, ...left[i]!, ...right[i - 1]!, ...right[i]!);
  }
}

/** Round draped cap so joins and dead ends never show a notch. */
function disc(frame: LocalFrame, heightAt: HeightAt, clamp: Clamp, centre: EN, radius: number, lift: number, out: number[]): void {
  const segments = 18;
  const c = epsg8693ToLocal(centre[0], centre[1], heightAt(centre[0], centre[1]) + lift, frame);
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const [e0, n0] = clamp(centre[0] + Math.cos(a0) * radius, centre[1] + Math.sin(a0) * radius);
    const [e1, n1] = clamp(centre[0] + Math.cos(a1) * radius, centre[1] + Math.sin(a1) * radius);
    out.push(...c, ...epsg8693ToLocal(e0, n0, heightAt(e0, n0) + lift, frame), ...epsg8693ToLocal(e1, n1, heightAt(e1, n1) + lift, frame));
  }
}

function roadsGeometry(frame: LocalFrame, heightAt: HeightAt, clamp: Clamp, roads: readonly DetailRoad[], extraWidth: number, lift: number): BufferGeometry {
  const pos: number[] = [];
  for (const road of roads) {
    // Fit the kerb inside the nearest footprint clearance, allowing 5 cm for rounding.
    const roomPerSide = Math.max(0, road.minBuildingClearance - road.width / 2 - 0.05);
    const w = road.width + Math.min(extraWidth, 2 * roomPerSide);
    ribbon(frame, heightAt, clamp, road.path, w, lift, pos);
    for (let i = 0; i < road.path.length; i += 1) disc(frame, heightAt, clamp, road.path[i]!, w / 2, lift, pos);
  }
  // Ribbon winding depends on direction; the material renders both faces.
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geom.setAttribute('normal', new BufferAttribute(normals, 3));
  return geom;
}

/** Pieces of `path` between arclengths [s0, s1]. */
function subPath(path: readonly EN[], s0: number, s1: number): EN[] {
  const out: EN[] = [];
  let acc = 0;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const lo = Math.max(s0, acc);
    const hi = Math.min(s1, acc + len);
    if (hi > lo && len > 0) {
      const p0: EN = [a[0] + ((b[0] - a[0]) * (lo - acc)) / len, a[1] + ((b[1] - a[1]) * (lo - acc)) / len];
      const p1: EN = [a[0] + ((b[0] - a[0]) * (hi - acc)) / len, a[1] + ((b[1] - a[1]) * (hi - acc)) / len];
      if (!out.length) out.push(p0);
      out.push(p1);
    }
    acc += len;
  }
  return out;
}

/** Dashed lane line along the secondary road (illustrative marking, not surveyed). */
function laneLineGeometry(frame: LocalFrame, heightAt: HeightAt, clamp: Clamp, roads: readonly DetailRoad[]): BufferGeometry {
  const pos: number[] = [];
  for (const road of roads) {
    if (road.class !== 'secondary') continue;
    for (let s0 = 4; s0 + 3 < road.length - 2; s0 += 9) {
      const piece = subPath(road.path, s0, s0 + 3);
      if (piece.length >= 2) ribbon(frame, heightAt, clamp, piece, 0.14, 0.13, pos);
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geom.setAttribute('normal', new BufferAttribute(normals, 3));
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
  /** Every plant drawn, inside the sample and in the backdrop. */
  readonly plants: readonly Plant[];
  dispose(): void;
}

export interface StreetSceneOptions {
  /**
   * `lite` halves the planting, drops small details and uses a smaller static
   * shadow map, for software rendering and small touch devices.
   */
  readonly quality?: 'full' | 'lite';
}

/** Builds the Barrigada Heights streetscape on the true-scale ground. */
export function buildStreetScene(dataset: DetailDataset, options: StreetSceneOptions = {}): StreetScene {
  const lite = options.quality === 'lite';
  const { manifest, ground, backdrop } = dataset;
  const frame: LocalFrame = { originE: manifest.origin.e, originN: manifest.origin.n };
  const scene = new Scene();
  scene.background = SKY_HORIZON.clone();
  scene.fog = new Fog(FOG_COLOR, 240, 1150);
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

  const b = manifest.bounds;
  const centreE = (b.minE + b.maxE) / 2;
  const centreN = (b.minN + b.maxN) / 2;
  const centre = epsg8693ToLocal(centreE, centreN, sampleGrid(ground, centreE, centreN), frame);

  // Warm tropical sun from the east-southeast with a cool sky fill. The shadow
  // map covers the sample and renders once: the scene never moves.
  scene.add(new HemisphereLight('#d7ebf7', '#56653f', 1.0));
  scene.add(new AmbientLight('#fff8ec', 0.32));
  const sun = new DirectionalLight('#fff0d6', 2.1);
  sun.name = 'sun';
  sun.position.set(centre[0] + SUN_DIR.x * 700, centre[1] + SUN_DIR.y * 700, centre[2] + SUN_DIR.z * 700);
  sun.target.position.set(centre[0], centre[1], centre[2]);
  sun.castShadow = true;
  const cam = sun.shadow.camera;
  cam.left = -365;
  cam.right = 365;
  cam.top = 365;
  cam.bottom = -365;
  cam.near = 300;
  cam.far = 1100;
  cam.updateProjectionMatrix();
  sun.shadow.mapSize.set(lite ? 2048 : 4096, lite ? 2048 : 4096);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = lite ? 0.5 : 0.25;
  sun.shadow.autoUpdate = false;
  sun.shadow.needsUpdate = true;
  scene.add(sun, sun.target);

  const inside = (e: number, n: number) => e >= b.minE && e <= b.maxE && n >= b.minN && n <= b.maxN;
  const groundAt = (e: number, n: number) => drawnHeight(ground, GROUND_STRIDE, e, n);
  const backdropAt = (e: number, n: number) => drawnHeight(backdrop, 1, e, n) - BACKDROP_SINK_M;
  const clamp: Clamp = (e, n) => [Math.min(b.maxE, Math.max(b.minE, e)), Math.min(b.maxN, Math.max(b.minN, n))];

  // Backdrop with a hole one cell wider than the sample, stitched to the ground edge.
  const hole = {
    c0: Math.round((b.minE - backdrop.minE) / backdrop.step) - 1,
    r0: Math.round((b.minN - backdrop.minN) / backdrop.step) - 1,
    c1: Math.round((b.maxE - backdrop.minE) / backdrop.step) + 1,
    r1: Math.round((b.maxN - backdrop.minN) / backdrop.step) + 1,
  };
  const groundGeom = terrainGeometry(frame, ground, GROUND_STRIDE, {});
  const backdropGeom = terrainGeometry(frame, backdrop, 1, {
    muted: true,
    sink: (e, n) => (inside(e, n) ? 3 : BACKDROP_SINK_M),
    skipCell: (c, r) => c >= hole.c0 && c < hole.c1 && r >= hole.r0 && r < hole.r1,
  });

  const plants = placeVegetation(manifest, { lite, groundAt, backdropAt, backdropHalf: ((backdrop.cols - 1) * backdrop.step) / 2 });
  // Static contact shading: soft darkening under canopies and along wall feet.
  const spots: { e: number; n: number; r: number; k: number }[] = [];
  for (const p of plants) if (p.inSample && p.kind !== 'shrub') spots.push({ e: p.e, n: p.n, r: p.radius * 1.1, k: 0.22 });
  for (const bd of manifest.buildings) for (const [e, n] of bd.ring) spots.push({ e, n, r: 2.6, k: 0.16 });
  shadeGround(groundGeom, ground, spots);

  const terrain = new MeshLambertMaterial({ vertexColors: true });
  add(backdropGeom, terrain, 'backdrop').receiveShadow = true;
  add(groundGeom, terrain, 'ground').receiveShadow = true;
  add(edgeStripGeometry(groundGeom, ground, backdropGeom, backdrop, hole), terrain, 'edge-strip').receiveShadow = true;
  add(apronGeometry(frame, backdropGeom, backdrop, new Color(FOG_COLOR)), terrain, 'apron');
  add(skirtGeometry(frame, ground, 4), new MeshLambertMaterial({ color: '#8b7a5a', side: DoubleSide }), 'skirt');

  // Kerbs draw first without writing depth, so every road surface covers every
  // kerb where roads overlap at junctions and splits.
  const curb = new MeshLambertMaterial({ color: '#cdc6b5', side: DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const asphalt = new MeshLambertMaterial({ color: '#4d5154', side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const edges = add(roadsGeometry(frame, groundAt, clamp, manifest.roads, 1.0, 0.05), curb, 'road-edges');
  edges.renderOrder = 1;
  edges.receiveShadow = true;
  const roads = add(roadsGeometry(frame, groundAt, clamp, manifest.roads, 0, 0.1), asphalt, 'roads');
  roads.renderOrder = 2;
  roads.receiveShadow = true;
  const paint = new MeshLambertMaterial({ color: '#e9e4d3', side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
  const lines = add(laneLineGeometry(frame, groundAt, clamp, manifest.roads), paint, 'lane-lines');
  lines.renderOrder = 2;
  lines.receiveShadow = true;

  const lowGround = (e: number, n: number) => (inside(e, n)
    ? groundAt(e, n)
    : Math.min(sampleGrid(ground, e, n), backdropAt(e, n), sampleGrid(backdrop, e, n)) - 1.5);
  const architecture = buildingsGeometry(frame, manifest.buildings, { groundAt: lowGround, lite });
  const masonry = new MeshLambertMaterial({ vertexColors: true });
  for (const [geom, name] of [[architecture.buildings, 'buildings'], [architecture.undersides, 'building-undersides']] as const) {
    const mesh = add(geom, masonry, name);
    mesh.renderOrder = 3;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }

  const veg = vegetationMeshes(frame, plants, lite);
  const vegetation = new Object3D();
  vegetation.name = 'vegetation';
  for (const mesh of veg.meshes) vegetation.add(mesh);
  scene.add(vegetation);
  geometries.push(...veg.geometries);
  materials.push(...veg.materials);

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
    plants,
    dispose() {
      for (const g of geometries) g.dispose();
      for (const m of new Set(materials)) m.dispose();
      for (const mesh of veg.meshes) mesh.dispose();
      sun.shadow.dispose();
      scene.clear();
    },
  };
}
