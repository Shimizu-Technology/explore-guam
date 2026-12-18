import * as THREE from 'three';
import type { GuamMapDataset } from '../data/types';
import { epsg8693ToLocal } from '../graphics/threeRenderer';
import { sampleTerrainElevation, type GuamTerrainDataset } from './terrainData';

export interface ProjectedAnchor {
  readonly id: string;
  readonly name: string;
  readonly kind: 'pilot' | 'village' | 'water' | 'peak';
  readonly worldPosition: THREE.Vector3;
}

export interface IslandSceneBundle {
  readonly scene: THREE.Scene;
  readonly pilotAnchor: ProjectedAnchor;
  readonly landmarkAnchors: readonly ProjectedAnchor[];
  readonly pilotElevationMeters: number;
  setPilotSelected(selected: boolean): void;
  dispose(): void;
}

const DEEP_OCEAN_COLOR = new THREE.Color('#072638');
const MID_REEF_COLOR = new THREE.Color('#135872');
const SHALLOW_LAGOON_COLOR = new THREE.Color('#39a5b0');
const REEF_CREST_COLOR = new THREE.Color('#70cbc9');
const SAND_COAST_COLOR = new THREE.Color('#dfd0b2');
const LOWLAND_GREEN = new THREE.Color('#5a8450');
const FOREST_GREEN = new THREE.Color('#3f6b3e');
const SAVANNA_RIDGE = new THREE.Color('#6f8548');
const PEAK_OCHRE = new THREE.Color('#a49b6c');
const CLIFF_ROCK = new THREE.Color('#7c7969');

function computeTerrainColor(elevationMeters: number, normalY: number, out: THREE.Color): void {
  if (elevationMeters < -20) {
    out.copy(DEEP_OCEAN_COLOR);
    return;
  }
  if (elevationMeters < -5) {
    const t = (elevationMeters + 20) / 15;
    out.copy(DEEP_OCEAN_COLOR).lerp(MID_REEF_COLOR, t);
    return;
  }
  if (elevationMeters < -0.6) {
    const t = (elevationMeters + 5) / 4.4;
    out.copy(MID_REEF_COLOR).lerp(SHALLOW_LAGOON_COLOR, t);
    return;
  }
  if (elevationMeters < 0.4) {
    const t = (elevationMeters + 0.6) / 1.0;
    out.copy(REEF_CREST_COLOR).lerp(SAND_COAST_COLOR, t);
    return;
  }
  if (elevationMeters < 6) {
    const t = (elevationMeters - 0.4) / 5.6;
    out.copy(SAND_COAST_COLOR).lerp(LOWLAND_GREEN, t);
  } else if (elevationMeters < 75) {
    const t = (elevationMeters - 6) / 69;
    out.copy(LOWLAND_GREEN).lerp(FOREST_GREEN, t);
  } else if (elevationMeters < 220) {
    const t = (elevationMeters - 75) / 145;
    out.copy(FOREST_GREEN).lerp(SAVANNA_RIDGE, t);
  } else {
    const t = Math.min((elevationMeters - 220) / 185, 1);
    out.copy(SAVANNA_RIDGE).lerp(PEAK_OCHRE, t);
  }

  // Subtle slope shading for cliffs & ravines (true-scale relief clarity)
  const steepness = Math.max(0, Math.min(1, (1 - normalY) * 5.5));
  if (steepness > 0.08) {
    out.lerp(CLIFF_ROCK, steepness * 0.48);
  }
}

