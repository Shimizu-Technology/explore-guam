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

/**
 * Bundled, deterministic procedural textures and materials for the Barrigada
 * Heights streetscape. Uses pure DataTexture arrays (no DOM canvas dependency
 * and zero outbound network requests) so Node unit tests and browser WebGL 2
 * share the exact same material setup.
 */

export interface TexturePair {
  readonly map: DataTexture;
  readonly bumpMap: DataTexture | null;
}

export type StreetQuality = 'full' | 'lite' | 'software';

export type StreetSurfaceMaterial = MeshStandardMaterial | MeshLambertMaterial;

export interface StreetMaterials {
  readonly terrainCorridor: StreetSurfaceMaterial;
  readonly terrainIllustrative: MeshLambertMaterial;
  readonly skirt: MeshLambertMaterial;
  readonly asphalt: StreetSurfaceMaterial;
  readonly kerb: StreetSurfaceMaterial;
  readonly paint: MeshLambertMaterial;
  readonly buildings: StreetSurfaceMaterial;
  readonly canopy: StreetSurfaceMaterial;
  readonly bark: StreetSurfaceMaterial;
  /** Constant UV sampling a neutral flat texel so outside-corridor buildings stay illustrative. */
  readonly concreteFlatUv: readonly [number, number];
  readonly materials: readonly Material[];
  readonly textures: readonly Texture[];
  dispose(): void;
}

/** Fast deterministic integer hash in [0, 1) for procedural texture synthesis. */
function hash(n: number): number {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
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
  const uu = u >= 0 && u < 1 ? u : ((u % 1) + 1) % 1;
  const vv = v >= 0 && v < 1 ? v : ((v % 1) + 1) % 1;
  const x = uu * period;
  const y = vv * periodV;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = x0 + 1 < period ? x0 + 1 : 0;
  const y1 = y0 + 1 < periodV ? y0 + 1 : 0;
  const tx = fade(x - x0);
  const ty = fade(y - y0);
  const s = seed * 1013;
  const y0k = y0 * 31337 + s;
  const y1k = y1 * 31337 + s;
  const x0k = x0 * 1619;
  const x1k = x1 * 1619;
  const a = hash(x0k + y0k) * (1 - tx) + hash(x1k + y0k) * tx;
  const b = hash(x0k + y1k) * (1 - tx) + hash(x1k + y1k) * tx;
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
function createConcretePixels(needBump: boolean): GeneratedPixels & { readonly flatUv: readonly [number, number] } {
  const size = 256;
  const albedo = new Uint8Array(size * size * 4);
  const bump = needBump ? new Uint8Array(size * size * 4) : null;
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

      if (bump) {
        const hVal = clampByte((0.5 + (grain - 0.5) * 0.52 + (fine - 0.5) * 0.28 - seam * 3.2 + pit * 3.0) * 255);
        bump[idx] = hVal;
        bump[idx + 1] = hVal;
        bump[idx + 2] = hVal;
        bump[idx + 3] = 255;
      }

      const dist = Math.abs(r - 242) + Math.abs(g - 241) + Math.abs(b - 239);
      if (dist < bestDist) {
        bestDist = dist;
        bestU = (x + 0.5) / size;
        bestV = (y + 0.5) / size;
      }
    }
  }

  return { albedo, bump, size, flatUv: [bestU, bestV] };
}

/**
 * Weathered Guam asphalt texture: dark bitumen matrix with fine crushed
 * coral-limestone aggregate flecks and subtle surface wear.
 * High-key normalized around ~0.82 so vertex colors control crown/edge blending.
 */
function createAsphaltPixels(needBump: boolean): GeneratedPixels {
  const size = 256;
  const albedo = new Uint8Array(size * size * 4);
  const bump = needBump ? new Uint8Array(size * size * 4) : null;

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

      if (bump) {
        const hVal = clampByte((0.5 + (pebble - 0.5) * 0.45 + (grit - 0.5) * 0.42 + coralFleck * 0.9 + darkPit) * 255);
        bump[idx] = hVal;
        bump[idx + 1] = hVal;
        bump[idx + 2] = hVal;
        bump[idx + 3] = 255;
      }
    }
  }

  return { albedo, bump, size };
}

