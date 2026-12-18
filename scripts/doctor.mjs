#!/usr/bin/env node
/**
 * Local environment doctor for Explore Guam.
 * Checks Node version, bundled offline assets, production build and Chromium binary
 * without making any network requests.
 *
 * Usage:
 *   npm run doctor
 *   node scripts/doctor.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCurrentBuild } from './check-build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const REQUIRED_DATA = [
  'public/data/guam-map.json',
  'public/data/guam-terrain.json',
  'public/data/guam-terrain.bin',
  'public/data/barrigada-detail.json',
  'public/data/barrigada-ground.bin',
];

const checks = [];

function check(name, ok, detail, fix = '') {
  checks.push({ name, ok, detail, fix });
}

// 1. Node 22.x
const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
check(
  'Node.js 22.x',
  nodeMajor === 22,
  `v${process.versions.node}`,
  'Use Node 22.22.0 (pinned in .nvmrc / .node-version), e.g. `mise use node@22.22.0`.',
);

// 2. Dependencies installed
const hasNodeModules = fs.existsSync(path.join(ROOT, 'node_modules', 'three', 'package.json'));
check(
  'Dependencies (node_modules)',
  hasNodeModules,
  hasNodeModules ? 'present' : 'missing',
  'Run `npm ci`.',
);

// 3. Bundled offline data files
for (const rel of REQUIRED_DATA) {
  const full = path.join(ROOT, rel);
  const exists = fs.existsSync(full) && fs.statSync(full).size > 0;
  const kb = exists ? `${(fs.statSync(full).size / 1024).toFixed(1)} KB` : 'missing';
  check(`Asset ${rel}`, exists, kb, 'Restore missing data file from the repository.');
}

// 4. Production build
try {
  assertCurrentBuild(ROOT);
  check('Production build (dist/)', true, 'current');
} catch (error) {
  check('Production build (dist/)', false, error.message, 'Run `npm run build`.');
}

// 5. Playwright Chromium executable
let chromiumPath = '';
let hasChromium = false;
try {
  const { chromium } = await import('@playwright/test');
  chromiumPath = chromium.executablePath();
  hasChromium = Boolean(chromiumPath) && fs.existsSync(chromiumPath);
} catch {
  hasChromium = false;
}
check(
  'Playwright Chromium',
  hasChromium,
  hasChromium ? chromiumPath : 'not installed',
  hasNodeModules ? 'Run `npx playwright install chromium`.' : 'Run `npm ci` first.',
);

let failed = 0;
console.log('Explore Guam local doctor\n');
for (const c of checks) {
  const mark = c.ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${c.name}: ${c.detail}`);
  if (!c.ok) {
    failed += 1;
    if (c.fix) console.log(`       Fix: ${c.fix}`);
  }
}

console.log('');
if (failed > 0) {
  console.error(`${failed} check(s) failed.`);
  process.exit(1);
}
console.log('All local checks passed. Start with `npm run start:local` (127.0.0.1:4173).');
