import { Color, MeshStandardMaterial, Vector2, type Texture, type WebGLProgramParametersWithUniforms } from 'three';
import type { PbrSet } from './assets';
import type { Frame } from './foliage';

/** Shared GLSL: world position varying and a world-space normal-map perturbation. */
const WORLD_VARYING_VS = /* glsl */ `
  #include <worldpos_vertex>
  vPrWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;

export const NOISE_GLSL = /* glsl */ `
  // Sine-free hash (Hoskins): fract(sin(large)) bands badly at kilometre-scale world coordinates.
  float prHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  // 1 where a feature of the given world period is resolved on screen, fading to 0 as it aliases.
  float prResolve(vec2 wuv, float period) { return clamp(1.5 - 1.5 * length(fwidth(wuv)) / period, 0.0, 1.0); }
  float prNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(prHash(i), prHash(i + vec2(1, 0)), u.x), mix(prHash(i + vec2(0, 1)), prHash(i + vec2(1, 1)), u.x), u.y);
  }
  float prFbm(vec2 p) { return prNoise(p) * 0.55 + prNoise(p * 2.1 + 3.7) * 0.3 + prNoise(p * 4.3 + 9.1) * 0.15; }
  // Anti-tiling: blend two rotated, offset samples by a low-frequency noise.
  // PR_LOD forces a blurred mip (for per-instance lookups, whose derivatives are zero).
  #ifdef PR_LOD
    #define prSample(t, uv) textureLod(t, uv, PR_LOD)
  #else
    #define prSample(t, uv) texture2D(t, uv)
  #endif
  vec4 prTex(sampler2D t, vec2 uv) {
    float k = prNoise(uv * 0.11);
    vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * uv + vec2(0.37, 0.71);
    return mix(prSample(t, uv), prSample(t, uv2), smoothstep(0.3, 0.7, k));
  }
  vec3 prNormal(vec3 n) { return n * 2.0 - 1.0; }