function buildTerrainMesh(terrain: GuamTerrainDataset): THREE.Mesh {
  const { meta, heights } = terrain;
  const { cols, rows, stepMeters, bounds, origin, elevationScale, nodataInt16 } = meta;

  const vertexCount = cols * rows;
  const positions = new Float32Array(vertexCount * 3);
  const elevations = new Float32Array(vertexCount);

  for (let r = 0; r < rows; r += 1) {
    const northing = bounds.maxN - r * stepMeters;
    const z = origin.originN - northing;
    for (let c = 0; c < cols; c += 1) {
      const idx = r * cols + c;
      const easting = bounds.minE + c * stepMeters;
      const x = easting - origin.originE;
      const raw = heights[idx] ?? nodataInt16;
      const elev = raw === nodataInt16 ? -36 : raw * elevationScale;
      elevations[idx] = elev;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = elev;
      positions[idx * 3 + 2] = z;
    }
  }

  const quadCount = (cols - 1) * (rows - 1);
  const indices = new Uint32Array(quadCount * 6);
  let ptr = 0;
  for (let r = 0; r < rows - 1; r += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      // No survey data here. Leave open water to the continuous seabed below.
      if (heights[a] === nodataInt16 && heights[b] === nodataInt16 &&
          heights[d] === nodataInt16 && heights[e] === nodataInt16) continue;
      // Counter-clockwise winding viewed from +Y (above)
      indices[ptr++] = a;
      indices[ptr++] = d;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = e;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices.subarray(0, ptr), 1));
  geometry.computeVertexNormals();

  const normals = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const colors = new Float32Array(vertexCount * 3);
  const color = new THREE.Color();
  for (let i = 0; i < vertexCount; i += 1) {
    computeTerrainColor(elevations[i]!, normals.getY(i), color);
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.MeshLambertMaterial({ vertexColors: true });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'guam-terrain';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function buildOceanMesh(): THREE.Mesh {
  const size = 340000;
  const segs = 32;
  const geometry = new THREE.PlaneGeometry(size, size, segs, segs);
  geometry.rotateX(-Math.PI / 2);

  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const nearColor = new THREE.Color('#146482');
  const farColor = new THREE.Color('#072538');
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i += 1) {
    const dist = Math.hypot(pos.getX(i), pos.getZ(i));
    const t = Math.min(dist / 65000, 1);
    tmp.copy(nearColor).lerp(farColor, t * t);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  // The ocean covers nearly every pixel. Its depth tint is baked into the vertices.
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
  });

  const ocean = new THREE.Mesh(geometry, material);
  ocean.name = 'pacific-ocean';
  ocean.position.y = 0.05;
  return ocean;
}

// Each cell has triangles a,d,b and b,d,e. Split the line at all column,
// row and diagonal crossings so no chord passes through a ridge.
function addCrossings(cuts: Set<number>, start: number, end: number): void {
  for (let i = Math.floor(Math.min(start, end)) + 1; i < Math.max(start, end); i++) {
    cuts.add((i - start) / (end - start));
  }
}

function buildCoastlineGroup(
  mapDataset: GuamMapDataset,
  terrain: GuamTerrainDataset,
  mesh: THREE.Mesh,
): THREE.Group {
  const { bounds, stepMeters, cols, origin } = terrain.meta;
  const vertices = mesh.geometry.getAttribute('position');
  function coastPoint(u: number, v: number): THREE.Vector3 {
    const col = Math.floor(u);
    const row = Math.floor(v);
    const i = row * cols + col;
    const x = u - col;
    const y = v - row;
    const a = vertices.getY(i);
    const b = vertices.getY(i + 1);
    const d = vertices.getY(i + cols);
    const e = vertices.getY(i + cols + 1);
    const elevation = x + y <= 1
      ? a * (1 - x - y) + b * x + d * y
      : e * (x + y - 1) + b * (1 - y) + d * (1 - x);
    return new THREE.Vector3(...epsg8693ToLocal(
      bounds.minE + u * stepMeters, bounds.maxN - v * stepMeters, Math.max(0, elevation) + 3.2, origin,
    ));
  }

  const group = new THREE.Group();
  group.name = 'verified-coastline';
  const lineMaterial = new THREE.LineBasicMaterial({
    color: new THREE.Color('#f4ead6'),
    transparent: true,
    opacity: 0.58,
  });

  for (const island of mapDataset.islands) {
    const pts: THREE.Vector3[] = [];
    // Follow cliffs between the generalized Census vertices as well as at each endpoint.
    for (let i = 0; i < island.ring.length; i++) {
      const [e0, n0] = island.ring[i]!;
      const [e1, n1] = island.ring[(i + 1) % island.ring.length]!;
      const u0 = (e0 - bounds.minE) / stepMeters;
      const u1 = (e1 - bounds.minE) / stepMeters;
      const v0 = (bounds.maxN - n0) / stepMeters;
      const v1 = (bounds.maxN - n1) / stepMeters;
      const cuts = new Set([0]);
      addCrossings(cuts, u0, u1);
      addCrossings(cuts, v0, v1);
      addCrossings(cuts, u0 + v0, u1 + v1);
      for (const t of [...cuts].sort((a, b) => a - b)) {
        pts.push(coastPoint(u0 + (u1 - u0) * t, v0 + (v1 - v0) * t));
      }
    }
    if (pts.length >= 3) {
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      const loop = new THREE.LineLoop(geom, lineMaterial);
      loop.name = `coast-${island.id}`;
      group.add(loop);
    }
  }
  return group;
}

