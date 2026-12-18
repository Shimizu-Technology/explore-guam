import { expect, test, type Page } from '@playwright/test';
import { activate, capture, enforceLocalOnly, waitReady } from './walkHelpers';

/**
 * Deterministic graphics failures. `__allowWebGL2` controls every WebGL 2 context;
 * `__allowStreetWebGL2` controls only the street view canvas, so the entry probe can
 * pass while the renderer itself fails.
 */
async function controlWebGL2(page: Page, all: boolean, street = true): Promise<void> {
  await page.addInitScript(({ allowAll, allowStreet }) => {
    const w = window as unknown as { __allowWebGL2: boolean; __allowStreetWebGL2: boolean };
    w.__allowWebGL2 = allowAll;
    w.__allowStreetWebGL2 = allowStreet;
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, options?: unknown) {
      if (id === 'webgl2' && (!w.__allowWebGL2 || (this.classList.contains('street-canvas') && !w.__allowStreetWebGL2))) return null;
      return original.call(this, id as '2d', options as CanvasRenderingContext2DSettings);
    } as typeof HTMLCanvasElement.prototype.getContext;
  }, { allowAll: all, allowStreet: street });
}

const setFlag = (page: Page, name: '__allowWebGL2' | '__allowStreetWebGL2', value: boolean) =>
  page.evaluate(([n, v]) => {
    (window as unknown as Record<string, boolean>)[n as string] = v as boolean;
  }, [name, value] as const);

test.describe('p1.03 street view without WebGL 2', () => {
  test('entry explains why street view needs 3D, keeps the map and retry usable, and opens once graphics return', async ({ page }, testInfo) => {
    const blocked = await enforceLocalOnly(page);
    await controlWebGL2(page, false);
    await page.goto('/');
    await expect(page.getByTestId('webgl-fallback-card')).toBeVisible();
    await activate(page.getByTestId('target-barrigada-heights'), testInfo);
    const card = page.getByTestId('target-detail-card');
    const note = page.getByTestId('walk-unsupported');
    await expect(note).toContainText('Street view needs 3D graphics (WebGL 2)');
    await expect(note).toContainText('The map stays available');
    await expect(page.getByTestId('walk-btn')).toHaveCount(0);
    await expect(page.getByTestId('fly-btn')).toHaveCount(0);
    await expect(page.getByTestId('guam-atlas-svg')).toHaveAttribute('data-view', 'detail');
    await capture(page, testInfo, 'walk-fallback');

    // Retry stays put and still explains while WebGL 2 is unavailable (UI-07).
    const retry = page.getByTestId('walk-retry-graphics-btn');
    const before = (await retry.boundingBox())!;
    await activate(retry, testInfo);
    await expect(note).toBeVisible();
    expect(await retry.boundingBox()).toEqual(before);
    if (!testInfo.project.name.includes('mobile')) await expect(retry).toBeFocused();

    // Restoring graphics makes both entry routes available.
    await setFlag(page, '__allowWebGL2', true);
    await activate(retry, testInfo);
    const walk = page.getByTestId('walk-btn');
    await expect(walk).toBeVisible();
    await expect(page.getByTestId('fly-btn')).toBeVisible();
    if (!testInfo.project.name.includes('mobile')) await expect(walk).toBeFocused();
    await activate(walk, testInfo);
    await waitReady(page);
    // Street view removes the entry card and disables the underlying island UI.
    await expect(card).toHaveCount(0);
    const panels = page.locator('.atlas-panels');
    await expect(panels).toHaveJSProperty('inert', true);
    await activate(page.getByTestId('street-island-btn'), testInfo);
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(panels).toHaveJSProperty('inert', false);
    await expect(card).toHaveCount(0);
    await activate(page.getByTestId('select-barrigada-btn'), testInfo);
    await expect(card).toBeVisible();
    await expect(walk).toBeEnabled();
    expect(blocked).toEqual([]);
  });

  test('a renderer that fails at entry shows the 3D card with Retry and Island', async ({ page }, testInfo) => {
    await controlWebGL2(page, true, false);
    await page.goto('/');
    await activate(page.getByTestId('target-barrigada-heights'), testInfo);
    await activate(page.getByTestId('walk-btn'), testInfo);
    const unsupported = page.getByTestId('street-unsupported');
    await expect(unsupported).toBeVisible();
    await expect(unsupported).toContainText('Street view needs 3D graphics');
    await expect(unsupported).toContainText('The island map still works');
    await expect(page.getByTestId('street-view')).toHaveAttribute('data-state', 'unsupported');
    await expect(page.getByTestId('street-canvas')).toHaveCount(0);

    // Retry while still failing keeps the card; then it works.
    await activate(page.getByTestId('street-retry-btn'), testInfo);
    await expect(unsupported).toBeVisible();
    await setFlag(page, '__allowStreetWebGL2', true);
    await activate(page.getByTestId('street-retry-btn'), testInfo);
    await waitReady(page);

    // Island from the card path also works after another failure.
    await activate(page.getByTestId('street-island-btn'), testInfo);
    await setFlag(page, '__allowStreetWebGL2', false);
    await activate(page.getByTestId('target-barrigada-heights'), testInfo);
    await activate(page.getByTestId('walk-btn'), testInfo);
    await expect(page.getByTestId('street-unsupported')).toBeVisible();
    await activate(page.getByTestId('street-card-island-btn'), testInfo);
    await expect(page.getByTestId('street-view')).toBeHidden();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
  });
});