`;

/**
 * Lawn albedo shared by the ground splat and the grass blades (needs tGrass/tGrass2 and NOISE_GLSL):
 * two grass scans, sun-dried yellow patches, darker weedy clumps and mid-scale mowing unevenness.
 */
export const LAWN_GLSL = /* glsl */ `
  vec3 prLawn(vec2 wuv) {
    float macro = prFbm(wuv * 0.045);
    float macro2 = prFbm(wuv * 0.21 + 17.0);
    vec3 grass = mix(prTex(tGrass, wuv / 2.6).rgb, prTex(tGrass2, wuv / 3.1).rgb, smoothstep(0.35, 0.75, macro));
    grass = mix(grass, grass * vec3(1.22, 1.06, 0.66), smoothstep(0.5, 0.82, macro2) * 0.75);
    grass = mix(grass, grass * vec3(0.72, 0.86, 0.66), smoothstep(0.58, 0.8, prFbm(wuv * 0.13 + 5.0)) * 0.8 * prResolve(wuv, 3.0));
    grass *= mix(1.0, mix(0.84, 1.1, prNoise(wuv * 0.8 + 2.0)), prResolve(wuv, 1.2));
    // Yard-to-yard differences at ~40 m: some lawns watered and lush, others sun-dried straw.
    float lot = prFbm(wuv * 0.022 + 31.0);
    grass *= mix(vec3(1.32, 1.08, 0.55), vec3(0.82, 0.98, 0.88), smoothstep(0.28, 0.62, lot));
    // Worn, thin patches where the soil shows through.
    grass = mix(grass, grass * vec3(1.1, 0.92, 0.7) * 0.82, smoothstep(0.62, 0.82, prFbm(wuv * 0.09 + 11.0)) * 0.85);
    // Early dry season: lawns hold their green but go olive and straw-flecked, with a fine
    // mottle of seed heads, clover and bare thatch at the scale of a step.
    float gl = dot(grass, vec3(0.3, 0.59, 0.11));
    vec3 lawn = mix(vec3(gl), grass, 1.02) * vec3(0.97, 1.0, 0.84);
    float fleck = prNoise(wuv * 3.1 + 5.0) * prNoise(wuv * 0.7 + 2.0);
    lawn = mix(lawn, lawn * vec3(1.28, 1.12, 0.72), smoothstep(0.35, 0.6, fleck) * 0.55 * prResolve(wuv, 0.4));
    return lawn;
  }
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
      .replace('void main() {', `${LAWN_GLSL}\nvoid main() {`)
      .replace('#include <map_fragment>', `
        vec2 sampleEN = vec2(vPrWorld.x + prOrigin.x, prOrigin.y - vPrWorld.z);
        vec4 cov = texture2D(prCover, sampleEN / prSize);
        vec2 wuv = vec2(vPrWorld.x, -vPrWorld.z);
        float macro2 = prFbm(wuv * 0.21 + 17.0);
        vec3 grass = prLawn(wuv);
        vec3 litter = mix(prTex(tLitter, wuv / 2.2).rgb, prTex(tMoss, wuv / 2.8).rgb, 0.35 + 0.3 * macro2);
        vec3 dirt = prTex(tDirt, wuv / 2.4).rgb;
        vec3 conc = prTex(tConc, wuv / 3.5).rgb * vec3(0.93, 0.92, 0.89);
        // Litter only under closed canopy; scattered crowns in an open field stand in grass.
        prWCanopy = smoothstep(0.3, 0.8, cov.r);
        prWPave = smoothstep(0.25, 0.75, cov.g) * (1.0 - prWCanopy);
        prWShrub = cov.a;
        vec3 col = grass;
        col = mix(col, dirt, smoothstep(0.6, 0.95, macro2) * 0.35 * (1.0 - prWCanopy));
        // Rank weedy cover (tall grass, vines) where the lidar saw low vegetation.
        col = mix(col, col * vec3(0.7, 0.82, 0.6), smoothstep(0.2, 0.7, prWShrub) * 0.6 * (1.0 - prWCanopy));
        // Shaded understory between scattered crowns: darker, cooler grass.
        col = mix(col, col * vec3(0.66, 0.76, 0.6), smoothstep(0.06, 0.3, cov.r) * (1.0 - prWCanopy));
        col = mix(col, litter, prWCanopy);
        col = mix(col, conc, prWPave);
        col *= mix(0.82, 1.18, cov.b);
        diffuseColor.rgb *= col;
      `)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = mix(0.95, 0.72, prWPave);
      `)
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.directSpecular *= mix(0.3, 1.0, prWPave);')
      .replace('#include <normal_fragment_maps>', `
        {
          vec3 nG = prNormal(prTex(nGrass, wuv / 2.6).xyz);
          vec3 nL = prNormal(prTex(nLitter, wuv / 2.2).xyz);
          vec3 nC = prNormal(prTex(nConc, wuv / 3.5).xyz);
          vec3 tn = mix(mix(nG, nL, prWCanopy), nC, prWPave);
          vec3 wn = inverseTransformDirection(normal, viewMatrix);
          wn = normalize(wn + vec3(tn.x, 0.0, -tn.y) * 0.9 * prResolve(wuv, 0.6));
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }
      `);
  };
  mat.customProgramCacheKey = () => 'pr-ground';
  void frame;
  return mat;
}


/**
 * Lane-aware asphalt (needs the road geometry's prRoad attribute): polished wheel tracks, an oil
 * line down each lane, and sand and raveled aggregate along the edges. Faded out on end caps and
 * near road ends, where overlapping roads would fight over it.
 */
const ROAD_GLSL = /* glsl */ `
  {
    float hw = vPrRoad.y;
    float feat = step(0.5, hw) * smoothstep(hw + 0.5, hw + 3.0, vPrRoad.z);
    float ao = abs(vPrRoad.x);
    vec2 rp = vec2(vPrWorld.x, -vPrWorld.z);
    float wob = (prNoise(rp * 0.12 + 4.0) - 0.5) * 0.4;
    // Two lanes on roads over ~5 m, one centred lane otherwise.
    float dl = hw > 2.6 ? abs(ao - hw * 0.5 + wob) : abs(vPrRoad.x + wob);
    float track = (1.0 - smoothstep(0.1, 0.55, abs(dl - 0.78))) * feat;
    track *= mix(0.55, 1.0, prNoise(rp * 0.6 + 2.0));
    float oil = (1.0 - smoothstep(0.08, 0.38, dl)) * feat * smoothstep(0.35, 0.7, prFbm(rp * 0.5 + 7.0));
    prTrackW = track;
    diffuseColor.rgb *= 1.0 - 0.13 * track;
    diffuseColor.rgb *= 1.0 - 0.21 * oil;
    // Edge: wind-blown coral sand and loose aggregate, patchy, widest where the verge is bare.
    float edge = smoothstep(hw - 0.85, hw - 0.05, ao + 0.32 * (prNoise(rp * 2.3) - 0.5)) * step(0.5, hw);
    float sand = edge * smoothstep(0.3, 0.75, prFbm(rp * 0.35 + 13.0) + edge * 0.3);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.32, 1.24, 1.08), sand * 0.9);
    float grit = prHash(floor(rp * 22.0));
    diffuseColor.rgb *= 1.0 + (grit - 0.5) * 0.35 * edge * prResolve(rp, 0.05);
  }