function buildPilotMarkerGroup(
  mapDataset: GuamMapDataset,
  terrain: GuamTerrainDataset,
): {
  group: THREE.Group;
  anchorWorld: THREE.Vector3;
  centerElev: number;
  beaconMaterial: THREE.MeshStandardMaterial;
  borderMaterial: THREE.LineBasicMaterial;
} {
  const group = new THREE.Group();
  group.name = 'barrigada-heights-pilot';
  const target = mapDataset.pilotTarget;
  const { minE, maxE, minN, maxN } = target.bounds;
  const origin = terrain.meta.origin;

  const centerElev = sampleTerrainElevation(terrain, target.center[0], target.center[1]) ?? 133;

  // Drape the true-scale 500 m x 750 m perimeter onto the real NOAA terrain
  const steps = 8;
  const perimeterPts: THREE.Vector3[] = [];
  const edges: readonly (readonly [number, number, number, number])[] = [
    [minE, minN, maxE, minN],
    [maxE, minN, maxE, maxN],
    [maxE, maxN, minE, maxN],
    [minE, maxN, minE, minN],
  ];
  for (const [e0, n0, e1, n1] of edges) {
    for (let i = 0; i < steps; i += 1) {
      const t = i / steps;
      const e = e0 + (e1 - e0) * t;
      const n = n0 + (n1 - n0) * t;
      const elev = sampleTerrainElevation(terrain, e, n) ?? centerElev;
      const [x, y, z] = epsg8693ToLocal(e, n, elev + 18, origin);
      perimeterPts.push(new THREE.Vector3(x, y, z));
    }
  }

  const borderGeom = new THREE.BufferGeometry().setFromPoints(perimeterPts);
  const borderMaterial = new THREE.LineBasicMaterial({
    color: new THREE.Color('#ff7a4d'),
  });
  const borderLoop = new THREE.LineLoop(borderGeom, borderMaterial);
  group.add(borderLoop);

  // Subtle elevated fill patch for the 500 m x 750 m sample area
  const [cx, , cz] = epsg8693ToLocal(target.center[0], target.center[1], centerElev, origin);
  const squareGeom = new THREE.PlaneGeometry(maxE - minE, maxN - minN, steps, steps);
  squareGeom.rotateX(-Math.PI / 2);
  const surface = squareGeom.getAttribute('position');
  for (let i = 0; i < surface.count; i++) {
    const e = target.center[0] + surface.getX(i);
    const n = target.center[1] - surface.getZ(i);
    surface.setY(i, (sampleTerrainElevation(terrain, e, n) ?? centerElev) + 16);
  }
  const squareMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#c84b28'),
    transparent: true,
    opacity: 0.36,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    depthWrite: false,
  });
  const squareMesh = new THREE.Mesh(squareGeom, squareMat);
  squareMesh.position.set(cx, 0, cz);
  group.add(squareMesh);

  // Tactile vertical pin stem + beacon head
  const stemHeight = 620;
  const stemGeom = new THREE.CylinderGeometry(28, 18, stemHeight, 10);
  const stemMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f7f3e8'),
    roughness: 0.4,
    metalness: 0.1,
  });
  const stemMesh = new THREE.Mesh(stemGeom, stemMat);
  stemMesh.position.set(cx, centerElev + stemHeight / 2, cz);
  group.add(stemMesh);

  const headGeom = new THREE.SphereGeometry(145, 20, 16);
  const beaconMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#c84b28'),
    emissive: new THREE.Color('#5a1b0c'),
    emissiveIntensity: 0.45,
    roughness: 0.32,
    metalness: 0.08,
  });
  const headMesh = new THREE.Mesh(headGeom, beaconMaterial);
  headMesh.position.set(cx, centerElev + stemHeight + 80, cz);
  group.add(headMesh);

  const ringGeom = new THREE.TorusGeometry(210, 26, 10, 28);
  ringGeom.rotateX(Math.PI / 2);
  const ringMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f7f3e8'),
    roughness: 0.35,
  });
  const ringMesh = new THREE.Mesh(ringGeom, ringMat);
  ringMesh.position.set(cx, centerElev + 24, cz);
  group.add(ringMesh);

  const anchorWorld = new THREE.Vector3(cx, centerElev + stemHeight + 240, cz);
  return { group, anchorWorld, centerElev, beaconMaterial, borderMaterial };
}

