// Offline only. Sample the built triangles, independently of the grid evaluator.
import fs from 'node:fs';
import path from 'node:path';
import { Mesh, Ray, Vector3 } from 'three';
import { buildStreetScene } from '../../src/detail/streetScene';
import { loadShippedDetail } from '../unit/detailFixture';
import type { EN } from '../../src/detail/types';

interface Samples {
  digest: string;
  roofs: { key: string; ring: EN[]; positions: [number, number, number][] }[];
}

function externalPath(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to a path outside the checkout`);
  const real = fs.realpathSync(value);
  const relative = path.relative(fs.realpathSync('.'), real);
  if (!relative.startsWith('..' + path.sep)) throw new Error(`${name} must be outside the checkout`);
  return real;
}

const samples: Samples = JSON.parse(fs.readFileSync(externalPath('GUAM_HOLDOUT'), 'utf8'));
const out = externalPath('GUAM_SCORE_DIR');
const data = loadShippedDetail();
const { origin, buildings } = data.manifest;
const measured = new Map<string, number>();
buildings.forEach((b, i) => {
  if (b.roof?.status !== 'measured') return;
  const ring = JSON.stringify(b.ring);
  if (measured.has(ring)) throw new Error('Duplicate outline');
  measured.set(ring, i);
});

for (const quality of ['full', 'lite'] as const) {
  const view = buildStreetScene(data, { quality });
  try {
    const mesh = view.scene.getObjectByName('buildings');
    if (!(mesh instanceof Mesh) || mesh.geometry.index) throw new Error('Expected non-indexed building mesh');
    const position = mesh.geometry.getAttribute('position');
    const ray = new Ray(new Vector3(), new Vector3(0, -1, 0));
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3();
    const remaining = new Map(measured);
    const heights: Record<string, number[]> = Object.create(null);
    let count = 0;
    for (const row of samples.roofs) {
      const key = JSON.stringify(row.ring);
      const i = remaining.get(key);
      if (i === undefined || row.key in heights) throw new Error('Duplicate or unmatched sample outline');
      remaining.delete(key);
      const { start, count: size } = mesh.geometry.groups[i]!;
      heights[row.key] = row.positions.map(([e, n]) => {
        ray.origin.set(e - origin.e, 1000, origin.n - n);
        let y = -Infinity;
        for (let k = start; k < start + size; k += 3) {
          a.fromBufferAttribute(position, k);
          b.fromBufferAttribute(position, k + 1);
          c.fromBufferAttribute(position, k + 2);
          if (ray.intersectTriangle(a, b, c, true, hit)) y = Math.max(y, hit.y);
        }
        if (!Number.isFinite(y)) throw new Error('Missing rendered roof at a withheld position');
        count++;
        return y;
      });
    }
    if (remaining.size) throw new Error('Missing samples for measured outlines');
    fs.writeFileSync(path.join(out, `rendered-${quality}.json`),
      JSON.stringify({ holdoutDigest: samples.digest, heights }), { flag: 'wx', mode: 0o600 });
    console.log(quality, measured.size, 'roofs,', count, 'intersections');
  } finally {
    view.dispose();
  }
}
