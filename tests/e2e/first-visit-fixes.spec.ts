import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { LOCAL_MODEL_FORMAT, LOCAL_MODEL_SCHEMA_VERSION, MAX_LOCAL_MODEL_BYTES } from '../../src/detail/localModel';
import type { DetailBuilding, DetailManifest } from '../../src/detail/types';
import { localCentre, outlineRef } from '../localFixture';
import {
  activate,
  centre,
  collectErrors,
  enforceLocalOnly,
  holdUntil,
  isTouch,
  pose,
  settled,
  Touch,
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

function makeSyntheticModelJson(building: DetailBuilding = measuredBuilding) {
  const [ce, cn] = localCentre(building.ring);
  const base = 0.25;
  const wallTop = Math.min(building.top - building.base - 0.8, base + 2.0);
  return {
    format: LOCAL_MODEL_FORMAT,
    schemaVersion: LOCAL_MODEL_SCHEMA_VERSION,
    manifestSha256,
    outlineRef: outlineRef(manifestSha256, building.ring),
    parts: [
      {
        kind: 'box',
        center: [ce, cn],
        size: [1.2, 1.2],
        base,
        top: wallTop,
        yawDeg: 0,
        material: 'stucco-warm',
      },
    ],
  };
}

async function enterWalkLirio(page: Page, testInfo: TestInfo): Promise<void> {
  await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
  await activate(page.getByTestId('target-barrigada-heights'), testInfo);
  await activate(page.getByTestId('walk-lirio-btn'), testInfo);
  await waitReady(page);
  await waitModeSettled(page, 'walk');
}

async function holdClimbToCeiling(page: Page, testInfo: TestInfo, whileHeld?: () => Promise<void>): Promise<void> {
  let touch: Touch | null = null;
  if (isTouch(testInfo)) {
    await page.locator('.pad-btn[data-move="run"]').tap();
    touch = await Touch.on(page);
    const { x, y } = await centre(page.getByTestId('fly-climb-btn'));
    await touch.start(x, y);
  } else {
    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('PageUp');
  }
  try {
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="street-view"]');
      return (el?.dataset.limit ?? '').includes('ceiling');
    }, null, { timeout: 25_000 });
    if (whileHeld) await whileHeld();
  } finally {
    if (touch) {
      await touch.end();
    } else {
      await page.keyboard.up('PageUp');
      await page.keyboard.up('ShiftLeft');
    }
  }
}

