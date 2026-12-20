import { readManifestJson } from '../unit/detailFixture';
import { expect, test } from '@playwright/test';
import {
  activate,
  capture,
  CAPTURE_EVIDENCE,
  centre,
  collectErrors,
  enforceLocalOnly,
  enterStreetView,
  holdUntil,
  isTouch,
  pose,
  settled,
  Touch,
  waitReady,
} from './walkHelpers';

// Street view needs WebGL 2. Headless Chromium provides it through SwiftShader
// (software). The no-WebGL cases live in walk-fallback.spec.ts.
test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader'] } });

const START = { e: 264076, n: 1492191.8, heading: 101.1 };

test.describe('p1.03 Barrigada Heights street view', () => {
  test('enters in two taps, walks, turns, looks, stops on release or blur, resets and returns to the island', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    const street = await enterStreetView(page, testInfo);
    await waitReady(page);

    // Mode, location, north cue, hints, Sources, Reset and Island are all visible.
    await expect(page.getByTestId('street-mode')).toHaveText('Walking');
    await expect(page.getByTestId('street-location')).toHaveText('N Sabana Barrigada Drive');
    await expect(page.getByTestId('street-compass')).toHaveAttribute('aria-label', /Facing east/);
    await expect(page.getByTestId('street-hints')).toBeVisible();
    for (const id of ['street-reset-btn', 'street-sources-btn', 'street-island-btn']) await expect(page.getByTestId(id)).toBeVisible();
    const metrics = await page.evaluate(() => {
      const ids = ['street-reset-btn', 'street-sources-btn', 'street-island-btn'];
      const pads = [...document.querySelectorAll('.pad-btn')];
      const boxes = [...ids.map((id) => document.querySelector(`[data-testid="${id}"]`)!), ...pads].map((el) => el.getBoundingClientRect());
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        smallest: Math.min(...boxes.flatMap((b) => [b.width, b.height])),
        offscreen: boxes.filter((b) => b.right > window.innerWidth || b.bottom > window.innerHeight || b.left < 0 || b.top < 0).length,
      };
    });
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.smallest).toBeGreaterThanOrEqual(44);
    expect(metrics.offscreen).toBe(0);

    // True-scale start on N Sabana at 1.6 m eye height.
    const start = await pose(page);
    expect(start.e).toBeCloseTo(START.e, 1);
    expect(start.n).toBeCloseTo(START.n, 1);
    expect(start.heading).toBeCloseTo(START.heading, 1);
    expect(start.eye - start.ground).toBeCloseTo(1.6, 2);
    expect(start.ground).toBeGreaterThan(125);
    expect(start.ground).toBeLessThan(128);
    await capture(page, testInfo, 'street-start');

    const touch = isTouch(testInfo) ? await Touch.on(page) : null;
    const canvas = page.getByTestId('street-canvas');

    // Walk forward up the hill, then stop on release.
    const walked = await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.e > START.e + 6);
    expect(walked.ground).toBeGreaterThan(start.ground);
    const stopped = await settled(page);
    await page.waitForTimeout(400);
    expect(await pose(page)).toEqual(stopped);

    // Turn left, look up with keys (desktop) or by dragging (touch), then drag to look.
    const delta = (a: number, b: number) => ((a - b + 540) % 360) - 180;
    // Sample the first 10 degrees inside the page. A slow software renderer
    // can otherwise pass half a turn before the next Playwright round trip.
    await street.evaluate((el, start) => {
      const turn = new MutationObserver(() => {
        const degrees = ((Number(el.getAttribute('data-heading')) - start + 540) % 360) - 180;
        if (Math.abs(degrees) <= 10) return;
        el.setAttribute('data-first-turn', String(degrees));
        turn.disconnect();
      });
      turn.observe(el, { attributes: true, attributeFilter: ['data-heading'] });
    }, stopped.heading);
    await holdUntil(page, testInfo, { key: 'ArrowLeft', pad: 'turn-left' }, (p) => Math.abs(delta(p.heading, stopped.heading)) > 10);
    expect(Number(await street.getAttribute('data-first-turn'))).toBeLessThan(-10);
    const turned = await settled(page);
    const { x, y } = await centre(canvas);
    if (touch) {
      await touch.start(x, y);
      for (let i = 1; i <= 6; i += 1) await touch.move(x + i * 20, y + i * 10);
      await touch.end();
    } else {
      await page.keyboard.down('KeyR');
      await page.waitForTimeout(400);
      await page.keyboard.up('KeyR');
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 120, y + 30, { steps: 6 });
      await page.mouse.up();
    }
    const looked = await settled(page);
    expect(looked.heading).not.toBeCloseTo(turned.heading, 0);
    expect(looked.pitch).not.toBeCloseTo(-4, 0);

    // Interrupted input: blur while a key or finger is still down stops motion.
    if (touch) {
      const pad = await centre(page.locator('.pad-btn[data-move="forward"]'));
      await touch.start(pad.x, pad.y);
      await page.waitForTimeout(300);
      await touch.cancel();
    } else {
      await page.keyboard.down('KeyW');
      await page.waitForTimeout(300);
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    }
    const interrupted = await settled(page);
    await page.waitForTimeout(400);
    expect(await pose(page)).toEqual(interrupted);
    if (!touch) await page.keyboard.up('KeyW');

    // Reset returns to the initial street; repeat taps stay put (UI-07).
    const reset = page.getByTestId('street-reset-btn');
    const before = (await reset.boundingBox())!;
    for (let i = 0; i < 2; i += 1) {
      if (touch) await page.touchscreen.tap(before.x + before.width / 2, before.y + before.height / 2);
      else await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
    }
    const afterReset = await settled(page);
    // Measured after the brief press scale on :active has ended.
    await page.mouse.move(0, 400);
    await expect.poll(() => reset.boundingBox()).toEqual(before);
    expect(afterReset.e).toBeCloseTo(START.e, 1);
    expect(afterReset.n).toBeCloseTo(START.n, 1);
    expect(afterReset.heading).toBeCloseTo(START.heading, 1);

    // Sources opens over the street and closes back to it.
    const sourcesBtn = page.getByTestId('street-sources-btn');
    await activate(sourcesBtn, testInfo);
    const dialog = page.getByTestId('sources-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('2020 NOAA NGS Topobathy Lidar DEM');
    await expect(dialog).toContainText('Oak Ridge National Laboratory');
    await expect(dialog).toContainText('CC BY 4.0');
    await expect(dialog).toContainText('Rte 16 and Army Dr');
    await expect(dialog).toContainText('Lane markings, wall finishes, windows, roof fittings and tree shapes are illustrative');
    await expect(dialog).toContainText('the 2020 scan shows 20 roadside openings in the trees. The model shows 27.');
    if (touch) await page.getByTestId('sources-close-btn').tap();
    else await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    if (touch) await expect(page.getByTestId('street-viewport')).toBeFocused();
    else await expect(sourcesBtn).toBeFocused();
    await expect(street).toHaveAttribute('data-state', 'ready');

    // Island returns to the full overview; reload also starts there.
    await activate(page.getByTestId('street-island-btn'), testInfo);
    await expect(street).toBeHidden();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('target-detail-card')).toBeHidden();
    await expect(page.getByTestId('street-canvas')).toHaveCount(0);
    await expect(page.getByTestId('target-barrigada-heights')).toBeFocused();
    await expect(page.locator('canvas')).toHaveCount(1);
    await expect(page.getByTestId('select-barrigada-btn')).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('street-view')).toBeHidden();

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('reaches the Route 16 junction from the ground, stops at the west edge and retreats at once', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const blocked = await enforceLocalOnly(page);
    await page.goto('/');
    await enterStreetView(page, testInfo);
    await waitReady(page);

    // Turn around and walk downhill towards Route 16.
    await activate(page.locator('.pad-btn[data-move="turn-around"]'), testInfo, false);
    await expect.poll(async () => (await pose(page)).heading).toBeCloseTo(281.1, 0);
    // N Sabana bends slightly to the right downhill. Aim at the surveyed junction.
    const { x, y } = await centre(page.getByTestId('street-canvas'));
    const drag = async (dx: number, dy: number) => {
      if (isTouch(testInfo)) {
        const touch = await Touch.on(page);
        await touch.start(x, y);
        await touch.move(x + dx, y + dy);
        await touch.end();
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy);
        await page.mouse.up();
      }
    };
    await drag(-21, 0);
    await expect.poll(async () => (await pose(page)).heading).toBeCloseTo(285.7, 0);
    const nearJunction = await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.e < 264029);
    expect(nearJunction.ground).toBeLessThan(126);
    const atJunction = await settled(page);
    expect(atJunction.roadLabel).toBe('N Sabana and Route 16');
    // Either road can be nearest at the shared vertex. Measure the actual approach.
    expect(Math.hypot(atJunction.e - 264018.4, atJunction.n - 1492208.1)).toBeLessThan(12);
    const junctionRoadIds = readManifestJson().roads
      .filter((r) => r.path.some(([e, n]) => e === 264018.4 && n === 1492208.1))
      .map((r) => r.id);
    expect(junctionRoadIds).toHaveLength(2);
    expect(junctionRoadIds).toContain(atJunction.road);
    // Include the right turn even within the narrower portrait field of view.
    await drag(-69, -29);
    await expect.poll(async () => (await pose(page)).heading).toBeCloseTo(300.9, 0);
    await capture(page, testInfo, 'junction-route16-ground');
    await drag(69, 29);
    await expect.poll(async () => (await pose(page)).heading).toBeCloseTo(285.7, 0);

    // Through the junction to the west edge: the limit shows and outward motion stops.
    if (isTouch(testInfo)) await page.locator('.pad-btn[data-move="run"]').tap();
    else await page.keyboard.down('ShiftLeft');
    const atEdge = await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => p.limit.includes('west'));
    if (!isTouch(testInfo)) await page.keyboard.up('ShiftLeft');
    expect(atEdge.e).toBeLessThan(264001);
    await expect(page.getByTestId('street-limit')).toBeVisible();
    await expect(page.getByTestId('street-limit')).toContainText('Edge of the Barrigada Heights sample (west)');
    await capture(page, testInfo, 'edge-west');
    const held = await settled(page);
    expect(held.e).toBeGreaterThanOrEqual(264000.5);

    // Immediate retreat.
    const back = await holdUntil(page, testInfo, { key: 'KeyS', pad: 'back' }, (p) => p.e > held.e + 3, 10_000);
    expect(back.e).toBeGreaterThan(held.e);
    await expect(page.getByTestId('street-limit')).toBeHidden({ timeout: 5_000 });
    expect(blocked).toEqual([]);
  });

  test('Island cancels loading and ignores the late data; failed and empty loads offer Retry', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await enforceLocalOnly(page);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let mode: 'hold' | 'fail' | 'empty' | 'malformed' | 'pass' = 'hold';
    await page.route('**/data/barrigada-detail.json', async (route) => {
      if (mode === 'hold') {
        await held;
        await route.fallback();
      } else if (mode === 'empty' || mode === 'malformed') {
        const response = await route.fetch();
        const json = await response.json();
        const invalid = mode === 'empty' ? { roads: [], buildings: [] } : { junctions: [null] };
        mode = mode === 'empty' ? 'malformed' : 'pass';
        await route.fulfill({ response, json: { ...json, ...invalid } });
      } else {
        await route.fallback();
      }
    });
    await page.route('**/data/barrigada-ground.bin', async (route) => {
      if (mode === 'fail') {
        mode = 'empty';
        await route.fulfill({ status: 500, body: 'unavailable' });
        return;
      }
      await route.fallback();
    });
    await page.goto('/');
    const street = await enterStreetView(page, testInfo);
    await expect(page.getByTestId('street-loading')).toBeVisible();
    await expect(page.getByTestId('street-island-btn')).toBeFocused();
    await expect(page.getByTestId('street-reset-btn')).toBeHidden();
    const cancel = page.getByTestId('street-cancel-btn');
    await expect(cancel).toHaveAccessibleName('Cancel and return to Island');
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await capture(page, testInfo, 'street-loading');
    await activate(isTouch(testInfo) ? cancel : page.getByTestId('street-island-btn'), testInfo);
    await expect(street).toBeHidden();
    mode = 'fail';
    release();
    await page.waitForTimeout(800);
    await expect(street).toBeHidden();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();

    // Next entry: the ground request fails.
    await enterStreetView(page, testInfo);
    const error = page.getByTestId('street-error');
    await expect(error).toBeVisible();
    await expect(error).toContainText('Street view unavailable');
    await expect(error).not.toContainText('HTTP');
    await expect(page.getByTestId('street-retry-btn')).toBeFocused();
    await capture(page, testInfo, 'street-error');
    // Retry: the data arrives empty.
    await activate(page.getByTestId('street-retry-btn'), testInfo);
    await expect(page.getByTestId('street-empty')).toContainText('No street data found');
    // A malformed junction is a data error. Do not start the renderer or blame graphics.
    await activate(page.getByTestId('street-retry-btn'), testInfo);
    await expect(error).toContainText('couldn’t open the Barrigada Heights street data');
    await expect(page.getByTestId('street-unsupported')).toHaveCount(0);
    await expect(page.locator('canvas')).toHaveCount(0);
    // Retry again: real data.
    await activate(page.getByTestId('street-retry-btn'), testInfo);
    await waitReady(page);
    await expect(page.getByTestId('street-location')).toHaveText('N Sabana Barrigada Drive');
  });

  test('records detail bytes and time to enter at 10 Mbps with 100 ms latency on a cold cache', async ({ page, browserName }, testInfo) => {
    test.setTimeout(90_000);
    test.skip(browserName !== 'chromium', 'Network throttling uses the Chromium DevTools protocol');
    await enforceLocalOnly(page);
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
    // Frame times while turning for three seconds.
    if (!isTouch(testInfo)) await page.keyboard.down('ArrowLeft');
    else {
      const t = await Touch.on(page);
      const p = await centre(page.locator('.pad-btn[data-move="turn-left"]'));
      await t.start(p.x, p.y);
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
    console.log('p1.03 performance', JSON.stringify(record));
    if (CAPTURE_EVIDENCE) {
      const fs = await import('node:fs');
      const path = await import('node:path');
      fs.mkdirSync('evidence', { recursive: true });
      fs.writeFileSync(path.join('evidence', `p1-03-performance-${testInfo.project.name}.json`), `${JSON.stringify(record, null, 2)}\n`);
    }
    expect(detailBytes).toBeGreaterThan(500_000);
    expect(enterMs).toBeLessThan(8_000);
  });

  test('keeps street labels visible through landscape resize and returns to Guam with browser Back', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    const blocked = await enforceLocalOnly(page);
    await page.goto('/');
    const island = page.getByTestId('island-3d-viewport');
    await expect(island).toBeVisible();
    const homeUrl = page.url();
    if (!isTouch(testInfo)) {
      for (const id of ['reset-view-btn', 'sources-btn', 'island-3d-viewport']) {
        await page.keyboard.press('Tab');
        await expect(page.getByTestId(id)).toBeFocused();
        await expect(page.getByTestId(id)).toHaveCSS('outline-style', 'solid');
      }
    }
    const street = await enterStreetView(page, testInfo);
    await waitReady(page);
    const checkLabels = async () => {
      for (const label of ['Reset', 'Sources', 'Island']) {
        const text = street.getByText(label, { exact: true });
        await expect(text).toBeInViewport({ ratio: 1 });
        const box = await text.boundingBox();
        expect(box!.height).toBeGreaterThan(10);
        expect(box!.width).toBeGreaterThan(20);
      }
    };
    await checkLabels();
    const initial = page.viewportSize()!;
    const before = await pose(page);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByTestId('street-canvas')).toHaveCSS('width', '844px');
    await expect(page.getByTestId('street-canvas')).toHaveCSS('height', '390px');
    await checkLabels();
    expect(await pose(page)).toEqual(before);
    await activate(street.getByRole('button', { name: 'Turn around' }), testInfo);
    await expect.poll(async () => (await pose(page)).heading).toBeCloseTo(281.1, 0);
    await page.setViewportSize(initial);
    await expect(street).toHaveAttribute('data-heading', '281.1');
    await page.goBack();
    await expect(island).toBeVisible();
    await expect(street).toBeHidden();
    await expect(page).toHaveURL(homeUrl);
    await expect(page.getByTestId('target-detail-card')).toBeHidden();
    await page.goForward();
    await waitReady(page);
    expect(await pose(page)).toEqual(before);
    await expect(page.locator('canvas')).toHaveCount(1);
    await page.reload();
    await expect(island).toBeVisible();
    await expect(street).toBeHidden();
    expect(await page.evaluate(() => history.state?.exploreGuam)).toBeUndefined();
    await enterStreetView(page, testInfo);
    await waitReady(page);
    await page.goBack();
    await expect(island).toBeVisible();
    await expect(street).toBeHidden();
    await page.goForward();
    await waitReady(page);
    expect(await pose(page)).toEqual(before);
    expect(blocked).toEqual([]);
  });

  test('keeps a new walk open when Island navigation is still pending', async ({ page }, testInfo) => {
    await enforceLocalOnly(page);
    await page.goto('/');
    await enterStreetView(page, testInfo);
    await waitReady(page);
    // Run all three actions in one task, before the asynchronous Back event.
    await page.evaluate(() => new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true });
      for (const id of ['street-island-btn', 'target-barrigada-heights', 'walk-btn']) {
        document.querySelector<HTMLElement>('[data-testid="' + id + '"]')!.click();
      }
    }));
    expect(await page.evaluate(() => history.state?.exploreGuam)).toBe('walk');
    await waitReady(page);
    await page.goBack();
    await expect(page.getByTestId('island-3d-viewport')).toBeVisible();
    await expect(page.getByTestId('street-view')).toBeHidden();
  });

  test('retries a missing street module without leaving the page', async ({ page }, testInfo) => {
    await enforceLocalOnly(page);
    let attempts = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/assets/streetView-*.js*', async (route) => {
      if (++attempts === 1) {
        await held;
        await route.fulfill({ status: 503, body: 'Unavailable' });
      } else await route.fallback();
    });
    await page.goto('/');
    const importing = page.waitForRequest('**/assets/streetView-*.js*');
    try {
      await enterStreetView(page, testInfo);
      await importing;
      await expect(page.getByTestId('street-progress')).toHaveAttribute('aria-valuenow', '100', { timeout: 1500 });
      await expect(page.getByTestId('street-progress-text')).toHaveText('Preparing street view…');
    } finally {
      release();
    }
    await expect(page.getByTestId('street-error')).toContainText('couldn’t start');
    await activate(page.getByTestId('street-retry-btn'), testInfo);
    await expect(page.getByTestId('street-view')).toHaveAttribute('data-state', 'ready');
    expect(attempts).toBe(2);
    await expect(page.locator('canvas')).toHaveCount(1);
  });

  test('keeps quick steps responsive, resets running and releases graphics across repeat visits', async ({ page }, testInfo) => {
    await enforceLocalOnly(page);
    const requests: string[] = [];
    page.on('request', (r) => {
      if (/barrigada-|streetView-/.test(r.url())) requests.push(r.url());
    });
    await page.goto('/');
    const island = page.getByTestId('island-3d-viewport');
    await expect(island).toHaveAttribute('data-distance', /\d+/);
    const home = await island.getAttribute('data-distance');
    expect(requests).toEqual([]);
    await enterStreetView(page, testInfo);
    await waitReady(page);
    const firstLoad = [...requests];
    expect(firstLoad.some((url) => url.includes('barrigada-ground.bin'))).toBe(true);
    const forward = page.locator('.pad-btn[data-move="forward"]');
    const position = await centre(forward);
    const touch = isTouch(testInfo) ? await Touch.on(page) : null;
    if (touch) await touch.start(position.x, position.y);
    else {
      await page.mouse.move(position.x, position.y);
      await page.mouse.down();
    }
    try {
      await expect(forward).toHaveClass(/pad-btn--held/);
      await expect(forward.locator('svg')).toHaveCSS('stroke', 'rgb(255, 255, 255)');
      await expect(forward).toHaveCSS('background-color', 'rgb(168, 60, 29)', { timeout: 2000 });
      await capture(page, testInfo, 'forward-held');
    } finally {
      if (touch) await touch.end();
      else await page.mouse.up();
    }
    await expect(forward).not.toHaveClass(/pad-btn--held/);
    // Compact controls keep a white arrow and switch from coral back to dark teal on release.
    const compact = page.viewportSize()!.width <= 640;
    await expect(forward.locator('svg')).toHaveCSS('stroke', compact ? 'rgb(255, 255, 255)' : 'rgb(20, 38, 48)');
    if (compact) await expect(forward).toHaveCSS('background-color', 'rgba(6, 36, 49, 0.78)');
    await settled(page);
    for (let i = 0; i < 2; i++) {
      const before = (await pose(page)).e;
      if (isTouch(testInfo)) await page.touchscreen.tap(position.x, position.y);
      else await page.mouse.click(position.x, position.y);
      await expect.poll(async () => (await pose(page)).e).toBeGreaterThan(before);
    }
    const run = page.locator('.pad-btn[data-move="run"]');
    await activate(run, testInfo);
    await expect(run).toHaveAttribute('aria-pressed', 'true');
    await activate(page.getByTestId('street-reset-btn'), testInfo);
    await expect(run).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Escape');
    await expect(island).toHaveAttribute('data-distance', home!);
    await enterStreetView(page, testInfo);
    await waitReady(page);
    expect(requests).toEqual(firstLoad);
    await page.getByTestId('street-canvas').dispatchEvent('webglcontextlost', { cancelable: true });
    await expect(page.getByTestId('street-unsupported')).toBeVisible();
    await expect(page.locator('canvas')).toHaveCount(0);
    await activate(page.getByTestId('street-retry-btn'), testInfo);
    await waitReady(page);
    await expect(page.locator('canvas')).toHaveCount(1);
  });

  test('reduced motion skips the street fade', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await enterStreetView(page, testInfo);
    await waitReady(page);
    await expect(page.getByTestId('street-canvas')).not.toHaveClass(/street-canvas--fade/);
    await expect(page.getByTestId('street-canvas')).toHaveCSS('animation-name', 'none');
  });
});
