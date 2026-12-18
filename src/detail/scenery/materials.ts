import {
  DataTexture,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshLambertMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  type Material,
  type Texture,
} from 'three';
import { hash } from './random';

/**
 * Bundled, deterministic procedural textures and materials for the Barrigada
 * Heights streetscape. Uses pure DataTexture arrays (no DOM canvas dependency
 * and zero outbound network requests) so Node unit tests and browser WebGL 2
 * share the exact same material setup.
 */

export interface TexturePair {
  readonly map: DataTexture;
  readonly bumpMap: DataTexture;
}

export interface StreetMaterials {
  readonly terrainCorridor: MeshStandardMaterial;
  readonly terrainIllustrative: MeshLambertMaterial;
  readonly skirt: MeshLambertMaterial;
  readonly asphalt: MeshStandardMaterial;
  readonly kerb: MeshStandardMaterial;
  readonly paint: MeshLambertMaterial;
  readonly buildings: MeshStandardMaterial;
  readonly canopy: MeshStandardMaterial;
  readonly bark: MeshStandardMaterial;
  /** Constant UV sampling a neutral flat texel so outside-corridor buildings stay illustrative. */
  readonly concreteFlatUv: readonly [number, number];
  readonly materials: readonly Material[];
  readonly textures: readonly Texture[];
  dispose(): void;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Seamless tileable 2D value noise on a lattice of `period × periodV` cells, in [0, 1].
 * Both periods must be whole numbers so the last row and column meet the first.
 * Stretch a pattern by giving v a smaller period, never by scaling v.
 */
function tileNoise(u: number, v: number, period: number, seed: number, periodV = period): number {
  const x = ((u % 1) + 1) % 1 * period;
  const y = ((v % 1) + 1) % 1 * periodV;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % periodV;
  const tx = fade(x - x0);
  const ty = fade(y - y0);
  const h = (ix: number, iy: number) => hash(ix * 1619 + iy * 31337 + seed * 1013);
  const a = h(x0, y0) * (1 - tx) + h(x1, y0) * tx;
  const b = h(x0, y1) * (1 - tx) + h(x1, y1) * tx;
  return a * (1 - ty) + b * ty;
}

/** Multi-octave seamless fBm noise in [0, 1]. */
function tileFbm(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number,
  basePeriodV = basePeriod,
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  let pv = basePeriodV;
  for (let o = 0; o < octaves; o += 1) {
    sum += tileNoise(u, v, p, seed + o * 53, pv) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
    pv *= 2;
  }
  return sum / norm;
}

function makeTexture(
  data: Uint8Array,
  size: number,
  srgb: boolean,
  anisotropy: number,
): DataTexture {
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Neutral poured concrete & tropical stucco texture for corridor buildings.
 * Centered near high-key off-white so vertex colors control the neutral palette
 * without arbitrary tinting. Returns the UV of a clean neutral texel for
 * outside-corridor illustrative buildings.
 */
function createConcreteTextures(anisotropy: number): TexturePair & { readonly flatUv: readonly [number, number] } {
  const size = 256;
  const albedo = new Uint8Array(size * size * 4);
  const bump = new Uint8Array(size * size * 4);
  let bestDist = Infinity;
  let bestU = 0.5;
  let bestV = 0.5;

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    // Subtle horizontal plaster / formwork variation.
    const band = Math.sin(v * Math.PI * 8) * 0.5 + 0.5;
    const seam = Math.exp(-Math.pow(((v * 4) % 1) * 18, 2)) * 0.025;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const macro = tileFbm(u, v, 4, 3, 11);
      const grain = tileFbm(u, v, 32, 3, 29);
      const fine = tileNoise(u, v, 128, 47);
      // Gentle vertical tropical rainwater weathering streaks.
      const streak = tileNoise(u, v, 16, 61, 4) * tileFbm(u, v, 8, 2, 73);
      const pit = fine < 0.08 ? -0.04 : 0;

      const shade = 0.945
        + (macro - 0.5) * 0.09
        + (grain - 0.5) * 0.085
        + (fine - 0.5) * 0.04
        + (band - 0.5) * 0.018
        - seam
        - Math.max(0, streak - 0.50) * 0.11
        + pit;

      // Subtle warm limestone-mineral neutrality.
      const r = clampByte(shade * 255);
      const g = clampByte((shade - 0.004 + (macro - 0.5) * 0.012) * 255);
      const b = clampByte((shade - 0.012 + (macro - 0.5) * 0.02) * 255);
      const idx = (y * size + x) * 4;
      albedo[idx] = r;
      albedo[idx + 1] = g;
      albedo[idx + 2] = b;
      albedo[idx + 3] = 255;

      const hVal = clampByte((0.5 + (grain - 0.5) * 0.52 + (fine - 0.5) * 0.28 - seam * 3.2 + pit * 3.0) * 255);
      bump[idx] = hVal;
      bump[idx + 1] = hVal;
      bump[idx + 2] = hVal;
      bump[idx + 3] = 255;

      const dist = Math.abs(r - 242) + Math.abs(g - 241) + Math.abs(b - 239);
      if (dist < bestDist) {
        bestDist = dist;
        bestU = (x + 0.5) / size;
        bestV = (y + 0.5) / size;
      }
    }
  }

