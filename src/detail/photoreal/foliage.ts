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
  Quaternion,
  MeshStandardMaterial,
  RGBADepthPacking,
  Sphere,
  Vector3,
  type Camera,
  type Texture,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { PhotorealData, PbrSet } from './assets';
import { NOISE_GLSL } from './surfaces';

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

/** Sun direction in view space, updated per frame by the pipeline (backlit leaf transmission). */
export const FOLIAGE_UNIFORMS = { prSunView: { value: new Vector3(0, 1, 0) } };

const BILLBOARD_VERTEX = /* glsl */ `
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float fSize = instParam.x * 14.0;
  float fAng = instParam.w * 6.2831853;
  // Uneven card proportions (up to 1.6:1) so crown outlines break up instead of repeating circles.
  float fStretch = 0.78 + 0.44 * fract(instParam.w * 7.31);
  vec2 corner = mat2(cos(fAng), sin(fAng), -sin(fAng), cos(fAng)) * (position.xy * vec2(fStretch, 1.0 / fStretch));
  vec3 transformed = instPos + (camRight * corner.x + camUp * corner.y) * fSize;
`;

const ATLAS_UV = /* glsl */ `
  #ifdef USE_MAP
    float fVar = floor(instParam.z * 255.0 + 0.5);
    vec2 fOff = vec2(mod(fVar, 2.0), floor(fVar / 2.0)) * 0.5;
    vMapUv = uv * 0.5 + fOff;
  #endif
`;

/** Keeps leaf coverage at distance: mip-averaged alpha would otherwise erode cards to dots. */
const MIP_ALPHA = /* glsl */ `
  #ifdef USE_MAP
  {
    vec2 tdx = dFdx(vMapUv * 2048.0), tdy = dFdy(vMapUv * 2048.0);
    float mipL = max(0.0, 0.5 * log2(max(dot(tdx, tdx), dot(tdy, tdy))));
    diffuseColor.a *= 1.0 + mipL * 0.22;
  }
  #endif
  #include <alphatest_fragment>
`;

function patchCommon(shader: WebGLProgramParametersWithUniforms): void {
  shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', MIP_ALPHA);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
      attribute vec3 instPos;
      attribute vec4 instParam;
      attribute vec3 instNormal;
      varying vec3 vTint;
      varying vec4 vFlower;
      varying float vPrSil;`)
    .replace('#include <begin_vertex>', BILLBOARD_VERTEX)
    .replace('#include <uv_vertex>', `#include <uv_vertex>\n${ATLAS_UV}`);
}