/** Weathered poured-concrete kerb & gutter texture with subtle expansion joints. */
function createKerbPixels(needBump: boolean): GeneratedPixels {
  const size = 128;
  const albedo = new Uint8Array(size * size * 4);
  const bump = needBump ? new Uint8Array(size * size * 4) : null;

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

      if (bump) {
        const hVal = clampByte((0.52 + (grain - 0.5) * 0.45 + (grit - 0.5) * 0.25 - joint * 2.4) * 255);
        bump[idx] = hVal;
        bump[idx + 1] = hVal;
        bump[idx + 2] = hVal;
        bump[idx + 3] = 255;
      }
    }
  }

  return { albedo, bump, size };
}

/** Tropical roadside turf, grass tufts and warm red-brown soil flecks. */
function createGroundPixels(needBump: boolean): GeneratedPixels {
  const size = 256;
  const albedo = new Uint8Array(size * size * 4);
  const bump = needBump ? new Uint8Array(size * size * 4) : null;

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

      if (bump) {
        const hVal = clampByte((0.48 + (blades - 0.5) * 0.58 + (fine - 0.5) * 0.32 + (clumping - 0.5) * 0.18) * 255);
        bump[idx] = hVal;
        bump[idx + 1] = hVal;
        bump[idx + 2] = hVal;
        bump[idx + 3] = 255;
      }
    }
  }

  return { albedo, bump, size };
}

/**
 * Overlapping tropical leaf-cluster texture and height/bump map.
 * Stamps ~780 elliptical leaves with periodic wraparound so foliage surfaces
 * have crisp multi-tone leaf relief and recessed shadowed gaps at eye level.
 */
function createFoliagePixels(needBump: boolean): GeneratedPixels {
  const size = 256;
  const rBuf = new Float32Array(size * size);
  const gBuf = new Float32Array(size * size);
  const bBuf = new Float32Array(size * size);
  const hBuf = needBump ? new Float32Array(size * size) : null;

  // Deep shaded canopy interior base (inter-leaf shadow crevices).
  for (let i = 0; i < size * size; i += 1) {
    const x = i % size;
    const y = Math.floor(i / size);
    const n = tileFbm(x / size, y / size, 8, 2, 401);
    rBuf[i] = 0.42 + n * 0.14;
    gBuf[i] = 0.52 + n * 0.16;
    bBuf[i] = 0.36 + n * 0.11;
    if (hBuf) hBuf[i] = 0.14 + n * 0.14;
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
        if (hBuf) hBuf[idx] = Math.max(hBuf[idx]!, leafH * (0.68 + 0.32 * Math.sqrt(edge)) + vein * 0.4);
      }
    }
  }

  const albedo = new Uint8Array(size * size * 4);
  const bump = hBuf ? new Uint8Array(size * size * 4) : null;
  for (let i = 0; i < size * size; i += 1) {
    const idx = i * 4;
    albedo[idx] = clampByte(rBuf[i]! * 255);
    albedo[idx + 1] = clampByte(gBuf[i]! * 255);
    albedo[idx + 2] = clampByte(bBuf[i]! * 255);
    albedo[idx + 3] = 255;

    if (bump && hBuf) {
      const hVal = clampByte(hBuf[i]! * 255);
      bump[idx] = hVal;
      bump[idx + 1] = hVal;
      bump[idx + 2] = hVal;
      bump[idx + 3] = 255;
    }
  }

  return { albedo, bump, size };
}