  return {
    map: makeTexture(albedo, size, true, anisotropy),
    bumpMap: makeTexture(bump, size, false, anisotropy),
    flatUv: [bestU, bestV],
  };
}

/**
 * Weathered Guam asphalt texture: dark bitumen matrix with fine crushed
 * coral-limestone aggregate flecks and subtle surface wear.
 * High-key normalized around ~0.82 so vertex colors control crown/edge blending.
 */
function createAsphaltTextures(anisotropy: number): TexturePair {
  const size = 256;
  const albedo = new Uint8Array(size * size * 4);
  const bump = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const patch = tileFbm(u, v, 4, 3, 101);
      const med = tileFbm(u, v, 24, 2, 113);
      const pebble = tileNoise(u, v, 96, 127);
      const grit = hash(x * 733 + y * 1997 + 139);

      // Coral-limestone aggregate flecks embedded in dark asphalt.
      const coralFleck = grit > 0.87 ? 0.16 + (grit - 0.87) * 0.9 : 0;
      const darkPit = grit < 0.12 ? -0.11 : 0;
      const base = 0.78 + (patch - 0.5) * 0.14 + (med - 0.5) * 0.11 + (pebble - 0.5) * 0.08 + coralFleck + darkPit;

      const warm = coralFleck * 0.18;
      const r = clampByte((base + warm) * 255);
      const g = clampByte((base + warm * 0.7) * 255);
      const b = clampByte((base - warm * 0.25) * 255);
      const idx = (y * size + x) * 4;
      albedo[idx] = r;
      albedo[idx + 1] = g;
      albedo[idx + 2] = b;
      albedo[idx + 3] = 255;

      const hVal = clampByte((0.5 + (pebble - 0.5) * 0.45 + (grit - 0.5) * 0.42 + coralFleck * 0.9 + darkPit) * 255);
      bump[idx] = hVal;
      bump[idx + 1] = hVal;
      bump[idx + 2] = hVal;
      bump[idx + 3] = 255;
    }
  }

  return {
    map: makeTexture(albedo, size, true, anisotropy),
    bumpMap: makeTexture(bump, size, false, anisotropy),
  };
}

/** Weathered poured-concrete kerb & gutter texture with subtle expansion joints. */
function createKerbTextures(anisotropy: number): TexturePair {
  const size = 128;
  const albedo = new Uint8Array(size * size * 4);
  const bump = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const joint = Math.exp(-Math.pow(Math.min(v, 1 - v) * 32, 2)) * 0.14;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const blotch = tileFbm(u, v, 4, 3, 211);
      const grain = tileFbm(u, v, 24, 2, 223);
      const grit = hash(x * 419 + y * 977 + 229);
      const val = 0.88 + (blotch - 0.5) * 0.12 + (grain - 0.5) * 0.10 + (grit - 0.5) * 0.05 - joint;
      const idx = (y * size + x) * 4;
      albedo[idx] = clampByte((val + 0.01) * 255);
      albedo[idx + 1] = clampByte(val * 255);
      albedo[idx + 2] = clampByte((val - 0.025) * 255);
      albedo[idx + 3] = 255;

      const hVal = clampByte((0.52 + (grain - 0.5) * 0.45 + (grit - 0.5) * 0.25 - joint * 2.4) * 255);
      bump[idx] = hVal;
      bump[idx + 1] = hVal;
      bump[idx + 2] = hVal;
      bump[idx + 3] = 255;
    }
  }

  return {
    map: makeTexture(albedo, size, true, anisotropy),
    bumpMap: makeTexture(bump, size, false, anisotropy),
  };
}

