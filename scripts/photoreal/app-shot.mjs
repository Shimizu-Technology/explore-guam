#!/usr/bin/env node
/**
 * Opens the real app on the local GPU, enters Barrigada Heights street view, waits for the
 * photoreal layer and screenshots it, then walks forward and turns to measure frame pacing.
 *   node scripts/photoreal/app-shot.mjs <outDir> [--mobile] [--query "photoreal=1"]
 */
/* global window, document, requestAnimationFrame, KeyboardEvent */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { chromium, devices } from '@playwright/test';

const { values, positionals } = parseArgs({ options: { mobile: { type: 'boolean' }, query: { type: 'string' } }, allowPositionals: true });
const outDir = path.resolve(positionals[0] ?? 'test-results/photoreal-app');
fs.mkdirSync(outDir, { recursive: true });
const port = Number(process.env.GUAM_TEST_PORT ?? 4194);
const server = await createServer({ server: { host: '127.0.0.1', port, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
try {
  const ctx = await browser.newContext(values.mobile ? { ...devices['iPhone 13'] } : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('console:', m.text().slice(0, 300)); });
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  await page.route('**/*', (r) => (/^http:\/\/127\.0\.0\.1:/.test(r.request().url()) ? r.fallback() : r.abort('blockedbyclient')));
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:${port}/${values.query ? `?${values.query}` : ''}`);
  await page.getByTestId('island-3d-viewport').waitFor();
  const tap = async (id) => (values.mobile ? page.getByTestId(id).tap() : page.getByTestId(id).click());
  await tap('target-barrigada-heights');
  await tap('walk-btn');
  const street = page.getByTestId('street-view');
  await street.waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="street-view"]')?.getAttribute('data-rendered') === 'true', null, { timeout: 60_000 });
  const tStreet = Date.now() - t0;
  await page.waitForFunction(() => {
    const v = document.querySelector('[data-testid="street-view"]')?.getAttribute('data-photoreal');
    return v === 'on' || v === 'failed' || v === null;
  }, null, { timeout: 120_000 });
  const state = await street.getAttribute('data-photoreal');
  const tReal = Date.now() - t0;
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(outDir, `start${values.mobile ? '-mobile' : ''}.png`) });
  // Walk forward while sampling frame times.
  const frames = await page.evaluate(async () => {
    const times = [];
    let last = performance.now();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', bubbles: true }));
    await new Promise((resolve) => {
      const step = (now) => {
        times.push(now - last);
        last = now;
        if (times.length < 120) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', code: 'KeyW', bubbles: true }));
    return times.slice(5);
  });
  frames.sort((a, b) => a - b);
  await page.screenshot({ path: path.join(outDir, `walked${values.mobile ? '-mobile' : ''}.png`) });
  console.log(JSON.stringify({ photoreal: state, streetMs: tStreet, photorealMs: tReal, frameMedian: frames[Math.floor(frames.length / 2)]?.toFixed(1), frameP90: frames[Math.floor(frames.length * 0.9)]?.toFixed(1) }));
} finally {
  await browser.close();
  await server.close();
}
