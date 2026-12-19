/**
 * Development-only render harness for the streetscape (never built or shipped).
 * Renders buildStreetScene from a pose in the URL so scripts/render-scenery.mjs
 * can inspect real frames: ground views, aerial views and every sample edge.
 *
 * Query: e, n (EPSG:8693), h (metres above the drawn ground), heading, pitch
 * (degrees), quality (full | lite), holes=1 (magenta background, no sky or fog).
 */
import { Color, PerspectiveCamera, WebGLRenderer, PCFShadowMap } from 'three';
import { fetchDetailDataset, sampleGrid } from '../../src/detail/detailData';
import { buildStreetScene } from '../../src/detail/streetScene';
import { epsg8693ToLocal } from '../../src/graphics/threeRenderer';
import { rendererName } from '../../src/graphics/webgl2';
import { attachPhotoreal } from '../../src/detail/photoreal';

declare global {
  interface Window {
    sceneryResult?: { gpu: string; buildMs: number; firstFrameMs: number; frameMs: number[]; triangles: number; calls: number; plants: number; error?: string };
  }
}

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
  const dataset = await fetchDetailDataset(new AbortController().signal, () => {});
  const t0 = performance.now();
  const street = buildStreetScene(dataset, { quality: q.get('quality') === 'lite' ? 'lite' : 'full' });
  const buildMs = performance.now() - t0;
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  const renderer = new WebGLRenderer({ canvas, antialias: q.get('quality') !== 'lite' });
  renderer.setPixelRatio(1);
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.shadowMap.enabled = q.get('shadows') !== '0';
  renderer.shadowMap.type = PCFShadowMap;
  if (q.get('holes') === '1') {
    street.scene.background = new Color('#ff00ff');
    street.scene.fog = null;
    street.sky.visible = false;
  }
  const { origin, bounds } = dataset.manifest;
  const e = num('e', dataset.manifest.start.e);
  const n = num('n', dataset.manifest.start.n);
  const ground = sampleGrid(dataset.ground, Math.min(bounds.maxE, Math.max(bounds.minE, e)), Math.min(bounds.maxN, Math.max(bounds.minN, n)));
  const [x, y, z] = epsg8693ToLocal(e, n, ground + num('h', 1.6), { originE: origin.e, originN: origin.n });
  const camera = new PerspectiveCamera(num('fov', innerWidth < innerHeight ? 72 : 62), innerWidth / innerHeight, 0.1, 3000);
  camera.rotation.order = 'YXZ';
  camera.position.set(x, y, z);
  camera.rotation.set((num('pitch', -4) * Math.PI) / 180, (-num('heading', dataset.manifest.start.heading) * Math.PI) / 180, 0);
  street.sky.position.set(x, 0, z);
  const photoreal = q.get('photoreal') === '1'
    ? attachPhotoreal(street.scene, renderer, dataset, { lite: q.get('quality') === 'lite', direct: q.get('post') === '0', tune: Object.fromEntries([...q.entries()].filter(([k]) => k.startsWith('t_')).map(([k, v]) => [k.slice(2), Number(v)])) })
    : null;
  if (photoreal) {
    await photoreal.ready;
    photoreal.resize(innerWidth, innerHeight, 1);
  }
  // Debug: hide named objects (comma list) to isolate artefacts.
  for (const name of (q.get('hide') ?? '').split(',').filter(Boolean)) street.scene.traverse((o) => { if (o.name === name) o.visible = false; });
  if (q.get('names') === '1') {
    const names: string[] = [];
    street.scene.traverse((o) => { if (o.name && o.visible) names.push(`${o.name}:${o.type}`); });
    console.warn('scene objects', names.join(' '));
  }
  const draw = () => (photoreal ? photoreal.render(camera) : renderer.render(street.scene, camera));
  camera.updateMatrixWorld();
  const t1 = performance.now();
  draw();
  renderer.getContext().finish();
  const firstFrameMs = performance.now() - t1;
  const frameMs: number[] = [];
  for (let i = 0; i < num('frames', 6); i += 1) {
    camera.rotation.y += 0.002;
    camera.updateMatrixWorld();
    const t = performance.now();
    draw();
    renderer.getContext().finish();
    frameMs.push(performance.now() - t);
  }
  camera.rotation.set((num('pitch', -4) * Math.PI) / 180, (-num('heading', dataset.manifest.start.heading) * Math.PI) / 180, 0);
  camera.updateMatrixWorld();
  draw();
  (window as unknown as { __dbg: unknown }).__dbg = { street, renderer, camera };
  window.sceneryResult = {
    gpu: rendererName(renderer.getContext()),
    buildMs,
    firstFrameMs,
    frameMs,
    triangles: renderer.info.render.triangles,
    calls: renderer.info.render.calls,
    plants: street.plants.length,
  };
}

main().catch((error: unknown) => {
  window.sceneryResult = { gpu: '', buildMs: 0, firstFrameMs: 0, frameMs: [], triangles: 0, calls: 0, plants: 0, error: String(error) };
});