/** Tropical roadside turf, grass tufts and warm red-brown soil flecks. */
function createGroundTextures(anisotropy: number): TexturePair {
  const size = 256;
  const albedo = new Uint8Array(size * size * 4);
  const bump = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const clumping = tileFbm(u, v, 6, 3, 307);
      const blades = tileFbm(u, v, 32, 3, 317);
      const fine = tileNoise(u, v, 128, 331);
      const thatch = Math.max(0, tileFbm(u, v, 12, 2, 347) - 0.58) * 0.35;

      const lum = 0.88 + (clumping - 0.5) * 0.16 + (blades - 0.5) * 0.18 + (fine - 0.5) * 0.09;
      // Subtle warm dry-grass thatch and shaded turf contrast, still driven by vertex colors.
      const r = clampByte((lum + thatch * 0.22 - (1 - clumping) * 0.04) * 255);
      const g = clampByte((lum + 0.02 + thatch * 0.08) * 255);
      const b = clampByte((lum - 0.05 - thatch * 0.14) * 255);
      const idx = (y * size + x) * 4;
      albedo[idx] = r;
      albedo[idx + 1] = g;
      albedo[idx + 2] = b;
      albedo[idx + 3] = 255;

      const hVal = clampByte((0.48 + (blades - 0.5) * 0.58 + (fine - 0.5) * 0.32 + (clumping - 0.5) * 0.18) * 255);
      bump[idx] = hVal;
      bump[idx + 1] = hVal;
      bump[idx + 2] = hVal;
      bump[idx + 3] = 255;
    }
  }

  return {
    map: makeTexture(albedo, size, true, anisotropy),
    bumpMap: makeTexture(bump, size, false, anisotropy),
  };
}

/**
 * Overlapping tropical leaf-cluster texture and height/bump map.
 * Stamps ~780 elliptical leaves with periodic wraparound so foliage surfaces
 * have crisp multi-tone leaf relief and recessed shadowed gaps at eye level.
 */
