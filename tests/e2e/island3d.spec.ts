import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CAPTURE_EVIDENCE = process.env.CAPTURE_EVIDENCE === '1';
const EVIDENCE_DIR = path.resolve(process.cwd(), 'evidence');

function ensureEvidenceDir(): void {
  if (CAPTURE_EVIDENCE) {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  }
}

async function enforceLocalOnlyNetwork(page: Page): Promise<string[]> {
  const blockedUrls: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (
      url.startsWith('http://127.0.0.1:') ||
      url.startsWith('http://localhost:') ||
      url.startsWith('data:') ||
      url.startsWith('blob:')
    ) {
      void route.continue();
      return;
    }
    blockedUrls.push(url);
    void route.abort('blockedbyclient');
  });
  return blockedUrls;
}

async function readCameraState(page: Page) {
  return page.getByTestId('island-3d-viewport').evaluate((el) => ({
    azimuth: Number(el.dataset.azimuth),
    polar: Number(el.dataset.polar),
    distance: Number(el.dataset.distance),
    targetX: Number(el.dataset.targetX),
    targetZ: Number(el.dataset.targetZ),
    markerVisible: el.dataset.markerVisible === 'true',
  }));
}

test.describe('Explore Guam p1.02 3D island overview journeys', () => {
  test('renders 3D WebGL 2 Guam relief with bounded orbit/zoom controls, keyboard/pointer/touch parity, and Reset view', async ({
    page,
  }, testInfo) => {
    const blockedUrls = await enforceLocalOnlyNetwork(page);
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto('/');

    const viewport = page.getByTestId('island-3d-viewport');
    const canvas = page.getByTestId('island-3d-canvas');
    await expect(viewport).toBeVisible();
    await expect(canvas).toBeVisible();
    await expect(viewport).toHaveAttribute('data-crs', 'EPSG:8693');

    const initialPose = await readCameraState(page);
    expect(initialPose.azimuth).toBeCloseTo(0, 2);
    expect(initialPose.polar).toBeGreaterThan(0.2);
    expect(initialPose.distance).toBeGreaterThan(20000);
    expect(initialPose.markerVisible).toBe(true);

    // Zero horizontal overflow and >=44px touch targets for all controls (UI-06)
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const testIds = [
        'reset-view-btn',
        'sources-btn',
        'select-barrigada-btn',
        'cam-rotate-left',
        'cam-rotate-right',
        'cam-tilt-up',
        'cam-tilt-down',
        'cam-zoom-in',
        'cam-zoom-out',
        'cam-recenter',
        'target-barrigada-heights',
      ];
      const sizes = testIds.map((id) => {
        const rect = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
        return { id, w: rect.width, h: rect.height };
      });
      return { overflow, sizes };
    });

    expect(metrics.overflow).toBeLessThanOrEqual(0);
    for (const s of metrics.sizes) {
      expect(s.w, `${s.id} width`).toBeGreaterThanOrEqual(43.9);
      expect(s.h, `${s.id} height`).toBeGreaterThanOrEqual(43.9);
    }

    if (CAPTURE_EVIDENCE) {
      ensureEvidenceDir();
      const suffix = testInfo.project.name === 'mobile-touch' ? 'mobile-390' : 'desktop-1280';
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-02-island-3d-${suffix}.png`) });
    }

    // Test keyboard controls on desktop, touch drag + pinch + visible buttons on mobile
    if (testInfo.project.name === 'desktop-chrome') {
      await viewport.focus();
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(180);
      const afterRight = await readCameraState(page);
      expect(afterRight.azimuth).toBeGreaterThan(initialPose.azimuth + 0.05);

      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(180);
      const afterDown = await readCameraState(page);
      expect(afterDown.polar).toBeGreaterThan(initialPose.polar + 0.02);

      await page.keyboard.press('+');
      await page.waitForTimeout(180);
      const afterZoomIn = await readCameraState(page);
      expect(afterZoomIn.distance).toBeLessThan(initialPose.distance - 1000);

      // Pointer drag orbits
      const box = (await canvas.boundingBox())!;
      const cx = box.x + box.width * 0.5;
      const cy = box.y + box.height * 0.5;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx - 80, cy - 30, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(120);
      const afterDrag = await readCameraState(page);
      expect(afterDrag.azimuth).not.toBeCloseTo(afterZoomIn.azimuth, 2);

      // Mouse wheel zooms out
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, 240);
      await page.waitForTimeout(220);
      const afterWheel = await readCameraState(page);
      expect(afterWheel.distance).toBeGreaterThan(afterDrag.distance);
    } else {
      // Mobile 390x844 simulated touch: visible button controls + touch drag + synthetic two-finger pinch
      await page.getByTestId('cam-rotate-right').tap();
      await page.waitForTimeout(200);
      const afterBtnRotate = await readCameraState(page);
      expect(afterBtnRotate.azimuth).toBeGreaterThan(initialPose.azimuth + 0.05);

      await page.getByTestId('cam-zoom-in').tap();
      await page.waitForTimeout(200);
      const afterBtnZoom = await readCameraState(page);
      expect(afterBtnZoom.distance).toBeLessThan(initialPose.distance - 1000);

      // Two-pointer pinch zoom-in on canvas
      const beforePinch = await readCameraState(page);
      await page.evaluate(() => {
        const el = document.querySelector<HTMLCanvasElement>('[data-testid="island-3d-canvas"]')!;
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: cx - 30, clientY: cy, bubbles: true }));
        el.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: cx + 30, clientY: cy, bubbles: true }));
        el.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'touch', clientX: cx - 75, clientY: cy, bubbles: true }));
        el.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, pointerType: 'touch', clientX: cx + 75, clientY: cy, bubbles: true }));
        el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'touch', clientX: cx - 75, clientY: cy, bubbles: true }));
        el.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, pointerType: 'touch', clientX: cx + 75, clientY: cy, bubbles: true }));
      });
      await page.waitForTimeout(120);
      const afterPinch = await readCameraState(page);
      expect(afterPinch.distance).toBeLessThan(beforePinch.distance - 500);
    }

    // Reset view restores full-island north-up framing and stays stable on repeat taps (UI-07)
    const resetBtn = page.getByTestId('reset-view-btn');
    const beforeResetBox = (await resetBtn.boundingBox())!;
    if (testInfo.project.name === 'mobile-touch') {
      await resetBtn.tap();
      await resetBtn.tap();
    } else {
      await resetBtn.click();
      await resetBtn.click();
    }
    await page.waitForTimeout(450);
    expect(await resetBtn.boundingBox()).toEqual(beforeResetBox);
    const afterReset = await readCameraState(page);
    expect(Math.abs(afterReset.azimuth)).toBeLessThan(0.05);
    expect(Math.abs(afterReset.distance - initialPose.distance)).toBeLessThan(1500);

    // Select Barrigada Heights via the always-available neighborhood selector
    const selectNeighborhoodBtn = page.getByTestId('select-barrigada-btn');
    if (testInfo.project.name === 'mobile-touch') {
      await selectNeighborhoodBtn.tap();
    } else {
      await selectNeighborhoodBtn.focus();
      await page.keyboard.press('Enter');
    }

    const detailCard = page.getByTestId('target-detail-card');
    await expect(detailCard).toBeVisible();
    await expect(detailCard).toContainText('Barrigada Heights');
    await expect(page.getByTestId('close-target-btn')).toBeFocused();
    await page.waitForTimeout(550);
    const framedPose = await readCameraState(page);
    expect(framedPose.distance).toBeLessThan(20000);

    if (CAPTURE_EVIDENCE) {
      const suffix = testInfo.project.name === 'mobile-touch' ? 'mobile-390' : 'desktop-1280';
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-02-selected-${suffix}.png`) });
    }

    // Sources modal shows active NOAA 2020 DEM credit & terrain dates, then closes back cleanly
    const sourcesBtn = page.getByTestId('sources-btn');
    if (testInfo.project.name === 'mobile-touch') {
      await sourcesBtn.tap();
    } else {
      await sourcesBtn.click();
    }
    const dialog = page.getByTestId('sources-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('NOAA 2020');
    await expect(dialog).toContainText('Jan 20 – Jul 14, 2020');
    await expect(dialog).toContainText('GUVD04');
    await expect(dialog).toContainText('Active in map');

    if (testInfo.project.name === 'mobile-touch') {
      await page.getByTestId('sources-close-btn').tap();
    } else {
      await page.keyboard.press('Escape');
    }
    await expect(dialog).toBeHidden();
    await expect(sourcesBtn).toBeFocused();
    // Prior view (selected detail card) remains open after closing Sources
    await expect(detailCard).toBeVisible();

    // Reload starts cleanly at the full island overview
    await page.reload();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('target-detail-card')).toBeHidden();

    expect(blockedUrls).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('recovers from missing 3D terrain via retry and supports deterministic WebGL context loss fallback', async ({
    page,
  }, testInfo) => {
    const blockedUrls = await enforceLocalOnlyNetwork(page);

    let terrainAttempts = 0;
    await page.route('**/data/guam-terrain.bin', async (route) => {
      terrainAttempts += 1;
      if (terrainAttempts === 1) {
        await route.fulfill({ status: 404, body: 'Not Found' });
        return;
      }
      await route.continue();
    });

    await page.goto('/');

    const terrainErr = page.getByTestId('terrain-error-state');
    await expect(terrainErr).toBeVisible();
    await expect(terrainErr).toContainText('3D terrain unavailable');
    await expect(terrainErr).not.toContainText('HTTP');

    const retryTerrainBtn = page.getByTestId('retry-terrain-btn');
    if (testInfo.project.name === 'mobile-touch') {
      await retryTerrainBtn.tap();
    } else {
      await retryTerrainBtn.click();
    }

    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(terrainErr).toBeHidden();

    // Simulate runtime WebGL 2 context loss -> deterministic fallback to static 2D Guam atlas
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="island-3d-canvas"]')!;
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    });

    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    await expect(page.getByTestId('webgl-fallback-card')).toBeVisible();
    await expect(page.getByTestId('webgl-fallback-card')).toContainText('lost the 3D WebGL 2');

    // Retry graphics restores 3D island view cleanly
    const retryGraphicsBtn = page.getByTestId('retry-graphics-btn');
    if (testInfo.project.name === 'mobile-touch') {
      await retryGraphicsBtn.tap();
    } else {
      await retryGraphicsBtn.click();
    }
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('webgl-fallback-card')).toBeHidden();

    expect(blockedUrls).toEqual([]);
  });

  test('respects prefers-reduced-motion with instant 3D camera transitions and survives resize', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    const before = await readCameraState(page);
    await page.getByTestId('select-barrigada-btn').click();
    // Instant snap: no multi-hundred-ms animation delay needed
    const immediatelyAfter = await readCameraState(page);
    expect(immediatelyAfter.distance).toBeLessThan(before.distance - 10000);

    // Resize to landscape and back; controls remain mounted and responsive
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByTestId('island-3d-canvas')).toBeVisible();
    await page.getByTestId('reset-view-btn').click();
    const afterReset = await readCameraState(page);
    expect(Math.abs(afterReset.azimuth)).toBeLessThan(0.05);
  });
});
