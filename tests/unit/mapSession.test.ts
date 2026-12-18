import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { GuamMapDataset } from '../../src/data/types';
import { MapSessionController } from '../../src/state/mapSession';

const datasetPath = path.resolve(process.cwd(), 'public/data/guam-map.json');
const sampleDataset = JSON.parse(fs.readFileSync(datasetPath, 'utf-8')) as GuamMapDataset;

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('MapSessionController shared selection & lifecycle', () => {
  it('loads the island map into a single active island view and supports target selection/reset', async () => {
    const controller = new MapSessionController({
      loadMap: async () => sampleDataset,
      probeWebGL2: () => ({ available: true, reason: 'WebGL 2 ready' }),
    });

    await controller.initialize();
    expect(controller.getState().activeView).toBe('island');
    expect(controller.getState().loadStatus).toBe('ready');
    expect(controller.getState().graphicsStatus).toBe('webgl2');

    controller.selectTarget('barrigada-heights');
    expect(controller.getState().selectedTargetId).toBe('barrigada-heights');

    controller.resetView();
    expect(controller.getState().activeView).toBe('island');
    expect(controller.getState().selectedTargetId).toBeNull();
    expect(controller.getState().viewRevision).toBe(1);
  });

  it('finishes loading the island if reset is pressed before the data arrives', async () => {
    const pending = createDeferred<GuamMapDataset>();
    const controller = new MapSessionController({ loadMap: () => pending.promise });
    const loading = controller.loadIslandMap();
    controller.resetView();
    pending.resolve(sampleDataset);
    await loading;
    expect(controller.getState().loadStatus).toBe('ready');
  });

  it('aborts in-flight requests on cancellation and ignores late arrivals', async () => {
    const first = createDeferred<GuamMapDataset>();
    const second = createDeferred<GuamMapDataset>();
    const signals: AbortSignal[] = [];

    let callCount = 0;
    const controller = new MapSessionController({
      loadMap: (signal) => {
        signals.push(signal);
        callCount += 1;
        return callCount === 1 ? first.promise : second.promise;
      },
      probeWebGL2: () => ({ available: true, reason: 'ok' }),
    });

    const load1 = controller.loadIslandMap();
    expect(controller.getState().loadStatus).toBe('loading');

    const load2 = controller.loadIslandMap();
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Resolve the second (latest) load first
    second.resolve(sampleDataset);
    await load2;
    expect(controller.getState().loadStatus).toBe('ready');

    // Late arrival or rejection from the first (stale) request is ignored
    first.reject(new Error('stale timeout'));
    await load1;
    expect(controller.getState().loadStatus).toBe('ready');
    expect(controller.getState().loadError).toBeNull();
  });

  it('recovers from missing map data via retryLoad', async () => {
    let shouldFail = true;
    const controller = new MapSessionController({
      loadMap: async () => {
        if (shouldFail) {
          throw new Error('HTTP 404');
        }
        return sampleDataset;
      },
      probeWebGL2: () => ({ available: true, reason: 'ok' }),
    });

    await controller.initialize();
    expect(controller.getState().loadStatus).toBe('error');
    expect(controller.getState().loadError).toContain('404');

    shouldFail = false;
    await controller.retryLoad();
    expect(controller.getState().loadStatus).toBe('ready');
    expect(controller.getState().dataset?.crs).toBe('EPSG:8693');
  });

  it('reports WebGL 2 fallback and supports working graphics retry', () => {
    let available = false;
    const probe = vi.fn(() => ({
      available,
      reason: available ? 'WebGL 2 active' : 'No WebGL 2 context',
    }));

    const controller = new MapSessionController({
      loadMap: async () => sampleDataset,
      probeWebGL2: probe,
    });

    controller.checkGraphics(false);
    expect(controller.getState().graphicsStatus).toBe('fallback');
    expect(controller.getState().graphicsRetryCount).toBe(0);

    controller.retryGraphics();
    expect(controller.getState().graphicsStatus).toBe('fallback');
    expect(controller.getState().graphicsRetryCount).toBe(1);

    available = true;
    controller.retryGraphics();
    expect(controller.getState().graphicsStatus).toBe('webgl2');
    expect(controller.getState().graphicsRetryCount).toBe(2);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('registers future view modules and cleans them up on dispose', () => {
    const unmount = vi.fn();
    const controller = new MapSessionController({
      loadMap: async () => sampleDataset,
      probeWebGL2: () => ({ available: true, reason: 'ok' }),
    });

    controller.registerViewModule({
      id: 'detail',
      mount: () => {},
      unmount,
    });

    expect(controller.getRegisteredViewModule('detail')?.id).toBe('detail');
    controller.dispose();
    expect(unmount).toHaveBeenCalledTimes(1);
  });
});
