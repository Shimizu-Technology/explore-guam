#!/usr/bin/env node
/**
 * Renders the streetscape harness (tests/visual/scenery.html) in headless
 * Chromium on loopback and saves frames, for visual inspection and the
 * no-holes check at every sample edge. Local development only.
 *
 *   GUAM_TEST_PORT=4185 node scripts/render-scenery.mjs [outDir] [--gpu] [--only name,name]
 *
 * --quick renders only the desktop view at full quality.
 * --gpu asks Chromium for hardware graphics (ANGLE Metal on macOS); without it
 * headless Chromium uses SwiftShader software rendering.
 */
/* global window, document, Image -- used inside page.evaluate callbacks that run in the browser. */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';

const { values, positionals } = parseArgs({
  options: { gpu: { type: 'boolean' }, quick: { type: 'boolean' }, only: { type: 'string' } },
  allowPositionals: true,
});
if (positionals.length > 1) throw new Error('Supply at most one output directory.');
const outDir = path.resolve(positionals[0] ?? 'test-results/scenery');
const { gpu, quick } = values;
const only = values.only === undefined ? null : new Set(values.only.split(','));
const port = Number(process.env.GUAM_TEST_PORT ?? 4185);

const S = { e: 264076, n: 1492191.8 };
/** Poses: ground views at 1.6 m, aerial views and each edge from inside and from above with the hole check. */
export const POSES = [
  { name: 'start', e: S.e, n: S.n, heading: 101.1, pitch: -4 },
  { name: 'start-back', e: S.e, n: S.n, heading: 281.1, pitch: -2 },
  { name: 'junction-route16', e: 264030, n: 1492204.6, heading: 285, pitch: -4 },
  { name: 'junction-carinoso', e: 264244, n: 1492222.4, heading: 95, pitch: -3 },
  { name: 'junction-lirio', e: 264425, n: 1492275, heading: 75, pitch: -3 },
  { name: 'junction-flores-north', e: 264396, n: 1492110, heading: 195, pitch: -3 },
  { name: 'junction-flores-south', e: 264352, n: 1491980, heading: 195, pitch: -3 },
  { name: 'junction-s-sabana', e: 264336, n: 1491855, heading: 185, pitch: -3 },
  { name: 'lirio-north-street', e: 264430, n: 1492215, heading: 198, pitch: -3 },
  { name: 'lirio-north-aerial', e: 264435, n: 1492240, h: 42, heading: 198, pitch: -35 },
  { name: 'lirio-middle-street', e: 264394, n: 1492102, heading: 195, pitch: -3 },
  { name: 'lirio-middle-aerial', e: 264400, n: 1492120, h: 42, heading: 195, pitch: -35 },
  { name: 'lirio-south-street', e: 264348, n: 1491965, heading: 192, pitch: -3 },
  { name: 'lirio-south-aerial', e: 264345, n: 1491985, h: 42, heading: 192, pitch: -35 },
  // Look along both sides of the measured strip towards adjacent illustrative planting.
  { name: 'lirio-edge-east', e: 264438, n: 1492132, h: 21, heading: 199, pitch: -39 },
  { name: 'lirio-edge-west', e: 264364, n: 1492100, h: 21, heading: 199, pitch: -39 },
  { name: 'route16-split', e: 264040, n: 1492250, heading: 20, pitch: -3 },
  { name: 'aerial-sample', e: 264250, n: 1491600, h: 170, heading: 0, pitch: -28 },
  { name: 'aerial-low', e: 264150, n: 1492150, h: 45, heading: 60, pitch: -25 },
  { name: 'aerial-junction-route16', e: 264030, n: 1492204.6, h: 60, heading: 285, pitch: -50 },
  { name: 'edge-west', e: 264004, n: 1492157, heading: 270, pitch: -2 },
  { name: 'edge-east', e: 264496, n: 1492300, heading: 90, pitch: -2 },
  { name: 'edge-north', e: 264114, n: 1492496, heading: 0, pitch: -2 },
  { name: 'edge-south', e: 264250, n: 1491754, heading: 180, pitch: -2 },
  { name: 'holes-west', e: 264060, n: 1492125, h: 60, heading: 270, pitch: -35, holes: 1 },
  { name: 'holes-east', e: 264440, n: 1492125, h: 60, heading: 90, pitch: -35, holes: 1 },
  { name: 'holes-north', e: 264250, n: 1492440, h: 60, heading: 0, pitch: -35, holes: 1 },
  { name: 'holes-south', e: 264250, n: 1491810, h: 60, heading: 180, pitch: -35, holes: 1 },
  { name: 'holes-corner-sw', e: 264040, n: 1491790, h: 50, heading: 225, pitch: -40, holes: 1 },
  { name: 'holes-corner-se', e: 264460, n: 1491790, h: 50, heading: 135, pitch: -40, holes: 1 },
  { name: 'holes-corner-ne', e: 264460, n: 1492460, h: 50, heading: 45, pitch: -40, holes: 1 },
  { name: 'holes-corner-nw', e: 264040, n: 1492460, h: 50, heading: 315, pitch: -40, holes: 1 },
];

