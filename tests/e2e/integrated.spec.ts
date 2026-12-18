import { expect, test, type Page } from '@playwright/test';
import {
  activate,
  centre,
  collectErrors,
  enforceLocalOnly,
  enterStreetView,
  holdUntil,
  isTouch,
  settled,
  Touch,
  waitModeSettled,
  waitReady,
} from './walkHelpers';

const hardware = process.env.GUAM_METAL === '1';
test.use({
  launchOptions: {
    args: hardware
      ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist']
      : ['--enable-unsafe-swiftshader'],
  },
});

const START = { e: 264076, n: 1492191.8, heading: 101.1 };

async function checkLayout(page: Page): Promise<void> {
  const layout = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > window.innerWidth,
    wrapped: Array.from(document.querySelectorAll('[role="tablist"], [data-scroll-row]'))
      .some(row => new Set(Array.from(row.children, child => (child as HTMLElement).offsetTop)).size > 1),
  }));
  expect(layout).toEqual({ overflow: false, wrapped: false });
}

test.describe('p1.06 Integrated launch regressions', () => {
  test('uses only the keyboard to orbit, reset and reach the starting street', async ({ page }) => {
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const map = page.getByTestId('island-3d-viewport');
    await expect(map).toHaveAttribute('data-distance', /[1-9]/);
    const camera = () => map.evaluate(el => [el.dataset.azimuth, el.dataset.polar, el.dataset.distance]);
    const home = await camera();
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    await expect(map).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('+');
    await expect.poll(async () => (await camera())[0]).not.toBe(home[0]);
    await expect.poll(async () => Number((await camera())[2])).toBeLessThan(Number(home[2]));
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('reset-view-btn')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(camera).toEqual(home);
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    await expect(page.getByTestId('target-barrigada-heights')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('close-target-btn')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('walk-btn')).toBeFocused();
    await page.keyboard.press('Enter');
    await waitReady(page);
    await expect(page.getByTestId('street-location')).toHaveText('N Sabana Barrigada Drive');
    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('both marker and persistent control open the area card with Walk and Fly in two taps total', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await checkLayout(page);

    // Path 1: map marker -> area card -> Fly (2 taps total)
    await activate(page.getByTestId('target-barrigada-heights'), testInfo);
    await expect(page.getByTestId('walk-btn')).toBeVisible();
    await expect(page.getByTestId('fly-btn')).toBeVisible();
    await checkLayout(page);
    await activate(page.getByTestId('fly-btn'), testInfo);
    await waitReady(page);
    await waitModeSettled(page, 'fly');
    await checkLayout(page);
    await expect(page.getByTestId('live-status')).toBeEmpty();
    await expect(page.getByTestId('street-loading')).toBeHidden();
    // The atlas toolbar stays mounted behind the street layer. Its buttons
    // must reject focus until the visitor comes back to the island.
    for (const id of ['reset-view-btn', 'sources-btn']) {
      const button = page.getByTestId(id);
      await button.evaluate(el => el.focus());
      await expect(button).not.toBeFocused();
    }

    // Return to Island
    await activate(page.getByTestId('street-island-btn'), testInfo);
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    await expect(page.getByTestId('live-status')).toContainText('Returned to full Guam overview');
    await page.getByTestId('reset-view-btn').focus();
    await expect(page.getByTestId('reset-view-btn')).toBeFocused();

    // Path 2: persistent selector -> area card -> Walk (2 taps total)
    await activate(page.getByTestId('select-barrigada-btn'), testInfo);
    await expect(page.getByTestId('walk-btn')).toBeVisible();
    await expect(page.getByTestId('fly-btn')).toBeVisible();
    await activate(page.getByTestId('walk-btn'), testInfo);
    await waitReady(page);
    await waitModeSettled(page, 'walk');
    await checkLayout(page);
    await expect(page.getByTestId('live-status')).toBeEmpty();

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('keeps movement pad fixed across Walk/Fly switch, exposes descent keys to screen readers, and preserves pose on landscape resize', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    const street = await enterStreetView(page, testInfo);
    await waitReady(page);

    // Screen reader viewport label includes climb and descent keys.
    const viewportLabel = await page.getByTestId('street-viewport').getAttribute('aria-label');
    expect(viewportLabel).toMatch(/Space or Page Up to climb/i);
    expect(viewportLabel).toMatch(/C or Page Down to descend/i);

    // Pad and forward button must not shift when switching Walk -> Fly -> Walk (UI-07).
    const pad = page.getByTestId('street-pad');
    const forwardBtn = page.locator('.pad-btn[data-move="forward"]');
    const padWalkBox = (await pad.boundingBox())!;
    const fwdWalkBox = (await forwardBtn.boundingBox())!;
    await expect(page.getByTestId('street-altitude')).toBeHidden();

    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    await expect(page.getByTestId('street-altitude')).toBeVisible();
    const padFlyBox = (await pad.boundingBox())!;
    const fwdFlyBox = (await forwardBtn.boundingBox())!;
    expect(padFlyBox).toEqual(padWalkBox);
    expect(fwdFlyBox).toEqual(fwdWalkBox);

    // Switch back to Walk and re-verify zero shift.
    await activate(page.getByTestId('street-walk-btn'), testInfo);
    await waitModeSettled(page, 'walk');
    await expect(page.getByTestId('street-altitude')).toBeHidden();
    expect(await pad.boundingBox()).toEqual(padWalkBox);
    expect(await forwardBtn.boundingBox()).toEqual(fwdWalkBox);

    // Walk forward a short distance, resize to landscape, and verify no loss of position.
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => Math.hypot(p.e - START.e, p.n - START.n) > 8, 20_000);
    const beforeResize = await settled(page);
    const originalSize = page.viewportSize()!;
    await page.setViewportSize({ width: 844, height: 390 });
    const canvas = page.getByTestId('street-canvas');
    await expect(canvas).toHaveJSProperty('width', 844);
    await expect(canvas).toHaveJSProperty('height', 390);
    const afterResize = await settled(page);
    expect(afterResize.e).toBeCloseTo(beforeResize.e, 1);
    expect(afterResize.n).toBeCloseTo(beforeResize.n, 1);
    expect(afterResize.heading).toBeCloseTo(beforeResize.heading, 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    for (const id of ['street-walk-btn', 'street-fly-btn', 'street-reset-btn', 'street-sources-btn', 'street-island-btn']) {
      await expect(street.getByTestId(id)).toBeInViewport({ ratio: 1 });
    }
    await page.setViewportSize(originalSize);

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('proves active Reset and Island interruptions while a mode transition is underway', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    const street = await enterStreetView(page, testInfo);
    await waitReady(page);

    // Move away first so a Reset that only cancels takeoff cannot pass.
    const walked = await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, p => p.e > START.e + 4, 20_000);
    expect(walked.e).toBeGreaterThan(START.e + 4);

    // 1. Trigger Fly and prove data-transition === 'to-fly' is underway right when Reset fires.
    const resetInterruption = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="street-view"]')!;
      const flyBtn = el.querySelector<HTMLButtonElement>('[data-testid="street-fly-btn"]')!;
      const resetBtn = el.querySelector<HTMLButtonElement>('[data-testid="street-reset-btn"]')!;
      flyBtn.click();
      const transitionDuring = el.dataset.transition ?? '';
      resetBtn.click();
      return {
        transitionDuring,
        transitionAfter: el.dataset.transition ?? '',
        modeAfter: el.dataset.mode ?? '',
      };
    });
    expect(resetInterruption.transitionDuring).toBe('to-fly');
    expect(resetInterruption.transitionAfter).toBe('');
    expect(resetInterruption.modeAfter).toBe('walk');
    await waitModeSettled(page, 'walk');
    const afterReset = await settled(page);
    expect(afterReset.e).toBeCloseTo(START.e, 1);
    expect(afterReset.n).toBeCloseTo(START.n, 1);
    expect(afterReset.eye - afterReset.ground).toBeCloseTo(1.6, 1);

    // 2. Enter Fly, settle, then trigger Walk and prove data-transition === 'to-walk' right when Island fires.
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    const islandInterruption = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="street-view"]')!;
      const walkBtn = el.querySelector<HTMLButtonElement>('[data-testid="street-walk-btn"]')!;
      const islandBtn = el.querySelector<HTMLButtonElement>('[data-testid="street-island-btn"]')!;
      walkBtn.click();
      const transitionDuring = el.dataset.transition ?? '';
      islandBtn.click();
      return {
        transitionDuring,
        hiddenAfter: el.hidden,
      };
    });
    expect(islandInterruption.transitionDuring).toBe('to-walk');
    expect(islandInterruption.hiddenAfter).toBe(true);
    await expect(street).toBeHidden();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.locator('canvas')).toHaveCount(1);

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('shows visible disabled Fly state during repositioned landing fade and derives HUD road from camera pose', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await enterStreetView(page, testInfo);
    await waitReady(page);

    // Fly north-northeast away from N Sabana over a rooftop near another area.
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');

    // Turn left (northward) and fly over the roof of bldg-014 (>36 m north of N Sabana).
    const canvas = page.getByTestId('street-canvas');
    const { x, y } = await centre(canvas);
    for (let i = 0; i < 3; i += 1) {
      if (isTouch(testInfo)) {
        const touch = await Touch.on(page);
        await touch.start(x, y);
        for (let s = 1; s <= 5; s += 1) await touch.move(x + (150 * s) / 5, y - (10 * s) / 5);
        await touch.end();
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 150, y - 10, { steps: 5 });
        await page.mouse.up();
      }
    }
    await settled(page);
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.n > START.n + 36, 20_000);
    await settled(page);

    // Observe the first faded frame during Walk landing:
    // - flyBtn must be visibly disabled (aria-disabled="true", opacity < 1, cursor: not-allowed)
    // - HUD roadLabel must come from the camera pose (not stale pre-flight N Sabana while still over the roof).
    const fadeCheckPromise = page.evaluate(() => new Promise<{
      ariaDisabled: string | null;
      opacity: number;
      cursor: string;
      roadLabelDuringEarlyFade: string;
      transition: string;
    }>((resolve) => {
      const el = document.querySelector<HTMLElement>('[data-testid="street-view"]')!;
      const flyBtn = el.querySelector<HTMLButtonElement>('[data-testid="street-fly-btn"]')!;
      const canvasEl = el.querySelector('canvas')!;
      const observer = new MutationObserver(() => {
        const op = Number(canvasEl.style.opacity);
        if (el.dataset.transition !== 'to-walk' || !canvasEl.style.opacity || op >= 1) return;
        observer.disconnect();
        const style = getComputedStyle(flyBtn);
        resolve({
          ariaDisabled: flyBtn.getAttribute('aria-disabled'),
          opacity: Number(style.opacity),
          cursor: style.cursor,
          roadLabelDuringEarlyFade: el.dataset.roadLabel ?? '',
          transition: el.dataset.transition ?? '',
        });
      });
      observer.observe(canvasEl, { attributes: true, attributeFilter: ['style'] });
    }));

    await activate(page.getByTestId('street-walk-btn'), testInfo);
    const fadeCheck = await fadeCheckPromise;
    expect(fadeCheck.transition).toBe('to-walk');
    expect(fadeCheck.ariaDisabled).toBe('true');
    expect(fadeCheck.opacity).toBeLessThan(0.8);
    expect(fadeCheck.cursor).toBe('not-allowed');
    // At the start of the fade the camera is still over the rooftop, far from N Sabana.
    expect(fadeCheck.roadLabelDuringEarlyFade).not.toBe('N Sabana Barrigada Drive');

    // After landing completes, Fly is re-enabled and visually restored.
    await waitModeSettled(page, 'walk');
    const flyBtn = page.getByTestId('street-fly-btn');
    await expect(flyBtn).not.toHaveAttribute('aria-disabled', 'true');
    await expect(flyBtn).toHaveCSS('opacity', '1');
    await expect(page.getByTestId('street-notice')).toBeVisible();

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });
});
