import fs from 'node:fs';
import path from 'node:path';
import { pointInRing } from '../../src/detail/walkModel';
import { readManifestJson } from '../unit/detailFixture';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  activate,
  CAPTURE_EVIDENCE,
  centre,
  collectErrors,
  EVIDENCE_DIR,
  enforceLocalOnly,
  enterStreetView,
  holdUntil,
  isTouch,
  settled,
  suffix,
  Touch,
  waitModeSettled,
  waitReady,
} from './walkHelpers';

// Flight view uses the same WebGL 2 renderer as street view (SwiftShader in headless Chromium).
test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader'] } });

const START = { e: 264076, n: 1492191.8, heading: 101.1 };

interface FlightTelemetry {
  mode: string;
  transition: string;
  e: number;
  n: number;
  heading: number;
  pitch: number;
  ground: number;
  eye: number;
  altitude: number;
  agl: number;
  ceiling: number;
  limit: string;
  repositioned: boolean;
  roadLabel: string;
}

async function captureP104(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (!CAPTURE_EVIDENCE) return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-04-${name}-${suffix(testInfo)}.png`) });
}

async function flightPose(page: Page): Promise<FlightTelemetry> {
  return page.getByTestId('street-view').evaluate((el: HTMLElement) => {
    const d = el.dataset;
    return {
      mode: d.mode ?? '',
      transition: d.transition ?? '',
      e: Number(d.e),
      n: Number(d.n),
      heading: Number(d.heading),
      pitch: Number(d.pitch),
      ground: Number(d.ground),
      eye: Number(d.eye),
      altitude: Number(d.altitude),
      agl: Number(d.agl),
      ceiling: Number(d.ceiling),
      limit: d.limit ?? '',
      repositioned: d.repositioned === 'true',
      roadLabel: d.roadLabel ?? '',
    };
  });
}

async function settledFlightPose(page: Page, expectedMode: 'walk' | 'fly'): Promise<FlightTelemetry> {
  await waitModeSettled(page, expectedMode);
  return flightPose(page);
}

async function holdAltitude(
  page: Page,
  testInfo: TestInfo,
  direction: 'ascend' | 'descend',
  until: (p: FlightTelemetry) => boolean,
  timeoutMs = 25_000,
): Promise<FlightTelemetry> {
  let touch: Touch | null = null;
  const key = direction === 'ascend' ? 'PageUp' : 'PageDown';
  const testId = direction === 'ascend' ? 'fly-climb-btn' : 'fly-descend-btn';
  if (isTouch(testInfo)) {
    touch = await Touch.on(page);
    const { x, y } = await centre(page.getByTestId(testId));
    await touch.start(x, y);
  } else {
    await page.keyboard.down(key);
  }
  const started = Date.now();
  try {
    for (;;) {
      const p = await flightPose(page);
      if (until(p)) return p;
      if (Date.now() - started > timeoutMs) {
        throw new Error(`Timed out holding ${direction}: ${JSON.stringify(p)}`);
      }
      await page.waitForTimeout(40);
    }
  } finally {
    if (touch) await touch.end();
    else await page.keyboard.up(key);
  }
}

async function dragLook(page: Page, testInfo: TestInfo, dx: number, dy: number): Promise<void> {
  const { x, y } = await centre(page.getByTestId('street-canvas'));
  if (isTouch(testInfo)) {
    const touch = await Touch.on(page);
    await touch.start(x, y);
    for (let i = 1; i <= 5; i += 1) {
      await touch.move(x + (dx * i) / 5, y + (dy * i) / 5);
    }
    await touch.end();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
  }
}

test.describe('p1.04 Fly above the roofs and land facing the same way', () => {
  test('flies directly from the area card, turns twice and restores the chosen entry on Forward', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    await page.goto('/');
    await activate(page.getByTestId('select-barrigada-btn'), testInfo);
    const fly = page.getByTestId('fly-btn');
    for (const action of [page.getByTestId('walk-btn'), fly]) {
      await expect(action).toBeInViewport({ ratio: 1 });
      const box = (await action.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await expect(page.getByTestId('island-3d-viewport')).toHaveAttribute('data-distance', isTouch(testInfo) ? '16500' : '12500');
    await captureP104(page, testInfo, 'choose-mode');
    await activate(fly, testInfo);
    await waitReady(page);
    const start = await settledFlightPose(page, 'fly');
    expect(start.agl).toBeGreaterThanOrEqual(17);
    await expect(page.getByTestId('target-detail-card')).toHaveCount(0);
    await expect(page.getByTestId('walk-btn')).toHaveCount(0);
    await expect(page.locator('.atlas-topbar')).toHaveJSProperty('inert', true);
    const compass = page.getByTestId('street-compass');
    await expect(compass).toHaveAttribute('aria-label', /Facing east/);
    await expect(compass.locator('svg')).toHaveCSS('width', '52px');
    const turn = page.locator('.pad-btn[data-move="turn-right"]');
    const box = await turn.boundingBox();
    const { x, y } = await centre(turn);
    for (let i = 0; i < 2; i++) {
      const before = await flightPose(page);
      if (isTouch(testInfo)) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await expect.poll(async () => (await flightPose(page)).heading).toBeGreaterThan(before.heading);
      expect(await turn.boundingBox()).toEqual(box);
    }
    await page.goBack();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await page.goForward();
    await waitReady(page);
    await waitModeSettled(page, 'fly');
    await page.reload();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    expect(await page.evaluate(() => history.state?.exploreGuam)).toBeUndefined();
    expect(blocked).toEqual([]);
  });

  test('accepts Space after a pointer takeoff and finishes switching behind Sources', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    await page.goto('/');
    const street = await enterStreetView(page, testInfo);
    await waitReady(page);
    const viewport = page.getByTestId('street-viewport');
    const fly = page.getByTestId('street-fly-btn');
    await activate(fly, testInfo, false);
    const lifted = await settledFlightPose(page, 'fly');
    await expect(viewport).toBeFocused();
    await page.keyboard.down('Space');
    try {
      // Sample on animation frames inside Chromium. With software WebGL a
      // single traced locator round trip can take longer than the climb.
      await page.waitForFunction((start) => {
        const street = document.querySelector<HTMLElement>('[data-testid="street-view"]');
        return street?.dataset.mode === 'fly' && Number(street.dataset.altitude) > start + 1;
      }, lifted.altitude, { polling: 'raf', timeout: 8_000 });
    } finally {
      await page.keyboard.up('Space');
    }
    await expect(viewport).toBeFocused();
    expect((await flightPose(page)).altitude).toBeGreaterThan(lifted.altitude + 1);
    await activate(page.getByTestId('street-walk-btn'), testInfo, false);
    await expect(viewport).toBeFocused();
    await waitModeSettled(page, 'walk');
    // Space on a focused button must continue to activate that button.
    await fly.focus();
    await page.keyboard.press('Space');
    await expect(fly).toBeFocused();
    await waitModeSettled(page, 'fly');
    await street.evaluate((el) => {
      el.querySelector<HTMLButtonElement>('[data-testid="street-walk-btn"]')!.click();
      el.querySelector<HTMLButtonElement>('[data-testid="street-sources-btn"]')!.click();
    });
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    await expect(street).toHaveAttribute('data-transition', '', { timeout: 1500 });
    await expect(page.getByTestId('street-canvas')).toHaveCSS('opacity', '1');
    const landed = await settledFlightPose(page, 'walk');
    expect(landed.agl).toBeCloseTo(1.6, 1);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('street-sources-btn')).toBeFocused();
    expect(blocked).toEqual([]);
  });

  test('switches to Fly in one tap, climbs to ceiling and descends, hits west edge and returns', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await enterStreetView(page, testInfo);
    await waitReady(page);

    const walkBtn = page.getByTestId('street-walk-btn');
    const flyBtn = page.getByTestId('street-fly-btn');
    await expect(walkBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(flyBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('street-altitude')).toBeHidden();

    // One-tap switch to Fly: lifts vertically with heading preserved.
    const before = await flightPose(page);
    await activate(flyBtn, testInfo);
    const lifted = await settledFlightPose(page, 'fly');
    await expect(page.getByTestId('street-mode')).toHaveText('Flying');
    await expect(walkBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(flyBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('street-altitude')).toBeVisible();
    expect(lifted.e).toBeCloseTo(before.e, 1);
    expect(lifted.n).toBeCloseTo(before.n, 1);
    expect(lifted.heading).toBeCloseTo(before.heading, 1);
    expect(lifted.agl).toBeGreaterThanOrEqual(17);

    // Check layout, overflow, and >=44px touch targets in Fly mode.
    const metrics = await page.evaluate(() => {
      const ids = [
        'street-walk-btn',
        'street-fly-btn',
        'street-reset-btn',
        'street-sources-btn',
        'street-island-btn',
        'fly-climb-btn',
        'fly-descend-btn',
      ];
      const pads = [...document.querySelectorAll('.pad-btn')];
      const boxes = [...ids.map((id) => document.querySelector(`[data-testid="${id}"]`)!), ...pads]
        .map((el) => el.getBoundingClientRect());
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        smallest: Math.min(...boxes.flatMap((b) => [b.width, b.height])),
        offscreen: boxes.filter((b) => b.right > window.innerWidth || b.bottom > window.innerHeight || b.left < 0 || b.top < 0).length,
      };
    });
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.smallest).toBeGreaterThanOrEqual(44);
    expect(metrics.offscreen).toBe(0);

    await captureP104(page, testInfo, 'fly-over-streets');

    // Held climb reaches the finite ceiling, signals limit, then descends immediately.
    if (isTouch(testInfo)) await page.locator('.pad-btn[data-move="run"]').tap();
    else await page.keyboard.down('ShiftLeft');
    const atCeiling = await holdAltitude(page, testInfo, 'ascend', (p) => p.limit.includes('ceiling'));
    if (!isTouch(testInfo)) await page.keyboard.up('ShiftLeft');
    expect(atCeiling.altitude).toBeCloseTo(atCeiling.ceiling, 0);
    await expect(page.getByTestId('street-limit')).toBeVisible();
    await expect(page.getByTestId('street-limit')).toContainText('Flight ceiling reached');
    await captureP104(page, testInfo, 'fly-ceiling');

    const descended = await holdAltitude(page, testInfo, 'descend', (p) => p.altitude < atCeiling.ceiling - 20);
    expect(descended.altitude).toBeLessThan(atCeiling.ceiling - 20);
    await expect(page.getByTestId('street-limit')).toBeHidden({ timeout: 5_000 });

    // Turn west and fly to the west edge: outward motion stops, then immediate return.
    await activate(page.locator('.pad-btn[data-move="turn-around"]'), testInfo, false);
    await expect.poll(async () => (await flightPose(page)).heading).toBeCloseTo(281.1, 0);
    const atWest = await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.limit.includes('west'));
    expect(atWest.e).toBeLessThan(264001.5);
    await expect(page.getByTestId('street-limit')).toContainText('Edge of the Barrigada Heights sample (west)');

    const returned = await holdUntil(page, testInfo, { key: 'KeyS', pad: 'back' }, (p) => p.e > atWest.e + 8, 15_000);
    expect(returned.e).toBeGreaterThan(atWest.e + 8);
    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('lands safely from over a roof and near an edge with heading preserved and fallback to start', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await enterStreetView(page, testInfo);
    await waitReady(page);

    // Three short drags also fit the phone viewport. Aim up the long axis of the roof.
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    for (let i = 0; i < 3; i++) await dragLook(page, testInfo, 150, -10);
    await settled(page);
    const aimed = await flightPose(page);
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.n > START.n + 36, 20_000);
    await settled(page);
    const overRoof = await flightPose(page);
    const building = readManifestJson().buildings.find((b) => pointInRing(overRoof.e, overRoof.n, b.ring));
    // The original landing fixture, identified by its canonical outline after renumbering.
    expect(building?.ring).toEqual([
      [264060.6, 1492222.9], [264063.5, 1492222], [264062.2, 1492217.7],
      [264078.6, 1492212.6], [264094.8, 1492264.1], [264075.4, 1492270.2],
    ]);
    expect(overRoof.eye).toBeGreaterThan(building!.top);

    // Tap Walk: lands on nearest safe street with heading preserved and shows explanation + Return to start.
    // Press Fly again during the first faded frame, without relying on wall-clock sleeps.
    await page.evaluate(() => {
      const street = document.querySelector<HTMLElement>('[data-testid="street-view"]')!;
      const canvas = street.querySelector('canvas')!;
      const observer = new MutationObserver(() => {
        if (street.dataset.transition !== 'to-walk' || !canvas.style.opacity || Number(canvas.style.opacity) >= 1) return;
        observer.disconnect();
        street.querySelector<HTMLButtonElement>('[data-testid="street-fly-btn"]')!.click();
        street.dataset.fadeInterrupted = street.dataset.transition;
        street.querySelector<HTMLButtonElement>('[data-testid="street-sources-btn"]')!.click();
      });
      observer.observe(canvas, { attributes: true, attributeFilter: ['style'] });
    });
    await activate(page.getByTestId('street-walk-btn'), testInfo);
    await expect(page.getByTestId('street-view')).toHaveAttribute('data-fade-interrupted', 'to-walk');
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    await expect(page.getByTestId('street-canvas')).toHaveCSS('opacity', '1');
    const landed = await settledFlightPose(page, 'walk');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    await expect(page.getByTestId('street-mode')).toHaveText('Walking');
    expect(landed.heading).toBeCloseTo(overRoof.heading, 0);
    expect(landed.heading).toBeCloseTo(aimed.heading, 0);
    expect(landed.eye - landed.ground).toBeCloseTo(1.6, 1);
    expect(landed.repositioned).toBe(true);

    const notice = page.getByTestId('street-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('from a rooftop');
    await expect(notice).toContainText('keeping your heading');
    await expect(page.getByTestId('street-canvas')).toHaveCSS('opacity', '1');
    const fallbackBtn = page.getByTestId('street-fallback-start-btn');
    await expect(fallbackBtn).toBeVisible();
    const fbBox = (await fallbackBtn.boundingBox())!;
    expect(Math.min(fbBox.width, fbBox.height)).toBeGreaterThanOrEqual(44);
    await captureP104(page, testInfo, 'land-repositioned');

    // Activate fallback to start -> returns to exact N Sabana start and hides notice.
    await activate(fallbackBtn, testInfo);
    const atStart = await settled(page);
    expect(atStart.e).toBeCloseTo(START.e, 1);
    expect(atStart.n).toBeCloseTo(START.n, 1);
    expect(atStart.heading).toBeCloseTo(START.heading, 1);
    await expect(notice).toBeHidden();

    // Near-edge landing: fly west to the edge, then land safely inside bounds.
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    await activate(page.locator('.pad-btn[data-move="turn-around"]'), testInfo, false);
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.limit.includes('west'), 25_000);
    const edgeFly = await flightPose(page);
    await activate(page.getByTestId('street-walk-btn'), testInfo);
    const edgeLand = await settledFlightPose(page, 'walk');
    expect(edgeLand.e).toBeGreaterThanOrEqual(264000.5);
    expect(edgeLand.heading).toBeCloseTo(edgeFly.heading, 0);
    expect(edgeLand.eye - edgeLand.ground).toBeCloseTo(1.6, 1);
    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('captures the Route 16 junction from above facing 301 degrees', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await enterStreetView(page, testInfo);
    await waitReady(page);

    // Take off and frame the same Route 16 junction at both viewport sizes.
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    await activate(page.locator('.pad-btn[data-move="turn-around"]'), testInfo, false);
    await expect.poll(async () => (await flightPose(page)).heading).toBeCloseTo(281.1, 0);
    // Use discrete pad steps for photographic framing. Holding until a sampled
    // position can overshoot on a slow renderer. Other journeys exercise holds.
    const origin = await flightPose(page);
    const climb = page.getByTestId('fly-climb-btn');
    const forward = page.locator('.pad-btn[data-move="forward"]');
    for (let i = 0; i < 5; i++) await climb.press('Enter');
    for (let i = 0; i < 4; i++) await forward.press('Enter');
    await dragLook(page, testInfo, -90, -170);
    await expect.poll(async () => (await flightPose(page)).heading).toBeCloseTo(301, 0);
    const aerial = await flightPose(page);
    expect(aerial.altitude - origin.altitude).toBeCloseTo(20, 1);
    expect(Math.hypot(aerial.e - origin.e, aerial.n - origin.n)).toBeCloseTo(24, 1);
    expect(aerial.agl).toBeGreaterThan(32);
    const junction = readManifestJson().junctions.find((j) => j.id === 'route-16')!;
    const east = junction.e - aerial.e;
    const north = junction.n - aerial.n;
    const distance = Math.hypot(east, north);
    expect(distance).toBeLessThan(48);
    // Proximity alone allowed a capture looking past the junction. Require it
    // inside the central 18 degrees of the camera (portrait half-width is 18.5°).
    const rad = Math.PI / 180;
    const drop = aerial.eye - junction.ground;
    const ahead = east * Math.sin(aerial.heading * rad) + north * Math.cos(aerial.heading * rad);
    const depth = ahead * Math.cos(aerial.pitch * rad) - drop * Math.sin(aerial.pitch * rad);
    expect(depth / Math.hypot(distance, drop)).toBeGreaterThan(Math.cos(18 * rad));
    await captureP104(page, testInfo, 'junction-route16-aerial');

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('handles reset mid-switch, repeated toggles, blur, Sources, landscape resize, Island return and reduced motion', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    const street = await enterStreetView(page, testInfo);
    await waitReady(page);

    const walkBtn = page.getByTestId('street-walk-btn');
    const flyBtn = page.getByTestId('street-fly-btn');
    const resetBtn = page.getByTestId('street-reset-btn');

    const flyBoxBefore = (await flyBtn.boundingBox())!;

    // Reset mid-switch: start Fly, immediately click Reset -> returns cleanly to walk start.
    await activate(flyBtn, testInfo);
    await activate(resetBtn, testInfo);
    const afterMidReset = await settledFlightPose(page, 'walk');
    expect(afterMidReset.e).toBeCloseTo(START.e, 1);
    expect(afterMidReset.n).toBeCloseTo(START.n, 1);
    expect(afterMidReset.eye - afterMidReset.ground).toBeCloseTo(1.6, 1);

    // Repeated rapid toggles + repeat taps on Fly keep button bounds stable (UI-07).
    for (let i = 0; i < 2; i += 1) {
      await activate(flyBtn, testInfo, false);
      await activate(walkBtn, testInfo, false);
    }
    await activate(flyBtn, testInfo, false);
    await activate(flyBtn, testInfo, false);
    const settledFly = await settledFlightPose(page, 'fly');
    expect(settledFly.agl).toBeGreaterThan(15);
    await page.mouse.move(0, 400);
    await expect.poll(() => flyBtn.boundingBox()).toEqual(flyBoxBefore);

    // Interruption / blur while climbing stops motion cleanly.
    if (isTouch(testInfo)) {
      const touch = await Touch.on(page);
      const pos = await centre(page.getByTestId('fly-climb-btn'));
      await touch.start(pos.x, pos.y);
      await page.waitForTimeout(250);
      await touch.cancel();
    } else {
      await page.keyboard.down('PageUp');
      await page.waitForTimeout(250);
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    }
    const afterBlur = await flightPose(page);
    await page.waitForTimeout(350);
    expect(await flightPose(page)).toEqual(afterBlur);
    if (!isTouch(testInfo)) await page.keyboard.up('PageUp');

    // Sources overlay opens over Fly mode and closes back to Fly with focus restored.
    const sourcesBtn = page.getByTestId('street-sources-btn');
    await activate(sourcesBtn, testInfo);
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    if (isTouch(testInfo)) await page.getByTestId('sources-close-btn').tap();
    else await page.keyboard.press('Escape');
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    if (isTouch(testInfo)) await expect(page.getByTestId('street-viewport')).toBeFocused();
    else await expect(sourcesBtn).toBeFocused();
    await expect(street).toHaveAttribute('data-mode', 'fly');

    // Landscape resize (844x390) keeps all 5 controls and altitude visible without overflow.
    const initialSize = page.viewportSize()!;
    await page.setViewportSize({ width: 844, height: 390 });
    for (const label of ['Walk', 'Fly', 'Reset', 'Sources', 'Island']) {
      await expect(street.getByText(label, { exact: true })).toBeInViewport({ ratio: 1 });
    }
    await expect(page.getByTestId('fly-climb-btn')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.setViewportSize(initialSize);

    // Immediate Island return mid-switch: start Walk transition, click Island at once.
    await activate(walkBtn, testInfo, false);
    await activate(page.getByTestId('street-island-btn'), testInfo, false);
    await expect(street).toBeHidden();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.locator('canvas')).toHaveCount(1);

    // Reload always starts at the island.
    await page.reload();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(street).toBeHidden();

    // Reduced motion switches between Walk and Fly instantaneously.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await enterStreetView(page, testInfo);
    await waitReady(page);
    await activate(flyBtn, testInfo);
    await expect(street).toHaveAttribute('data-mode', 'fly');
    await expect(street).toHaveAttribute('data-transition', '');
    await activate(walkBtn, testInfo);
    await expect(street).toHaveAttribute('data-mode', 'walk');
    await expect(street).toHaveAttribute('data-transition', '');

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('records cold-cache enter time and flight frame times at 10 Mbps / 100 ms', async ({ page, browserName }, testInfo) => {
    test.setTimeout(90_000);
    test.skip(browserName !== 'chromium', 'Network throttling uses the Chromium DevTools protocol');
    const blocked = await enforceLocalOnly(page);
    await page.goto('/');
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 100,
      downloadThroughput: (10 * 1024 * 1024) / 8,
      uploadThroughput: (10 * 1024 * 1024) / 8,
    });
    const bytes: Record<string, number> = {};
    page.on('requestfinished', async (request) => {
      const url = new URL(request.url());
      if (!/barrigada|streetView/.test(url.pathname)) return;
      const sizes = await request.sizes();
      bytes[url.pathname.replace(/-[\w-]{8}\.js$/, '.js')] = sizes.responseBodySize + sizes.responseHeadersSize;
    });
    await activate(page.getByTestId('select-barrigada-btn'), testInfo);
    const started = Date.now();
    await activate(page.getByTestId('walk-btn'), testInfo);
    const street = await waitReady(page);
    const enterMs = Date.now() - started;
    const pageEnterMs = Number(await street.getAttribute('data-enter-ms'));
    const detailBytes = Number(await street.getAttribute('data-detail-bytes'));
    const gpu = await street.getAttribute('data-gpu');
    const gpuMode = await street.getAttribute('data-gpu-mode');

    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');

    // Measure frame times during 3 seconds of turning in place in Fly mode.
    let touch: Touch | null = null;
    if (isTouch(testInfo)) {
      touch = await Touch.on(page);
      const p = await centre(page.locator('.pad-btn[data-move="turn-left"]'));
      await touch.start(p.x, p.y);
    } else {
      await page.keyboard.down('ArrowLeft');
    }
    const frames = await page.evaluate(() => new Promise<number[]>((resolve) => {
      const times: number[] = [];
      let last = performance.now();
      const end = last + 3000;
      const tick = (now: number) => {
        times.push(now - last);
        last = now;
        if (now < end) requestAnimationFrame(tick);
        else resolve(times.slice(1));
      };
      requestAnimationFrame(tick);
    }));
    if (touch) await touch.end();
    else await page.keyboard.up('ArrowLeft');

    frames.sort((a, b) => a - b);
    const record = {
      project: testInfo.project.name,
      viewport: page.viewportSize(),
      throttle: '10 Mbps down/up, 100 ms latency, cache disabled',
      enterMsFromWalkTap: enterMs,
      enterMsInPage: pageEnterMs,
      detailDataBytes: detailBytes,
      transferredBytes: bytes,
      gpu,
      gpuMode,
      medianFrameMs: Number(frames[Math.floor(frames.length / 2)]!.toFixed(1)),
      p90FrameMs: Number(frames[Math.floor(frames.length * 0.9)]!.toFixed(1)),
      frames: frames.length,
    };
    console.log('p1.04 performance', JSON.stringify(record));
    if (CAPTURE_EVIDENCE) {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(EVIDENCE_DIR, `p1-04-performance-${testInfo.project.name}.json`),
        `${JSON.stringify(record, null, 2)}\n`,
      );
    }
    expect(detailBytes).toBeGreaterThan(500_000);
    expect(enterMs).toBeLessThan(8_000);
    expect(blocked).toEqual([]);
  });
});