/** Vertically fissured tropical bark texture for grounded canopy trunks. */
function createBarkPixels(needBump: boolean): GeneratedPixels {
  const size = 128;
  const albedo = new Uint8Array(size * size * 4);
  const bump = needBump ? new Uint8Array(size * size * 4) : null;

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

      if (bump) {
        const hVal = clampByte((0.5 + (ridge - 0.5) * 0.72 - furrow * 0.65 + (grain - 0.5) * 0.18) * 255);
        bump[idx] = hVal;
        bump[idx + 1] = hVal;
        bump[idx + 2] = hVal;
        bump[idx + 3] = 255;
      }
    }
  }

  return { albedo, bump, size };
}

interface GeneratedPixels {
  readonly albedo: Uint8Array;
  readonly bump: Uint8Array | null;
  readonly size: number;
}

interface CachedPixels {
  readonly albedo: Uint8Array;
  bump: Uint8Array | null;
  readonly size: number;
  readonly extra: object;
}

/**
 * The procedural pixels are deterministic, so they are generated once per page
 * and shared. Each call still returns new texture objects, so disposing one
 * street scene never affects another and repeat visits skip the generation.
 * Lite mode skips bump pixels until a full-quality scene requests them.
 */
const pixelCache = new Map<string, CachedPixels>();

function reusePixels<T extends GeneratedPixels>(
  key: string,
  anisotropy: number,
  needBump: boolean,
  build: (needBump: boolean) => T,
): TexturePair & Omit<T, keyof GeneratedPixels> {
  let cached = pixelCache.get(key);
  if (!cached) {
    const built = build(needBump);
    const { albedo, bump, size, ...extra } = built;
    cached = { albedo, bump, size, extra };
    pixelCache.set(key, cached);
  } else if (needBump && !cached.bump) {
    const built = build(true);
    cached.bump = built.bump;
  }
  return {
    ...(cached.extra as Omit<T, keyof GeneratedPixels>),
    map: makeTexture(cached.albedo, cached.size, true, anisotropy),
    bumpMap: needBump && cached.bump ? makeTexture(cached.bump, cached.size, false, anisotropy) : null,
  };
}

interface SurfaceParams {
  readonly map: DataTexture;
  readonly bumpMap: DataTexture | null;
  readonly bumpScale: number;
  readonly roughness: number;
  readonly side?: typeof DoubleSide;
  readonly depthWrite?: boolean;
  readonly polygonOffset?: boolean;
  readonly polygonOffsetFactor?: number;
  readonly polygonOffsetUnits?: number;
}

/**
 * Full mode (desktop hardware GPUs) uses MeshStandardMaterial with bump maps
 * for PBR micro-relief. Lite mode (touch hardware) keeps the same bundled
 * albedo textures on MeshLambertMaterial without bump maps. Software mode
 * omits textures and pixel generation altogether, falling back to plain
 * vertex-coloured MeshLambertMaterial surfaces.
 */
function makeSurfaceMaterial(lite: boolean, params: SurfaceParams): StreetSurfaceMaterial {
  const shared = {
    vertexColors: true,
    map: params.map,
    ...(params.side !== undefined ? { side: params.side } : {}),
    ...(params.depthWrite !== undefined ? { depthWrite: params.depthWrite } : {}),
    ...(params.polygonOffset !== undefined ? { polygonOffset: params.polygonOffset } : {}),
    ...(params.polygonOffsetFactor !== undefined ? { polygonOffsetFactor: params.polygonOffsetFactor } : {}),
    ...(params.polygonOffsetUnits !== undefined ? { polygonOffsetUnits: params.polygonOffsetUnits } : {}),
  };
  if (lite) return new MeshLambertMaterial(shared);
  return new MeshStandardMaterial({
    ...shared,
    bumpMap: params.bumpMap,
    bumpScale: params.bumpScale,
    roughness: params.roughness,
    metalness: 0.0,
  });
}

