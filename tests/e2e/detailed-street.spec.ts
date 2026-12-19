import { statSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { activate, collectErrors, enforceLocalOnly, holdUntil, pose, waitReady } from './walkHelpers';

test.skip(process.env.GUAM_METAL !== '1', 'The software renderer uses the standard street.');
test.use({ launchOptions: { args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } });

async function walk(page: Page, info: TestInfo) {
  await activate(page.getByTestId('target-barrigada-heights'), info);
  await activate(page.getByTestId('walk-lirio-btn'), info);
  return waitReady(page);
}

test('walk before extra scenery loads, recover from a truncated download on re-entry', async ({ page }, info) => {
  test.setTimeout(120_000);
  const blocked = await enforceLocalOnly(page);
  const errors = collectErrors(page);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/photoreal/data/canopy.bin', async route => {
    await held;
    await route.fulfill({ status: 200, body: Buffer.alloc(2) });
  }, { times: 1 });
  await page.goto('/');
  const street = await walk(page, info);
  await expect(street).toHaveAttribute('data-photoreal', 'loading');
  await activate(page.getByTestId('street-fly-btn'), info);
  await expect(street).toHaveAttribute('data-mode', 'fly');
  release();
  await expect(street).toHaveAttribute('data-photoreal', 'failed', { timeout: 30_000 });
  await activate(page.getByTestId('street-island-btn'), info);
  await expect(street).not.toHaveAttribute('data-photoreal', 'failed');
  const retry = await walk(page, info);
  await expect(retry).toHaveAttribute('data-photoreal', 'on', { timeout: 45_000 });
  expect(errors).toEqual([]);
  expect(blocked).toEqual([]);
});

test('fresh detailed street loads nearby tiles and supports a continuous walk', async ({ page }, info) => {
  test.setTimeout(90_000);
  const blocked = await enforceLocalOnly(page);
  const errors = collectErrors(page);
  const paths: string[] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith('/photoreal/')) paths.push(path);
  });
  await page.goto('/');
  const street = await walk(page, info);
  await expect(street).toHaveAttribute('data-photoreal', 'on', { timeout: 45_000 });
  await expect.poll(() => paths.filter(path => path.includes('/near/')).length).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath('street.png') });
  expect(paths).not.toContain('/photoreal/data/foliage.bin');
  expect(paths.filter(path => path.includes('/near/')).length).toBeLessThan(30);
  const bytes = paths.reduce((sum, path) => sum + statSync('dist' + path).size, 0);
  console.log('Cold street scenery assets (uncompressed bytes)', bytes);
  expect(bytes).toBeLessThan(28_000_000);
  const start = await pose(page);
  await holdUntil(page, info, { key: 'KeyW', pad: 'forward' }, p => start.n - p.n >= 5);
  await expect(street).toHaveAttribute('data-photoreal', 'on');
  expect(errors).toEqual([]);
  expect(blocked).toEqual([]);
});
