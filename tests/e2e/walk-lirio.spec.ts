import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  activate,
  CAPTURE_EVIDENCE,
  centre,
  collectErrors,
  EVIDENCE_DIR,
  enforceLocalOnly,
  holdUntil,
  isTouch,
  pose,
  settled,
  suffix,
  Touch,
  waitModeSettled,
  waitReady,
} from './walkHelpers';

async function captureP108(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (!CAPTURE_EVIDENCE) return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-08-${name}-${suffix(testInfo)}.png`) });
}

const hardware = process.env.GUAM_METAL === '1';
test.use({
  launchOptions: {
    args: hardware
      ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist']
      : ['--enable-unsafe-swiftshader'],
  },
});

const SABANA_START = { e: 264076, n: 1492191.8, heading: 101.1 };
const LIRIO_START = { e: 264442.5, n: 1492279.6, heading: 166.7 };

async function checkCardLayout(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('[data-testid="target-detail-card"]')!;
    const ids = ['walk-btn', 'walk-lirio-btn', 'fly-btn'];
    const boxes = ids.map((id) => {
      const el = card.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      const r = el.getBoundingClientRect();
      return { id, width: r.width, height: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      cardOverflowX: card.scrollWidth - card.clientWidth,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      boxes,
    };
  });
  expect(metrics.overflow).toBeLessThanOrEqual(0);
  expect(metrics.cardOverflowX).toBeLessThanOrEqual(0);
  for (const box of metrics.boxes) {
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(metrics.viewportHeight);
  }
}

async function enterLirio(page: Page, testInfo: TestInfo, selector: 'marker' | 'persistent' = 'marker'): Promise<void> {
  await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
  const trigger = selector === 'marker'
    ? page.getByTestId('target-barrigada-heights')
    : page.getByTestId('select-barrigada-btn');
  await activate(trigger, testInfo);
  await expect(page.getByTestId('walk-lirio-btn')).toBeVisible();
  await activate(page.getByTestId('walk-lirio-btn'), testInfo);
  await waitReady(page);
  await waitModeSettled(page, 'walk');
}

test.describe('p1.08 Walk Lirio in two actions', () => {
  test('enters Walk Lirio in two actions from both selectors, faces south down Lirio, and preserves Walk N Sabana and Fly overhead', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    // Path 1: map marker -> area card -> check layout & keyboard order -> Walk Lirio (2 actions)
    await activate(page.getByTestId('target-barrigada-heights'), testInfo);
    await checkCardLayout(page);
    await captureP108(page, testInfo, 'area-card');

    if (!isTouch(testInfo)) {
      await expect(page.getByTestId('close-target-btn')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('walk-btn')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('walk-lirio-btn')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('fly-btn')).toBeFocused();
    }

    await activate(page.getByTestId('walk-lirio-btn'), testInfo);
    await waitReady(page);
    await waitModeSettled(page, 'walk');

    const street = page.getByTestId('street-view');
    await expect(street).toHaveAttribute('data-entry', 'walk-lirio');
    await expect(page.getByTestId('street-mode')).toHaveText('Walking');
    await expect(page.getByTestId('street-location')).toHaveText('N Sabana and Lirio Avenue');
    await expect(page.getByTestId('street-compass')).toHaveAttribute('aria-label', /Facing south/);
    const start = await pose(page);
    expect(start.e).toBeCloseTo(LIRIO_START.e, 1);
    expect(start.n).toBeCloseTo(LIRIO_START.n, 1);
    expect(start.heading).toBeCloseTo(LIRIO_START.heading, 0);
    expect(start.eye - start.ground).toBeCloseTo(1.6, 1);
    await captureP108(page, testInfo, 'walk-lirio-start');

    // Walk forward south down Lirio Avenue beyond the junction radius.
    const walked = await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.n < LIRIO_START.n - 14, 25_000);
    expect(walked.n).toBeLessThan(LIRIO_START.n - 14);
    await expect(page.getByTestId('street-location')).toHaveText('Lirio Avenue');

    // Return to Island, then verify persistent selector -> Walk Lirio (2 actions)
    await activate(page.getByTestId('street-island-btn'), testInfo);
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await enterLirio(page, testInfo, 'persistent');
    const secondStart = await pose(page);
    expect(secondStart.e).toBeCloseTo(LIRIO_START.e, 1);
    expect(secondStart.n).toBeCloseTo(LIRIO_START.n, 1);
    expect(secondStart.heading).toBeCloseTo(LIRIO_START.heading, 0);

    // Return to Island and confirm Walk N Sabana and Fly overhead retain original starts.
    await activate(page.getByTestId('street-island-btn'), testInfo);
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    await activate(page.getByTestId('select-barrigada-btn'), testInfo);
    await activate(page.getByTestId('walk-btn'), testInfo);
    await waitReady(page);
    await waitModeSettled(page, 'walk');
    const sabana = await pose(page);
    expect(sabana.e).toBeCloseTo(SABANA_START.e, 1);
    expect(sabana.n).toBeCloseTo(SABANA_START.n, 1);
    expect(sabana.heading).toBeCloseTo(SABANA_START.heading, 1);

    await activate(page.getByTestId('street-island-btn'), testInfo);
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    await activate(page.getByTestId('target-barrigada-heights'), testInfo);
    await activate(page.getByTestId('fly-btn'), testInfo);
    await waitReady(page);
    await waitModeSettled(page, 'fly');
    const flyStart = await pose(page);
    expect(flyStart.e).toBeCloseTo(SABANA_START.e, 1);
    expect(flyStart.n).toBeCloseTo(SABANA_START.n, 1);
    expect(flyStart.heading).toBeCloseTo(SABANA_START.heading, 1);

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('Reset during mode change and Return to start both restore the Walk Lirio start, and Sources stays accessible', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await enterLirio(page, testInfo, 'marker');

    // Walk away from the northern junction.
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.n < LIRIO_START.n - 8, 20_000);
    await settled(page);

    // 1. Reset while a to-fly transition is underway must return to Lirio start.
    const interrupted = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="street-view"]')!;
      const flyBtn = el.querySelector<HTMLButtonElement>('[data-testid="street-fly-btn"]')!;
      const resetBtn = el.querySelector<HTMLButtonElement>('[data-testid="street-reset-btn"]')!;
      flyBtn.click();
      const transitionDuring = el.dataset.transition ?? '';
      resetBtn.click();
      return { transitionDuring, modeAfter: el.dataset.mode ?? '', transitionAfter: el.dataset.transition ?? '' };
    });
    expect(interrupted.transitionDuring).toBe('to-fly');
    expect(interrupted.modeAfter).toBe('walk');
    expect(interrupted.transitionAfter).toBe('');
    await waitModeSettled(page, 'walk');
    const afterTransitionReset = await settled(page);
    expect(afterTransitionReset.e).toBeCloseTo(LIRIO_START.e, 1);
    expect(afterTransitionReset.n).toBeCloseTo(LIRIO_START.n, 1);
    expect(afterTransitionReset.heading).toBeCloseTo(LIRIO_START.heading, 0);

    // 2. Fly off-road over a yard/rooftop, switch to Walk for repositioned landing, then click Return to start.
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    // Turn west off Lirio over buildings/yards.
    const canvas = page.getByTestId('street-canvas');
    const { x, y } = await centre(canvas);
    for (let i = 0; i < 2; i += 1) {
      if (isTouch(testInfo)) {
        const touch = await Touch.on(page);
        await touch.start(x, y);
        for (let s = 1; s <= 4; s += 1) await touch.move(x - (140 * s) / 4, y);
        await touch.end();
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 140, y, { steps: 4 });
        await page.mouse.up();
      }
    }
    await settled(page);
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => Math.hypot(p.e - LIRIO_START.e, p.n - LIRIO_START.n) > 25, 20_000);
    await settled(page);

    await activate(page.getByTestId('street-walk-btn'), testInfo);
    await waitModeSettled(page, 'walk');
    await expect(page.getByTestId('street-notice')).toBeVisible();
    await activate(page.getByTestId('street-fallback-start-btn'), testInfo);
    await waitModeSettled(page, 'walk');
    await expect(page.getByTestId('street-notice')).toBeHidden();
    const afterReturn = await settled(page);
    expect(afterReturn.e).toBeCloseTo(LIRIO_START.e, 1);
    expect(afterReturn.n).toBeCloseTo(LIRIO_START.n, 1);
    expect(afterReturn.heading).toBeCloseTo(LIRIO_START.heading, 0);

    // 3. Sources opens and closes cleanly from Walk Lirio.
    const sourcesBtn = page.getByTestId('street-sources-btn');
    await activate(sourcesBtn, testInfo);
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    if (isTouch(testInfo)) await page.getByTestId('sources-close-btn').tap();
    else await page.keyboard.press('Escape');
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    if (isTouch(testInfo)) await expect(page.getByTestId('street-viewport')).toBeFocused();
    else await expect(sourcesBtn).toBeFocused();

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('Back and Island return to Guam, Forward restarts Walk Lirio, reload starts on Guam, and reduced motion works', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const homeUrl = page.url();

    await enterLirio(page, testInfo, 'persistent');
    // History stores only entry choice, never pose/coordinates, and leaves URL unchanged.
    const historyState = await page.evaluate(() => window.history.state);
    // Besides the choice, only a random per-load token (letters and digits, no numbers with meaning).
    expect(historyState).toEqual({ exploreGuam: 'walk-lirio', exploreGuamLoad: expect.stringMatching(/^[a-z0-9]{4,16}$/) });
    expect(page.url()).toBe(homeUrl);

    // Switch to Fly (instant under reduced motion) and move away.
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => Math.hypot(p.e - LIRIO_START.e, p.n - LIRIO_START.n) > 15, 20_000);

    // Back returns to Guam overview.
    await page.goBack();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('street-view')).toBeHidden();
    await expect(page).toHaveURL(homeUrl);

    // Forward restarts Walk Lirio in its initial Walk mode at the Lirio start.
    await page.goForward();
    await waitReady(page);
    await waitModeSettled(page, 'walk');
    const afterForward = await pose(page);
    expect(afterForward.e).toBeCloseTo(LIRIO_START.e, 1);
    expect(afterForward.n).toBeCloseTo(LIRIO_START.n, 1);
    expect(afterForward.heading).toBeCloseTo(LIRIO_START.heading, 0);

    // Island returns to Guam, and Forward restarts Walk Lirio again.
    await activate(page.getByTestId('street-island-btn'), testInfo);
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await page.goForward();
    await waitReady(page);
    await waitModeSettled(page, 'walk');
    const afterSecondForward = await pose(page);
    expect(afterSecondForward.e).toBeCloseTo(LIRIO_START.e, 1);
    expect(afterSecondForward.n).toBeCloseTo(LIRIO_START.n, 1);

    // Reload always starts on Guam and clears the stored entry.
    await page.reload();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('street-view')).toBeHidden();
    expect(await page.evaluate(() => window.history.state?.exploreGuam)).toBeUndefined();

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test('compact controls stay legible and fixed in both walking and flight', async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await enterLirio(page, info, 'marker');
  const pad = page.locator('.street-pad');
  const before = await pad.boundingBox();
  const fly = page.getByTestId('street-fly-btn');
  if (!isTouch(info)) {
    expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(true);
    // Reproduce the temporary disabled state during a repositioned landing without racing its fade.
    await fly.evaluate(el => el.setAttribute('aria-disabled', 'true'));
    await fly.hover({ force: true });
    await expect(fly).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await fly.evaluate(el => el.removeAttribute('aria-disabled'));
  }
  await activate(fly, info, false);
  await waitModeSettled(page, 'fly');
  expect(await pad.boundingBox()).toEqual(before);
  const metrics = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('.street-topbar button, .street-controls-bottom button')];
    return {
      smallest: Math.min(...buttons.flatMap(b => [b.getBoundingClientRect().width, b.getBoundingClientRect().height])),
      top: document.querySelector('.street-topbar')!.getBoundingClientRect().height,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(metrics.smallest).toBeGreaterThanOrEqual(44);
  expect(metrics.top).toBeLessThanOrEqual(80);
  expect(metrics.overflow).toBeLessThanOrEqual(0);
  if (!isTouch(info)) {
    for (const button of [page.locator('.pad-btn[data-move="forward"]'), page.getByTestId('fly-climb-btn')]) {
      await button.hover();
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(button).toHaveCSS('background-color', 'rgb(37, 89, 105)');
    }
  }
});