if (only) {
  for (const name of only) {
    if (!POSES.some(pose => pose.name === name)) throw new Error(`Unknown camera pose: ${name}`);
  }
}
fs.mkdirSync(outDir, { recursive: true });
const server = await createServer({ server: { host: '127.0.0.1', port, strictPort: true }, logLevel: 'error' });
const results = [];
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ args: gpu ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : [] });
  const viewports = [{ width: 1280, height: 800, tag: 'desktop-1280' }, { width: 390, height: 844, tag: 'mobile-390' }];
  for (const viewport of quick ? viewports.slice(0, 1) : viewports) {
    const context = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
    const page = await context.newPage();
    // Loopback only.
    await page.route('**/*', (route) => (/^http:\/\/127\.0\.0\.1:/.test(route.request().url()) ? route.fallback() : route.abort('blockedbyclient')));
    for (const quality of quick ? ['full'] : viewport.width < 500 ? ['lite', 'full'] : ['full', 'lite']) {
      for (const pose of POSES) {
        if (only && !only.has(pose.name)) continue;
        const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(pose).filter(([k]) => k !== 'name').map(([k, v]) => [k, String(v)])), quality });
        await page.goto(`http://127.0.0.1:${port}/tests/visual/scenery.html?${qs}`);
        await page.waitForFunction(() => window.sceneryResult, null, { timeout: 120_000 });
        const result = await page.evaluate(() => window.sceneryResult);
        if (result.error) throw new Error(`${pose.name}: ${result.error}`);
        const file = path.join(outDir, `${pose.name}-${quality}-${viewport.tag}.png`);
        const png = await page.screenshot({ path: file });
        let magenta = null;
        if (pose.holes) {
          // Count background pixels in the lower 60 % of the frame, below any horizon.
          magenta = await page.evaluate(async (b64) => {
            const img = new Image();
            img.src = `data:image/png;base64,${b64}`;
            await img.decode();
            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            const ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const y0 = Math.floor(img.height * 0.4);
            const d = ctx.getImageData(0, y0, img.width, img.height - y0).data;
            let count = 0;
            for (let i = 0; i < d.length; i += 4) if (d[i] > 240 && d[i + 1] < 20 && d[i + 2] > 240) count += 1;
            return count;
          }, png.toString('base64'));
        }
        const sorted = [...result.frameMs].sort((a, b) => a - b);
        results.push({ pose: pose.name, quality, viewport: viewport.tag, gpu: result.gpu, buildMs: Math.round(result.buildMs), firstFrameMs: Math.round(result.firstFrameMs), medianFrameMs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(1)), triangles: result.triangles, calls: result.calls, plants: result.plants, magenta });
        console.log(JSON.stringify(results.at(-1)));
      }
    }
    await context.close();
  }
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
fs.writeFileSync(path.join(outDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
const holes = results.filter((r) => r.magenta);
if (holes.length) {
  console.error('Background visible below the horizon:', holes.map((r) => `${r.pose}/${r.quality}/${r.viewport}: ${r.magenta}`).join(', '));
  process.exitCode = 1;
}
