import { Color, MeshStandardMaterial, Vector2, type Texture, type WebGLProgramParametersWithUniforms } from 'three';
import type { PbrSet } from './assets';
import type { Frame } from './foliage';

/** Shared GLSL: world position varying and a world-space normal-map perturbation. */
const WORLD_VARYING_VS = /* glsl */ `
  #include <worldpos_vertex>
  vPrWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;

const NOISE_GLSL = /* glsl */ `
  float prHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float prNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(prHash(i), prHash(i + vec2(1, 0)), u.x), mix(prHash(i + vec2(0, 1)), prHash(i + vec2(1, 1)), u.x), u.y);
  }
  float prFbm(vec2 p) { return prNoise(p) * 0.55 + prNoise(p * 2.1 + 3.7) * 0.3 + prNoise(p * 4.3 + 9.1) * 0.15; }
  // Anti-tiling: blend two rotated, offset samples by a low-frequency noise.
  vec4 prTex(sampler2D t, vec2 uv) {
    float k = prNoise(uv * 0.11);
    vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * uv + vec2(0.37, 0.71);
    return mix(texture2D(t, uv), texture2D(t, uv2), smoothstep(0.3, 0.7, k));
  }
  vec3 prNormal(vec3 n) { return n * 2.0 - 1.0; }
`;

function addWorldVarying(shader: WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vPrWorld;')
    .replace('#include <worldpos_vertex>', WORLD_VARYING_VS);
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vPrWorld;\n${NOISE_GLSL}`);
}

/**
 * Ground splat: grass, forest-floor leaf litter, moss/dirt and smooth paving, weighted by the
 * lidar cover map (R canopy over the ground, G smooth paving, B ground tone, A shrubs).
 */
export interface CoverBounds { minE: number; minN: number; maxE: number; maxN: number }

export function groundMaterial(frame: Frame, cover: Texture, bounds: CoverBounds, t: Record<'grass' | 'grass2' | 'litter' | 'dirt' | 'concrete' | 'moss', PbrSet>): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: '#ffffff', roughness: 1, metalness: 0 });
  const uniforms = {
    prCover: { value: cover },
    prOrigin: { value: new Vector2(frame.originE - bounds.minE, frame.originN - bounds.minN) },
    prSize: { value: new Vector2(bounds.maxE - bounds.minE, bounds.maxN - bounds.minN) },
    tGrass: { value: t.grass.color }, tGrass2: { value: t.grass2.color }, tLitter: { value: t.litter.color },
    tDirt: { value: t.dirt.color }, tConc: { value: t.concrete.color }, tMoss: { value: t.moss.color },
    nGrass: { value: t.grass.normal }, nLitter: { value: t.litter.normal }, nConc: { value: t.concrete.normal },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    addWorldVarying(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D prCover, tGrass, tGrass2, tLitter, tDirt, tConc, tMoss, nGrass, nLitter, nConc;
        uniform vec2 prOrigin, prSize;
        float prWCanopy, prWPave, prWShrub;`)
      .replace('#include <map_fragment>', `
        vec2 sampleEN = vec2(vPrWorld.x + prOrigin.x, prOrigin.y - vPrWorld.z);
        vec4 cov = texture2D(prCover, sampleEN / prSize);
        vec2 wuv = vec2(vPrWorld.x, -vPrWorld.z);
        float macro = prFbm(wuv * 0.045);
        float macro2 = prFbm(wuv * 0.21 + 17.0);
        vec3 grass = mix(prTex(tGrass, wuv / 2.6).rgb, prTex(tGrass2, wuv / 3.1).rgb, smoothstep(0.35, 0.75, macro));
        // Sun-dried patches typical of Guam yards.
        grass = mix(grass, grass * vec3(1.18, 1.05, 0.72), smoothstep(0.55, 0.85, macro2) * 0.6);
        vec3 litter = mix(prTex(tLitter, wuv / 2.2).rgb, prTex(tMoss, wuv / 2.8).rgb, 0.35 + 0.3 * macro2);
        vec3 dirt = prTex(tDirt, wuv / 2.4).rgb;
        vec3 conc = prTex(tConc, wuv / 3.5).rgb * vec3(0.93, 0.92, 0.89);
        prWCanopy = smoothstep(0.12, 0.65, cov.r);
        prWPave = smoothstep(0.25, 0.75, cov.g) * (1.0 - prWCanopy);
        prWShrub = cov.a;
        vec3 col = grass;
        col = mix(col, dirt, smoothstep(0.6, 0.95, macro2) * 0.35 * (1.0 - prWCanopy));
        col = mix(col, litter, prWCanopy);
        col = mix(col, conc, prWPave);
        col *= mix(0.82, 1.18, cov.b);
        diffuseColor.rgb *= col;
      `)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = mix(0.95, 0.72, prWPave);
      `)
      .replace('#include <normal_fragment_maps>', `
        {
          vec3 nG = prNormal(prTex(nGrass, wuv / 2.6).xyz);
          vec3 nL = prNormal(prTex(nLitter, wuv / 2.2).xyz);
          vec3 nC = prNormal(prTex(nConc, wuv / 3.5).xyz);
          vec3 tn = mix(mix(nG, nL, prWCanopy), nC, prWPave);
          vec3 wn = inverseTransformDirection(normal, viewMatrix);
          wn = normalize(wn + vec3(tn.x, 0.0, -tn.y) * 0.9);
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }
      `);
  };
  mat.customProgramCacheKey = () => 'pr-ground';
  void frame;
  return mat;
}

