// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('reports missing dependencies, outdated sources and damaged bundled data before launch', () => {
  const root = mkdtempSync(join(tmpdir(), 'guam-doctor-'));
  try {
    for (const dir of ['scripts', 'src', 'public/data', 'dist/data']) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    for (const file of ['doctor.mjs', 'check-build.mjs']) {
      copyFileSync(join('scripts', file), join(root, 'scripts', file));
    }
    for (const file of ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.json', 'src/main.ts']) {
      writeFileSync(join(root, file), '{}');
    }
    writeFileSync(join(root, 'public/data/guam-terrain.bin'), 'terrain');
    writeFileSync(join(root, 'dist/index.html'), 'built');
    const run = () => spawnSync(process.execPath, ['scripts/doctor.mjs'], { cwd: root, encoding: 'utf8' });
    const missing = run();
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('[FAIL] Asset public/data/guam-map.json');
    expect(missing.stdout).toContain('Run `npm ci`');
    expect(missing.stdout).toContain('missing the current copy of public/data/guam-terrain.bin');
    copyFileSync(join(root, 'public/data/guam-terrain.bin'), join(root, 'dist/data/guam-terrain.bin'));
    expect(run().stdout).toContain('[PASS] Production build');
    const newer = new Date(Date.now() + 10_000);
    for (const input of ['src/main.ts', 'src', 'public', 'tsconfig.json']) {
      utimesSync(join(root, input), newer, newer);
      const stale = run();
      expect(stale.status).toBe(1);
      expect(stale.stdout).toContain(`${input} changed after the last build`);
      utimesSync(join(root, input), 1, 1);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
