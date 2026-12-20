import {
  BufferAttribute,
  CanvasTexture,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  FloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  Mesh,
  MeshStandardMaterial,
  NearestFilter,
  NoColorSpace,
  RedFormat,
  Vector2,
  type Camera,
  type Texture,
} from 'three';
import { LIRIO_ROAD_LABEL, type DetailBuilding, type DetailRoad, type EN } from '../types';
import type { PbrSet } from './assets';
import type { Frame } from './foliage';
import { LAWN_GLSL, NOISE_GLSL } from './surfaces';

/**
 * Near-camera grass: a world-locked grid of blade tufts that follows the camera. Each tuft is kept
 * or dropped on the GPU from a lawn-density map (lidar cover minus roads, kerbs, buildings and
 * paving) and sits on a height texture sampled from the drawn ground.
 */
export interface GrassLayer {
  readonly mesh: Mesh;
  update(camera: Camera): void;
  dispose(): void;
}

export interface GrassOptions {
  readonly bounds: { minE: number; maxE: number; minN: number; maxN: number };
  readonly groundAt: (e: number, n: number) => number;
  readonly roads: readonly DetailRoad[];
  readonly buildings: readonly DetailBuilding[];
  /** Extra no-grass polygons (driveway and carport slabs). */
  readonly pads?: readonly (readonly EN[])[];
  readonly radius?: number;
  readonly cell?: number;
}

const BLADES = 12;

function tuftGeometry(seed: number): { pos: number[]; tip: number[]; rand: number[]; idx: number[] } {
  let s = seed;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  const pos: number[] = [];
  const tip: number[] = [];
  const rand: number[] = [];
  const idx: number[] = [];
  for (let b = 0; b < BLADES; b += 1) {
    const ox = (rnd() - 0.5) * 0.26;
    const oz = (rnd() - 0.5) * 0.26;
    const face = rnd() * Math.PI * 2;
    const lean = 0.08 + rnd() * 0.22;
    const leanDir = rnd() * Math.PI * 2;
    const h = 0.55 + rnd() * 0.45;
    const w = 0.012 + rnd() * 0.01;
    const fx = Math.cos(face), fz = Math.sin(face);
    const lx = Math.cos(leanDir), lz = Math.sin(leanDir);
    const base = pos.length / 3;
    const br = rnd();
    // Three rows: base (2), middle (2), tip (1); bend grows with height squared.
    const rows: [number, number][] = [[0, w], [0.55, w * 0.75], [1, 0]];
    for (const [t, hw] of rows) {
      const bend = lean * t * t;
      const cx = ox + lx * bend, cz = oz + lz * bend;
      const y = h * t;
      if (hw > 0) {
        pos.push(cx - fx * hw, y, cz - fz * hw, cx + fx * hw, y, cz + fz * hw);
        tip.push(t, t);
        rand.push(br, br);
      } else {
        pos.push(cx, y, cz);
        tip.push(t);
        rand.push(br);
      }
    }
    idx.push(base, base + 1, base + 3, base, base + 3, base + 2, base + 2, base + 3, base + 4);
  }
  return { pos, tip, rand, idx };
}

/** Lawn density (R) and ground tone (G) at 0.5 m, rows north to south like the cover map. */
function densityCanvas(cover: Texture, o: GrassOptions): HTMLCanvasElement {
  const { minE, maxE, minN, maxN } = o.bounds;
  const res = 0.5;
  const W = Math.round((maxE - minE) / res);
  const H = Math.round((maxN - minN) / res);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  const px = (e: number, n: number): [number, number] => [(e - minE) / res, (maxN - n) / res];
  // Mask: white lawn, black wherever blades must not grow.
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.strokeStyle = '#000';
  g.fillStyle = '#000';
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const r of o.roads) {
    g.lineWidth = (r.width + (r.label === LIRIO_ROAD_LABEL ? 4 : 1.6)) / res;
    g.beginPath();
    r.path.forEach(([e, n], i) => (i ? g.lineTo(...px(e, n)) : g.moveTo(...px(e, n))));
    g.stroke();
  }
  g.lineWidth = 0.8 / res;
  for (const b of o.buildings) {
    g.beginPath();
    b.ring.forEach(([e, n], i) => (i ? g.lineTo(...px(e, n)) : g.moveTo(...px(e, n))));
    g.closePath();
    g.fill();
    g.stroke();
  }
  for (const pad of o.pads ?? []) {
    g.beginPath();
    pad.forEach(([e, n], i) => (i ? g.lineTo(...px(e, n)) : g.moveTo(...px(e, n))));
    g.closePath();
    g.fill();
  }
  const mask = g.getImageData(0, 0, W, H);
  // Cover map (same orientation: north row first).
  const cc = document.createElement('canvas');
  cc.width = W;
  cc.height = H;
  const c2 = cc.getContext('2d', { willReadFrequently: true })!;
  c2.drawImage(cover.image as CanvasImageSource, 0, 0, W, H);
  const cov = c2.getImageData(0, 0, W, H);
  const out = g.createImageData(W, H);
  for (let i = 0; i < W * H; i += 1) {
    const canopy = cov.data[i * 4]! / 255;
    const pave = cov.data[i * 4 + 1]! / 255;
    const shrub = cov.data[i * 4 + 3]! / 255;
    const m = mask.data[i * 4]! / 255;
    const d = m * (1 - Math.min(1, pave * 1.6)) * (1 - canopy * 0.75) * (1 - shrub * 0.3);
    out.data[i * 4] = Math.round(Math.max(0, d) * 255);
    out.data[i * 4 + 1] = cov.data[i * 4 + 2]!;
    out.data[i * 4 + 2] = 0;
    out.data[i * 4 + 3] = 255;
  }
  g.putImageData(out, 0, 0);
  return cv;
}

