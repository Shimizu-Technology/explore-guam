/// <reference types="vite/client" />
import { LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture, TextureLoader, ClampToEdgeWrapping } from 'three';

/** Lidar-derived photoreal layer (scripts/photoreal/prepare.py). */
export interface PhotorealMeta {
  readonly version: number;
  readonly bounds: { minE: number; maxE: number; minN: number; maxN: number };
  readonly res: number;
  readonly tile: number;
  readonly tilesE: number;
  readonly tilesN: number;
  readonly foliageRecordBytes: number;
  readonly foliage: readonly { count: number; tileCounts: number[]; size: number; byteOffset: number }[];
  readonly trunks: number;
  readonly wood: number;
}

export interface AreaBlock { e: number; n: number; a: number; hu: number; hv: number; top: number; g: number }

export interface PhotorealData {
  readonly areaFoliage: ArrayBuffer;
  readonly areaCover: Texture;
  readonly areaBlocks: readonly AreaBlock[];
  readonly meta: PhotorealMeta;
  readonly foliage: ArrayBuffer;
  readonly nearTile?: (id: number) => Promise<ArrayBuffer>;
  /** Trunk and limb segments [e0-E0, n0-N0, z0, e1-E0, n1-N0, z1, r0]. */
  readonly wood: Float32Array;
  readonly cover: Texture;
}

export type PbrSet = { color: Texture; normal: Texture; rough: Texture };
export type TextureName =
  | 'grass' | 'grass2' | 'litter' | 'moss' | 'dirt' | 'asphalt' | 'asphalt2' | 'concrete' | 'plaster' | 'bark' | 'roof' | 'metal';

const BASE = '/photoreal/';
const loader = new TextureLoader();

function load(url: string, srgb: boolean, repeat = true): Promise<Texture> {
  return new Promise((resolve, reject) => {
    loader.load(url, (tex) => {
      tex.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
      tex.wrapS = tex.wrapT = repeat ? RepeatWrapping : ClampToEdgeWrapping;
      tex.minFilter = LinearMipmapLinearFilter;
      tex.magFilter = LinearFilter;
      tex.anisotropy = 8;
      resolve(tex);
    }, undefined, reject);
  });
}

export async function fetchAsset(file: string, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(`${BASE}data/${file}`, { signal });
  if (!response.ok) throw new Error('Street asset unavailable');
  return response;
}

export async function loadPhotorealData(signal?: AbortSignal): Promise<PhotorealData> {
  const buffer = (file: string) => fetchAsset(file, signal).then((r) => r.arrayBuffer());
  const tiled = import.meta.env.PROD;
  const [meta, foliage, wood, cover, areaFoliage, areaCover, areaBlocks] = await Promise.all([
    fetchAsset('meta.json', signal).then((r) => r.json() as Promise<PhotorealMeta>),
    buffer(tiled ? 'canopy.bin' : 'foliage.bin'),
    buffer('wood.bin'),
    load(`${BASE}data/cover.png`, false, false),
    buffer('area_foliage.bin'),
    load(`${BASE}data/area_cover.png`, false, false),
    fetchAsset('area_blocks.json', signal).then((r) => r.json() as Promise<AreaBlock[]>),
  ]);
  let offset = 0;
  for (const level of meta.foliage) {
    if (level.byteOffset !== offset || level.tileCounts.length !== meta.tilesE * meta.tilesN ||
        level.tileCounts.some(n => !Number.isSafeInteger(n) || n < 0) ||
        level.tileCounts.reduce((a, b) => a + b, 0) !== level.count) throw new Error('Invalid foliage level');
    offset += level.count * meta.foliageRecordBytes;
  }
  if (meta.foliage.length !== 3 || meta.foliageRecordBytes !== 12 ||
      foliage.byteLength !== offset - (tiled ? meta.foliage[1]!.byteOffset : 0) ||
      wood.byteLength !== meta.wood * 28 || areaFoliage.byteLength % 8 || !Array.isArray(areaBlocks)) {
    throw new Error('Incomplete street data');
  }
  const nearTile = tiled ? (id: number) => buffer(`near/${id}.bin`) : undefined;
  cover.anisotropy = 4;
  cover.flipY = true;
  return { meta, foliage, nearTile, wood: new Float32Array(wood), cover, areaFoliage, areaCover, areaBlocks };
}

const pbrCache = new Map<TextureName, Promise<PbrSet>>();
export function loadPbr(name: TextureName): Promise<PbrSet> {
  let p = pbrCache.get(name);
  if (!p) {
    // Composite terrain only samples colour from the secondary ground layers.
    const color = load(`${BASE}tex/${name}_color.jpg`, true);
    const normal = ['grass2', 'moss', 'dirt'].includes(name) ? color : load(`${BASE}tex/${name}_normal.jpg`, false);
    const rough = ['asphalt', 'concrete', 'bark'].includes(name) ? load(`${BASE}tex/${name}_rough.jpg`, false) : color;
    p = Promise.all([color, normal, rough]).then(([color, normal, rough]) => ({ color, normal, rough }));
    pbrCache.set(name, p);
    p.catch(() => pbrCache.delete(name));
  }
  return p;
}

export function loadLeafAtlas(): Promise<Texture> {
  return load(`${BASE}tex/leaves_atlas.png`, true, false);
}
