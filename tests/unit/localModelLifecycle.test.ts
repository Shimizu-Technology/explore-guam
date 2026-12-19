// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GuamMapDataset } from '../../src/data/types';
import { mountStreetViewHost } from '../../src/detail/entry';
import type { StreetViewHandle, StreetViewModule } from '../../src/detail/streetView';
import { MapSessionController } from '../../src/state/mapSession';
import { renderSourcesModalMarkup } from '../../src/ui/sourcesModal';
import { loadShippedDetail } from './detailFixture';

const shipped = loadShippedDetail();
const shippedMap = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'public/data/guam-map.json'), 'utf-8'),
) as GuamMapDataset;

function makeController() {
  const controller = new MapSessionController({
    loadMap: async () => shippedMap,
    loadTerrain: async () => {
      throw new Error('not needed');
    },
    probeWebGL2: () => ({ available: true, reason: 'ok' }),
  });
  return controller;
}

function makeFakeView() {
  let active = false;
  let contextLostCb: (() => void) | null = null;
  const handle: StreetViewHandle = {
    reset: vi.fn(),
    setMode: vi.fn(),
    dismissNotice: vi.fn(),
    setPaused: vi.fn(),
    checkLocalModelFileSize: vi.fn((size: number) => (size > 256 * 1024 ? 'Too large.' : null)),
    applyLocalModel: vi.fn(() => {
      active = true;
      return {
        ok: true as const,
        model: { buildingIndex: 0, geometry: {} as never, partCount: 1, triangleCount: 12 },
      };
    }),
    removeLocalModel: vi.fn(() => {
      const was = active;
      active = false;
      return was;
    }),
    hasLocalModel: vi.fn(() => active),
    localModelLocation: vi.fn(() => (active ? 'about 120 m north-east of you' : null)),
    dispose: vi.fn(() => {
      active = false;
    }),
  };
  const mod: StreetViewModule = {
    createStreetView: (_viewport, _dataset, hud) => {
      contextLostCb = hud.onContextLost;
      return handle;
    },
  };
  return { handle, mod, triggerContextLost: () => contextLostCb?.() };
}

function createDeferredFile(name: string, size = 128) {
  let resolveBuf!: (buf: ArrayBuffer) => void;
  let rejectBuf!: (err: Error) => void;
  const promise = new Promise<ArrayBuffer>((res, rej) => {
    resolveBuf = res;
    rejectBuf = rej;
  });
  const file = {
    name,
    size,
    arrayBuffer: () => promise,
  } as unknown as File;
  return { file, resolve: resolveBuf, reject: rejectBuf };
}

