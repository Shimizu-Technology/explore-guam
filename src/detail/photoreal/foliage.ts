import {
  BufferAttribute,
  Color,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshDepthMaterial,
  MeshStandardMaterial,
  RGBADepthPacking,
  Sphere,
  Vector3,
  type Camera,
  type Texture,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { PhotorealData, PbrSet } from './assets';

const E0 = 264000;
const N0 = 1491750;

/** Local scene frame: x = e − originE, y = height, z = originN − n. */
export interface Frame { originE: number; originN: number }

interface TileLod {
  readonly mesh: Mesh;
  readonly centre: Vector3;
}

export interface FoliageLayer {
  readonly group: Group;
  update(camera: Camera): void;
  dispose(): void;
  readonly instances: number;
}

const BILLBOARD_VERTEX = /* glsl */ `
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float fSize = instParam.x * 12.75;
  float fAng = instParam.w * 6.2831853;
  vec2 corner = mat2(cos(fAng), sin(fAng), -sin(fAng), cos(fAng)) * position.xy;
  vec3 transformed = instPos + (camRight * corner.x + camUp * corner.y) * fSize;
`;

const ATLAS_UV = /* glsl */ `
  #ifdef USE_MAP
    float fVar = floor(instParam.z * 255.0 + 0.5);
    vec2 fOff = vec2(mod(fVar, 2.0), floor(fVar / 2.0)) * 0.5;
    vMapUv = uv * 0.5 + fOff;
  #endif
`;

function patchCommon(shader: WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
      attribute vec3 instPos;
      attribute vec4 instParam;
      attribute vec3 instNormal;
      varying vec3 vTint;`)
    .replace('#include <begin_vertex>', BILLBOARD_VERTEX)
    .replace('#include <uv_vertex>', `#include <uv_vertex>\n${ATLAS_UV}`);
}

function foliageMaterial(atlas: Texture): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({
    map: atlas,
    alphaTest: 0.42,
    side: DoubleSide,
    roughness: 0.78,
    metalness: 0,
    alphaToCoverage: true,
  });
  mat.onBeforeCompile = (shader) => {
    patchCommon(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <beginnormal_vertex>', `
        vec3 toCam = normalize(cameraPosition - instPos);
        vec3 cR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 cU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec2 pc = position.xy * 2.0;
        vec3 objectNormal = normalize(instNormal * 1.1 + toCam * 0.35 + (cR * pc.x + cU * pc.y) * 0.55);
      `)
      .replace('#include <color_vertex>', `#include <color_vertex>
        // Tropical greens: deep for shaded scrub, yellower for sunlit canopy; per-instance hash jitter.
        float h1 = fract(sin(dot(instPos.xz, vec2(12.9898, 78.233))) * 43758.5453);
        float h2 = fract(h1 * 7.13 + instPos.y * 0.37);
        float sh = instParam.y;
        vec3 deep = vec3(0.34, 0.47, 0.24);
        vec3 lit = vec3(0.62, 0.70, 0.36);
        vTint = mix(deep, lit, clamp(sh * 0.75 + h1 * 0.35, 0.0, 1.0));
        vTint *= mix(0.82, 1.12, h2);
        // Patchwise species tint (some yellower, some bluer) at ~12 m scale.
        float patchH = fract(sin(dot(floor(instPos.xz / 12.0), vec2(127.1, 311.7))) * 43758.5453);
        vTint *= mix(vec3(0.95, 1.0, 1.08), vec3(1.08, 1.02, 0.85), patchH);
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTint;')
      .replace('#include <map_fragment>', `#include <map_fragment>\n diffuseColor.rgb *= vTint;`);
  };
  mat.customProgramCacheKey = () => 'pr-foliage';
  return mat;
}

function foliageDepthMaterial(atlas: Texture): MeshDepthMaterial {
  const mat = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, map: atlas, alphaTest: 0.42, side: DoubleSide });
  mat.onBeforeCompile = (shader) => patchCommon(shader);
  mat.customProgramCacheKey = () => 'pr-foliage-depth';
  return mat;
}

