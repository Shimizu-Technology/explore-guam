#!/usr/bin/env node
/**
 * Measures cold-cache overview bytes and throttled cold load time (10 Mbps / 100 ms RTT)
 * against the local loopback production build (dist/).
 *
 * Usage:
 *   node scripts/measure-overview-perf.mjs
 */

import { spawn } from 'node:child_process';
import os from 'node:os';
import { chromium } from '@playwright/test';

const PORT = Number(process.env.GUAM_TEST_PORT ?? 4183);
const TARGET_URL = `http://127.0.0.1:${PORT}/`;

function waitForServer(proc) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server start timed out')), 10_000);
    proc.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('Explore Guam local build running')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Server exited early with code ${code}`));
    });
  });
}

async function main() {
  const server = spawn(process.execPath, ['scripts/serve-local.mjs', '--port', String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(server);
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
      });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      // 10 Mbps down/up = 1,250,000 bytes/sec, 100 ms latency
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 100,
        downloadThroughput: (10 * 1000 * 1000) / 8,
        uploadThroughput: (10 * 1000 * 1000) / 8,
      });

      const requestUrls = new Map();
      const resources = [];
      cdp.on('Network.responseReceived', (evt) => {
        requestUrls.set(evt.requestId, {
          url: new URL(evt.response.url).pathname,
          status: evt.response.status,
        });
      });
      cdp.on('Network.loadingFinished', (evt) => {
        const meta = requestUrls.get(evt.requestId);
        if (meta) {
          resources.push({
            url: meta.url,
            status: meta.status,
            bytes: Math.round(evt.encodedDataLength),
          });
        }
      });

      const t0 = performance.now();
      await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('island-3d-canvas').waitFor({ state: 'visible', timeout: 15_000 });
      // Wait for first rendered frame
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)),
          ),
      );
      const coldLoadMs = Math.round(performance.now() - t0);

      const gpuInfo = await page.evaluate(() => {
        const canvas = globalThis.document.createElement('canvas');
        const gl = canvas.getContext('webgl2');
        if (!gl) return { renderer: 'unavailable', vendor: 'unavailable' };
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const info = {
          vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
          renderer: ext
            ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
            : gl.getParameter(gl.RENDERER),
        };
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return info;
      });

      const totalBytes = resources.reduce((sum, r) => sum + r.bytes, 0);
      const result = {
        machine: `${os.hostname()} (${os.platform()} ${os.arch()}, ${os.cpus()[0]?.model ?? 'CPU'})`,
        browser: `Chromium ${browser.version()} (headless)`,
        gpuMode: `${gpuInfo.vendor} / ${gpuInfo.renderer}`,
        throttling: '10 Mbps / 100 ms RTT, cold start, cache disabled',
        coldLoadMs,
        targetMs: 5000,
        withinTarget: coldLoadMs <= 5000,
        totalOverviewBytes: totalBytes,
        totalOverviewKB: Number((totalBytes / 1024).toFixed(1)),
        resources,
      };
      console.log(JSON.stringify(result, null, 2));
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
