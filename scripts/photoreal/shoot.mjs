#!/usr/bin/env node
/**
 * Renders photoreal frames on the local GPU for visual iteration (development only).
 *   node scripts/photoreal/shoot.mjs <outDir> [pose,pose] [--classic] [--w 1280 --h 800]
 */
/* global window */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';

const { values, positionals } = parseArgs({ options: { classic: { type: 'boolean' }, w: { type: 'string' }, h: { type: 'string' }, extra: { type: 'string' } }, allowPositionals: true });
const outDir = path.resolve(positionals[0] ?? 'test-results/photoreal');
const POSES = {
  start: { e: 264076, n: 1492191.8, heading: 101.1, pitch: -2 },
  lirioN: { e: 264430, n: 1492215, heading: 198, pitch: -2 },
  lirioM: { e: 264394, n: 1492102, heading: 195, pitch: -2 },
  lirioS: { e: 264348, n: 1491965, heading: 192, pitch: -2 },
  carinoso: { e: 264244, n: 1492222.4, heading: 95, pitch: -2 },
  floresS: { e: 264352, n: 1491980, heading: 285, pitch: -2 },
  aerialM: { e: 264400, n: 1492120, h: 42, heading: 195, pitch: -35 },
  aerialLow: { e: 264150, n: 1492150, h: 45, heading: 60, pitch: -25 },
  house124: { e: 264388, n: 1492200, heading: 80, pitch: 6 },
  houseAerial: { e: 264380, n: 1492190, h: 14, heading: 60, pitch: -20 },
  aerialHigh: { e: 264250, n: 1491600, h: 170, heading: 0, pitch: -28 },
};
const names = positionals[1] ? positionals[1].split(',') : Object.keys(POSES);
const port = Number(process.env.GUAM_TEST_PORT ?? 4193);
fs.mkdirSync(outDir, { recursive: true });
const server = await createServer({ server: { host: '127.0.0.1', port, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: Number(values.w ?? 1280), height: Number(values.h ?? 800) } });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('console:', m.text().slice(0, 400)); });
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  await page.route('**/*', (r) => (/^http:\/\/127\.0\.0\.1:/.test(r.request().url()) ? r.fallback() : r.abort('blockedbyclient')));
  for (const name of names) {
    const pose = POSES[name];
    if (!pose) throw new Error(`unknown pose ${name}`);
    const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(pose).map(([k, v]) => [k, String(v)])), quality: 'full', photoreal: values.classic ? '0' : '1', frames: '4' });
    if (values.extra) for (const kv of values.extra.split('&')) { const [k, v] = kv.split('='); qs.set(k, v); }
    await page.goto(`http://127.0.0.1:${port}/tests/visual/scenery.html?${qs}`);
    await page.waitForFunction(() => window.sceneryResult, null, { timeout: 180_000 });
    const r = await page.evaluate(() => window.sceneryResult);
    if (r.error) { console.log(name, 'ERROR', r.error); continue; }
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    const med = [...r.frameMs].sort((a, b) => a - b)[Math.floor(r.frameMs.length / 2)];
    console.log(name, `build ${Math.round(r.buildMs)} ms first ${Math.round(r.firstFrameMs)} ms median ${med.toFixed(1)} ms tris ${r.triangles} calls ${r.calls}`);
  }
} finally {
  await browser.close();
  await server.close();
}