`;

const KERB_GLSL = /* glsl */ `
  {
    float hw = vPrRoad.y;
    float ao = abs(vPrRoad.x);
    vec2 rp = vec2(vPrWorld.x, -vPrWorld.z);
    // Lawn creeping over the kerb's back edge, and soil caught along its foot.
    float creep = smoothstep(hw - 0.35, hw - 0.02, ao + (prFbm(rp * 1.7) - 0.5) * 0.3) * step(0.5, hw);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.2, 0.07), creep * 0.85);
    diffuseColor.rgb *= mix(1.0, 0.8, smoothstep(0.45, 0.8, prFbm(rp * 0.9 + 3.0)));
  }
`;

/** Asphalt wear: patch repairs, crack networks, oil and water stains (world-space, needs NOISE_GLSL). */
const WEAR_GLSL = /* glsl */ `
  {
    vec2 wp = vec2(vPrWorld.x, -vPrWorld.z);
    // Trench and pothole repairs: darker, newer rectangles on a rotated 7 m lattice.
    vec2 pr = mat2(0.95, -0.31, 0.31, 0.95) * wp / 7.0;
    vec2 ci = floor(pr), f = fract(pr);
    vec2 lo = vec2(prHash(ci + 3.1), prHash(ci + 5.7)) * 0.45;
    vec2 hi = lo + 0.22 + vec2(prHash(ci + 1.3), prHash(ci + 9.2)) * 0.35;
    float edgeSoft = 0.015 + 0.04 * prNoise(wp * 1.3);
    float inPatch = step(0.8, prHash(ci)) * smoothstep(lo.x - edgeSoft, lo.x, f.x) * (1.0 - smoothstep(hi.x, hi.x + edgeSoft, f.x))
      * smoothstep(lo.y - edgeSoft, lo.y, f.y) * (1.0 - smoothstep(hi.y, hi.y + edgeSoft, f.y));
    // Patches age too: most are only a little darker than the road around them.
    diffuseColor.rgb *= mix(1.0, mix(0.72, 0.9, prHash(ci + 7.7)), inPatch);
    // Crack network: thin Voronoi borders, clustered where the pavement is old.
    vec2 cp = (wp + vec2(prNoise(wp * 0.7), prNoise(wp * 0.7 + 9.0)) * 0.9) / 1.1;
    vec2 cc = floor(cp);
    float f1 = 9.0, f2 = 9.0;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 g = cc + vec2(i, j);
      vec2 o = g + vec2(prHash(g), prHash(g + 17.3));
      float d = length(cp - o);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
    }
    float crack = (1.0 - smoothstep(0.0, 0.03, f2 - f1)) * smoothstep(0.5, 0.75, prFbm(wp * 0.08 + 4.0)) * (1.0 - inPatch);
    crack *= smoothstep(0.35, 0.6, prNoise(wp * 2.3 + 1.7));
    diffuseColor.rgb *= 1.0 - 0.45 * crack;
    // Oil drips and dried water marks.
    diffuseColor.rgb *= mix(1.0, 0.82, smoothstep(0.62, 0.82, prFbm(wp * 0.45 + 11.0)));
    diffuseColor.rgb *= mix(1.0, 1.08, smoothstep(0.6, 0.85, prFbm(wp * 0.12 + 23.0)));
  }