export function createIslandScene(
  mapDataset: GuamMapDataset,
  terrain: GuamTerrainDataset,
  software = false,
): IslandSceneBundle {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0c384f');
  scene.fog = new THREE.FogExp2('#0c384f', 0.0000042);

  // Tropical sky hemisphere bounce + warm directional sunlight with shadows
  const hemiLight = new THREE.HemisphereLight('#cdeaf7', '#133a4b', 0.98);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight('#fff4de', 2.35);
  sunLight.position.set(36000, 32000, 18000);
  sunLight.castShadow = true;
  const shadowSize = software ? 1024 : 2048;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 5000;
  sunLight.shadow.camera.far = 110000;
  const shadowExtent = 30000;
  sunLight.shadow.camera.left = -shadowExtent;
  sunLight.shadow.camera.right = shadowExtent;
  sunLight.shadow.camera.top = shadowExtent;
  sunLight.shadow.camera.bottom = -shadowExtent;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 25;
  scene.add(sunLight);

  const fillLight = new THREE.DirectionalLight('#93c7df', 0.38);
  fillLight.position.set(-28000, 18000, -24000);
  scene.add(fillLight);

  const terrainMesh = buildTerrainMesh(terrain);
  scene.add(terrainMesh);

  // Continuous abyssal seabed matching DEEP_OCEAN_COLOR so the terrain grid has zero visible seam in the ocean
  const seabedGeom = new THREE.PlaneGeometry(340000, 340000);
  seabedGeom.rotateX(-Math.PI / 2);
  const seabedMat = new THREE.MeshBasicMaterial({ color: DEEP_OCEAN_COLOR });
  const seabedMesh = new THREE.Mesh(seabedGeom, seabedMat);
  seabedMesh.name = 'pacific-seabed';
  seabedMesh.position.y = -55;
  scene.add(seabedMesh);

  const oceanMesh = buildOceanMesh();
  scene.add(oceanMesh);

  const coastlineGroup = buildCoastlineGroup(mapDataset, terrain, terrainMesh);
  scene.add(coastlineGroup);

  const pilot = buildPilotMarkerGroup(mapDataset, terrain);
  scene.add(pilot.group);

  const pilotAnchor: ProjectedAnchor = {
    id: mapDataset.pilotTarget.id,
    name: mapDataset.pilotTarget.name,
    kind: 'pilot',
    worldPosition: pilot.anchorWorld,
  };

  const landmarkAnchors: ProjectedAnchor[] = mapDataset.landmarks.map((lm) => {
    const elev = Math.max(0, sampleTerrainElevation(terrain, lm.epsg8693[0], lm.epsg8693[1]) ?? 0);
    const [x, y, z] = epsg8693ToLocal(lm.epsg8693[0], lm.epsg8693[1], elev + 260, terrain.meta.origin);
    return {
      id: lm.id,
      name: lm.name,
      kind: lm.kind,
      worldPosition: new THREE.Vector3(x, y, z),
    };
  });

  return {
    scene,
    pilotAnchor,
    landmarkAnchors,
    pilotElevationMeters: pilot.centerElev,
    setPilotSelected(selected: boolean): void {
      pilot.beaconMaterial.color.set(selected ? '#ffd166' : '#c84b28');
      pilot.beaconMaterial.emissive.set(selected ? '#7a5200' : '#5a1b0c');
      pilot.borderMaterial.color.set(selected ? '#ffd166' : '#ff7a4d');
    },
    dispose(): void {
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineLoop) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            for (const mat of obj.material) {
              mat.dispose();
            }
          } else {
            obj.material.dispose();
          }
        }
      });
    },
  };
}