function dispatchFileSelection(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('Local exterior model UI visibility and race lifecycle', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('hides the file chooser on the island and during loading, error, and graphics loss; shows only when street is ready', async () => {
    const shell = document.createElement('div');
    shell.innerHTML = renderSourcesModalMarkup();
    document.body.appendChild(shell);

    const controller = makeController();
    await controller.initialize();
    const fake = makeFakeView();
    let resolveLoad!: (ds: typeof shipped) => void;
    const loadPromise = new Promise<typeof shipped>((res) => {
      resolveLoad = res;
    });

    const unmount = mountStreetViewHost(shell, controller, {
      loadDetail: () => loadPromise,
      importView: async () => fake.mod,
    });

    const section = shell.querySelector<HTMLElement>('[data-testid="local-model-section"]')!;
    const input = shell.querySelector<HTMLInputElement>('[data-testid="local-model-input"]')!;

    // Island state: hidden and disabled
    expect(section.hidden).toBe(true);
    expect(input.disabled).toBe(true);

    // Enter street -> loading state: still hidden
    controller.selectTarget('barrigada-heights');
    controller.enterStreetView('walk');
    await flushMicrotasks();
    expect(section.hidden).toBe(true);
    expect(input.disabled).toBe(true);

    // Street ready -> visible and enabled
    resolveLoad(shipped);
    await flushMicrotasks();
    expect(section.hidden).toBe(false);
    expect(input.disabled).toBe(false);

    // Graphics loss -> hidden again
    fake.triggerContextLost();
    await flushMicrotasks();
    expect(section.hidden).toBe(true);
    expect(input.disabled).toBe(true);

    unmount();
  });

  it('invalidates late reads on Sources dismissal, removal and replacement, and clears on pagehide/pageshow', async () => {
    const shell = document.createElement('div');
    shell.innerHTML = renderSourcesModalMarkup();
    document.body.appendChild(shell);

    const controller = makeController();
    await controller.initialize();
    const fake = makeFakeView();

    const unmount = mountStreetViewHost(shell, controller, {
      loadDetail: async () => shipped,
      importView: async () => fake.mod,
    });

    controller.selectTarget('barrigada-heights');
    controller.enterStreetView('walk');
    await flushMicrotasks();

    const input = shell.querySelector<HTMLInputElement>('[data-testid="local-model-input"]')!;
    const removeBtn = shell.querySelector<HTMLButtonElement>('[data-testid="local-model-remove-btn"]')!;
    const statusEl = shell.querySelector<HTMLElement>('[data-testid="local-model-status"]')!;

    // 1. Race with Sources dialog dismissal
    controller.openSources();
    const slowDismiss = createDeferredFile('secret-name.json');
    dispatchFileSelection(input, slowDismiss.file);
    expect(statusEl.textContent).not.toContain('secret-name');
    controller.closeSources();
    slowDismiss.resolve(new ArrayBuffer(16));
    await flushMicrotasks();
    expect(fake.handle.applyLocalModel).not.toHaveBeenCalled();

    // 2. Race with Remove button
    controller.openSources();
    const slowRemove = createDeferredFile('second.json');
    dispatchFileSelection(input, slowRemove.file);
    removeBtn.click();
    slowRemove.resolve(new ArrayBuffer(16));
    await flushMicrotasks();
    expect(fake.handle.applyLocalModel).not.toHaveBeenCalled();

    // 3. Race with replacement: read #1 resolves AFTER read #2
    const slowFirst = createDeferredFile('first.json');
    const fastSecond = createDeferredFile('replacement.json');
    dispatchFileSelection(input, slowFirst.file);
    dispatchFileSelection(input, fastSecond.file);
    fastSecond.resolve(new ArrayBuffer(16));
    await flushMicrotasks();
    expect(fake.handle.applyLocalModel).toHaveBeenCalledTimes(1);
    slowFirst.resolve(new ArrayBuffer(16));
    await flushMicrotasks();
    expect(fake.handle.applyLocalModel).toHaveBeenCalledTimes(1);

    // 4. pagehide removes active local model
    window.dispatchEvent(new Event('pagehide'));
    expect(fake.handle.removeLocalModel).toHaveBeenCalled();
    expect(fake.handle.hasLocalModel()).toBe(false);

    // 5. Re-apply then pageshow with persisted=true removes it
    const validThird = createDeferredFile('third.json');
    dispatchFileSelection(input, validThird.file);
    validThird.resolve(new ArrayBuffer(16));
    await flushMicrotasks();
    expect(fake.handle.hasLocalModel()).toBe(true);

    const psEvent = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(psEvent, 'persisted', { value: true });
    window.dispatchEvent(psEvent);
    expect(fake.handle.hasLocalModel()).toBe(false);

    // Losing graphics while a file is being read must never apply it to the next scene.
    const pending = createDeferredFile('pending.json');
    dispatchFileSelection(input, pending.file);
    expect(statusEl.textContent).toContain('Checking');
    fake.triggerContextLost();
    pending.resolve(new ArrayBuffer(16));
    await flushMicrotasks();
    expect(fake.handle.applyLocalModel).toHaveBeenCalledTimes(2);
    expect(fake.handle.hasLocalModel()).toBe(false);

    unmount();
  });

  it('states that the previous model is still shown when a replacement file is rejected', async () => {
    const shell = document.createElement('div');
    shell.innerHTML = renderSourcesModalMarkup();
    document.body.appendChild(shell);

    const controller = makeController();
    await controller.initialize();
    const fake = makeFakeView();

    const unmount = mountStreetViewHost(shell, controller, {
      loadDetail: async () => shipped,
      importView: async () => fake.mod,
    });

    controller.selectTarget('barrigada-heights');
    controller.enterStreetView('walk');
    await flushMicrotasks();
    controller.openSources();

    const input = shell.querySelector<HTMLInputElement>('[data-testid="local-model-input"]')!;
    const statusEl = shell.querySelector<HTMLElement>('[data-testid="local-model-status"]')!;

    // Apply initial valid model
    const first = createDeferredFile('first.json');
    dispatchFileSelection(input, first.file);
    first.resolve(new ArrayBuffer(16));
    await flushMicrotasks();
    expect(fake.handle.hasLocalModel()).toBe(true);

    // 1. Oversized replacement rejected before reading
    const huge = createDeferredFile('huge.json', 300 * 1024);
    dispatchFileSelection(input, huge.file);
    expect(statusEl.dataset.status).toBe('error');
    expect(statusEl.textContent).toMatch(/previous model is still shown/i);

    // 2. Invalid replacement rejected after reading
    vi.mocked(fake.handle.applyLocalModel).mockReturnValueOnce({
      ok: false,
      code: 'invalid-format',
      message: 'Bad format.',
    });
    const invalid = createDeferredFile('invalid.json');
    dispatchFileSelection(input, invalid.file);
    invalid.resolve(new ArrayBuffer(16));
    await flushMicrotasks();
    expect(statusEl.dataset.status).toBe('error');
    expect(statusEl.textContent).toMatch(/previous model is still shown/i);

    // 3. Unreadable replacement rejected
    const unreadable = createDeferredFile('unreadable.json');
    dispatchFileSelection(input, unreadable.file);
    unreadable.reject(new Error('disk error'));
    await flushMicrotasks();
    expect(statusEl.dataset.status).toBe('error');
    expect(statusEl.textContent).toMatch(/previous model is still shown/i);

    unmount();
  });
});