/** World-mapped PBR surface for roads, kerbs and terrain outside the lidar sample. */
export function worldMaterial(set: PbrSet, opts: { scale: number; tint?: string; normalStrength?: number; vertexColors?: boolean; roughness?: number; key: string }): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: opts.tint ?? '#ffffff', roughness: opts.roughness ?? 1, metalness: 0, vertexColors: opts.vertexColors ?? false });
  const uniforms = { tCol: { value: set.color }, tNrm: { value: set.normal }, tRgh: { value: set.rough } };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    addWorldVarying(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tCol, tNrm, tRgh;')
      .replace('#include <map_fragment>', `
        vec2 wuv = vec2(vPrWorld.x, -vPrWorld.z) / ${opts.scale.toFixed(2)};
        diffuseColor.rgb *= prTex(tCol, wuv).rgb * mix(0.9, 1.1, prFbm(wuv * 0.3));
      `)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness * prTex(tRgh, wuv).g;
      `)
      .replace('#include <normal_fragment_maps>', `
        {
          vec3 tn = prNormal(prTex(tNrm, wuv).xyz);
          vec3 wn = inverseTransformDirection(normal, viewMatrix);
          wn = normalize(wn + vec3(tn.x, 0.0, -tn.y) * ${(opts.normalStrength ?? 1).toFixed(2)});
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }
      `);
  };
  mat.customProgramCacheKey = () => `pr-world-${opts.key}`;
  return mat;
}

/**
 * Buildings: triplanar painted plaster on walls and weathered concrete on roofs, tinted by the
 * existing per-vertex wall and roof colours; streaks of grime below roof edges.
 */
export function buildingMaterial(plaster: PbrSet, roof: PbrSet): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0, vertexColors: true });
  const uniforms = {
    tWall: { value: plaster.color }, nWall: { value: plaster.normal },
    tRoof: { value: roof.color }, nRoof: { value: roof.normal },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    addWorldVarying(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPrNormalW;\nattribute float prHag;\nvarying float vPrHag;\nattribute float prBelow;\nvarying float vPrBelow;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvPrNormalW = normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz);\nvPrHag = prHag;\nvPrBelow = prBelow;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tWall, nWall, tRoof, nRoof;\nvarying vec3 vPrNormalW;\nvarying float vPrHag;\nvarying float vPrBelow;\nfloat prRoofW;')
      .replace('#include <map_fragment>', `
        vec3 an = abs(vPrNormalW);
        prRoofW = smoothstep(0.55, 0.8, an.y);
        vec2 wallUv = (an.x > an.z ? vec2(-vPrWorld.z, vPrWorld.y) : vec2(vPrWorld.x, vPrWorld.y)) / 2.4;
        vec2 roofUv = vec2(vPrWorld.x, -vPrWorld.z) / 4.0;
        vec3 wall = texture2D(tWall, wallUv).rgb;
        // Plaster texture as luminance detail so painted vertex colours stay true.
        float wl = dot(wall, vec3(0.333));
        vec3 wallCol = vec3(mix(0.82, 1.08, smoothstep(0.55, 0.9, wl)));
        // Rain streaks and grime: darker towards the base and in vertical streaks.
        float streak = prNoise(vec2(wallUv.x * 6.0, vPrWorld.y * 0.15)) * prNoise(vec2(wallUv.x * 1.3, 0.0));
        wallCol *= 1.0 - 0.18 * streak;
        // Soil splash and mildew near the ground, typical of tropical concrete.
        wallCol *= mix(0.62, 1.0, smoothstep(0.05, 0.9, vPrHag));
        wallCol *= mix(vec3(0.86, 0.88, 0.82), vec3(1.0), smoothstep(0.0, 1.6, vPrHag));
        // Mildew streaks running down from the slab edge: uneven columns that fade with depth.
        float cols = prNoise(vec2(wallUv.x * 9.0, 0.5)) * prNoise(vec2(wallUv.x * 2.3, 7.0));
        float run = exp(-max(vPrBelow, 0.0) / mix(0.4, 2.2, prNoise(vec2(wallUv.x * 3.1, 2.0))));
        wallCol *= 1.0 - 0.42 * smoothstep(0.15, 0.6, cols) * run * (1.0 - prRoofW);
        wallCol *= mix(vec3(0.92, 0.94, 0.9), vec3(1.0), 1.0 - run * 0.5);
        float rl = dot(texture2D(tRoof, roofUv).rgb, vec3(0.333));
        vec3 roofCol = vec3(mix(0.7, 1.08, smoothstep(0.15, 0.6, rl)));
        // Weathered coating: dark mildew patches and ponding stains on flat slabs.
        roofCol *= mix(0.72, 1.0, smoothstep(0.25, 0.6, prFbm(roofUv * 0.7 + 3.0)));
        diffuseColor.rgb *= mix(wallCol, roofCol, prRoofW);
      `)
      .replace('#include <normal_fragment_maps>', `
        {
          vec3 tn = mix(prNormal(texture2D(nWall, wallUv).xyz), prNormal(texture2D(nRoof, roofUv).xyz), prRoofW);
          vec3 wn = inverseTransformDirection(normal, viewMatrix);
          vec3 tA = normalize(abs(wn.y) > 0.6 ? vec3(1.0, 0.0, 0.0) : cross(vec3(0.0, 1.0, 0.0), wn));
          vec3 bA = cross(wn, tA);
          wn = normalize(wn + (tA * tn.x + bA * tn.y) * 0.6);
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }
      `);
  };
  mat.customProgramCacheKey = () => 'pr-buildings';
  return mat;
}

export const SKY_HAZE = new Color('#bfd0de');