test.describe('p1.14 first-visit QA fixes', () => {
  test('1. Back closes Sources without leaving Lirio or losing position/model; closing Sources leaves no stray history entry (island and street)', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);

    await page.goto('/');
    const homeUrl = page.url();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    // Island Sources: Back closes Sources and stays on island.
    await activate(page.getByTestId('sources-btn'), testInfo);
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page).toHaveURL(homeUrl);

    // Island Sources closed by Close button, Escape (desktop), or backdrop leaves no stray history entry
    // so Back afterward leaves the page (behaves as today).
    const islandCloseMethods: Array<'button' | 'escape' | 'backdrop'> = isTouch(testInfo)
      ? ['button', 'backdrop']
      : ['button', 'escape', 'backdrop'];
    for (const method of islandCloseMethods) {
      await activate(page.getByTestId('sources-btn'), testInfo);
      await expect(page.getByTestId('sources-dialog')).toBeVisible();
      if (method === 'button') {
        await activate(page.getByTestId('sources-close-btn'), testInfo, false);
      } else if (method === 'escape') {
        await page.keyboard.press('Escape');
      } else {
        await page.getByTestId('sources-backdrop').click({ position: { x: 4, y: 4 } });
      }
      await expect(page.getByTestId('sources-dialog')).toBeHidden();
      await expect.poll(() => page.evaluate(() => Boolean(window.history.state?.exploreGuamSources))).toBe(false);
    }
    // Single Back after closing island Sources leaves the page cleanly (no stray entry left behind).
    await page.goBack();
    await expect(page).toHaveURL('about:blank');
    await page.goForward();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    // Enter Walk Lirio, walk away from start, load a local model, then press browser Back.
    await enterWalkLirio(page, testInfo);
    const startPose = await pose(page);
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.n < startPose.n - 8, 20_000);
    const walkedPose = await settled(page);
    expect(walkedPose.n).toBeLessThan(startPose.n - 7);

    await activate(page.getByTestId('street-sources-btn'), testInfo);
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    await page.getByTestId('local-model-input').setInputFiles({
      name: 'keep-on-back.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(makeSyntheticModelJson()), 'utf-8'),
    });
    const street = page.getByTestId('street-view');
    await expect(street).toHaveAttribute('data-local-model', 'active');

    // First Back: closes Sources and leaves the visitor at the exact street position with model active.
    await page.goBack();
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    await expect(street).toBeVisible();
    await expect(street).toHaveAttribute('data-local-model', 'active');
    const afterFirstBack = await pose(page);
    expect(afterFirstBack.e).toBeCloseTo(walkedPose.e, 1);
    expect(afterFirstBack.n).toBeCloseTo(walkedPose.n, 1);

    // Second Back: returns to the island as before.
    await page.goBack();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(street).toBeHidden();

    // Forward restarts Walk Lirio at the start.
    await page.goForward();
    await waitReady(page);
    await waitModeSettled(page, 'walk');

    // Closing street Sources via button, Escape (desktop), or backdrop leaves no stray history entry
    // so a single Back afterward returns straight to the island.
    const streetCloseMethods: Array<'button' | 'escape' | 'backdrop'> = isTouch(testInfo)
      ? ['button', 'backdrop']
      : ['button', 'escape', 'backdrop'];
    for (const method of streetCloseMethods) {
      await activate(page.getByTestId('street-sources-btn'), testInfo);
      await expect(page.getByTestId('sources-dialog')).toBeVisible();
      if (method === 'button') {
        await activate(page.getByTestId('sources-close-btn'), testInfo, false);
      } else if (method === 'escape') {
        await page.keyboard.press('Escape');
      } else {
        await page.getByTestId('sources-backdrop').click({ position: { x: 4, y: 4 } });
      }
      await expect(page.getByTestId('sources-dialog')).toBeHidden();
      await expect
        .poll(() => page.evaluate(() => [window.history.state?.exploreGuam, Boolean(window.history.state?.exploreGuamSources)]))
        .toEqual(['walk-lirio', false]);

      // Single Back must return immediately to the island.
      await page.goBack();
      await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
      await expect(street).toBeHidden();

      // Re-enter via Forward for the next method.
      await page.goForward();
      await waitReady(page);
      await waitModeSettled(page, 'walk');
    }

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('1b. Reload with street Sources open starts at the island, and Back stays there', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await enterWalkLirio(page, testInfo);
    await activate(page.getByTestId('street-sources-btn'), testInfo);
    await expect(page.getByTestId('sources-dialog')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    await expect(page.getByTestId('street-view')).toBeHidden();

    // The street entry the previous load left under Sources must not resume the street.
    await page.goBack();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('street-view')).toBeHidden();
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('2. Walk after Fly restores the default walking pitch while keeping position and heading', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);

    await page.goto('/');
    await enterWalkLirio(page, testInfo);
    const walkBefore = await pose(page);
    expect(walkBefore.pitch).toBeCloseTo(-4, 1);

    await activate(page.getByTestId('street-fly-btn'), testInfo, false);
    await waitModeSettled(page, 'fly');
    const flying = await pose(page);
    expect(flying.pitch).toBeCloseTo(-18, 1);

    await activate(page.getByTestId('street-walk-btn'), testInfo, false);
    await waitModeSettled(page, 'walk');
    const walkAfter = await pose(page);
    expect(walkAfter.pitch).toBeCloseTo(-4, 1);
    expect(walkAfter.e).toBeCloseTo(walkBefore.e, 1);
    expect(walkAfter.n).toBeCloseTo(walkBefore.n, 1);
    expect(walkAfter.heading).toBeCloseTo(walkBefore.heading, 1);

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('4. Pointer presses on movement controls and Sources do not steal Space climb; keyboard Tab/Space/Enter still work', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);

    await page.goto('/');
    await enterWalkLirio(page, testInfo);
    const viewport = page.getByTestId('street-viewport');
    const turnAround = page.locator('.pad-btn[data-move="turn-around"]');
    const runBtn = page.locator('.pad-btn[data-move="run"]');
    const sourcesBtn = page.getByTestId('street-sources-btn');

    await activate(page.getByTestId('street-fly-btn'), testInfo, false);
    await waitModeSettled(page, 'fly');

    // Pointer click/tap on Turn around must not leave focus on the button.
    const headingBeforeTurn = (await pose(page)).heading;
    await activate(turnAround, testInfo, false);
    await expect.poll(async () => (await pose(page)).heading).not.toBeCloseTo(headingBeforeTurn, 0);
    await expect(viewport).toBeFocused();
    await expect(turnAround).not.toBeFocused();

    // Pointer click/tap on Run must not leave focus on the button.
    await activate(runBtn, testInfo, false);
    await expect(viewport).toBeFocused();
    await expect(runBtn).not.toBeFocused();
    await activate(runBtn, testInfo, false);

    if (!isTouch(testInfo)) {
      // Holding Space climbs instead of spinning Turn around again.
      const beforeSpace = await pose(page);
      await page.keyboard.down('Space');
      try {
        await page.waitForFunction((startAlt) => {
          const el = document.querySelector<HTMLElement>('[data-testid="street-view"]');
          return Number(el?.dataset.altitude) > startAlt + 1;
        }, beforeSpace.eye, { polling: 'raf', timeout: 8_000 });
      } finally {
        await page.keyboard.up('Space');
      }
      const afterSpace = await pose(page);
      expect(afterSpace.eye).toBeGreaterThan(beforeSpace.eye + 1);
      expect(afterSpace.heading).toBeCloseTo(beforeSpace.heading, 0);
    }

    // Pointer-opened Sources returns focus to street viewport on close, not Sources button.
    await activate(sourcesBtn, testInfo, false);
    await expect(page.getByTestId('sources-dialog')).toBeVisible();
    await activate(page.getByTestId('sources-close-btn'), testInfo, false);
    await expect(page.getByTestId('sources-dialog')).toBeHidden();
    await expect(viewport).toBeFocused();
    await expect(sourcesBtn).not.toBeFocused();

    if (!isTouch(testInfo)) {
      // Holding Space climbs instead of reopening Sources.
      const beforeSpace2 = await pose(page);
      await page.keyboard.down('Space');
      try {
        await page.waitForFunction((startAlt) => {
          const el = document.querySelector<HTMLElement>('[data-testid="street-view"]');
          return Number(el?.dataset.altitude) > startAlt + 1;
        }, beforeSpace2.eye, { polling: 'raf', timeout: 8_000 });
      } finally {
        await page.keyboard.up('Space');
      }
      await expect(page.getByTestId('sources-dialog')).toBeHidden();
      expect((await pose(page)).eye).toBeGreaterThan(beforeSpace2.eye + 1);

      // Keyboard users who focus Turn around can still activate it with Space and Enter.
      await turnAround.focus();
      const headingKb1 = (await pose(page)).heading;
      await page.keyboard.press('Space');
      await expect.poll(async () => (await pose(page)).heading).not.toBeCloseTo(headingKb1, 0);
      await expect(turnAround).toBeFocused();
      const headingKb2 = (await pose(page)).heading;
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await pose(page)).heading).not.toBeCloseTo(headingKb2, 0);
      await expect(turnAround).toBeFocused();

      // Keyboard-opened Sources still returns focus to its button.
      await sourcesBtn.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('sources-dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('sources-dialog')).toBeHidden();
      await expect(sourcesBtn).toBeFocused();
    }

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('5. Sources shows local model guidance, clear size/format errors, relative direction on load, and retained note on bad replacement', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);

    await page.goto('/');
    await enterWalkLirio(page, testInfo);
    await activate(page.getByTestId('street-sources-btn'), testInfo);
    const section = page.getByTestId('local-model-section');
    await expect(section).toBeVisible();

    // Plain guidance sentence before choosing.
    await expect(section).toContainText(/JSON file up to 256 KB/i);
    await expect(section).toContainText(/Explore Guam local exterior format/i);
    await expect(section).toContainText(/within 30 m of Lirio Avenue/i);

    const input = page.getByTestId('local-model-input');
    const status = page.getByTestId('local-model-status');
    const initialStatusHeight = (await status.boundingBox())!.height;

    // Oversized file error names "over 256 KB" and the format.
    await input.setInputFiles({
      name: 'too-large.json',
      mimeType: 'application/json',
      buffer: Buffer.alloc(MAX_LOCAL_MODEL_BYTES + 16, 0x20),
    });
    await expect(status).toHaveAttribute('data-status', 'error');
    await expect(status).toContainText(/over 256 KB/i);
    await expect(status).toContainText(/Explore Guam local exterior/i);
    expect(Math.abs((await status.boundingBox())!.height - initialStatusHeight)).toBeLessThanOrEqual(0.5);

    // Valid synthetic model shows rough direction and distance, never ID, address, or coordinates.
    await input.setInputFiles({
      name: 'synthetic-valid.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(makeSyntheticModelJson()), 'utf-8'),
    });
    await expect(status).toHaveAttribute('data-status', 'active');
    const activeText = (await status.textContent()) ?? '';
    expect(activeText).toMatch(/about \d+ m (north|south|east|west|north-east|south-east|south-west|north-west) of you|within 10 m of you/i);
    expect(activeText).not.toContain(measuredBuilding.id);
    expect(activeText).not.toMatch(/264\d{3}|149\d{4}/);
    expect(activeText).not.toContain('synthetic-valid');
    expect(Math.abs((await status.boundingBox())!.height - initialStatusHeight)).toBeLessThanOrEqual(0.5);

    // Rejected replacement says the previous model is still shown without shifting layout.
    await input.setInputFiles({
      name: 'bad-replace.png',
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    });
    await expect(status).toHaveAttribute('data-status', 'error');
    await expect(status).toContainText(/Explore Guam local exterior/i);
    await expect(status).toContainText(/previous model is still shown/i);
    await expect(page.getByTestId('street-view')).toHaveAttribute('data-local-model', 'active');
    expect(Math.abs((await status.boundingBox())!.height - initialStatusHeight)).toBeLessThanOrEqual(0.5);

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('6. Wording matches on-screen references for ceiling, touch fly hint, modelled area edge, and 2D map card', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);

    await page.goto('/');
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    // 6d: 2D map card does not duplicate "You switched to the 2D map" and "Showing the 2D map".
    await activate(page.getByTestId('cam-2d'), testInfo, false);
    const fallbackCard = page.getByTestId('webgl-fallback-card');
    await expect(fallbackCard).toBeVisible();
    await expect(fallbackCard).toContainText('Showing the 2D map');
    await expect(fallbackCard).not.toContainText('You switched to the 2D map');

    // Return to 3D and enter Walk N Sabana -> Fly.
    await activate(page.getByTestId('retry-graphics-btn'), testInfo, false);
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await activate(page.getByTestId('target-barrigada-heights'), testInfo);
    await activate(page.getByTestId('walk-btn'), testInfo);
    await waitReady(page);

    await activate(page.getByTestId('street-fly-btn'), testInfo, false);
    await waitModeSettled(page, 'fly');

    // 6b: Touch fly hint at 390 px matches icon buttons rather than "Climb / Descend".
    if (isTouch(testInfo)) {
      const hintText = (await page.locator('.hints-fly.hints-touch').textContent()) ?? '';
      await expect(page.locator('.hints-fly.hints-touch')).toBeVisible();
      expect(hintText).not.toContain('Climb / Descend');
    }

    // 6a: Height label and ceiling limit message state clear matching references.
    // Everything is read while climb stays held at the ceiling, so the limit can't time out.
    let locationText = '';
    let limitText = '';
    let announcements = -1;
    let heightWhiteSpace = '';
    await holdClimbToCeiling(page, testInfo, async () => {
      locationText = (await page.getByTestId('street-location').textContent()) ?? '';
      // The space before the dot is a leading space in its own flex item: it only shows with white-space: pre.
      heightWhiteSpace = await page
        .locator('[data-testid="street-location"] .street-location-height')
        .evaluate((el) => getComputedStyle(el).whiteSpace);
      limitText = (await page.getByTestId('street-limit').textContent()) ?? '';
      // On desktop also hold forward, so the height above ground changes while clamped at the ceiling.
      if (!isTouch(testInfo)) await page.keyboard.down('KeyW');
      try {
        announcements = await page.evaluate(async () => {
          const el = document.querySelector('[data-testid="street-limit"]')!;
          const layer = document.querySelector<HTMLElement>('[data-testid="street-view"]')!;
          let count = 0;
          // Count only rewrites while the ceiling alone is the limit; reaching an edge is a real change.
          const obs = new MutationObserver(() => {
            if (layer.dataset.limit === 'ceiling') count += 1;
          });
          obs.observe(el, { childList: true, characterData: true, subtree: true });
          await new Promise((r) => setTimeout(r, 1500));
          obs.disconnect();
          return count;
        });
      } finally {
        if (!isTouch(testInfo)) await page.keyboard.up('KeyW');
      }
    });
    expect(locationText).toMatch(/\S \u00b7 \d+ m above ground/);
    expect(heightWhiteSpace).toBe('pre');
    expect(limitText).toMatch(/250 m above sea level/);
    expect(limitText).toContain('above the ground');
    // The announced message names no live height, so holding at the ceiling doesn't re-announce it.
    expect(limitText).not.toMatch(/\d+ m above ground/);
    expect(announcements).toBe(0);

    // 6c: Landing from the west edge uses "edge of the modelled area", not "sample edge".
    await activate(page.locator('.pad-btn[data-move="turn-around"]'), testInfo, false);
    await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.limit.includes('west'), 25_000);
    await activate(page.getByTestId('street-walk-btn'), testInfo, false);
    await waitModeSettled(page, 'walk');
    const notice = page.getByTestId('street-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('edge of the modelled area');
    await expect(notice).not.toContainText('sample edge');

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });
});