/** Builds street materials for `full` (desktop GPU), `lite` (touch GPU), or `software` (untextured fallback). */
export function createStreetMaterials(quality: StreetQuality = 'full'): StreetMaterials {
  const terrainIllustrative = new MeshLambertMaterial({
    vertexColors: true,
  });

  const skirt = new MeshLambertMaterial({
    color: '#8b7a5a',
    side: DoubleSide,
  });

  const paint = new MeshLambertMaterial({
    color: '#ebe4d0',
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
  });

  if (quality === 'software') {
    const terrainCorridor = new MeshLambertMaterial({ vertexColors: true });
    const kerb = new MeshLambertMaterial({
      vertexColors: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const asphalt = new MeshLambertMaterial({
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const buildings = new MeshLambertMaterial({ vertexColors: true });
    const canopy = new MeshLambertMaterial({ vertexColors: true });
    const bark = new MeshLambertMaterial({ vertexColors: true });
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
      concreteFlatUv: [0.5, 0.5],
      materials,
      textures: [],
      dispose() {
        for (const mat of materials) mat.dispose();
      },
    };
  }

  const lite = quality === 'lite';
  const anisotropy = lite ? 1 : 4;
  const needBump = !lite;
  const concrete = reusePixels('concrete', anisotropy, needBump, createConcretePixels);
  const asphaltTex = reusePixels('asphalt', anisotropy, needBump, createAsphaltPixels);
  const kerbTex = reusePixels('kerb', anisotropy, needBump, createKerbPixels);
  const groundTex = reusePixels('ground', anisotropy, needBump, createGroundPixels);
  const foliageTex = reusePixels('foliage', anisotropy, needBump, createFoliagePixels);
  // In lite mode, thin canopy trunks stay vertex-colored so they share the
  // existing instanced vegetation shader instead of compiling a dedicated one.
  const barkTex = lite ? null : reusePixels('bark', anisotropy, true, createBarkPixels);

  const terrainCorridor = makeSurfaceMaterial(lite, {
    map: groundTex.map,
    bumpMap: groundTex.bumpMap,
    bumpScale: 0.05,
    roughness: 0.94,
  });

  // Kerbs draw first without writing depth, so every road surface covers every
  // kerb where roads overlap at junctions and splits. Upward-wound triangles
  // let kerb and asphalt render FrontSide and share the main textured shader.
  const kerb = makeSurfaceMaterial(lite, {
    map: kerbTex.map,
    bumpMap: kerbTex.bumpMap,
    bumpScale: 0.035,
    roughness: 0.92,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const asphalt = makeSurfaceMaterial(lite, {
    map: asphaltTex.map,
    bumpMap: asphaltTex.bumpMap,
    bumpScale: 0.05,
    roughness: 0.88,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });

  const buildings = makeSurfaceMaterial(lite, {
    map: concrete.map,
    bumpMap: concrete.bumpMap,
    bumpScale: 0.045,
    roughness: 0.92,
  });

  const canopy = makeSurfaceMaterial(lite, {
    map: foliageTex.map,
    bumpMap: foliageTex.bumpMap,
    bumpScale: 0.16,
    roughness: 0.80,
  });

  const bark: StreetSurfaceMaterial = barkTex
    ? makeSurfaceMaterial(false, {
      map: barkTex.map,
      bumpMap: barkTex.bumpMap,
      bumpScale: 0.08,
      roughness: 0.94,
    })
    : new MeshLambertMaterial({
      vertexColors: true,
    });

  const textures: Texture[] = [
    concrete.map,
    asphaltTex.map,
    kerbTex.map,
    groundTex.map,
    foliageTex.map,
  ];
  if (barkTex) textures.push(barkTex.map);
  for (const bump of [
    concrete.bumpMap,
    asphaltTex.bumpMap,
    kerbTex.bumpMap,
    groundTex.bumpMap,
    foliageTex.bumpMap,
    barkTex?.bumpMap ?? null,
  ]) {
    if (bump) textures.push(bump);
  }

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
