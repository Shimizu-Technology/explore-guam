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
  Object3D,
  Scene,
  SphereGeometry,
  type Material,
} from 'three';
import { sampleGrid } from './detailData';
import type { DetailDataset, EN, HeightGrid } from './types';
import { epsg8693ToLocal, type LocalOrigin as LocalFrame } from '../graphics/threeRenderer';
import { roadSurface } from './scenery/roads';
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
import { createStreetMaterials, type StreetQuality } from './scenery/materials';
import { placeVegetation, vegetationMeshes, type Plant } from './scenery/vegetation';
import { buildMeasuredCanopyMeshes, type CanopyTrunk } from './scenery/canopy';

export { MAX_PLANT_HEIGHT_M } from './scenery/vegetation';
export type { StreetQuality } from './scenery/materials';

const SKY_TOP = new Color('#4c90c4');
const SKY_HORIZON = new Color('#e8f0eb');
const SKY_SUN_GLOW = new Color('#fff2d6');
const FOG_COLOR = '#dce8e4';
/** Direction toward the sun: east-southeast, ~46 degrees above the horizon (local x east, y up, z south). */
const SUN_DIR = { x: 0.64, y: 0.72, z: 0.26 };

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

function skyDome(): Mesh {
  const geom = new SphereGeometry(2600, 24, 12);
  const pos = geom.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const c = new Color();
  const sunLen = Math.hypot(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z);
  const sx = SUN_DIR.x / sunLen;
  const sy = SUN_DIR.y / sunLen;
  const sz = SUN_DIR.z / sunLen;
  for (let i = 0; i < pos.count; i += 1) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const t = Math.max(0, py / 2600);
    c.copy(SKY_HORIZON).lerp(SKY_TOP, Math.pow(t, 0.58));
    // Subtle warm tropical morning scatter toward the east-southeast sun.
    const dot = Math.max(0, (px * sx + py * sy + pz * sz) / 2600);
    const glow = Math.pow(dot, 5) * (1 - t * 0.45) * 0.42;
    if (glow > 0.002) c.lerp(SKY_SUN_GLOW, glow);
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
  /** Every procedural plant drawn, inside the sample and in the backdrop. */
  readonly plants: readonly Plant[];
  /** Grounded trunks supporting the measured 2020 corridor canopy. */
  readonly canopyTrunks: readonly CanopyTrunk[];
  dispose(): void;
}

export interface StreetSceneOptions {
  /**
   * `full`: desktop hardware GPUs (PBR bump maps, bark texture, full planting & 4096² static shadow map).
   * `lite`: touch hardware devices (Lambert + bundled albedo textures, lighter planting & 2048² static shadow map).
   * `software`: software WebGL fallback (plain vertex-coloured Lambert surfaces without textures or baked leaf clusters, lighter planting & 2048² static shadow map).
   */
  readonly quality?: StreetQuality;
}

