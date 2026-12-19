import { localCentre, outlineRef } from '../localFixture';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { LOCAL_MODEL_FORMAT, LOCAL_MODEL_SCHEMA_VERSION, MAX_LOCAL_MODEL_BYTES } from '../../src/detail/localModel';
import type { DetailBuilding, DetailManifest } from '../../src/detail/types';
import {
  activate,
  CAPTURE_EVIDENCE,
  collectErrors,
  enforceLocalOnly,
  EVIDENCE_DIR,
  holdUntil,
  isTouch,
  pose,
  suffix,
  waitModeSettled,
  waitReady,
} from './walkHelpers';

test.use({
  launchOptions: {
    args: process.env.GUAM_METAL === '1'
      ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist']
      : ['--enable-unsafe-swiftshader'],
  },
});

const manifestPath = path.resolve(process.cwd(), 'public/data/barrigada-detail.json');
const rawManifestBytes = fs.readFileSync(manifestPath);
const manifestSha256 = crypto.createHash('sha256').update(rawManifestBytes).digest('hex');
const manifest = JSON.parse(rawManifestBytes.toString('utf-8')) as DetailManifest;

const measuredBuilding = manifest.buildings.find((b) => b.roof?.status === 'measured')!;
const estimateBuilding = manifest.buildings.find((b) => b.roof?.status === 'estimate')!;

function makeSyntheticModelJson(building: DetailBuilding = measuredBuilding, digest = manifestSha256) {
  const [ce, cn] = localCentre(building.ring);
  const base = 0.25;
  const wallTop = Math.min(building.top - building.base - 0.8, base + 2.0);
  const roofTop = Math.min(building.top - building.base - 0.35, wallTop + 0.45);
  return {
    format: LOCAL_MODEL_FORMAT,
    schemaVersion: LOCAL_MODEL_SCHEMA_VERSION,
    manifestSha256: digest,
    outlineRef: outlineRef(digest, building.ring),
    parts: [
      {
        kind: 'box',
        center: [ce, cn],
        size: [1.4, 1.4],
        base,
        top: wallTop,
        yawDeg: 0,
        material: 'stucco-warm',
      },
      {
        kind: 'faces',
        vertices: [
          [ce - 0.6, cn - 0.6, wallTop],
          [ce + 0.6, cn - 0.6, wallTop],
          [ce + 0.6, cn + 0.6, wallTop],
          [ce - 0.6, cn + 0.6, wallTop],
          [ce, cn, roofTop],
        ],
        triangles: [
          [0, 1, 4],
          [1, 2, 4],
          [2, 3, 4],
          [3, 0, 4],
        ],
        material: 'roof-metal',
      },
    ],
  };
}