`;

/** World-mapped PBR surface for roads, kerbs and terrain outside the lidar sample. */

export function worldMaterial(set: PbrSet, opts: { scale: number; tint?: string; normalStrength?: number; vertexColors?: boolean; vertexScale?: number; wear?: boolean; road?: 'asphalt' | 'kerb'; roughness?: number; key: string }): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: opts.tint ?? '#ffffff', roughness: opts.roughness ?? 1, metalness: 0, vertexColors: opts.vertexColors ?? false });
  if (opts.vertexScale) mat.color.multiplyScalar(opts.vertexScale);
  const uniforms = { tCol: { value: set.color }, tNrm: { value: set.normal }, tRgh: { value: set.rough } };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    addWorldVarying(shader);
    if (opts.road) {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 prRoad;\nvarying vec3 vPrRoad;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPrRoad = prRoad;');
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D tCol, tNrm, tRgh;${opts.road ? '\nvarying vec3 vPrRoad;' : ''}`)
      .replace('#include <map_fragment>', `
        vec2 wuv = vec2(vPrWorld.x, -vPrWorld.z) / ${opts.scale.toFixed(2)};
        float prTrackW = 0.0;
        diffuseColor.rgb *= prTex(tCol, wuv).rgb * mix(0.9, 1.1, prFbm(wuv * 0.3));
        ${opts.wear ? WEAR_GLSL : ''}
        ${opts.road === 'asphalt' ? ROAD_GLSL : opts.road === 'kerb' ? KERB_GLSL : ''}
      `)
      .replace('#include <roughnessmap_fragment>', `
        // Dry outdoor surfaces stay rough: the scan's roughness only modulates the top of the range.
        // Wheel tracks are polished a little smoother.
        float roughnessFactor = roughness * mix(0.82, 1.0, prTex(tRgh, wuv).g) * (1.0 - 0.18 * prTrackW);
      `)
      .replace('#include <normal_fragment_maps>', `
        {
          vec3 tn = prNormal(prTex(tNrm, wuv).xyz);
          vec3 wn = inverseTransformDirection(normal, viewMatrix);
          wn = normalize(wn + vec3(tn.x, 0.0, -tn.y) * ${(opts.normalStrength ?? 1).toFixed(2)} * prResolve(wuv * ${opts.scale.toFixed(2)}, 0.6));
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
export function buildingMaterial(plaster: PbrSet, roof: PbrSet, opts: { block?: boolean } = {}): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0, vertexColors: true });
  // Painted concrete-block (CMU) coursing for yard walls.
  if (opts.block) mat.defines = { PR_BLOCK: '' };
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
        #ifdef PR_BLOCK
        {
          // 16 x 8 inch blocks in running bond: mortar grooves and a slight tone per block.
          float along = wallUv.x * 2.4;
          float row = floor(vPrWorld.y / 0.2032);
          vec2 cell = vec2((along + mod(row, 2.0) * 0.2032) / 0.4064, vPrWorld.y / 0.2032);
          vec2 f = fract(cell);
          float d = min(min(f.x, 1.0 - f.x) * 0.4064, min(f.y, 1.0 - f.y) * 0.2032);
          float bres = prResolve(vec2(along, vPrWorld.y), 0.06);
          float mortar = 1.0 - smoothstep(0.004, 0.011, d);
          wallCol *= 1.0 - (0.22 * mortar + 0.06 * (prHash(floor(cell)) - 0.5)) * bres * (1.0 - prRoofW);
          // Yard walls weather harder than houses: blotchy grime and a dark splash band.
          wallCol *= mix(0.86, 1.0, smoothstep(0.25, 0.7, prFbm(vec2(along * 0.45, vPrWorld.y * 1.3) + 4.0)));
        }
        #endif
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
  mat.customProgramCacheKey = () => (opts.block ? 'pr-buildings-block' : 'pr-buildings');
  return mat;
}

export const SKY_HAZE = new Color('#bfd0de');

/**
 * Painted corrugated metal roofing (Guam's common pitched roof): trapezoidal ribs running down the
 * slope, faded chalky paint, rust-brown run-off streaks and dirt along the ribs' valleys.
 */
export function metalRoofMaterial(): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.35 });
  mat.onBeforeCompile = (shader) => {
    addWorldVarying(shader);
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `
      #include <normal_fragment_maps>
      {
        vec3 wn = inverseTransformDirection(normal, viewMatrix);
        float dl = length(wn.xz);
        if (dl > 0.04 && wn.y > 0.15) {
          vec2 down = wn.xz / dl;
          vec3 T = vec3(-down.y, 0.0, down.x);
          float s = dot(vPrWorld.xz, T.xz);
          float along = dot(vPrWorld.xz, down);
          const float P = 0.2;
          float x = fract(s / P);
          float res = prResolve(vec2(s, along), P * 0.3);
          // Trapezoid rib on [0, 0.28]: rising and falling flanks.
          float d = smoothstep(0.0, 0.03, x) * (1.0 - smoothstep(0.06, 0.09, x)) - smoothstep(0.19, 0.22, x) * (1.0 - smoothstep(0.25, 0.28, x));
          wn = normalize(wn - T * d * 0.9 * res);
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
          float valley = 1.0 - smoothstep(0.0, 0.3, abs(x - 0.64)) ;
          // Chalked, sun-faded paint in broad patches; rust-brown streaks running downhill.
          float fade = prFbm(vec2(s, along) * 0.35);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.75 + vec3(0.16, 0.15, 0.14), smoothstep(0.45, 0.85, fade) * 0.6);
          float streak = prNoise(vec2(s * 3.0, along * 0.18)) * prNoise(vec2(s * 0.7, 3.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.12, 0.07), smoothstep(0.3, 0.6, streak) * 0.35 * mix(0.4, 1.0, valley) * mix(0.5, 1.0, res));
          diffuseColor.rgb *= 1.0 - 0.12 * valley * res;
          roughnessFactor = mix(roughnessFactor, 0.85, smoothstep(0.4, 0.8, fade));
        }
      }
    `);
  };
  mat.customProgramCacheKey = () => 'pr-metal-roof';
  return mat;
}