function createFoliageTextures(anisotropy: number): TexturePair {
  const size = 256;
  const rBuf = new Float32Array(size * size);
  const gBuf = new Float32Array(size * size);
  const bBuf = new Float32Array(size * size);
  const hBuf = new Float32Array(size * size);

  // Deep shaded canopy interior base (inter-leaf shadow crevices).
  for (let i = 0; i < size * size; i += 1) {
    const x = i % size;
    const y = Math.floor(i / size);
    const n = tileFbm(x / size, y / size, 8, 2, 401);
    rBuf[i] = 0.42 + n * 0.14;
    gBuf[i] = 0.52 + n * 0.16;
    bBuf[i] = 0.36 + n * 0.11;
    hBuf[i] = 0.14 + n * 0.14;
  }

  // Stamp layered leaves from deep shadow up to sunlit outer tips.
  const leafCount = 780;
  for (let i = 0; i < leafCount; i += 1) {
    const layer = i / leafCount;
    const cx = hash(i * 19 + 409) * size;
    const cy = hash(i * 37 + 419) * size;
    const rx = 5.5 + hash(i * 53 + 431) * 9.5;
    const ry = rx * (0.36 + hash(i * 71 + 439) * 0.24);
    const angle = hash(i * 89 + 449) * Math.PI * 2;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const warmShift = (hash(i * 107 + 461) - 0.5) * 0.14;
    const bright = 0.62 + layer * 0.46 + (hash(i * 131 + 467) - 0.5) * 0.14;
    const leafR = Math.min(1.0, bright * (0.86 + warmShift));
    const leafG = Math.min(1.0, bright * (0.98 + warmShift * 0.35));
    const leafB = Math.min(1.0, bright * (0.76 - warmShift * 0.45));
    const leafH = 0.32 + layer * 0.62;

    const bound = Math.ceil(rx) + 1;
    for (let dy = -bound; dy <= bound; dy += 1) {
      const py = (((Math.floor(cy) + dy) % size) + size) % size;
      for (let dx = -bound; dx <= bound; dx += 1) {
        const lx = dx * ca + dy * sa;
        const ly = -dx * sa + dy * ca;
        const d2 = (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry);
        if (d2 >= 1) continue;
        const px = (((Math.floor(cx) + dx) % size) + size) % size;
        const idx = py * size + px;
        // Soft edge + subtle central midrib vein highlight.
        const edge = 1 - d2;
        const vein = Math.exp(-Math.abs(ly) * 1.4) * 0.08 * edge;
        const tipLight = 0.92 + (lx / rx) * 0.10;
        const alpha = Math.min(1, edge * 2.4);
        rBuf[idx] = rBuf[idx]! * (1 - alpha) + Math.min(1, leafR * tipLight + vein) * alpha;
        gBuf[idx] = gBuf[idx]! * (1 - alpha) + Math.min(1, leafG * tipLight + vein) * alpha;
        bBuf[idx] = bBuf[idx]! * (1 - alpha) + Math.min(1, leafB * tipLight + vein * 0.6) * alpha;
        hBuf[idx] = Math.max(hBuf[idx]!, leafH * (0.68 + 0.32 * Math.sqrt(edge)) + vein * 0.4);
      }
    }
  }

  const albedo = new Uint8Array(size * size * 4);
  const bump = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    const idx = i * 4;
    albedo[idx] = clampByte(rBuf[i]! * 255);
    albedo[idx + 1] = clampByte(gBuf[i]! * 255);
    albedo[idx + 2] = clampByte(bBuf[i]! * 255);
    albedo[idx + 3] = 255;

    const hVal = clampByte(hBuf[i]! * 255);
    bump[idx] = hVal;
    bump[idx + 1] = hVal;
    bump[idx + 2] = hVal;
    bump[idx + 3] = 255;
  }

  return {
    map: makeTexture(albedo, size, true, anisotropy),
    bumpMap: makeTexture(bump, size, false, anisotropy),
  };
}

/** Vertically fissured tropical bark texture for grounded canopy trunks. */
function createBarkTextures(anisotropy: number): TexturePair {
  const size = 128;
  const albedo = new Uint8Array(size * size * 4);
  const bump = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      // Vertical bark ridges stretched along v.
      const ridge = tileFbm(u, v, 16, 3, 503, 4);
      const grain = tileNoise(u, v, 32, 521);
      const furrow = ridge < 0.42 ? (0.42 - ridge) * 1.4 : 0;
      const lichen = ridge > 0.68 && grain > 0.55 ? 0.10 : 0;
      const val = 0.78 + (ridge - 0.5) * 0.30 + (grain - 0.5) * 0.08 - furrow * 0.42 + lichen;
      const idx = (y * size + x) * 4;
      albedo[idx] = clampByte((val + 0.04) * 255);
      albedo[idx + 1] = clampByte((val + lichen * 0.4) * 255);
      albedo[idx + 2] = clampByte((val - 0.06) * 255);
      albedo[idx + 3] = 255;

      const hVal = clampByte((0.5 + (ridge - 0.5) * 0.72 - furrow * 0.65 + (grain - 0.5) * 0.18) * 255);
      bump[idx] = hVal;
      bump[idx + 1] = hVal;
      bump[idx + 2] = hVal;
      bump[idx + 3] = 255;
    }
  }

  return {
    map: makeTexture(albedo, size, true, anisotropy),
    bumpMap: makeTexture(bump, size, false, anisotropy),
  };
}

interface CachedPixels {
  readonly albedo: Uint8Array;
  readonly bump: Uint8Array;
  readonly size: number;
  readonly extra: object;
}

/**
 * The procedural pixels are deterministic, so they are generated once per page
 * and shared. Each call still returns new texture objects, so disposing one
 * street scene never affects another and repeat visits skip the generation.
 */
const pixelCache = new Map<string, CachedPixels>();

