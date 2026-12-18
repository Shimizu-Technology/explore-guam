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

/**
 * Blocks any outbound (non-loopback) runtime network requests and records any attempt.
 */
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

/**
 * Forces the 2D static atlas fallback (WebGL 2 unavailable) so p1.01 fallback and
 * accessibility tests remain deterministic alongside the p1.02 3D overview suite.
 */
async function forceStaticFallback(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      contextId: string,
      options?: unknown,
    ): RenderingContext | null {
      if (contextId === 'webgl2') {
        return null;
      }
      return originalGetContext.call(this, contextId as '2d', options as CanvasRenderingContext2DSettings);
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
}

test.describe('Explore Guam p1.01 visitor journeys', () => {
  test('renders full-bleed EPSG:8693 Guam atlas with zero outbound requests, accessible controls, and Sources focus return', async ({
    page,
  }, testInfo) => {
    await forceStaticFallback(page);
    const blockedUrls = await enforceLocalOnlyNetwork(page);
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto('/');

    const svg = page.getByTestId('guam-atlas-svg');
    await expect(svg).toBeVisible();
    await expect(svg).toHaveAttribute('data-crs', 'EPSG:8693');

    // Shoreline, north cue, and Barrigada Heights pilot target visible
    await expect(page.getByTestId('guam-shoreline-layer')).toBeVisible();
    await expect(page.getByTestId('atlas-legend')).toContainText('N');
    await expect(page.getByTestId('atlas-legend')).toContainText('10 km');

    const target = page.getByTestId('target-barrigada-heights');
    await expect(target).toBeVisible();

    // Check zero horizontal overflow & >=44px touch targets (UI-06)
    const layoutMetrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const resetRect = document.querySelector('[data-testid="reset-view-btn"]')!.getBoundingClientRect();
      const sourcesRect = document.querySelector('[data-testid="sources-btn"]')!.getBoundingClientRect();
      const targetRect = document
        .querySelector('[data-testid="target-barrigada-heights"]')!
        .getBoundingClientRect();
      return {
        overflow,
        viewportHeight: window.innerHeight,
        resetW: resetRect.width,
        resetH: resetRect.height,
        resetTop: resetRect.top,
        sourcesW: sourcesRect.width,
        sourcesH: sourcesRect.height,
        targetTop: targetRect.top,
        navToggles: document.querySelectorAll('nav button[aria-controls*="menu"]').length,
        targetW: targetRect.width,
        targetH: targetRect.height,
      };
    });

    if (CAPTURE_EVIDENCE) console.log('Map controls', layoutMetrics);
    expect(layoutMetrics.overflow).toBeLessThanOrEqual(0);
    expect(layoutMetrics.resetW).toBeGreaterThanOrEqual(44);
    expect(layoutMetrics.resetH).toBeGreaterThanOrEqual(44);
    expect(layoutMetrics.sourcesW).toBeGreaterThanOrEqual(44);
    expect(layoutMetrics.sourcesH).toBeGreaterThanOrEqual(44);
    expect(layoutMetrics.targetW).toBeGreaterThanOrEqual(44);
    expect(layoutMetrics.targetH).toBeGreaterThanOrEqual(44);

    if (CAPTURE_EVIDENCE) {
      ensureEvidenceDir();
      const suffix = testInfo.project.name === 'mobile-touch' ? 'mobile-390' : 'desktop-1280';
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-01-atlas-${suffix}.png`) });
    }

    const fullIsland = await page.getByTestId('guam-shoreline-layer').boundingBox();
    // Activate Barrigada Heights target (tap on mobile, keyboard Enter on desktop)
    if (testInfo.project.name === 'mobile-touch') {
      await target.tap();
    } else {
      await target.focus();
      await page.keyboard.press('Enter');
    }

    const detailCard = page.getByTestId('target-detail-card');
    await expect(detailCard).toBeVisible();
    await expect(svg).toHaveCount(1);
    await expect(svg).toHaveAttribute('data-view', 'detail');
    await expect(svg).toHaveAccessibleName('Barrigada Heights and the surrounding coast of Guam');
    const zoomed = await page.getByTestId('guam-shoreline-layer').boundingBox();
    expect(zoomed!.width).toBeGreaterThan(fullIsland!.width);
    if (testInfo.project.name === 'mobile-touch') {
      await expect(page.locator('[data-landmark="mount-lamlam"]')).toHaveAttribute('visibility', 'hidden');
    }
    await expect(detailCard).toContainText('Barrigada Heights');
    await expect(page.getByTestId('close-target-btn')).toBeFocused();
    await expect(detailCard).toContainText('Lirio Avenue');
    if (CAPTURE_EVIDENCE) {
      const suffix = testInfo.project.name === 'mobile-touch' ? 'mobile-390' : 'desktop-1280';
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-01-selected-${suffix}.png`) });
    }
    await detailCard.locator('summary').click();
    await expect(detailCard).toContainText('264000–264500 E');
    await expect(detailCard).toContainText('1491750–1492500 N');

    // Reset view returns to island overview and stays stable on repeat taps (UI-07)
    const resetBtn = page.getByTestId('reset-view-btn');
    const beforeResetBounds = (await resetBtn.boundingBox())!;
    const resetX = beforeResetBounds.x + beforeResetBounds.width / 2;
    const resetY = beforeResetBounds.y + beforeResetBounds.height / 2;
    if (testInfo.project.name === 'mobile-touch') {
      await page.touchscreen.tap(resetX, resetY);
      await expect(detailCard).toBeHidden();
      await page.touchscreen.tap(resetX, resetY);
    } else {
      await page.mouse.click(resetX, resetY);
      await expect(detailCard).toBeHidden();
      await page.mouse.click(resetX, resetY);
    }
    const afterResetBounds = await resetBtn.boundingBox();
    if (CAPTURE_EVIDENCE) console.log('Reset bounds', beforeResetBounds, afterResetBounds);
    expect(afterResetBounds).toEqual(beforeResetBounds);
    await expect(detailCard).toBeHidden();

    await expect(svg).toHaveAttribute('data-view', 'island');
    await expect(svg).toHaveAccessibleName(/Cocos Island/);
    expect(await page.getByTestId('guam-shoreline-layer').boundingBox()).toEqual(fullIsland);
    // Open Sources modal, verify notices/provenance/external link safety, close & return focus
    const sourcesBtn = page.getByTestId('sources-btn');
    if (testInfo.project.name === 'mobile-touch') {
      await sourcesBtn.tap();
    } else {
      await sourcesBtn.click();
    }

    const dialog = page.getByTestId('sources-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Not for navigation');
    await expect(dialog).toContainText('Neither live nor survey-grade');
    await expect(dialog).toContainText('Simulated access does not establish');
    await expect(dialog).toContainText('The sun and its shadows are a fixed morning scene.');
    await expect(dialog).toContainText('Road widths are estimates.');
    await expect(dialog).toContainText('tree canopy positions, heights and 20 roadside openings follow the 2020 NOAA lidar scan');
    await expect(dialog).toContainText('41 of 46 measured groups rendered after clipping foliage clear of buildings, roads and junctions');
    await expect(dialog).toContainText('Outside the corridor, a fixed pattern places illustrative trees and shrubs whose positions are not mapped');
    await expect(dialog).toContainText('Roof details on four measured buildings may be more than 2 m out of place.');
    await expect(dialog).toContainText('29 roofs use measured 2020 NOAA lidar profiles.');
    await expect(dialog).toContainText('Trees obscured four other roofs, so their heights are estimates.');
    await expect(dialog).toContainText('InPort 64811');
    await expect(dialog).toContainText('InPort 64812');
    await expect(dialog).toContainText('20200123_264000e_1492000n.copc.laz');
    await expect(dialog).toContainText('20200123_264000e_1492500n.copc.laz');
    await expect(dialog).toContainText('cb_2023_us_state_500k');
    await expect(dialog).toContainText('GNIS Domestic Names');
    await expect(dialog).toContainText('January 1, 2026');
    await expect(dialog).toContainText('July 7, 2026');
    await expect(dialog).toContainText('November 10, 2018');
    await expect(dialog).toContainText('Oak Ridge National Laboratory');
    await expect(dialog).toContainText('CC BY 4.0');

    const references = dialog.locator('.source-item .source-links a:first-child');
    const names = (await references.allTextContents()).map((name) => name.trim());
    expect(new Set(names).size).toBe(6);
    expect(names).toEqual([
      'Census shoreline boundaries', 'USGS geographic names', 'NOAA Guam elevation survey',
      'NOAA 2020 lidar point cloud', 'Census TIGERweb roads', 'USA Structures building outlines',
    ]);

    // External credit links open only on deliberate activation with safe attributes
    const extLinks = dialog.locator('a[href^="https://"]');
    const extCount = await extLinks.count();
    expect(extCount).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < extCount; i += 1) {
      await expect(extLinks.nth(i)).toHaveAttribute('target', '_blank');
      await expect(extLinks.nth(i)).toHaveAttribute('rel', /noopener/);
    }

    // Close with Escape on desktop or Close button on mobile; verify focus returns to Sources trigger
    if (testInfo.project.name === 'mobile-touch') {
      await page.getByTestId('sources-close-btn').tap();
    } else {
      await page.keyboard.press('Escape');
    }
    await expect(dialog).toBeHidden();
    await expect(sourcesBtn).toBeFocused();

    // Reload always starts cleanly at island overview
    await page.reload();
    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    await expect(page.getByTestId('target-detail-card')).toBeHidden();
    await expect(page.getByTestId('sources-dialog')).toBeHidden();

    expect(blockedUrls).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('without WebGL 2, shows static Guam map, explanation, and stable working graphics retry', async ({
    page,
  }, testInfo) => {
    const blockedUrls = await enforceLocalOnlyNetwork(page);

    // Simulate WebGL 2 hardware unavailable before page load
    await page.addInitScript(() => {
      const originalGetContext = HTMLCanvasElement.prototype.getContext;
      (window as unknown as { __allowWebGL2?: boolean }).__allowWebGL2 = false;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        contextId: string,
        options?: unknown,
      ): RenderingContext | null {
        if (contextId === 'webgl2' && !(window as unknown as { __allowWebGL2?: boolean }).__allowWebGL2) {
          return null;
        }
        return originalGetContext.call(this, contextId as '2d', options as CanvasRenderingContext2DSettings);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });

    await page.goto('/');

    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    const fallbackCard = page.getByTestId('webgl-fallback-card');
    await expect(fallbackCard).toBeVisible();
    await expect(fallbackCard).toContainText('WebGL 2');
    await expect(fallbackCard).toContainText('hardware acceleration');

    const shoreline = (await page.getByTestId('guam-shoreline-layer').boundingBox())!;
    const notice = (await fallbackCard.boundingBox())!;
    expect(shoreline.y + shoreline.height <= notice.y || shoreline.x + shoreline.width <= notice.x).toBe(true);
    const label = (await page.locator('.pilot-callout-bg').boundingBox())!;
    expect(label.height).toBeGreaterThanOrEqual(43.99);
    expect(label.x + label.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    const retryBtn = page.getByTestId('retry-graphics-btn');
    await expect(retryBtn).toBeVisible();

    if (CAPTURE_EVIDENCE) {
      ensureEvidenceDir();
      const suffix = testInfo.project.name === 'mobile-touch' ? 'mobile-390' : 'desktop-1280';
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-01-fallback-${suffix}.png`) });
    }

    // Repeat tap on Retry graphics must not move or resize the button (UI-07)
    const boundsBefore = (await retryBtn.boundingBox())!;
    const retryX = boundsBefore.x + boundsBefore.width / 2;
    const retryY = boundsBefore.y + boundsBefore.height / 2;
    if (testInfo.project.name === 'mobile-touch') {
      await page.touchscreen.tap(retryX, retryY);
    } else {
      await page.mouse.click(retryX, retryY);
    }
    await expect(page.getByTestId('fallback-status-slot')).toContainText('Checked 1 time');
    const boundsAfter = await retryBtn.boundingBox();
    if (CAPTURE_EVIDENCE) console.log('Retry bounds', boundsBefore, boundsAfter);
    expect(boundsAfter).toEqual(boundsBefore);

    // When WebGL 2 becomes available on retry, fallback banner clears
    await page.evaluate(() => {
      (window as unknown as { __allowWebGL2?: boolean }).__allowWebGL2 = true;
    });
    if (testInfo.project.name === 'mobile-touch') {
      await page.touchscreen.tap(retryX, retryY);
    } else {
      await page.mouse.click(retryX, retryY);
    }
    await expect(fallbackCard).toBeHidden();
    expect(blockedUrls).toEqual([]);
  });

  test('shows visible loading state and recovers from missing map data via retry', async ({
    page,
  }, testInfo) => {
    await forceStaticFallback(page);
    const blockedUrls = await enforceLocalOnlyNetwork(page);

    let release!: () => void;
    const loading = new Promise<void>(resolve => { release = resolve; });
    let attempt = 0;
    await page.route('**/data/guam-map.json', async (route) => {
      attempt += 1;
      if (attempt === 1) {
        await loading;
        await route.fulfill({ status: 404, body: 'Not Found' });
        return;
      }
      await route.continue();
    });

    await page.goto('/');
    await expect(page.getByTestId('loading-state')).toBeVisible();

    await page.getByTestId('reset-view-btn').click();
    release();
    const errorState = page.getByTestId('error-state');
    await expect(errorState).toBeVisible();
    await expect(errorState).toContainText('Map data unavailable');
    await expect(errorState).toContainText('We couldn’t open the Guam map.');
    await expect(errorState).not.toContainText('HTTP');

    const retryLoadBtn = page.getByTestId('retry-load-btn');
    if (testInfo.project.name === 'mobile-touch') {
      await retryLoadBtn.tap();
    } else {
      await retryLoadBtn.click();
    }

    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    await expect(errorState).toBeHidden();
    expect(blockedUrls).toEqual([]);
  });

  test('explains invalid geography without exposing technical errors and can retry', async ({ page }) => {
    await forceStaticFallback(page);
    await page.route('**/data/guam-map.json', route => route.fulfill({
      json: { islands: [] },
    }), { times: 1 });
    await page.goto('/');
    const error = page.getByTestId('error-state');
    await expect(error).toContainText('We couldn’t open the Guam map.');
    await expect(error).not.toContainText('EPSG');
    await page.getByTestId('retry-load-btn').click();
    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
  });

  test('cancelling a delayed map leaves a working retry', async ({ page }) => {
    await forceStaticFallback(page);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/data/guam-map.json', async route => {
      await pending;
      await route.continue();
    }, { times: 1 });
    await page.goto('/');
    await page.getByTestId('cancel-load-btn').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('loading-state')).toBeHidden();
    await expect(page.getByTestId('retry-load-btn')).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Loading cancelled' })).toBeVisible();
    release();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('guam-atlas-svg')).toHaveAttribute('data-view', 'island');
    await expect(page.getByTestId('target-barrigada-heights')).toBeFocused();
  });

  test('respects prefers-reduced-motion without breaking rendering or controls', async ({ page }) => {
    await forceStaticFallback(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.getByTestId('guam-atlas-svg')).toBeVisible();
    await expect(page.getByTestId('target-barrigada-heights')).toBeVisible();
    await expect(page.locator('.pilot-pulse-ring')).toHaveCSS('animation-name', 'none');
  });
});
