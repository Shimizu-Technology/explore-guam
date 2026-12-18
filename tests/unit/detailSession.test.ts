import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EmptyDetailError } from '../../src/detail/detailData';
import { DetailSession } from '../../src/detail/detailSession';
import type { DetailDataset } from '../../src/detail/types';
import type { GuamMapDataset } from '../../src/data/types';
import { isStreetEntryChoice, MapSessionController } from '../../src/state/mapSession';
import { loadShippedDetail } from './detailFixture';

const data = loadShippedDetail();
const map = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'public/data/guam-map.json'), 'utf-8')) as GuamMapDataset;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('DetailSession on-demand loading', () => {
  it('cancels on close, ignores the late arrival and loads again on reopen', async () => {
    const first = deferred<DetailDataset>();
    const signals: AbortSignal[] = [];
    let calls = 0;
    const session = new DetailSession(async (signal) => {
      signals.push(signal);
      calls += 1;
      return calls === 1 ? first.promise : data;
    });
    const opening = session.open();
    expect(session.getState().status).toBe('loading');
    session.close();
    expect(signals[0]!.aborted).toBe(true);
    expect(session.getState().status).toBe('idle');
    first.resolve(data);
    await opening;
    expect(session.getState().status).toBe('idle');
    expect(session.getState().dataset).toBeNull();
    await session.open();
    expect(session.getState().status).toBe('ready');
    expect(calls).toBe(2);
  });

  it('reports failures and empty data separately and recovers on retry', async () => {
    const outcomes: (() => Promise<DetailDataset>)[] = [
      () => Promise.reject(new Error('HTTP 500')),
      () => Promise.reject(new EmptyDetailError()),
      () => Promise.resolve(data),
    ];
    const session = new DetailSession(() => outcomes.shift()!());
    await session.open();
    expect(session.getState().status).toBe('error');
    await session.retry();
    expect(session.getState().status).toBe('empty');
    await session.retry();
    expect(session.getState().status).toBe('ready');
    expect(session.getState().loadMs).not.toBeNull();
  });

  it('reuses loaded data on the next entry and ignores progress from a cancelled request', async () => {
    let calls = 0;
    let report: ((p: { loaded: number; total: number }) => void) | null = null;
    const pending = deferred<DetailDataset>();
    const session = new DetailSession(async (_signal, onProgress) => {
      calls += 1;
      if (calls === 1) {
        report = onProgress;
        return pending.promise;
      }
      return data;
    });
    void session.open();
    session.close();
    report!({ loaded: 10, total: 20 });
    expect(session.getState().progress.loaded).toBe(0);
    await session.open();
    session.close();
    await session.open();
    expect(calls).toBe(2);
    expect(session.getState().status).toBe('ready');
  });
});

describe('Map session street view flag', () => {
  async function ready(webgl = true) {
    const controller = new MapSessionController({
      loadMap: async () => map,
      probeWebGL2: () => ({ available: webgl, reason: webgl ? 'ok' : 'Your browser couldn’t start WebGL 2.' }),
    });
    await controller.initialize();
    return controller;
  }

  it('enters street view only as the second step after selecting Barrigada Heights', async () => {
    const controller = await ready();
    controller.enterStreetView();
    expect(controller.getState().streetView).toBe(false);
    controller.selectTarget('barrigada-heights');
    controller.openSources();
    controller.enterStreetView();
    expect(controller.getState()).toMatchObject({ streetView: true, activeView: 'detail', sourcesOpen: false });
  });

  it('returns to the full island overview on reset and on a reloaded map', async () => {
    const controller = await ready();
    controller.selectTarget('barrigada-heights');
    controller.enterStreetView();
    controller.resetView();
    expect(controller.getState()).toMatchObject({ streetView: false, activeView: 'island', selectedTargetId: null });
    controller.selectTarget('barrigada-heights');
    controller.enterStreetView();
    await controller.loadIslandMap();
    expect(controller.getState()).toMatchObject({ streetView: false, activeView: 'island' });
  });

  it('refuses street view without WebGL 2', async () => {
    const controller = await ready(false);
    controller.selectTarget('barrigada-heights');
    controller.enterStreetView();
    expect(controller.getState().streetView).toBe(false);
    expect(controller.getState().selectedTargetId).toBe('barrigada-heights');
  });

  it('tracks distinct entry choices (walk, walk-lirio, fly) and resets cleanly', async () => {
    expect(isStreetEntryChoice('walk')).toBe(true);
    expect(isStreetEntryChoice('walk-lirio')).toBe(true);
    expect(isStreetEntryChoice('fly')).toBe(true);
    expect(isStreetEntryChoice('unknown')).toBe(false);
    expect(isStreetEntryChoice(null)).toBe(false);

    const controller = await ready();
    for (const entry of ['walk', 'walk-lirio', 'fly'] as const) {
      controller.selectTarget('barrigada-heights');
      controller.enterStreetView(entry);
      expect(controller.getState()).toMatchObject({ streetView: true, streetEntry: entry });
      controller.resetView();
      expect(controller.getState()).toMatchObject({ streetView: false, streetEntry: 'walk', selectedTargetId: null });
    }
  });
});
