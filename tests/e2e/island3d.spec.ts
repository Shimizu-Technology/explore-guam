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
  test('renders Guam relief with a labeled pilot and accessible controls', async ({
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
        'cam-2d',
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

    expect(blockedUrls).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('orbits by drag, keyboard or touch and resets the camera after an interruption', async ({ page }, testInfo) => {
    await page.goto('/');
    const viewport = page.getByTestId('island-3d-viewport');
    const canvas = page.getByTestId('island-3d-canvas');
    await expect(viewport).toBeVisible();
    const initialPose = await readCameraState(page);
    if (testInfo.project.name === 'desktop-chrome') {
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('reset-view-btn')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('sources-btn')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(viewport).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await readCameraState(page)).azimuth).toBeGreaterThan(initialPose.azimuth + 0.05);

      await page.keyboard.press('ArrowDown');
      await expect.poll(async () => (await readCameraState(page)).polar).toBeGreaterThan(initialPose.polar + 0.02);

      await page.keyboard.press('+');
      await expect.poll(async () => (await readCameraState(page)).distance).toBeLessThan(initialPose.distance - 1000);
      const afterZoomIn = await readCameraState(page);

      // Pointer drag orbits
      const box = (await canvas.boundingBox())!;
      const cx = box.x + box.width * 0.5;
      const cy = box.y + box.height * 0.5;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx - 80, cy - 30, { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await readCameraState(page)).azimuth).not.toBeCloseTo(afterZoomIn.azimuth, 2);
      const afterDrag = await readCameraState(page);

      // Mouse wheel zooms out
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, 240);
      await expect.poll(async () => (await readCameraState(page)).distance).toBeGreaterThan(afterDrag.distance);
    } else {
      // Mobile 390x844 simulated touch: visible button controls + touch drag + Chromium two-finger pinch
      await page.getByTestId('cam-rotate-right').tap();
      await expect.poll(async () => (await readCameraState(page)).azimuth).toBeGreaterThan(initialPose.azimuth + 0.05);

      await page.getByTestId('cam-zoom-in').tap();
      await expect.poll(async () => (await readCameraState(page)).distance).toBeLessThan(initialPose.distance - 1000);

      // Chromium generates both touch and pointer events for a real pinch. Zoom only once.
      const cdp = await page.context().newCDPSession(page);
      const pinch = (radius: number) => [-1, 1].map((side, id) => ({
        x: 175 + radius * side, y: 540, id,
      }));
      const expectedDistance = initialPose.distance * 0.82 * 2 / 3;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pinch(60) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pinch(90) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(async () => Math.abs((await readCameraState(page)).distance - expectedDistance)).toBeLessThan(2);
      const beforeSwipe = await readCameraState(page);
      const swipe = (x: number) => [{ x, y: 540, id: 0 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: swipe(185) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: swipe(95) });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await expect.poll(async () => (await readCameraState(page)).azimuth).toBeGreaterThan(beforeSwipe.azimuth + 0.2);
      await cdp.detach();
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
    await expect.poll(async () => Math.abs((await readCameraState(page)).distance - initialPose.distance)).toBeLessThan(2);
    expect(await resetBtn.boundingBox()).toEqual(beforeResetBox);
    const afterReset = await readCameraState(page);
    expect(Math.abs(afterReset.azimuth)).toBeLessThan(0.05);
    expect(Math.abs(afterReset.distance - initialPose.distance)).toBeLessThan(1500);

    expect(afterReset.polar).toBeCloseTo(initialPose.polar, 2);
  });

  test('opens the area and sources, then fits Guam again on reload', async ({ page }, testInfo) => {
    const blockedUrls = await enforceLocalOnlyNetwork(page);
    const consoleErrors: string[] = [];
    page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    await page.goto('/');
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    const home = await readCameraState(page);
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
    const frameDistance = testInfo.project.name === 'mobile-touch' ? 16500 : 12500;
    await expect.poll(async () => (await readCameraState(page)).distance).toBe(frameDistance);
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
    await expect(dialog).toContainText('In use');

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
    expect(await readCameraState(page)).toEqual(home);

    expect(blockedUrls).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('retains retry and a truthful announcement if the renderer fails after a successful probe', async ({ page }) => {
    await page.addInitScript(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      let failOnce = true;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: WebGLContextAttributes) {
        if (kind === 'webgl2' && options?.powerPreference === 'high-performance' && failOnce) {
          failOnce = false;
          return null;
        }
        return Reflect.apply(real, this, [kind, options]);
      } as typeof real;
    });
    await page.goto('/');
    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    await expect(page.getByTestId('webgl-fallback-card')).toContainText('couldn’t start WebGL 2');
    await expect(page.getByTestId('live-status')).toContainText('static Guam atlas');
    await page.getByTestId('retry-graphics-btn').click();
    await expect(page.getByTestId('island-3d-canvas')).toBeVisible();
    await expect(page.getByTestId('webgl-fallback-card')).toBeHidden();
  });

  test('keeps keyboard access when the marker leaves the screen and restores the previous orbit', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const pin = page.getByTestId('target-barrigada-heights');
    const selector = page.getByTestId('select-barrigada-btn');
    await expect(pin).toBeVisible();
    const home = await readCameraState(page);
    for (let tab = 0; tab < 4; tab++) await page.keyboard.press('Tab');
    await expect(pin).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('-');
    await expect.poll(async () => (await readCameraState(page)).distance).toBeGreaterThan(home.distance);
    // A held key repeats within frames. Keep the pin focused until it leaves the viewport.
    await page.keyboard.press('+');
    await page.evaluate(() => {
      for (let i = 0; i < 19; i++) {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: '+', repeat: true, bubbles: true }));
      }
    });
    await expect(pin).toBeHidden();
    await expect(selector).toBeFocused();
    await expect.poll(async () => (await readCameraState(page)).distance).toBe(5200);
    const previous = await readCameraState(page);
    expect(previous.azimuth).toBeLessThan(home.azimuth);
    expect(previous.polar).toBeLessThan(home.polar);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('target-detail-card')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(selector).toBeFocused();
    expect(await readCameraState(page)).toEqual(previous);
    await selector.click();
    await page.getByTestId('close-target-btn').click();
    expect(await readCameraState(page)).toEqual(previous);
    await page.getByTestId('cam-recenter').click();
    await expect.poll(async () => (await readCameraState(page)).distance).toBe(home.distance);
    expect((await readCameraState(page)).azimuth).toBe(previous.azimuth);
    await expect(pin).toBeVisible();
  });

  test('tilt and zoom controls reverse direction, horizontal wheel preserves zoom', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const canvas = page.getByTestId('island-3d-canvas');
    await expect(canvas).toBeVisible();
    const home = await readCameraState(page);
    await canvas.dispatchEvent('wheel', { deltaX: 80, deltaY: 0 });
    await canvas.dispatchEvent('wheel', { deltaX: 80, deltaY: 3 });
    await canvas.dispatchEvent('wheel', { deltaX: -3, deltaY: 3 });
    await page.getByTestId('cam-tilt-down').click();
    await expect.poll(async () => (await readCameraState(page)).polar).toBeGreaterThan(home.polar);
    expect((await readCameraState(page)).distance).toBe(home.distance);
    await canvas.dispatchEvent('wheel', { deltaY: -2 });
    await expect.poll(async () => (await readCameraState(page)).distance).toBeLessThan(home.distance);
    expect((await readCameraState(page)).distance).toBeGreaterThan(home.distance * 0.99);
    await canvas.dispatchEvent('wheel', { deltaY: 2 });
    await expect.poll(async () => (await readCameraState(page)).distance).toBe(home.distance);
    await page.getByTestId('cam-tilt-up').click();
    await expect.poll(async () => (await readCameraState(page)).polar).toBe(home.polar);
    await page.getByTestId('cam-zoom-out').click();
    await expect.poll(async () => (await readCameraState(page)).distance).toBeGreaterThan(home.distance);
    await page.getByTestId('cam-zoom-in').click();
    await expect.poll(async () => (await readCameraState(page)).distance).toBeLessThan(home.distance * 1.01);
  });

  test('leaves panel and header keys alone and lets the visitor switch to 2D and back', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await page.getByTestId('select-barrigada-btn').click();
    await expect(page.getByTestId('close-target-btn')).toBeFocused();
    const selected = await readCameraState(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('+');
    await page.getByTestId('sources-btn').focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('-');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await readCameraState(page)).toEqual(selected);
    await page.getByTestId('cam-2d').click();
    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    await expect(page.getByTestId('island-3d-canvas')).toHaveCount(0);
    await page.getByRole('button', { name: 'Open 3D map' }).click();
    await expect(page.getByTestId('island-3d-canvas')).toHaveCount(1);
    await expect(page.getByTestId('target-detail-card')).toBeHidden();
    await expect(page.getByTestId('live-status')).toHaveText('3D map ready.');
    await page.getByTestId('cam-2d').click();
    await expect(page.getByTestId('fallback-status-slot')).toHaveText('Showing the 2D map');
    await page.getByTestId('target-barrigada-heights').click();
    const card = page.getByTestId('target-detail-card');
    await expect(card).not.toContainText('Retry graphics', { timeout: 1500 });
    await card.getByRole('button', { name: 'Open 3D map' }).click();
    await expect(page.getByTestId('walk-btn')).toBeFocused();
    await expect(page.getByTestId('island-3d-canvas')).toBeVisible();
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

    await page.getByTestId('island-3d-viewport').focus();
    // Simulate runtime WebGL 2 context loss -> deterministic fallback to static 2D Guam atlas
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="island-3d-canvas"]')!;
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    });

    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    await expect(page.getByTestId('webgl-fallback-card')).toBeVisible();
    await expect(page.getByTestId('webgl-fallback-card')).toContainText('lost the 3D WebGL 2');

    await expect(page.getByTestId('target-barrigada-heights')).toBeFocused();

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

  test('opening 2D during a slow load allows a fresh 3D retry, including a corrupt grid', async ({ page }) => {
    let attempts = 0;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/data/guam-terrain.bin', async (route) => {
      attempts += 1;
      if (attempts === 1) await pending;
      else if (attempts === 2) {
        await route.fulfill({ status: 200, body: Buffer.alloc(180632) });
        return;
      }
      await route.continue();
    });
    await page.goto('/');
    await expect.poll(() => attempts).toBe(1);
    await page.getByTestId('use-2d-fallback-btn').click();
    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    release();
    await page.getByTestId('retry-graphics-btn').click();
    await expect(page.getByTestId('terrain-error-state')).toBeVisible();
    await page.getByTestId('retry-terrain-btn').click();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    expect(attempts).toBe(3);
  });

  test('Escape restores the prior angle and refits the island after a resize with motion enabled', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    const viewport = page.getByTestId('island-3d-viewport');
    await expect(viewport).toBeVisible();
    const firstSize = page.viewportSize()!;
    const home = await readCameraState(page);
    await viewport.press('ArrowRight');
    await expect.poll(async () => (await readCameraState(page)).azimuth).toBe(0.2);
    const rotated = await readCameraState(page);
    await page.getByTestId('select-barrigada-btn').click();
    await expect.poll(async () => (await readCameraState(page)).distance).toBeLessThan(20000);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('target-detail-card')).toBeHidden();
    await expect.poll(async () => (await readCameraState(page)).azimuth).toBe(rotated.azimuth);
    await expect.poll(async () => (await readCameraState(page)).targetZ).toBe(home.targetZ);
    await page.setViewportSize(firstSize);
    await expect.poll(() => readCameraState(page)).toEqual(rotated);
  });

  test('respects prefers-reduced-motion with instant 3D camera transitions and survives resize', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    const checkScale = async () => {
      const { distance } = await readCameraState(page);
      const track = (await page.getByTestId('scale-bar-track').boundingBox())!;
      const labelKm = parseFloat(await page.locator('.scale-bar-labels span').last().innerText());
      const metersPerPixel = 2 * distance * Math.tan(21 * Math.PI / 180) / page.viewportSize()!.height;
      expect(Math.abs(track.width - labelKm * 1000 / metersPerPixel)).toBeLessThan(0.2);
    };
    await checkScale();
    const before = await readCameraState(page);
    await page.getByTestId('select-barrigada-btn').click();
    // Instant snap: no multi-hundred-ms animation delay needed
    const immediatelyAfter = await readCameraState(page);
    expect(immediatelyAfter.distance).toBeLessThan(before.distance - 10000);
    await checkScale();

    const testViewport = page.viewportSize()!;
    // Resize to landscape and back; controls remain mounted and responsive
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByTestId('island-3d-canvas')).toBeVisible();
    await page.getByTestId('reset-view-btn').click();
    const afterReset = await readCameraState(page);
    expect(afterReset.azimuth).toBe(before.azimuth);
    expect(afterReset.polar).toBe(before.polar);
    expect(afterReset.markerVisible).toBe(true);
    await page.setViewportSize(testViewport);
    await expect.poll(() => readCameraState(page)).toEqual(before);
  });
});