function reusePixels<T extends TexturePair>(key: string, anisotropy: number, build: (anisotropy: number) => T): T {
  const cached = pixelCache.get(key);
  if (!cached) {
    const built = build(anisotropy);
    const { map, bumpMap, ...extra } = built;
    pixelCache.set(key, {
      albedo: map.image.data as Uint8Array,
      bump: bumpMap.image.data as Uint8Array,
      size: map.image.width,
      extra,
    });
    return built;
  }
  return {
    ...cached.extra,
    map: makeTexture(cached.albedo, cached.size, true, anisotropy),
    bumpMap: makeTexture(cached.bump, cached.size, false, anisotropy),
  } as T;
}

/** Builds the full set of bundled procedural materials for full or lite quality. */
export function createStreetMaterials(lite: boolean): StreetMaterials {
  const anisotropy = lite ? 2 : 4;
  const concrete = reusePixels('concrete', anisotropy, createConcreteTextures);
  const asphaltTex = reusePixels('asphalt', anisotropy, createAsphaltTextures);
  const kerbTex = reusePixels('kerb', anisotropy, createKerbTextures);
  const groundTex = reusePixels('ground', anisotropy, createGroundTextures);
  const foliageTex = reusePixels('foliage', anisotropy, createFoliageTextures);
  const barkTex = reusePixels('bark', anisotropy, createBarkTextures);

  const terrainCorridor = new MeshStandardMaterial({
    vertexColors: true,
    map: groundTex.map,
    bumpMap: groundTex.bumpMap,
    bumpScale: lite ? 0.035 : 0.05,
    roughness: 0.94,
    metalness: 0.0,
  });

  const terrainIllustrative = new MeshLambertMaterial({
    vertexColors: true,
  });

  const skirt = new MeshLambertMaterial({
    color: '#8b7a5a',
    side: DoubleSide,
  });

  // Kerbs draw first without writing depth, so every road surface covers every
  // kerb where roads overlap at junctions and splits.
  const kerb = new MeshStandardMaterial({
    vertexColors: true,
    map: kerbTex.map,
    bumpMap: kerbTex.bumpMap,
    bumpScale: lite ? 0.025 : 0.035,
    roughness: 0.92,
    metalness: 0.0,
    side: DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const asphalt = new MeshStandardMaterial({
    vertexColors: true,
    map: asphaltTex.map,
    bumpMap: asphaltTex.bumpMap,
    bumpScale: lite ? 0.035 : 0.05,
    roughness: 0.88,
    metalness: 0.0,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });

  const paint = new MeshLambertMaterial({
    color: '#ebe4d0',
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
  });

  const buildings = new MeshStandardMaterial({
    vertexColors: true,
    map: concrete.map,
    bumpMap: concrete.bumpMap,
    bumpScale: lite ? 0.032 : 0.045,
    roughness: 0.92,
    metalness: 0.0,
  });

  const canopy = new MeshStandardMaterial({
    vertexColors: true,
    map: foliageTex.map,
    bumpMap: foliageTex.bumpMap,
    bumpScale: lite ? 0.12 : 0.16,
    roughness: 0.80,
    metalness: 0.0,
  });

  const bark = new MeshStandardMaterial({
    vertexColors: true,
    map: barkTex.map,
    bumpMap: barkTex.bumpMap,
    bumpScale: lite ? 0.06 : 0.08,
    roughness: 0.94,
    metalness: 0.0,
  });

  const textures: Texture[] = [
    concrete.map, concrete.bumpMap,
    asphaltTex.map, asphaltTex.bumpMap,
    kerbTex.map, kerbTex.bumpMap,
    groundTex.map, groundTex.bumpMap,
    foliageTex.map, foliageTex.bumpMap,
    barkTex.map, barkTex.bumpMap,
  ];

  const materials: Material[] = [
    terrainCorridor,
    terrainIllustrative,
    skirt,
    kerb,
    asphalt,
    paint,
    buildings,
    canopy,
    bark,
  ];

  return {
    terrainCorridor,
    terrainIllustrative,
    skirt,
    asphalt,
    kerb,
    paint,
    buildings,
    canopy,
    bark,
    concreteFlatUv: concrete.flatUv,
    materials,
    textures,
    dispose() {
      for (const tex of textures) tex.dispose();
      for (const mat of materials) mat.dispose();
    },
  };
}
