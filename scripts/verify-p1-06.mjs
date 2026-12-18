#!/usr/bin/env node
/**
 * Reproducible local verification for Explore Guam (p1.06) against the built
 * production bundle (dist/) served on 127.0.0.1.
 *
 * Measures:
 *   - Cold 3D overview at 10 Mbps / 100 ms RTT (bytes + time to usable frame)
 *   - Cold detail entry from both Walk (marker) and Fly (persistent selector) at 10 Mbps / 100 ms RTT
 *   - Actual 30-second moving traversal at 1280x800 (desktop) and 390x844 (simulated touch)
 *   - WebGL renderer identification (explicitly distinguishing hardware GPU vs SwiftShader)
 *   - Optional paired captures including Route 16 junction ground & aerial from approach (~264030 E, 1492204.6 N, heading ~285)
 *
 * Usage:
 *   node scripts/verify-p1-06.mjs [--gpu] [--capture] [--port 4187]
 */
/* global document, window, requestAnimationFrame */

import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { assertCurrentBuild } from './check-build.mjs';

const { values } = parseArgs({
  options: {
    gpu: { type: 'boolean', default: false },
    capture: { type: 'boolean', default: false },
    port: { type: 'string' },
    widths: { type: 'string', default: 'desktop,mobile' },
  },
});

const PORT = Number(values.port ?? process.env.GUAM_TEST_PORT ?? 4187);
const TARGET_URL = `http://127.0.0.1:${PORT}/`;
const EVIDENCE_DIR = path.resolve(process.cwd(), 'evidence');
const REQUESTED_GPU = Boolean(values.gpu);
const CAPTURE = Boolean(values.capture);
const WIDTH_KEYS = new Set(values.widths.split(',').map((s) => s.trim()).filter(Boolean));

const VIEWPORTS = [
  {
    key: 'desktop',
    tag: 'desktop-1280',
    label: '1280x800 desktop keyboard/pointer (headless Chromium)',
    viewport: { width: 1280, height: 800 },
    hasTouch: false,
    isMobile: false,
  },
  {
    key: 'mobile',
    tag: 'mobile-390',
    label: '390x844 simulated touch (headless Chromium, not physical phone hardware)',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  },
].filter((v) => WIDTH_KEYS.has(v.key));

function gitHead() {
  try {
    const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
    const changed = execSync('git status --porcelain', { encoding: 'utf8' });
    return changed ? head + '-dirty' : head;
  } catch {
    return 'unknown';
  }
}