/** Instanced leaf-cluster cards at every lidar foliage voxel, tiled with three levels of detail. */
export function buildFoliage(data: PhotorealData, frame: Frame, atlas: Texture): FoliageLayer {
  const { meta } = data;
  const group = new Group();
  group.name = 'photoreal-foliage';
  const mat = foliageMaterial(atlas);
  const depthMat = foliageDepthMaterial(atlas);
  const quad = {
    position: new Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3),
    uv: new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2),
    normal: new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3),
    index: new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1),
  };
  const tiles: TileLod[][] = [];
  const tileCount = meta.tilesE * meta.tilesN;
  for (let t = 0; t < tileCount; t += 1) tiles.push([]);
  let instances = 0;
  meta.foliage.forEach((level, li) => {
    const view = new DataView(data.foliage, level.byteOffset, level.count * meta.foliageRecordBytes);
    let rec = 0;
    for (let t = 0; t < tileCount; t += 1) {
      const n = level.tileCounts[t] ?? 0;
      if (n === 0) {
        rec += n;
        continue;
      }
      const pos = new Float32Array(n * 3);
      const param = new Uint8Array(n * 4);
      const nrm = new Int8Array(n * 3);
      const min = new Vector3(Infinity, Infinity, Infinity);
      const max = new Vector3(-Infinity, -Infinity, -Infinity);
      let seed = (t * 7919 + li * 104729) >>> 0;
      for (let i = 0; i < n; i += 1, rec += 1) {
        const o = rec * meta.foliageRecordBytes;
        const e = E0 + view.getUint16(o, true) / 50;
        const nn = N0 + view.getUint16(o + 2, true) / 50;
        const z = 100 + view.getUint16(o + 4, true) / 100;
        const x = e - frame.originE;
        const zz = frame.originN - nn;
        pos[i * 3] = x;
        pos[i * 3 + 1] = z;
        pos[i * 3 + 2] = zz;
        min.min(new Vector3(x, z, zz));
        max.max(new Vector3(x, z, zz));
        seed = (seed * 1664525 + 1013904223) >>> 0;
        param[i * 4] = view.getUint8(o + 6);
        param[i * 4 + 1] = view.getUint8(o + 7);
        param[i * 4 + 2] = view.getUint8(o + 11);
        param[i * 4 + 3] = seed >>> 24;
        // Stored (east, north, up) → scene (x, y, z) = (east, up, −north).
        nrm[i * 3] = view.getInt8(o + 8);
        nrm[i * 3 + 1] = view.getInt8(o + 10);
        nrm[i * 3 + 2] = -view.getInt8(o + 9);
      }
      const geom = new InstancedBufferGeometry();
      geom.setAttribute('position', quad.position);
      geom.setAttribute('uv', quad.uv);
      geom.setAttribute('normal', quad.normal);
      geom.setIndex(quad.index);
      geom.setAttribute('instPos', new InstancedBufferAttribute(pos, 3));
      geom.setAttribute('instParam', new InstancedBufferAttribute(param, 4, true));
      geom.setAttribute('instNormal', new InstancedBufferAttribute(nrm, 3, true));
      geom.instanceCount = n;
      const centre = min.clone().add(max).multiplyScalar(0.5);
      geom.boundingSphere = new Sphere(centre, min.distanceTo(max) / 2 + level.size * 2);
      const mesh = new Mesh(geom, mat);
      mesh.customDepthMaterial = depthMat;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.visible = false;
      mesh.name = `foliage-l${li}-t${t}`;
      group.add(mesh);
      tiles[t]![li] = { mesh, centre };
      instances += n;
    }
  });

  const camPos = new Vector3();
  return {
    group,
    instances,
    update(camera: Camera) {
      camera.getWorldPosition(camPos);
      for (const list of tiles) {
        let chosen = -1;
        const ref = list.find(Boolean);
        if (ref) {
          const d = Math.hypot(camPos.x - ref.centre.x, (camPos.y - ref.centre.y) * 0.6, camPos.z - ref.centre.z);
          chosen = d < 95 ? 0 : d < 260 ? 1 : 2;
          while (chosen < list.length - 1 && !list[chosen]) chosen += 1;
        }
        list.forEach((lod, i) => {
          if (lod) lod.mesh.visible = i === chosen;
        });
      }
    },
    dispose() {
      group.traverse((o) => {
        if (o instanceof Mesh) o.geometry.dispose();
      });
      mat.dispose();
      depthMat.dispose();
    },
  };
}

/** Bark-textured trunks under each detected crown peak. */
export function buildTrunks(data: PhotorealData, frame: Frame, bark: PbrSet): { mesh: InstancedMesh; dispose(): void } {
  const geom = new CylinderGeometry(0.62, 1, 1, 9, 1, true);
  geom.translate(0, 0.5, 0);
  const mat = new MeshStandardMaterial({ map: bark.color, normalMap: bark.normal, roughnessMap: bark.rough, color: new Color('#b9ab98') });
  const count = data.trunks.length / 5;
  const mesh = new InstancedMesh(geom, mat, count);
  const m = new Matrix4();
  for (let i = 0; i < count; i += 1) {
    const e = E0 + data.trunks[i * 5]!;
    const n = N0 + data.trunks[i * 5 + 1]!;
    const g = data.trunks[i * 5 + 2]!;
    const h = data.trunks[i * 5 + 3]!;
    const r = data.trunks[i * 5 + 4]!;
    m.makeScale(r, h + 0.4, r);
    m.setPosition(e - frame.originE, g - 0.4, frame.originN - n);
    mesh.setMatrixAt(i, m);
  }
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'photoreal-trunks';
  return {
    mesh,
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}
