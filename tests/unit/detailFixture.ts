import fs from 'node:fs';
import path from 'node:path';
import { decodeGround } from '../../src/detail/detailData';
import type { DetailDataset, DetailManifest } from '../../src/detail/types';

export const manifestPath = path.resolve(process.cwd(), 'public/data/barrigada-detail.json');
export const groundPath = path.resolve(process.cwd(), 'public/data/barrigada-ground.bin');

export function readManifestJson(): DetailManifest {
  return JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as DetailManifest;
}

export function readGroundBuffer(): ArrayBuffer {
  const buf = fs.readFileSync(groundPath);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

let cached: DetailDataset | null = null;

export function loadShippedDetail(): DetailDataset {
  if (cached) return cached;
  const manifest = readManifestJson();
  const buffer = readGroundBuffer();
  const { ground, backdrop } = decodeGround(manifest, buffer);
  cached = { manifest, ground, backdrop, bytes: fs.statSync(manifestPath).size + buffer.byteLength };
  return cached;
}