function waitForServer(proc) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server start timed out')), 10_000);
    proc.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('Explore Guam local build running')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    proc.stderr.on('data', (chunk) => {
      process.stderr.write(chunk);
    });
    proc.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Server exited early with code ${code}`));
    });
  });
}

function isSoftwareRenderer(renderer) {
  return !renderer || /swiftshader|llvmpipe|software|basic render|unavailable/i.test(renderer);
}

async function setupLoopbackGuard(page) {
  const blocked = [];
  const errors = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (/^http:\/\/(127\.0\.0\.1|localhost):/.test(url) || url.startsWith('data:') || url.startsWith('blob:')) {
      void route.fallback();
      return;
    }
    blocked.push(url);
    void route.abort('blockedbyclient');
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return { blocked, errors };
}

async function applyThrottle(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 100,
    downloadThroughput: (10 * 1000 * 1000) / 8,
    uploadThroughput: (10 * 1000 * 1000) / 8,
  });
  const pending = new Map();
  const resources = [];
  cdp.on('Network.responseReceived', (evt) => {
    pending.set(evt.requestId, {
      url: new URL(evt.response.url).pathname,
      status: evt.response.status,
    });
  });
  cdp.on('Network.loadingFinished', (evt) => {
    const meta = pending.get(evt.requestId);
    if (meta) {
      resources.push({
        url: meta.url.replace(/-[\w-]{8}\.js$/, '.js'),
        status: meta.status,
        bytes: Math.round(evt.encodedDataLength),
      });
    }
  });
  return { cdp, resources };
}

async function waitTwoFrames(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function activateControl(page, testId, hasTouch) {
  const loc = page.getByTestId(testId);
  await loc.waitFor({ state: 'visible', timeout: 15_000 });
  if (hasTouch) {
    await loc.tap();
  } else {
    await loc.click();
  }
}

async function readOverviewGpu(page) {
  return page.getByTestId('island-3d-canvas').evaluate((canvas) => {
    const gl = canvas.getContext('webgl2');
    if (!gl) return { vendor: 'unavailable', renderer: 'unavailable' };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    };
  });
}

async function readStreetPose(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="street-view"]');
    if (!el) return null;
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
      limit: d.limit ?? '',
      roadLabel: d.roadLabel ?? '',
      gpu: d.gpu ?? '',
      gpuMode: d.gpuMode ?? '',
    };
  });
}

async function measureColdOverview(browser, vp) {
  const context = await browser.newContext({
    viewport: vp.viewport,
    hasTouch: vp.hasTouch,
    isMobile: vp.isMobile,
  });
  try {
    const page = await context.newPage();
    const guard = await setupLoopbackGuard(page);
    const { resources } = await applyThrottle(page);

    const t0 = performance.now();
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('island-3d-canvas').waitFor({ state: 'visible', timeout: 20_000 });
    await waitTwoFrames(page);
    const coldOverviewMs = Math.round(performance.now() - t0);

    const gpu = await readOverviewGpu(page);
    const totalBytes = resources.reduce((sum, r) => sum + r.bytes, 0);

    if (CAPTURE) {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-06-overview-${vp.tag}.png`) });
      await activateControl(page, 'target-barrigada-heights', vp.hasTouch);
      await page.getByTestId('walk-btn').waitFor({ state: 'visible', timeout: 10_000 });
      await waitTwoFrames(page);
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-06-area-card-${vp.tag}.png`) });
    }

    return {
      coldOverviewMs,
      targetMs: 5000,
      withinTarget: coldOverviewMs <= 5000,
      totalBytes,
      totalKB: Number((totalBytes / 1024).toFixed(1)),
      gpu,
      accelerated: !isSoftwareRenderer(gpu.renderer),
      blockedOutbound: guard.blocked,
      consoleErrors: guard.errors,
    };
  } finally {
    await context.close();
  }
}

async function measureColdDetail(browser, vp, entryMode) {
  const context = await browser.newContext({
    viewport: vp.viewport,
    hasTouch: vp.hasTouch,
    isMobile: vp.isMobile,
  });
  try {
    const page = await context.newPage();
    const guard = await setupLoopbackGuard(page);

    // Load overview unthrottled first so we isolate the on-demand detail entry under 10 Mbps / 100 ms RTT.
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('island-3d-canvas').waitFor({ state: 'visible', timeout: 20_000 });
    await waitTwoFrames(page);

    const { resources } = await applyThrottle(page);
    // Tap 1: marker for Walk, persistent control for Fly — exercises both 2-tap entry paths.
    const selectionStarted = performance.now();
    const selectorTestId = entryMode === 'walk' ? 'target-barrigada-heights' : 'select-barrigada-btn';
    const actionTestId = entryMode === 'walk' ? 'walk-btn' : 'fly-btn';
    await activateControl(page, selectorTestId, vp.hasTouch);
    await page.getByTestId(actionTestId).waitFor({ state: 'visible', timeout: 10_000 });

    // Tap 2: measure from user input to usable rendered frame.
    const t0 = performance.now();
    await activateControl(page, actionTestId, vp.hasTouch);
    await page.waitForFunction(
      (expectedMode) => {
        const el = document.querySelector('[data-testid="street-view"]');
        return (
          el &&
          el.dataset.state === 'ready' &&
          el.dataset.rendered === 'true' &&
          el.dataset.mode === expectedMode &&
          (el.dataset.transition ?? '') === ''
        );
      },
      entryMode,
      { timeout: 30_000 },
    );
    await waitTwoFrames(page);
    const readyAt = performance.now();
    const enterMs = Math.round(readyAt - t0);
    const fromSelectionMs = Math.round(readyAt - selectionStarted);

    const meta = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="street-view"]');
      return {
        inPageEnterMs: Number(el?.dataset.enterMs ?? 0),
        detailDataBytes: Number(el?.dataset.detailBytes ?? 0),
        gpu: el?.dataset.gpu ?? 'unavailable',
        gpuMode: el?.dataset.gpuMode ?? 'unknown',
      };
    });

    const transferredBytes = resources.reduce((sum, r) => sum + r.bytes, 0);
    return {
      entryMode,
      entryPath: `${selectorTestId} -> ${actionTestId} (2 taps)`,
      enterMsFromInput: enterMs,
      fromSelectionMs,
      inPageEnterMs: meta.inPageEnterMs,
      targetMs: 8000,
      withinTarget: fromSelectionMs <= 8000,
      detailDataBytes: meta.detailDataBytes,
      transferredBytes,
      transferredKB: Number((transferredBytes / 1024).toFixed(1)),
      gpu: meta.gpu,
      gpuMode: meta.gpuMode,
      accelerated: !isSoftwareRenderer(meta.gpu),
      blockedOutbound: guard.blocked,
      consoleErrors: guard.errors,
    };
  } finally {
    await context.close();
  }
}

async function run30sTraversalAndCaptures(browser, vp) {
  const context = await browser.newContext({
    viewport: vp.viewport,
    hasTouch: vp.hasTouch,
    isMobile: vp.isMobile,
  });
  try {
    const page = await context.newPage();
    const guard = await setupLoopbackGuard(page);
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('island-3d-canvas').waitFor({ state: 'visible', timeout: 20_000 });
    await activateControl(page, 'target-barrigada-heights', vp.hasTouch);
    await activateControl(page, 'walk-btn', vp.hasTouch);
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="street-view"]');
      return el && el.dataset.state === 'ready' && el.dataset.rendered === 'true';
    }, null, { timeout: 30_000 });
    await waitTwoFrames(page);

    // Collect Light UX metrics before traversal.
    const uxWalk = await page.evaluate(() => {
      const island = document.querySelector('[data-testid="street-island-btn"]').getBoundingClientRect();
      const topbar = document.querySelector('.street-topbar').getBoundingClientRect();
      const compass = document.querySelector('[data-testid="street-compass"]').getBoundingClientRect();
      const fwd = document.querySelector('.pad-btn[data-move="forward"]').getBoundingClientRect();
      const pad = document.querySelector('[data-testid="street-pad"]').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        visibleNavToggles: document.querySelectorAll('button[aria-label*="menu" i]:not([hidden])').length,
        islandTop: Math.round(island.top),
        viewportHeight: window.innerHeight,
        headerToCompassGap: Math.round(compass.top - topbar.bottom),
        forwardBounds: { left: Math.round(fwd.left), top: Math.round(fwd.top), width: Math.round(fwd.width), height: Math.round(fwd.height) },
        padBounds: { left: Math.round(pad.left), top: Math.round(pad.top), width: Math.round(pad.width), height: Math.round(pad.height) },
      };
    });

    // Switch to Fly and verify pad bounds remain identical (UI-07).
    await activateControl(page, 'street-fly-btn', vp.hasTouch);
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="street-view"]');
      return el?.dataset.mode === 'fly' && (el?.dataset.transition ?? '') === '';
    });
    const uxFly = await page.evaluate(() => {
      const fwd = document.querySelector('.pad-btn[data-move="forward"]').getBoundingClientRect();
      const pad = document.querySelector('[data-testid="street-pad"]').getBoundingClientRect();
      return {
        forwardBounds: { left: Math.round(fwd.left), top: Math.round(fwd.top), width: Math.round(fwd.width), height: Math.round(fwd.height) },
        padBounds: { left: Math.round(pad.left), top: Math.round(pad.top), width: Math.round(pad.width), height: Math.round(pad.height) },
      };
    });

    // Reset back to Walk start before the 30-second moving traversal.
    await activateControl(page, 'street-reset-btn', vp.hasTouch);
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="street-view"]');
      return el?.dataset.mode === 'walk' && (el?.dataset.transition ?? '') === '';
    });
    await waitTwoFrames(page);

    // Start in-page frame & displacement sampler for 30+ seconds of real movement.
    await page.evaluate(() => {
      window.__p106Traversal = {
        active: true,
        startedAt: performance.now(),
        lastAt: performance.now(),
        intervals: [],
        movingMs: 0,
        lastPose: null,
        horizontalMeters: 0,
        verticalMeters: 0,
      };
      const tick = (now) => {
        const rec = window.__p106Traversal;
        if (!rec.active) return;
        const elapsed = now - rec.lastAt;
        rec.lastAt = now;
        const el = document.querySelector('[data-testid="street-view"]');
        // Exclude idle frames, takeoff and the cut to the landing street.
        if (el && !el.dataset.transition && el.dataset.moving === 'true') {
          const e = Number(el.dataset.e);
          const n = Number(el.dataset.n);
          const alt = Number(el.dataset.altitude);
          if (rec.lastPose && rec.lastPose.mode === el.dataset.mode) {
            rec.movingMs += elapsed;
            rec.intervals.push(elapsed);
            rec.horizontalMeters += Math.hypot(e - rec.lastPose.e, n - rec.lastPose.n);
            rec.verticalMeters += Math.abs(alt - rec.lastPose.alt);
          }
          rec.lastPose = { e, n, alt, mode: el.dataset.mode };
        } else {
          rec.lastPose = null;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    const cdp = vp.hasTouch ? await page.context().newCDPSession(page) : null;
    const touchHold = async (selector, durationMs) => {
      const box = await page.locator(selector).boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
      await page.waitForTimeout(durationMs);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    const keyHold = async (code, durationMs) => {
      await page.keyboard.down(code);
      await page.waitForTimeout(durationMs);
      await page.keyboard.up(code);
    };

    // Retrace the approach at normal speed so both input modes stay inside
    // the sample and keep moving instead of spending the last leg at a limit.
    const forward = () => vp.hasTouch
      ? touchHold('.pad-btn[data-move="forward"]', 9_000)
      : keyHold('KeyW', 9_000);
    const switchMode = async (mode) => {
      await activateControl(page, `street-${mode}-btn`, vp.hasTouch);
      await page.waitForFunction((target) => {
        const state = document.querySelector('[data-testid="street-view"]')?.dataset;
        return state?.mode === target && !state.transition;
      }, mode);
    };

    await forward();
    await switchMode('fly');
    if (vp.hasTouch) await touchHold('[data-testid="fly-climb-btn"]', 2_000);
    else await keyHold('PageUp', 2_000);
    await forward();
    const turn = page.locator('.pad-btn[data-move="turn-around"]');
    if (vp.hasTouch) await turn.tap();
    else await turn.click();
    await forward();
    await switchMode('walk');
    await forward();

    const traversal = await page.evaluate(() => {
      const rec = window.__p106Traversal;
      rec.active = false;
      const durationMs = Math.round(performance.now() - rec.startedAt);
      const samples = rec.intervals.sort((a, b) => a - b);
      const pick = (q) => Number((samples[Math.min(samples.length - 1, Math.floor(samples.length * q))] ?? 0).toFixed(1));
      const el = document.querySelector('[data-testid="street-view"]');
      return {
        durationMs,
        movingMs: Math.round(rec.movingMs),
        frames: samples.length,
        horizontalMeters: Number(rec.horizontalMeters.toFixed(1)),
        verticalMeters: Number(rec.verticalMeters.toFixed(1)),
        medianFrameMs: pick(0.5),
        p90FrameMs: pick(0.9),
        p95FrameMs: pick(0.95),
        gpu: el?.dataset.gpu ?? 'unavailable',
        gpuMode: el?.dataset.gpuMode ?? 'unknown',
      };
    });
    const accelerated = !isSoftwareRenderer(traversal.gpu);

    // Optional Route 16 junction captures from approach (~264030 E, 1492204.6 N, heading ~285).
    let captures = null;
    if (CAPTURE) {
      await activateControl(page, 'street-reset-btn', vp.hasTouch);
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="street-view"]');
        return el?.dataset.mode === 'walk' && (el?.dataset.transition ?? '') === '';
      });
      // Turn around from 101.1 deg -> 281.1 deg facing WNW toward Route 16.
      if (vp.hasTouch) await page.locator('.pad-btn[data-move="turn-around"]').tap();
      else await page.locator('.pad-btn[data-move="turn-around"]').click();
      await waitTwoFrames(page);

      // Walk forward to ~264030 E along N Sabana approaching Route 16.
      if (vp.hasTouch) {
        const runBtn = page.locator('.pad-btn[data-move="run"]');
        if ((await runBtn.getAttribute('aria-pressed')) !== 'true') await runBtn.tap();
        const box = await page.locator('.pad-btn[data-move="forward"]').boundingBox();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 2 }] });
        await page.waitForFunction(() => Number(document.querySelector('[data-testid="street-view"]')?.dataset.e) <= 264031, null, { timeout: 20_000 });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.keyboard.down('ShiftLeft');
        await page.keyboard.down('KeyW');
        await page.waitForFunction(() => Number(document.querySelector('[data-testid="street-view"]')?.dataset.e) <= 264031, null, { timeout: 20_000 });
        await page.keyboard.up('KeyW');
        await page.keyboard.up('ShiftLeft');
      }

      // Fine-tune heading to ~285 deg using pointer/touch drag (dragging left turns right).
      const canvasBox = await page.getByTestId('street-canvas').boundingBox();
      const cx = canvasBox.x + canvasBox.width / 2;
      const cy = canvasBox.y + canvasBox.height / 2;
      const beforeAim = await readStreetPose(page);
      const deltaHeading = 285 - beforeAim.heading;
      const dragDx = Math.round(-deltaHeading / 0.22);
      if (Math.abs(dragDx) >= 2) {
        if (vp.hasTouch) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 3 }] });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx + dragDx, y: cy, id: 3 }] });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await page.mouse.move(cx, cy);
          await page.mouse.down();
          await page.mouse.move(cx + dragDx, cy, { steps: 4 });
          await page.mouse.up();
        }
      }
      await waitTwoFrames(page);
      const groundPose = await readStreetPose(page);
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-06-junction-route16-ground-${vp.tag}.png`) });

      // Lift directly into Fly from the approach spot, back up ~24 m east so the
      // Route 16 / N Sabana T-junction is framed in view, climb ~24 m, and pitch down.
      await activateControl(page, 'street-fly-btn', vp.hasTouch);
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="street-view"]');
        return el?.dataset.mode === 'fly' && (el?.dataset.transition ?? '') === '';
      });
      const backBtn = page.locator('.pad-btn[data-move="back"]');
      const climbBtn = page.getByTestId('fly-climb-btn');
      for (let i = 0; i < 4; i += 1) await backBtn.press('Enter');
      for (let i = 0; i < 5; i += 1) await climbBtn.press('Enter');
      // Pitch down ~-36 deg by dragging up (dy < 0 pitches down).
      if (vp.hasTouch) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 4 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx, y: cy - 110, id: 4 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx, cy - 110, { steps: 5 });
        await page.mouse.up();
      }
      await waitTwoFrames(page);
      const aerialPose = await readStreetPose(page);
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `p1-06-junction-route16-aerial-${vp.tag}.png`) });
      captures = { groundPose, aerialPose };
    }

    return {
      ux: {
        walk: uxWalk,
        fly: uxFly,
        padShiftedOnModeSwitch:
          uxWalk.padBounds.left !== uxFly.padBounds.left ||
          uxWalk.padBounds.top !== uxFly.padBounds.top ||
          uxWalk.forwardBounds.left !== uxFly.forwardBounds.left ||
          uxWalk.forwardBounds.top !== uxFly.forwardBounds.top,
      },
      traversal: {
        ...traversal,
        accelerated,
        targetMedianMsWhenAccelerated: 33,
        withinTarget: accelerated ? traversal.medianFrameMs <= 33 : null,
      },
      captures,
      blockedOutbound: guard.blocked,
      consoleErrors: guard.errors,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  if (!VIEWPORTS.length || VIEWPORTS.length !== WIDTH_KEYS.size) {
    throw new Error('Choose desktop, mobile or both with --widths desktop,mobile.');
  }
  if (CAPTURE && VIEWPORTS.length !== 2) throw new Error('Capture both widths together.');
  assertCurrentBuild(process.cwd());
  const commit = gitHead();
  if (CAPTURE && (commit === 'unknown' || commit.endsWith('-dirty'))) {
    throw new Error('Capture requires a clean, committed checkout.');
  }
  const server = spawn(process.execPath, ['scripts/serve-local.mjs', '--port', String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(server);
    const launchArgs = REQUESTED_GPU
      ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist']
      : ['--enable-unsafe-swiftshader'];
    const browser = await chromium.launch({ headless: true, args: launchArgs });

    try {
      // Measure bare requestAnimationFrame pacing on a blank page to detect headless display-less rAF throttling.
      const baselinePage = await browser.newPage();
      const blankPageRafBaseline = await baselinePage.evaluate(() => new Promise((resolve) => {
        const samples = [];
        let last = performance.now();
        const step = (now) => {
          samples.push(now - last);
          last = now;
          if (samples.length < 40) requestAnimationFrame(step);
          else {
            const sorted = samples.slice(1).sort((a, b) => a - b);
            resolve({
              medianFrameMs: Number(sorted[Math.floor(sorted.length * 0.5)].toFixed(1)),
              p90FrameMs: Number(sorted[Math.floor(sorted.length * 0.9)].toFixed(1)),
              samples: sorted.length,
            });
          }
        };
        requestAnimationFrame(step);
      }));
      await baselinePage.close();

      const results = {};
      for (const vp of VIEWPORTS) {
        const overview = await measureColdOverview(browser, vp);
        const coldWalk = await measureColdDetail(browser, vp, 'walk');
        const coldFly = await measureColdDetail(browser, vp, 'fly');
        const moving = await run30sTraversalAndCaptures(browser, vp);
        results[vp.key] = {
          viewport: vp.viewport,
          inputLabel: vp.label,
          overview,
          coldDetailWalk: coldWalk,
          coldDetailFly: coldFly,
          ux: moving.ux,
          traversal30s: moving.traversal,
          captures: moving.captures,
          blockedOutbound: [
            ...overview.blockedOutbound,
            ...coldWalk.blockedOutbound,
            ...coldFly.blockedOutbound,
            ...moving.blockedOutbound,
          ],
          consoleErrors: [
            ...overview.consoleErrors,
            ...coldWalk.consoleErrors,
            ...coldFly.consoleErrors,
            ...moving.consoleErrors,
          ],
        };
      }

      const summary = {
        commit,
        recordedAt: new Date().toISOString(),
        machine: `${os.hostname()} (${os.platform()} ${os.arch()}, ${os.cpus()[0]?.model ?? 'CPU'})`,
        node: process.version,
        browser: `Chromium ${browser.version()} (headless)`,
        requestedGraphicsMode: REQUESTED_GPU ? 'ANGLE Metal (--use-angle=metal)' : 'SwiftShader (--enable-unsafe-swiftshader)',
        blankPageRafBaseline,
        throttling: '10 Mbps down/up, 100 ms RTT, cold start, cache disabled',
        results,
      };

      // Enforce hard acceptance gates.
      const failures = [];
      for (const [key, r] of Object.entries(results)) {
        if (r.blockedOutbound.length > 0) failures.push(`${key}: unexpected outbound requests: ${r.blockedOutbound.join(', ')}`);
        if (r.consoleErrors.length > 0) failures.push(`${key}: console errors: ${r.consoleErrors.join('; ')}`);
        if (!r.overview.withinTarget) failures.push(`${key}: cold overview ${r.overview.coldOverviewMs} ms > 5000 ms`);
        if (!r.coldDetailWalk.withinTarget) failures.push(`${key}: cold Walk detail ${r.coldDetailWalk.fromSelectionMs} ms > 8000 ms`);
        if (!r.coldDetailFly.withinTarget) failures.push(`${key}: cold Fly detail ${r.coldDetailFly.fromSelectionMs} ms > 8000 ms`);
        if (r.ux.padShiftedOnModeSwitch) failures.push(`${key}: movement pad shifted on Walk/Fly switch`);
        if (REQUESTED_GPU && !r.traversal30s.accelerated) failures.push(`${key}: hardware acceleration unavailable`);
        if (r.traversal30s.movingMs < 30_000) failures.push(`${key}: less than 30 s moving (${r.traversal30s.movingMs} ms)`);
        if (r.traversal30s.horizontalMeters < 100) failures.push(`${key}: traversal moved only ${r.traversal30s.horizontalMeters} m`);
        if (r.traversal30s.accelerated && !r.traversal30s.withinTarget) {
          failures.push(`${key}: accelerated traversal median ${r.traversal30s.medianFrameMs} ms > 33 ms`);
        }
      }
      summary.passed = failures.length === 0;
      summary.failures = failures;
      if (CAPTURE) {
        fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
        fs.writeFileSync(
          path.join(EVIDENCE_DIR, 'p1-06-verification.json'),
          `${JSON.stringify(summary, null, 2)}\n`,
        );
      }
      console.log(JSON.stringify(summary, null, 2));

      if (failures.length > 0) {
        console.error('\nVerification failures:\n- ' + failures.join('\n- '));
        process.exitCode = 1;
      }
    } finally {
      await browser.close();
    }
  } finally {
    server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
