import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  activate,
  CAPTURE_EVIDENCE,
  centre,
  collectErrors,
  enforceLocalOnly,
  enterStreetView,
  EVIDENCE_DIR,
  holdUntil,
  isTouch,
  pose,
  settled,
  suffix,
  Touch,
  waitModeSettled,
  waitReady,
  type Pose,
} from './walkHelpers';

// Opt in to a local Metal run. CI and default captures use SwiftShader.
const hardware = process.env.GUAM_METAL === '1';
// Retain operation timings and errors without tracing a full WebGL screen
// and DOM snapshot on every pose read along the kilometre-long route.
test.use({
  trace: { mode: 'retain-on-failure', screenshots: false, snapshots: false },
  launchOptions: {
    args: hardware
      ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist']
      : ['--enable-unsafe-swiftshader'],
  },
});

interface Road { id: string; label: string; path: [number, number][] }
const manifest = JSON.parse(fs.readFileSync(path.resolve('public/data/barrigada-detail.json'), 'utf-8')) as {
  roads: Road[];
  junctions: { id: string; label: string; e: number; n: number; ground: number }[];
};
const roadsByLabel = (label: string) => manifest.roads.filter((r) => r.label === label);
const hasVertex = (r: Road, pt: readonly [number, number]) =>
  r.path.some(([e, n]) => Math.hypot(e - pt[0], n - pt[1]) < 0.05);