export function foliageMaterial(atlas: Texture): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({
    map: atlas,
    alphaTest: 0.42,
    side: DoubleSide,
    roughness: 1,
    metalness: 0,
    alphaToCoverage: true,
    envMapIntensity: 1.25,
  });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, FOLIAGE_UNIFORMS);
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
        vec3 deep = vec3(0.48, 0.52, 0.41);
        vec3 lit = vec3(0.55, 0.61, 0.34);
        vTint = mix(deep, lit, clamp(sh * 0.5 + h1 * 0.25 + 0.1, 0.0, 1.0));
        vTint *= mix(0.9, 1.06, h2);
        // Patchwise species tint (some yellower, some bluer) at ~12 m scale.
        float patchH = fract(sin(dot(floor(instPos.xz / 12.0), vec2(127.1, 311.7))) * 43758.5453);
        vTint *= mix(vec3(0.95, 1.0, 1.08), vec3(1.08, 1.02, 0.85), patchH);
        // A few flowering patches: bougainvillea magenta or flame-tree red-orange.
        float fp = fract(sin(dot(floor(instPos.xz / 9.0), vec2(269.5, 183.3))) * 43758.5453);
        float fc = fract(fp * 91.7);
        vFlower = vec4(0.0);
        // Cards on the crown's outline (normal across the view) thin out, so sky shows between
        // the outer twigs instead of a solid edge.
        vPrSil = length(instNormal) > 0.1 ? 1.0 - abs(dot(normalize(instNormal), normalize(cameraPosition - instPos))) : 0.3;
        if (fp < 0.021 && h2 < 0.42) vFlower = fc < 0.55 ? vec4(0.38, 0.05, 0.16, 0.38) : vec4(0.42, 0.09, 0.025, 0.4);
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vTint;\nvarying vec4 vFlower;\nvarying float vPrSil;\nuniform vec3 prSunView;\n${NOISE_GLSL}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        diffuseColor.rgb *= vTint;
        diffuseColor.a *= 1.0 - 0.7 * vPrSil * vPrSil;
        #ifdef USE_MAP
        if (vFlower.w > 0.0) {
          // Blossom clusters over the leaves, shaded by the leaf texture's own light and dark.
          float fl = prNoise(vMapUv * 2048.0 / 16.0 + vFlower.w * 37.0) * 0.7 + prNoise(vMapUv * 2048.0 / 5.0) * 0.3;
          float lum = dot(sampledDiffuseColor.rgb, vec3(0.3, 0.59, 0.11));
          diffuseColor.rgb = mix(diffuseColor.rgb, vFlower.rgb * (0.45 + lum * 4.0), smoothstep(vFlower.w, vFlower.w + 0.08, fl));
        }
        #endif`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        #ifdef USE_MAP
        {
          // Individual leaves sit at different angles: tilt the card normal by a leaf-scale field
          // over the atlas, plus a bump from the leaf texture's own shading (veins and edges).
          vec2 lc = vMapUv * 2048.0 / 30.0;
          vec2 j = vec2(prNoise(lc), prNoise(lc + 17.3)) * 2.0 - 1.0;
          float res = prResolve(lc, 1.0);
          vec2 px = vec2(1.0 / 2048.0, 0.0);
          float l0 = dot(texture2D(map, vMapUv).rgb, vec3(0.33));
          float lx = dot(texture2D(map, vMapUv + px.xy * 2.0).rgb, vec3(0.33));
          float ly = dot(texture2D(map, vMapUv + px.yx * 2.0).rgb, vec3(0.33));
          vec2 bump = vec2(lx - l0, ly - l0) * 6.0;
          normal = normalize(normal + vec3((j * 0.9 + bump) * res, 0.0));
        }
        #endif`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        // Matte leaf cuticle: the full Fresnel sky sheen washes cards to blue-grey.
        reflectedLight.indirectSpecular *= 0.35;
        // Inside a crown most of the sky is hidden by other leaves: the open-sky irradiance
        // bleaches up-facing cards to a pale wash.
        reflectedLight.indirectDiffuse *= 0.85;
        // Rough-leaf sun specular at grazing angles turns whole cards white.
        reflectedLight.directSpecular *= 0.15;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // Light through the leaves when looking toward the sun.
        float prBack = pow(max(dot(normalize(vViewPosition), -prSunView), 0.0), 3.0);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.8, 1.0, 0.45) * (0.09 + 0.26 * prBack);`);
  };
  mat.customProgramCacheKey = () => 'pr-foliage';
  return mat;
}

export function foliageDepthMaterial(atlas: Texture): MeshDepthMaterial {
  const mat = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, map: atlas, alphaTest: 0.42, side: DoubleSide });
  mat.onBeforeCompile = (shader) => patchCommon(shader);
  mat.customProgramCacheKey = () => 'pr-foliage-depth';
  return mat;
}

/** Instanced leaf-cluster cards at every lidar foliage voxel, tiled with three levels of detail. */
/** `lodAt`: distances (m) where tiles switch to the middle and far level of detail. */
export function buildFoliage(data: PhotorealData, frame: Frame, atlas: Texture, lodAt: readonly [number, number] = [95, 260], onRefine?: () => void,
  overPath?: (e: number, n: number, z: number) => boolean): FoliageLayer {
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
  const addTile = (li: number, t: number, view: DataView) => {
    const level = meta.foliage[li]!;
    const nSrc = level.tileCounts[t]!;
    // Near level: two smaller cards per voxel for a finer, denser leaf texture.
    const dup = li === 0 ? 2 : 1;
    const n = nSrc * dup;
    const pos = new Float32Array(n * 3);
    const param = new Uint8Array(n * 4);
    const nrm = new Int8Array(n * 3);
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    let count = 0;
    let seed = (t * 7919 + li * 104729) >>> 0;
    for (let i = 0; i < n; i += 1) {
      const copy = i % dup;
      const o = Math.floor(i / dup) * meta.foliageRecordBytes;
      const e = E0 + view.getUint16(o, true) / 50;
      const nn = N0 + view.getUint16(o + 2, true) / 50;
      const z = 100 + view.getUint16(o + 4, true) / 100;
      const x = e - frame.originE;
      const zz = frame.originN - nn;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const jx = copy ? ((seed >>> 8) & 255) / 255 - 0.5 : 0;
      const jy = copy ? ((seed >>> 16) & 255) / 255 - 0.5 : 0;
      const jz = copy ? ((seed >>> 4) & 255) / 255 - 0.5 : 0;
      if (overPath?.(e, nn, z)) continue;
      pos[count * 3] = x + jx * 0.6;
      pos[count * 3 + 1] = z + jy * 0.5;
      pos[count * 3 + 2] = zz + jz * 0.6;
      min.min(new Vector3(x, z, zz));
      max.max(new Vector3(x, z, zz));
      param[count * 4] = dup > 1 ? Math.round(view.getUint8(o + 6) * (copy ? 0.62 : 0.78)) : view.getUint8(o + 6);
      param[count * 4 + 1] = view.getUint8(o + 7);
      param[count * 4 + 2] = view.getUint8(o + 11);
      param[count * 4 + 3] = seed >>> 24;
      // Stored (east, north, up) → scene (x, y, z) = (east, up, −north).
      nrm[count * 3] = view.getInt8(o + 8);
      nrm[count * 3 + 1] = view.getInt8(o + 10);
      nrm[count * 3 + 2] = -view.getInt8(o + 9);
      count++;
    }
    if (!count) return;
    const geom = new InstancedBufferGeometry();
    geom.setAttribute('position', quad.position);
    geom.setAttribute('uv', quad.uv);
    geom.setAttribute('normal', quad.normal);
    geom.setIndex(quad.index);
    geom.setAttribute('instPos', new InstancedBufferAttribute(pos, 3));
    geom.setAttribute('instParam', new InstancedBufferAttribute(param, 4, true));
    geom.setAttribute('instNormal', new InstancedBufferAttribute(nrm, 3, true));
    geom.instanceCount = count;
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
    instances += count;
  };

  const base = data.nearTile ? meta.foliage[1]!.byteOffset : 0;
  meta.foliage.forEach((level, li) => {
    if (li === 0 && data.nearTile) return;
    let offset = level.byteOffset - base;
    level.tileCounts.forEach((count, t) => {
      const bytes = count * meta.foliageRecordBytes;
      if (count) addTile(li, t, new DataView(data.foliage, offset, bytes));
      offset += bytes;
    });
  });

  let disposed = false;
  const requested = new Set<number>();
  function refine(t: number) {
    const count = meta.foliage[0]!.tileCounts[t];
    if (!count || !data.nearTile || requested.has(t)) return;
    requested.add(t);
    void data.nearTile(t).then((bytes) => {
      if (disposed || bytes.byteLength !== count * meta.foliageRecordBytes) return;
      addTile(0, t, new DataView(bytes));
      onRefine?.();
    }).catch(() => {
      // Keep the middle level if an optional tile fails. Retry on re-entry.
    });
  }

  const camPos = new Vector3();
  return {
    group,
    get instances() { return instances; },
    update(camera: Camera) {
      camera.getWorldPosition(camPos);
      for (const [t, list] of tiles.entries()) {
        let chosen = -1;
        const ref = list[1] ?? list.find(Boolean);
        if (ref) {
          const d = Math.hypot(camPos.x - ref.centre.x, (camPos.y - ref.centre.y) * 0.6, camPos.z - ref.centre.z);
          if (!list[0] && d < lodAt[0] + 15) refine(t);
          chosen = d < lodAt[0] ? 0 : d < lodAt[1] ? 1 : 2;
          while (chosen < list.length - 1 && !list[chosen]) chosen += 1;
        }
        list.forEach((lod, i) => {
          if (lod) lod.mesh.visible = i === chosen;
        });
      }
    },
    dispose() {
      disposed = true;
      group.traverse((o) => {
        if (o instanceof Mesh) o.geometry.dispose();
      });
      mat.dispose();
      depthMat.dispose();
    },
  };
}

/** Bark-textured trunks and limbs: tapered cylinders along each lidar wood segment. */
export function buildTrunks(data: PhotorealData, frame: Frame, bark: PbrSet): { mesh: InstancedMesh; dispose(): void } {
  const geom = new CylinderGeometry(0.62, 1, 1, 8, 1, true);
  geom.translate(0, 0.5, 0);
  const mat = new MeshStandardMaterial({ map: bark.color, normalMap: bark.normal, roughnessMap: bark.rough, color: new Color('#b9ab98') });
  const count = data.wood.length / 7;
  const mesh = new InstancedMesh(geom, mat, count);
  const m = new Matrix4();
  const a = new Vector3();
  const b = new Vector3();
  const dir = new Vector3();
  const up = new Vector3(0, 1, 0);
  const q = new Quaternion();
  const scale = new Vector3();
  for (let i = 0; i < count; i += 1) {
    const w = data.wood.subarray(i * 7, i * 7 + 7);
    a.set(E0 + w[0]! - frame.originE, w[2]!, frame.originN - (N0 + w[1]!));
    b.set(E0 + w[3]! - frame.originE, w[5]!, frame.originN - (N0 + w[4]!));
    dir.subVectors(b, a);
    const len = dir.length();
    q.setFromUnitVectors(up, dir.normalize());
    scale.set(w[6]!, len, w[6]!);
    m.compose(a, q, scale);
    mesh.setMatrixAt(i, m);
  }
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'photoreal-trunks';
  return {
    mesh,
    dispose() {
      mesh.dispose();
      geom.dispose();
      mat.dispose();
    },
  };
}

/** Coarse cards over the backdrop canopy, set on the drawn backdrop surface. */
export function buildAreaFoliage(buf: ArrayBuffer, frame: Frame, groundAt: (e: number, n: number) => number, mat: MeshStandardMaterial, depthMat: MeshDepthMaterial): Mesh<InstancedBufferGeometry, MeshStandardMaterial> {
  const AE0 = 263500;
  const AN0 = 1491250;
  const view = new DataView(buf);
  const records = buf.byteLength / 8;
  // Records sit on a 3 m grid: jitter each one and give small (scrub) crowns a second, smaller
  // card beside them so sparse brush reads as clumps instead of evenly spaced dots.
  const cap = records * 2;
  const pos = new Float32Array(cap * 3);
  const param = new Uint8Array(cap * 4);
  const nrm = new Int8Array(cap * 3);
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let n = 0;
  const emit = (e: number, nn: number, h: number, size: number, shade: number) => {
    pos[n * 3] = e - frame.originE;
    pos[n * 3 + 1] = groundAt(e, nn) + h;
    pos[n * 3 + 2] = frame.originN - nn;
    param[n * 4] = Math.min(255, Math.round(size * 20));
    param[n * 4 + 1] = shade;
    param[n * 4 + 2] = [0, 1, 3, 2][Math.floor(rnd() * 4)]!;
    param[n * 4 + 3] = Math.floor(rnd() * 256);
    nrm[n * 3 + 1] = 110;
    nrm[n * 3] = Math.floor(rnd() * 64) - 32;
    nrm[n * 3 + 2] = Math.floor(rnd() * 64) - 32;
    n += 1;
  };
  for (let i = 0; i < records; i += 1) {
    const o = i * 8;
    const e = AE0 + view.getUint16(o, true) / 20 + (rnd() - 0.5) * 1.6;
    const nn = AN0 + view.getUint16(o + 2, true) / 20 + (rnd() - 0.5) * 1.6;
    const h = view.getUint16(o + 4, true) / 100;
    const size = (view.getUint8(o + 6) / 10) * (0.8 + rnd() * 0.4);
    const shade = view.getUint8(o + 7);
    emit(e, nn, h, size, shade);
    if (size < 4.2 && rnd() < 0.75) {
      const a = rnd() * Math.PI * 2, r = 1.1 + rnd() * 0.8;
      emit(e + Math.cos(a) * r, nn + Math.sin(a) * r, h * (0.6 + rnd() * 0.3), size * (0.65 + rnd() * 0.25), Math.max(0, shade - 40));
    }
  }
  const geom = new InstancedBufferGeometry();
  geom.setAttribute('position', new Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  geom.setAttribute('uv', new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geom.setAttribute('normal', new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geom.setIndex([0, 1, 2, 0, 2, 3]);
  geom.setAttribute('instPos', new InstancedBufferAttribute(pos.subarray(0, n * 3), 3));
  geom.setAttribute('instParam', new InstancedBufferAttribute(param.subarray(0, n * 4), 4, true));
  geom.setAttribute('instNormal', new InstancedBufferAttribute(nrm.subarray(0, n * 3), 3, true));
  geom.instanceCount = n;
  geom.boundingSphere = new Sphere(new Vector3(0, 150, 0), 1400);
  const mesh = new Mesh(geom, mat);
  mesh.customDepthMaterial = depthMat;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'photoreal-area-foliage';
  return mesh;
}