/** Builds the Barrigada Heights streetscape on the true-scale ground. */
export function buildStreetScene(dataset: DetailDataset, options: StreetSceneOptions = {}): StreetScene {
  const quality: StreetQuality = options.quality ?? 'full';
  const software = quality === 'software';
  const lite = quality !== 'full';
  const { manifest, ground, backdrop } = dataset;
  const frame: LocalFrame = { originE: manifest.origin.e, originN: manifest.origin.n };
  const scene = new Scene();
  scene.background = SKY_HORIZON.clone();
  scene.fog = new Fog(FOG_COLOR, 260, 1200);
  const streetMaterials = createStreetMaterials(quality);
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

  // Warm tropical sun from the east-southeast with a cool sky fill and warm
  // earth bounce. The shadow map covers the sample and renders once.
  scene.add(new HemisphereLight('#c8e4f9', '#5a6842', 0.96));
  scene.add(new AmbientLight('#fff6e5', 0.14));
  const sun = new DirectionalLight('#ffefd0', 2.45);
  sun.name = 'sun';
  sun.position.set(centre[0] + SUN_DIR.x * 700, centre[1] + SUN_DIR.y * 700, centre[2] + SUN_DIR.z * 700);
  sun.target.position.set(centre[0], centre[1], centre[2]);
  sun.castShadow = true;
  const shadowHalf = Math.ceil(Math.hypot((b.maxE - b.minE) / 2 + 25, (b.maxN - b.minN) / 2 + 25, 45));
  const cam = sun.shadow.camera;
  cam.left = -shadowHalf;
  cam.right = shadowHalf;
  cam.top = shadowHalf;
  cam.bottom = -shadowHalf;
  cam.near = 150;
  cam.far = 1350;
  cam.updateProjectionMatrix();
  sun.shadow.mapSize.set(lite ? 2048 : 4096, lite ? 2048 : 4096);
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = lite ? 0.42 : 0.22;
  sun.shadow.autoUpdate = false;
  sun.shadow.needsUpdate = true;
  scene.add(sun, sun.target);

  const inside = (e: number, n: number) => e >= b.minE && e <= b.maxE && n >= b.minN && n <= b.maxN;
  const groundAt = (e: number, n: number) => drawnHeight(ground, GROUND_STRIDE, e, n);
  const backdropAt = (e: number, n: number) => drawnHeight(backdrop, 1, e, n) - BACKDROP_SINK_M;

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

  const plants = placeVegetation(manifest, {
    lite,
    groundAt,
    backdropAt,
    stitchWidth: backdrop.step,
    backdropHalfE: ((backdrop.cols - 1) * backdrop.step) / 2,
    backdropHalfN: ((backdrop.rows - 1) * backdrop.step) / 2,
  });
  const measuredCanopy = manifest.canopy
    ? buildMeasuredCanopyMeshes(frame, manifest.canopy, groundAt, lite, {
      canopy: streetMaterials.canopy,
      bark: streetMaterials.bark,
    }, {
      clusters: !software,
      textured: !software,
    })
    : null;
  // Static contact shading: soft darkening under canopies and along wall feet.
  const spots: { e: number; n: number; r: number; k: number }[] = [];
  for (const p of plants) if (p.inSample && p.kind !== 'shrub') spots.push({ e: p.e, n: p.n, r: p.radius * 1.15, k: 0.26 });
  if (measuredCanopy) {
    for (const sp of measuredCanopy.shadeSpots) spots.push({ e: sp.e, n: sp.n, r: sp.r, k: sp.k });
  }
  for (const bd of manifest.buildings) {
    const ring = bd.ring;
    for (let i = 0; i < ring.length; i += 1) {
      const [e0, n0] = ring[i]!;
      const [e1, n1] = ring[(i + 1) % ring.length]!;
      spots.push({ e: e0, n: n0, r: 2.8, k: 0.22 });
      const segLen = Math.hypot(e1 - e0, n1 - n0);
      if (segLen > 5) {
        const steps = Math.min(6, Math.floor(segLen / 3.5));
        for (let s = 1; s < steps; s += 1) {
          const t = s / steps;
          spots.push({ e: e0 + (e1 - e0) * t, n: n0 + (n1 - n0) * t, r: 2.5, k: 0.20 });
        }
      }
    }
  }
  shadeGround(groundGeom, ground, spots);

  add(backdropGeom, streetMaterials.terrainIllustrative, 'backdrop').receiveShadow = true;
  add(groundGeom, streetMaterials.terrainCorridor, 'ground').receiveShadow = true;
  add(edgeStripGeometry(groundGeom, ground, backdropGeom, backdrop, hole), streetMaterials.terrainIllustrative, 'edge-strip').receiveShadow = true;
  add(apronGeometry(frame, backdropGeom, backdrop, new Color(FOG_COLOR)), streetMaterials.terrainIllustrative, 'apron');
  add(skirtGeometry(frame, ground, 4), streetMaterials.skirt, 'skirt');

  // Kerbs draw first without writing depth, so every road surface covers every
  // kerb where roads overlap at junctions and splits.
  const edges = add(roadSurface(frame, ground, manifest.roads, 'kerb'), streetMaterials.kerb, 'road-edges');
  edges.renderOrder = 1;
  edges.receiveShadow = true;
  const roads = add(roadSurface(frame, ground, manifest.roads, 'asphalt'), streetMaterials.asphalt, 'roads');
  roads.renderOrder = 2;
  roads.receiveShadow = true;
  const lines = add(roadSurface(frame, ground, manifest.roads, 'paint'), streetMaterials.paint, 'lane-lines');
  lines.renderOrder = 2;
  lines.receiveShadow = true;

  const lowGround = (e: number, n: number) => (inside(e, n)
    ? groundAt(e, n)
    : Math.min(sampleGrid(ground, e, n), backdropAt(e, n), sampleGrid(backdrop, e, n)) - 1.5);
  const architecture = buildingsGeometry(frame, manifest.buildings, {
    groundAt: lowGround,
    lite,
    concreteFlatUv: streetMaterials.concreteFlatUv,
  });
  for (const [geom, name] of [[architecture.buildings, 'buildings'], [architecture.undersides, 'building-undersides']] as const) {
    const mesh = add(geom, streetMaterials.buildings, name);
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

  if (measuredCanopy && measuredCanopy.objects.length > 0) {
    const canopyGroup = new Object3D();
    canopyGroup.name = 'measured-canopy-group';
    for (const obj of measuredCanopy.objects) canopyGroup.add(obj);
    scene.add(canopyGroup);
    geometries.push(...measuredCanopy.geometries);
    materials.push(...measuredCanopy.materials);
  }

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
    canopyTrunks: measuredCanopy?.trunks ?? [],
    dispose() {
      for (const g of geometries) g.dispose();
      for (const m of new Set(materials)) m.dispose();
      streetMaterials.dispose();
      for (const mesh of veg.meshes) mesh.dispose();
      measuredCanopy?.trunkMesh?.dispose();
      sun.shadow.dispose();
      scene.clear();
    },
  };
}