export function buildGrass(frame: Frame, cover: Texture, lawn: { grass: PbrSet; grass2: PbrSet }, o: GrassOptions): GrassLayer {
  const radius = o.radius ?? 18;
  const cell = o.cell ?? 0.25;
  const { minE, maxE, minN, maxN } = o.bounds;
  // Height grid at 1 m from the drawn ground.
  const hw = Math.round(maxE - minE) + 1;
  const hh = Math.round(maxN - minN) + 1;
  const hdata = new Float32Array(hw * hh);
  for (let j = 0; j < hh; j += 1) for (let i = 0; i < hw; i += 1) hdata[j * hw + i] = o.groundAt(minE + i, minN + j);
  const heightTex = new DataTexture(hdata, hw, hh, RedFormat, FloatType);
  heightTex.minFilter = heightTex.magFilter = NearestFilter;
  heightTex.needsUpdate = true;
  const densTex = new CanvasTexture(densityCanvas(cover, o));
  densTex.colorSpace = NoColorSpace;
  densTex.minFilter = densTex.magFilter = LinearFilter;
  densTex.generateMipmaps = false;

  const tuft = tuftGeometry(7);
  const geom = new InstancedBufferGeometry();
  geom.setAttribute('position', new Float32BufferAttribute(tuft.pos, 3));
  geom.setAttribute('prTip', new Float32BufferAttribute(tuft.tip, 1));
  geom.setAttribute('prRand', new Float32BufferAttribute(tuft.rand, 1));
  // Without a normal attribute three compiles the program flat-shaded (face normals from
  // derivatives), which lights each blade by its own facing; the shader supplies lawn normals.
  geom.setAttribute('normal', new Float32BufferAttribute(new Float32Array(tuft.pos.length).fill(0), 3));
  geom.setIndex(new BufferAttribute(new Uint16Array(tuft.idx), 1));
  const n = Math.ceil(radius / cell);
  const offs: number[] = [];
  for (let j = -n; j <= n; j += 1) for (let i = -n; i <= n; i += 1) if (i * i + j * j <= n * n) offs.push(i, j);
  geom.setAttribute('cellOff', new InstancedBufferAttribute(new Float32Array(offs), 2));
  geom.instanceCount = offs.length / 2;

  const uniforms = {
    prHeight: { value: heightTex },
    prDensity: { value: densTex },
    prCentre: { value: new Vector2() },
    prCell: { value: cell },
    prRadius: { value: radius },
    // Local (x, -z) → metres east/north of the grid origin.
    prOff: { value: new Vector2(frame.originE - minE, frame.originN - minN) },
    prSize: { value: new Vector2(maxE - minE, maxN - minN) },
    prHSize: { value: new Vector2(hw, hh) },
    tGrass: { value: lawn.grass.color },
    tGrass2: { value: lawn.grass2.color },
  };
  const mat = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0, side: DoubleSide });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D prHeight, prDensity;
        uniform vec2 prCentre, prOff, prSize, prHSize;
        uniform float prCell, prRadius;
        attribute vec2 cellOff;
        attribute float prTip;
        attribute float prRand;
        varying float vRand;
        varying vec2 vRootUv;
        varying float vTip;
        varying float vTone;
        float prH(vec2 g) {
          vec2 p = clamp(g, vec2(0.0), prHSize - 1.001);
          ivec2 i = ivec2(floor(p));
          vec2 f = fract(p);
          float a = texelFetch(prHeight, i, 0).r, b = texelFetch(prHeight, i + ivec2(1, 0), 0).r;
          float c = texelFetch(prHeight, i + ivec2(0, 1), 0).r, d = texelFetch(prHeight, i + ivec2(1, 1), 0).r;
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }`)
      .replace('#include <beginnormal_vertex>', `
        vec2 cellId = prCentre + cellOff;
        float h1 = fract(sin(dot(cellId, vec2(12.9898, 78.233))) * 43758.5453);
        float h2 = fract(sin(dot(cellId, vec2(39.3468, 11.135))) * 24634.6345);
        float h3 = fract(h1 * 13.7 + h2 * 7.1);
        vec2 root = (cellId + vec2(h1, h2)) * prCell;          // local x, z
        vec2 g = vec2(root.x + prOff.x, prOff.y - root.y);     // metres east, north of grid origin
        vec4 dens = texture2D(prDensity, g / prSize);
        float dist = length(root - cameraPosition.xz);
        float keep = step(h3, dens.r * 1.15) * smoothstep(prRadius, prRadius * 0.4, dist);
        keep *= step(0.0, g.x) * step(0.0, g.y) * step(g.x, prSize.x) * step(g.y, prSize.y);
        // Mostly mown lawn (6–14 cm) with taller weedy tufts in a few patches.
        float weedy = smoothstep(0.55, 0.8, fract(sin(dot(floor(root / 3.0), vec2(7.1, 3.3))) * 951.7));
        float tuftH = mix(0.06, 0.14, fract(h1 * 5.3)) * mix(1.0, 2.4, weedy * fract(h2 * 3.7)) * (0.7 + 0.5 * dens.r) * keep;
        float ang = h2 * 6.2831853;
        mat2 rot = mat2(cos(ang), sin(ang), -sin(ang), cos(ang));
        vec2 lat = rot * position.xz * (0.6 + 0.6 * fract(h3 * 3.1)) * step(0.0001, keep);
        vRootUv = vec2(root.x, -root.y);
        vTip = prTip;
        vRand = fract(prRand + h1 * 3.3);
        vTone = dens.g;
        // Lawn-like shading: mostly the ground normal, tilted a little by the blade.
        vec3 objectNormal = normalize(vec3(lat.x * 1.5, 1.0, lat.y * 1.5));
      `)
      .replace('#include <begin_vertex>', `
        vec3 transformed = vec3(root.x + lat.x, prH(g) - 0.04 + position.y * tuftH, root.y + lat.y);
      `)
      // Blade bases sit within centimetres of the terrain in the shadow map and self-shadow into
      // black specks: look shadows up from a little above the blade.
      .replace('#include <shadowmap_vertex>', `
        #if defined( USE_SHADOWMAP ) || ( defined( USE_SKINNING ) && defined( USE_SHADOWMAP ) )
          worldPosition.y += 0.15;
        #endif
        #include <shadowmap_vertex>
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D tGrass, tGrass2;
        varying vec2 vRootUv;
        varying float vTip;
        varying float vTone;
        varying float vRand;
        #define PR_LOD 4.5
        ${NOISE_GLSL}
        ${LAWN_GLSL}`)
      // Both blade faces take the up-facing lawn normal (no back-face flip to a dark underside).
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\n normal *= faceDirection;\n#endif')
      .replace('#include <map_fragment>', `
        vec3 lawnC = prLawn(vRootUv) * mix(0.82, 1.18, vTone);
        // Dark at the root (self-shadowed thatch), lighter and yellower toward the tips; each blade
        // a little different, a few dry straw-coloured ones.
        vec3 bladeC = lawnC * mix(0.55, 1.3, smoothstep(0.0, 0.9, vTip)) * mix(0.8, 1.2, vRand);
        bladeC = mix(bladeC, bladeC * vec3(1.35, 1.15, 0.6), step(0.86, vRand) * vTip);
        diffuseColor.rgb *= bladeC;
      `)
      // Matte blades: sun specular at grazing angles bleaches a lawn to a pale yellow.
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.directSpecular *= 0.3;');
  };
  mat.customProgramCacheKey = () => 'pr-grass';
  const mesh = new Mesh(geom, mat);
  mesh.name = 'photoreal-grass';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  // Blades stay out of the depth buffer so GTAO (which reads it) sees the smooth lawn instead of
  // thousands of sub-pixel blades it would turn into black speckle; drawn after the other opaques so
  // nothing behind them overdraws a blade.
  mat.depthWrite = false;
  mesh.renderOrder = 10;
  return {
    mesh,
    update(camera) {
      const { x, y, z } = camera.position;
      // Blades only matter near the ground; from the air the lawn texture carries it.
      mesh.visible = y - o.groundAt(x + frame.originE, frame.originN - z) < 30;
      uniforms.prCentre.value.set(Math.floor(x / cell), Math.floor(z / cell));
    },
    dispose() {
      geom.dispose();
      mat.dispose();
      heightTex.dispose();
      densTex.dispose();
    },
  };
}