const junction = (id: string) => manifest.junctions.find((j) => j.id === id)!;
const DRAG_DEG_PER_PX = 0.22;

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (!CAPTURE_EVIDENCE) return;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-05-${name}-${suffix(testInfo)}.png`) });
}

/** Turns to face (e, n) by dragging the view (mouse on desktop, simulated touch on the phone). */
async function face(page: Page, testInfo: TestInfo, target: readonly [number, number]): Promise<Pose> {
  const canvas = page.getByTestId('street-canvas');
  const { x, y } = await centre(canvas);
  let p = await pose(page);
  for (let i = 0; i < 6; i += 1) {
    const bearing = (Math.atan2(target[0] - p.e, target[1] - p.n) * 180) / Math.PI;
    const delta = ((bearing - p.heading + 540) % 360) - 180;
    if (Math.abs(delta) < 3) break;
    if (Math.abs(delta) > 100) {
      const previous = p.heading;
      await activate(page.locator('.pad-btn[data-move="turn-around"]'), testInfo, false);
      await expect.poll(async () => (p = await pose(page)).heading !== previous, { timeout: 10_000 }).toBe(true);
      continue;
    }
    // Dragging right turns left; keep each drag inside the canvas.
    const dx = Math.round(Math.max(-150, Math.min(150, -delta / DRAG_DEG_PER_PX)));
    if (isTouch(testInfo)) {
      const touch = await Touch.on(page);
      await touch.start(x, y);
      await touch.move(x + dx / 2, y);
      await touch.move(x + dx, y);
      await touch.end();
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y);
      await page.mouse.move(x + dx, y);
      await page.mouse.up();
    }
    // The pose updates on the next drawn frame, which can be slow in software.
    const previous = p.heading;
    await expect.poll(async () => (p = await pose(page)).heading !== previous, { timeout: 10_000 }).toBe(true);
  }
  return p;
}

/** Walks to (e, n), re-aiming every leg. Fails if the walker stops making progress. */
async function walkTo(page: Page, testInfo: TestInfo, target: readonly [number, number], tolerance = 3): Promise<Pose> {
  const dist = (p: Pose) => Math.hypot(target[0] - p.e, target[1] - p.n);
  for (let leg = 0; leg < 40; leg += 1) {
    const current = await pose(page);
    if (dist(current) <= tolerance) return current;
    const before = await face(page, testInfo, target);
    if (dist(before) <= tolerance) return before;
    const legEnd = Math.min(30, dist(before) - tolerance + 0.5);
    let closest = dist(before);
    const after = await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' }, (p) => {
      closest = Math.min(closest, dist(p));
      // Stop at the target, after a leg, or once the walker has passed its closest approach.
      return dist(p) <= tolerance || Math.hypot(p.e - before.e, p.n - before.n) >= legEnd || dist(p) > closest + 1;
    }, 60_000);
    // Crossing into the target from just outside can take less than one step.
    // The 0.5 m steering allowance is not a minimum travel distance.
    if (dist(after) <= tolerance) {
      expect(dist(after)).toBeLessThan(dist(before));
      return after;
    }
    // Legs still outside the target must make real progress.
    expect(Math.hypot(after.e - before.e, after.n - before.n), `stalled near ${after.e}, ${after.n}`).toBeGreaterThan(Math.min(1, legEnd / 2));
  }
  throw new Error(`Did not reach ${target.join(', ')}`);
}

async function walkPath(page: Page, testInfo: TestInfo, points: readonly (readonly [number, number])[]): Promise<Pose> {
  let last = await pose(page);
  for (const p of points) last = await walkTo(page, testInfo, p);
  return last;
}

async function expectAtJunction(page: Page, id: string): Promise<Pose> {
  const j = junction(id);
  const at = await settled(page);
  expect(Math.hypot(at.e - j.e, at.n - j.n)).toBeLessThan(12);
  expect(at.roadLabel).toBe(j.label);
  expect(Math.abs(at.ground - j.ground)).toBeLessThan(1);
  return at;
}

test.describe('p1.05 Barrigada Heights streetscape', () => {
  test('walks through every junction past buildings and trees without being blocked, and keeps rendering on resize', async ({ page }, testInfo) => {
    // Software graphics can take over 10 minutes on a shared Linux runner.
    // Each leg still has its own progress and time checks.
    test.setTimeout(15 * 60_000);
    const blocked = await enforceLocalOnly(page);
    const errors = collectErrors(page);
    await page.goto('/');
    await enterStreetView(page, testInfo);
    const street = await waitReady(page);
    if (hardware) await expect(street).toHaveAttribute('data-gpu-mode', 'hardware');
    await capture(page, testInfo, 'street-start');

    // Frame times over the whole traversal, recorded in the page.
    await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __stop: boolean };
      w.__frames = [];
      w.__stop = false;
      let last = performance.now();
      const tick = (now: number) => {
        w.__frames.push(now - last);
        last = now;
        if (!w.__stop) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const walkStarted = Date.now();
    if (isTouch(testInfo)) {
      await page.locator('.pad-btn[data-move="run"]').tap();
      await expect(page.locator('.pad-btn[data-move="run"]')).toHaveAttribute('aria-pressed', 'true');
    } else {
      await page.keyboard.down('ShiftLeft');
    }

    // Frame the turn from N Sabana before entering the intersection.
    const sabana = roadsByLabel('N Sabana Barrigada Drive')[0]!.path;
    const r16 = junction('route-16');
    await walkPath(page, testInfo, [sabana[2]!, sabana[1]!, [264030, 1492204.6]]);
    await face(page, testInfo, [r16.e, r16.n]);
    await capture(page, testInfo, 'junction-route16-ground');
    await walkTo(page, testInfo, [r16.e, r16.n]);
    await expectAtJunction(page, 'route-16');

    // Follow the actual road to its west and north limits, using the other
    // carriageway for the return through the split. Stop just inside the fence.
    const route16 = roadsByLabel('Route 16 (Army Drive)');
    const splitPt: readonly [number, number] = [264022.9, 1492222.4];
    const mergePt: readonly [number, number] = [264052.9, 1492309.6];
    const west = route16.find((r) => r.path.some(([e]) => e === 264000))!.path;
    const north = route16.find((r) => r.path.some(([, n]) => n === 1492500))!.path;
    const carriageways = route16.filter((r) => hasVertex(r, splitPt) && hasVertex(r, mergePt));
    const upCarriageway = carriageways[0]!.path;
    const downCarriageway = carriageways[1]!.path;
    const oriented = (pts: readonly [number, number][], startPt: readonly [number, number]) =>
      Math.hypot(pts[0]![0] - startPt[0], pts[0]![1] - startPt[1]) < 0.5 ? pts : [...pts].reverse();

    await walkTo(page, testInfo, west[0]!);
    expect((await settled(page)).e).toBeLessThan(264004);
    await walkPath(page, testInfo, west.slice(1));
    await walkPath(page, testInfo, oriented(upCarriageway, splitPt).slice(1));
    await walkPath(page, testInfo, oriented(north, mergePt).slice(1));
    expect((await settled(page)).n).toBeGreaterThan(1492496);
    await walkPath(page, testInfo, oriented(north, mergePt).slice(0, -1).reverse());
    await walkPath(page, testInfo, oriented(downCarriageway, mergePt).slice(1));
    await walkPath(page, testInfo, [west[2]!, west[1]!]);
    await expectAtJunction(page, 'route-16');

    // Uphill along N Sabana to Carinoso, a short way down Carinoso and back.
    await walkPath(page, testInfo, sabana.slice(1, 11));
    await expectAtJunction(page, 'carinoso');
    const carinoso = roadsByLabel('Carinoso')[0]!.path;
    await walkPath(page, testInfo, [carinoso[1]!, carinoso[2]!]);
    expect((await settled(page)).roadLabel).toBe('Carinoso');
    await walkTo(page, testInfo, carinoso[0]!);
    await expectAtJunction(page, 'carinoso');
    await face(page, testInfo, carinoso[3]!);
    await capture(page, testInfo, 'junction-carinoso-ground');

    // On to Lirio Avenue, down Lirio past both Flores Rosa Loop junctions across the former 1492000 boundary to S Sabana, and back.
    await walkPath(page, testInfo, sabana.slice(11, 15));
    await expectAtJunction(page, 'lirio');
    const lirio = roadsByLabel('Lirio Avenue')[0]!.path;
    const flNorth = junction('flores-rosa-north');
    const flSouth = junction('flores-rosa-south');
    const sSabanaJ = junction('s-sabana');
    const flNorthIdx = lirio.findIndex(([e, n]) => Math.hypot(e - flNorth.e, n - flNorth.n) < 0.5);
    const flSouthIdx = lirio.findIndex(([e, n]) => Math.hypot(e - flSouth.e, n - flSouth.n) < 0.5);
    const loop = roadsByLabel('Flores Rosa Loop')[0]!;
    const tryTurn = async (j: typeof flNorth) => {
      const [e, n] = loop.path[0]!;
      const next = Math.hypot(e - j.e, n - j.n) < 0.5 ? loop.path[1]! : loop.path.at(-2)!;
      const onLoop = await walkTo(page, testInfo, next);
      expect(onLoop.road).toBe(loop.id);
      await walkTo(page, testInfo, [j.e, j.n]);
      await expectAtJunction(page, j.id);
    };
    await walkPath(page, testInfo, lirio.slice(1, flNorthIdx + 1));
    await expectAtJunction(page, 'flores-rosa-north');
    await tryTurn(flNorth);
    await walkPath(page, testInfo, lirio.slice(flNorthIdx + 1, flSouthIdx + 1));
    const atFlSouth = await expectAtJunction(page, 'flores-rosa-south');
    expect(atFlSouth.n).toBeLessThan(1492000);
    await tryTurn(flSouth);
    await walkPath(page, testInfo, lirio.slice(flSouthIdx + 1));
    const atSSabana = await expectAtJunction(page, 's-sabana');
    expect(atSSabana.n).toBeLessThan(1491835);
    expect(Math.hypot(atSSabana.e - sSabanaJ.e, atSSabana.n - sSabanaJ.n)).toBeLessThan(12);
    // Return north along Lirio across the former 1492000 boundary back to N Sabana.
    await walkPath(page, testInfo, [...lirio].slice(0, -1).reverse());
    const atLirio = await expectAtJunction(page, 'lirio');
    expect(atLirio.ground).toBeGreaterThan(150);
    await face(page, testInfo, sabana[12]!);
    await capture(page, testInfo, 'junction-lirio-ground');

    if (!isTouch(testInfo)) await page.keyboard.up('ShiftLeft');
    const walkMs = Date.now() - walkStarted;
    const frames = await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __stop: boolean };
      w.__stop = true;
      return w.__frames.slice(1);
    });
    frames.sort((a, b) => a - b);
    const record = {
      project: testInfo.project.name,
      viewport: page.viewportSize(),
      traversal: 'Start → Route 16 → west exit → first carriageway → north exit → second carriageway → N Sabana → Carinoso and back → Lirio and back, running',
      traversalMs: walkMs,
      gpu: await street.getAttribute('data-gpu'),
      gpuMode: await street.getAttribute('data-gpu-mode'),
      medianFrameMs: Number(frames[Math.floor(frames.length / 2)]!.toFixed(1)),
      p90FrameMs: Number(frames[Math.floor(frames.length * 0.9)]!.toFixed(1)),
      frames: frames.length,
    };
    console.log('p1.05 traversal', JSON.stringify(record));
    if (CAPTURE_EVIDENCE) fs.writeFileSync(path.join(EVIDENCE_DIR, `p1-05-traversal-${testInfo.project.name}.json`), `${JSON.stringify(record, null, 2)}\n`);
    expect(walkMs).toBeGreaterThan(30_000);

    // A canvas can be resized and still be blank. Observe a real draw at the
    // requested backing size, in either orientation, before inspecting the UI.
    const original = page.viewportSize()!;
    const rotated = { width: original.height, height: original.width };
    const canvas = page.getByTestId('street-canvas');
    await canvas.evaluate((el: HTMLCanvasElement, target) => {
      const gl = el.getContext('webgl2')!;
      const draw = gl.drawArrays;
      gl.drawArrays = function (...args) {
        draw.apply(gl, args);
        if (gl.drawingBufferWidth === target.width && gl.drawingBufferHeight === target.height
          && gl.getParameter(gl.FRAMEBUFFER_BINDING) === null) {
          el.dataset.rotatedFrame = 'true';
          gl.drawArrays = draw;
        }
      };
    }, rotated);
    await page.setViewportSize(rotated);
    await expect(canvas).toHaveAttribute('data-rotated-frame', 'true');
    await expect(canvas).toHaveJSProperty('width', rotated.width);
    await expect(canvas).toHaveJSProperty('height', rotated.height);
    const before = await pose(page);
    await activate(page.locator('.pad-btn[data-move="turn-around"]'), testInfo, false);
    await expect.poll(async () => Math.abs((((await pose(page)).heading - before.heading + 540) % 360) - 180)).toBeCloseTo(180, 0);
    await capture(page, testInfo, 'landscape');
    await page.setViewportSize(original);

    // Fly across the former southern edge and land inside the extension.
    await activate(page.getByTestId('street-fly-btn'), testInfo);
    await waitModeSettled(page, 'fly');
    await face(page, testInfo, [flSouth.e, flSouth.n]);
    const across = await holdUntil(page, testInfo, { key: 'KeyW', pad: 'forward' },
      (p) => p.n < 1491960, 90_000);
    expect(across.eye - across.ground).toBeGreaterThan(12);
    await activate(page.getByTestId('street-walk-btn'), testInfo);
    await waitModeSettled(page, 'walk');
    const landed = await settled(page);
    expect(landed.n).toBeLessThan(1492000);
    expect(landed.eye - landed.ground).toBeCloseTo(1.6, 1);

    expect(blocked).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('records detail bytes, time to enter at 10 Mbps with 100 ms latency on a cold cache, and turning frame times', async ({ page, browserName }, testInfo) => {
    test.setTimeout(120_000);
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
    if (!isTouch(testInfo)) await page.keyboard.down('ArrowLeft');
    else {
      const t = await Touch.on(page);
      const p = await centre(page.locator('.pad-btn[data-move="turn-left"]'));
      await t.start(p.x, p.y);
    }
    const frames = await page.evaluate(() => new Promise<number[]>((resolve) => {
      const times: number[] = [];
      let last = performance.now();
      const end = last + 5000;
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
      detailDataBytes: Number(await street.getAttribute('data-detail-bytes')),
      transferredBytes: bytes,
      gpu: await street.getAttribute('data-gpu'),
      gpuMode: await street.getAttribute('data-gpu-mode'),
      turningMedianFrameMs: Number(frames[Math.floor(frames.length / 2)]!.toFixed(1)),
      turningP90FrameMs: Number(frames[Math.floor(frames.length * 0.9)]!.toFixed(1)),
      frames: frames.length,
    };
    console.log('p1.05 performance', JSON.stringify(record));
    if (CAPTURE_EVIDENCE) fs.writeFileSync(path.join(EVIDENCE_DIR, `p1-05-performance-${testInfo.project.name}.json`), `${JSON.stringify(record, null, 2)}\n`);
    expect(blocked).toEqual([]);
    expect(enterMs).toBeLessThan(8_000);
  });
});

test('detailed Lirio keeps the whole street passable with compact walk and flight controls', async ({ page }, info) => {
  test.skip(!hardware, 'The software renderer uses the standard street.');
  test.setTimeout(240_000);
  const blocked = await enforceLocalOnly(page);
  const errors = collectErrors(page);
  await page.goto('/');
  await activate(page.getByTestId('target-barrigada-heights'), info);
  await activate(page.getByTestId('walk-lirio-btn'), info);
  const street = await waitReady(page);
  await expect(street).toHaveAttribute('data-photoreal', 'on', { timeout: 45_000 });
  const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png') });
  const pad = page.locator('.street-pad');
  const padBefore = await pad.boundingBox();
  await shot('entry');
  const route = roadsByLabel('Lirio Avenue')[0]!.path;
  if (isTouch(info)) await page.locator('.pad-btn[data-move="run"]').tap();
  else await page.keyboard.down('ShiftLeft');
  for (const [i, p] of route.entries()) {
    if (i === 0) continue;
    await walkTo(page, info, p);
    if ([3, 7, 12].includes(i)) {
      await face(page, info, route[i + 1]!);
      await settled(page);
      await shot('approach-' + i);
    }
  }
  if (!isTouch(info)) await page.keyboard.up('ShiftLeft');
  await expectAtJunction(page, 's-sabana');
  await activate(page.getByTestId('street-fly-btn'), info);
  await waitModeSettled(page, 'fly');
  await activate(page.locator('.pad-btn[data-move="turn-around"]'), info, false);
  await settled(page);
  expect(await pad.boundingBox()).toEqual(padBefore);
  if (isTouch(info)) {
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
  }
  await shot('flight');
  await expect(street).toHaveAttribute('data-photoreal', 'on');
  expect(errors).toEqual([]);
  expect(blocked).toEqual([]);
});
