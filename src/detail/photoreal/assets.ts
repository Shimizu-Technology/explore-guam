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
}

export interface AreaBlock { e: number; n: number; a: number; hu: number; hv: number; top: number; g: number }

export interface PhotorealData {
  readonly areaFoliage: ArrayBuffer;
  readonly areaCover: Texture;
  readonly areaBlocks: readonly AreaBlock[];
  readonly meta: PhotorealMeta;
  readonly foliage: ArrayBuffer;
  readonly trunks: Float32Array;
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

export async function loadPhotorealData(signal?: AbortSignal): Promise<PhotorealData> {
  const [meta, foliage, trunks, cover, areaFoliage, areaCover, areaBlocks] = await Promise.all([
    fetch(`${BASE}data/meta.json`, { signal }).then((r) => r.json() as Promise<PhotorealMeta>),
    fetch(`${BASE}data/foliage.bin`, { signal }).then((r) => r.arrayBuffer()),
    fetch(`${BASE}data/trunks.bin`, { signal }).then((r) => r.arrayBuffer()),
    load(`${BASE}data/cover.png`, false, false),
    fetch(`${BASE}data/area_foliage.bin`, { signal }).then((r) => r.arrayBuffer()),
    load(`${BASE}data/area_cover.png`, false, false),
    fetch(`${BASE}data/area_blocks.json`, { signal }).then((r) => r.json() as Promise<AreaBlock[]>),
  ]);
  cover.anisotropy = 4;
  cover.flipY = true;
  return { meta, foliage, trunks: new Float32Array(trunks), cover, areaFoliage, areaCover, areaBlocks };
}

const pbrCache = new Map<TextureName, Promise<PbrSet>>();
export function loadPbr(name: TextureName): Promise<PbrSet> {
  let p = pbrCache.get(name);
  if (!p) {
    p = Promise.all([
      load(`${BASE}tex/${name}_color.jpg`, true),
      load(`${BASE}tex/${name}_normal.jpg`, false),
      load(`${BASE}tex/${name}_rough.jpg`, false),
    ]).then(([color, normal, rough]) => ({ color, normal, rough }));
    pbrCache.set(name, p);
  }
  return p;
}

export function loadLeafAtlas(): Promise<Texture> {
  return load(`${BASE}tex/leaves_atlas.png`, true, false);
}