async function captureP113(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (!CAPTURE_EVIDENCE) return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-13-${name}-${suffix(testInfo)}.png`) });
}

async function enterWalkLirio(page: Page, testInfo: TestInfo): Promise<Locator> {
  await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
  await activate(page.getByTestId('target-barrigada-heights'), testInfo);
  const lirioBtn = page.getByTestId('walk-lirio-btn');
  await expect(lirioBtn).toBeVisible();
  await activate(lirioBtn, testInfo);
  return waitReady(page);
}

test.describe('p1.13 local exterior model comparison', () => {
  test('hides chooser on island, applies/preserves/removes synthetic model in street with UI-07 stability and zero outbound requests', async ({ page }, testInfo) => {
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    const detailRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('barrigada-detail') || req.url().includes('barrigada-ground')) {
        detailRequests.push(req.url());
      }
    });

    await page.goto('/');
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    // Island Sources: local model chooser must be hidden and disabled, and zero detail fetches happen.
    await activate(page.getByTestId('sources-btn'), testInfo);
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    await expect(page.getByTestId('local-model-section')).toBeHidden();
    await expect(page.getByTestId('local-model-input')).toBeDisabled();
    expect(detailRequests).toEqual([]);
    await activate(page.getByTestId('sources-close-btn'), testInfo);

    // Enter Lirio street view
    const street = await enterWalkLirio(page, testInfo);
    await expect(street).toHaveAttribute('data-local-model', 'none');
    const beforePose = await pose(page);

    // Open Sources in active street view
    await activate(page.getByTestId('street-sources-btn'), testInfo);
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    const section = page.getByTestId('local-model-section');
    await expect(section).toBeVisible();
    await expect(section).toContainText(/this tab/i);
    await expect(section).toContainText(/estimated/i);
    await expect(section).toContainText(/reveal its location/i);
    await expect(section).toContainText(/public building outlines/i);

    // Layout & QA-02 checks: no horizontal overflow, >=44px controls, UI-07 stable bounds before/after apply & remove
    const chooseBtn = page.getByTestId('local-model-choose-btn');
    const removeBtn = page.getByTestId('local-model-remove-btn');
    const chooseBoxBefore = (await chooseBtn.boundingBox())!;
    const removeBoxBefore = (await removeBtn.boundingBox())!;
    expect(chooseBoxBefore.height).toBeGreaterThanOrEqual(44);
    expect(chooseBoxBefore.width).toBeGreaterThanOrEqual(44);
    expect(removeBoxBefore.height).toBeGreaterThanOrEqual(44);
    expect(removeBoxBefore.width).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    // Choose valid synthetic model (filename must never appear in UI)
    const validBuf = Buffer.from(JSON.stringify(makeSyntheticModelJson()), 'utf-8');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), activate(chooseBtn, testInfo)]);
    await chooser.setFiles({
      name: 'private-fixture-name-never-shown.json',
      mimeType: 'application/json',
      buffer: validBuf,
    });

    const status = page.getByTestId('local-model-status');
    await expect(status).toHaveAttribute('data-status', 'active');
    await expect(status).toHaveText(/^Local exterior model active in this tab — (about \d+ m (north|south|east|west|north-east|south-east|south-west|north-west) of you|within 10 m of you)\.$/);
    await expect(section).not.toContainText('private-fixture-name-never-shown');
    await expect(street).toHaveAttribute('data-local-model', 'active');

    // UI-07: button bounds (top, left, height) must not move or resize after feedback renders
    const chooseBoxAfter = (await chooseBtn.boundingBox())!;
    const removeBoxAfter = (await removeBtn.boundingBox())!;
    expect(Math.abs(chooseBoxAfter.y - chooseBoxBefore.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(chooseBoxAfter.x - chooseBoxBefore.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(chooseBoxAfter.height - chooseBoxBefore.height)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(removeBoxAfter.y - removeBoxBefore.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(removeBoxAfter.x - removeBoxBefore.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(removeBoxAfter.height - removeBoxBefore.height)).toBeLessThanOrEqual(0.5);

    await captureP113(page, testInfo, 'sources-active');

    // Close Sources and verify pose & mode stayed identical
    await activate(page.getByTestId('sources-close-btn'), testInfo);
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    const afterApplyPose = await pose(page);
    expect(afterApplyPose.e).toBeCloseTo(beforePose.e, 2);
    expect(afterApplyPose.n).toBeCloseTo(beforePose.n, 2);
    expect(afterApplyPose.heading).toBeCloseTo(beforePose.heading, 1);

    await captureP113(page, testInfo, 'street-active');

    // Preserved through Fly, Walk, movement, and Reset
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    await expect(street).toHaveAttribute('data-local-model', 'active');

    await activate(page.getByTestId('street-walk-btn'), testInfo);
    await waitModeSettled(page, 'walk');
    await expect(street).toHaveAttribute('data-local-model', 'active');

    await holdUntil(
      page,
      testInfo,
      { key: 'KeyW', pad: 'forward' },
      (p) => Math.hypot(p.e - beforePose.e, p.n - beforePose.n) > 2,
      10_000,
    );
    await expect(street).toHaveAttribute('data-local-model', 'active');

    await activate(page.getByTestId('street-reset-btn'), testInfo);
    await waitModeSettled(page, 'walk');
    await expect(street).toHaveAttribute('data-local-model', 'active');

    // Remove via Sources
    await activate(page.getByTestId('street-sources-btn'), testInfo);
    await expect(removeBtn).toBeEnabled();
    await activate(removeBtn, testInfo);
    await expect(status).toHaveText('Local exterior model removed.');
    await expect(street).toHaveAttribute('data-local-model', 'none');
    await expect(removeBtn).toBeDisabled();

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('rejects non-JSON, oversized, scripted, stale, reordered, estimate and above-roof files without mutating the scene', async ({ page }, testInfo) => {
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);

    await page.goto('/');
    const street = await enterWalkLirio(page, testInfo);
    await activate(page.getByTestId('street-sources-btn'), testInfo);

    const input = page.getByTestId('local-model-input');
    const status = page.getByTestId('local-model-status');

    // First apply a valid model so we can prove rejections leave it untouched
    await input.setInputFiles({
      name: 'valid-base.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(makeSyntheticModelJson()), 'utf-8'),
    });
    await expect(street).toHaveAttribute('data-local-model', 'active');
    // UI-07: the status box reserves three lines, so a wrapped error never moves what follows it.
    const statusHeight = (await status.boundingBox())!.height;

    const badFiles: Array<{ name: string; buffer: Buffer }> = [
      { name: 'wrong-image.png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
      { name: 'too-big.json', buffer: Buffer.alloc(MAX_LOCAL_MODEL_BYTES + 64, 0x20) },
      {
        name: 'script-link.json',
        buffer: Buffer.from(
          JSON.stringify({ ...makeSyntheticModelJson(), format: 'https://evil.example/x.js' }),
          'utf-8',
        ),
      },
      {
        name: 'stale-digest.json',
        buffer: Buffer.from(JSON.stringify(makeSyntheticModelJson(measuredBuilding, '0'.repeat(64))), 'utf-8'),
      },
      {
        name: 'reordered.json',
        buffer: Buffer.from(
          JSON.stringify({
            ...makeSyntheticModelJson(),
            outlineRef: outlineRef(manifestSha256, [...measuredBuilding.ring.slice(1), measuredBuilding.ring[0]!]),
          }),
          'utf-8',
        ),
      },
      {
        name: 'estimate-roof.json',
        buffer: Buffer.from(JSON.stringify(makeSyntheticModelJson(estimateBuilding)), 'utf-8'),
      },
      {
        name: 'roof-overrun.json',
        buffer: Buffer.from(
          JSON.stringify({
            ...makeSyntheticModelJson(),
            parts: [
              {
                kind: 'box',
                center: localCentre(measuredBuilding.ring),
                size: [1, 1],
                base: 0.5,
                top: measuredBuilding.top - measuredBuilding.base + 3.0,
                material: 'roof-flat',
              },
            ],
          }),
          'utf-8',
        ),
      },
    ];

    for (const bad of badFiles) {
      await input.setInputFiles({ name: bad.name, mimeType: 'application/json', buffer: bad.buffer });
      await expect(status).toHaveAttribute('data-status', 'error');
      await expect(status).toHaveAttribute('role', 'status');
      await expect(status).not.toContainText(bad.name);
      expect(Math.abs((await status.boundingBox())!.height - statusHeight), `${bad.name} status height`).toBeLessThanOrEqual(0.5);
      // Active valid model must stay untouched
      await expect(street).toHaveAttribute('data-local-model', 'active');
    }

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('clears on Back/Forward, reload, graphics loss/retry, and isolates across two tabs', async ({ browser }, testInfo) => {
    // Two tabs each enter the street several times; software rendering on CI can take over 30 s.
    test.setTimeout(120_000);
    const context = await browser.newContext(
      isTouch(testInfo)
        ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
        : { viewport: { width: 1280, height: 800 }, hasTouch: false },
    );
    try {
      const page1 = await context.newPage();
      const blocked = await enforceLocalOnly(page1);
      const errors = collectErrors(page1);

      await page1.goto('/');
      const street1 = await enterWalkLirio(page1, testInfo);
      await activate(page1.getByTestId('street-sources-btn'), testInfo);
      await page1.getByTestId('local-model-input').setInputFiles({
        name: 'tab1-model.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(makeSyntheticModelJson()), 'utf-8'),
      });
      await expect(street1).toHaveAttribute('data-local-model', 'active');
      await activate(page1.getByTestId('sources-close-btn'), testInfo);

      // Two-tab isolation: second tab in same context must show ordinary scenery only and empty storage
      const page2 = await context.newPage();
      const blockedSecond = await enforceLocalOnly(page2);
      await page2.goto('/');
      const street2 = await enterWalkLirio(page2, testInfo);
      await expect(street2).toHaveAttribute('data-local-model', 'none');
      const storageCounts = await page2.evaluate(() => ({
        local: window.localStorage.length,
        session: window.sessionStorage.length,
      }));
      expect(storageCounts).toEqual({ local: 0, session: 0 });
      expect(blockedSecond).toEqual([]);
      await page2.close();

      // Back -> Island, then Forward -> Street restores ordinary scenery only
      await page1.goBack();
      await expect(page1.getByTestId('island-3d-viewport')).toBeVisible();
      await page1.goForward();
      await waitReady(page1);
      await expect(street1).toHaveAttribute('data-local-model', 'none');

      // Re-apply, then simulate graphics loss -> hides chooser -> Retry restores ordinary scenery only
      await activate(page1.getByTestId('street-sources-btn'), testInfo);
      await page1.getByTestId('local-model-input').setInputFiles({
        name: 'before-loss.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(makeSyntheticModelJson()), 'utf-8'),
      });
      await expect(street1).toHaveAttribute('data-local-model', 'active');
      await activate(page1.getByTestId('sources-close-btn'), testInfo);

      await page1.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="street-canvas"]');
        canvas?.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      });
      await expect(page1.getByTestId('street-unsupported')).toBeVisible();
      await activate(page1.getByTestId('street-sources-btn'), testInfo);
      await expect(page1.getByTestId('local-model-section')).toBeHidden();
      await activate(page1.getByTestId('sources-close-btn'), testInfo);

      await activate(page1.getByTestId('street-retry-btn'), testInfo);
      await waitReady(page1);
      await expect(street1).toHaveAttribute('data-local-model', 'none');

      // Reload from an active model. Re-entering must restore only the ordinary street.
      await activate(page1.getByTestId('street-sources-btn'), testInfo);
      await page1.getByTestId('local-model-input').setInputFiles({
        name: 'before-reload.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(makeSyntheticModelJson()), 'utf-8'),
      });
      await expect(street1).toHaveAttribute('data-local-model', 'active');
      await page1.reload();
      await expect(await enterWalkLirio(page1, testInfo)).toHaveAttribute('data-local-model', 'none');

      expect(blocked).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
