import './detail.css';
import {
  isStreetEntryChoice,
  type MapSessionController,
  type MapSessionState,
  type StreetEntryChoice,
} from '../state/mapSession';
import { iconAlert, iconRefresh, iconResetView, iconSources } from '../ui/icons';
import { escapeHtml } from '../ui/escapeHtml';
import { DetailSession } from './detailSession';
import type { DetailLoaderFn } from './detailData';
import {
  compassSvg,
  iconArrowDown,
  iconArrowUp,
  iconClimb,
  iconDescend,
  iconDismiss,
  iconFly,
  iconIsland,
  iconRun,
  iconTurnAround,
  iconTurnLeft,
  iconTurnRight,
  iconWalk,
} from './icons';
import type { StreetViewHandle, StreetViewModule } from './streetView';

/**
 * Markup for the Barrigada Heights card: the second tap into street view, or why
 * street view is unavailable without WebGL 2.
 */
export function renderWalkEntry(state: MapSessionState): string {
  if (state.graphicsStatus === 'webgl2') {
    return `<div class="walk-entry walk-entry--modes">
      <button type="button" class="control-btn control-btn--primary walk-entry-btn" data-testid="walk-btn">
        ${iconWalk()}<span>Walk N Sabana</span>
      </button>
      <button type="button" class="control-btn walk-entry-btn" data-testid="walk-lirio-btn">
        ${iconWalk()}<span>Walk Lirio</span>
      </button>
      <button type="button" class="control-btn walk-entry-btn" data-testid="fly-btn">
        ${iconFly()}<span>Fly overhead</span>
      </button>
    </div>`;
  }
  const choseMap = state.choseStaticMap;
  let note = 'Open the 3D map to walk or fly in Barrigada Heights.';
  if (state.graphicsStatus === 'checking') {
    note = 'Checking 3D graphics…';
  } else if (!choseMap) {
    note = `Street view needs 3D graphics (WebGL 2) to draw the ground, roads and buildings. ${state.graphicsReason} The map stays available.`;
  }
  return `<div class="walk-entry${choseMap ? '' : ' walk-entry--unsupported'}" data-testid="${choseMap ? 'walk-open-map' : 'walk-unsupported'}">
    <p class="${choseMap ? 'floating-card-body' : 'walk-entry-note'}">${escapeHtml(note)}</p>
    <button type="button" class="control-btn walk-entry-btn" data-testid="walk-retry-graphics-btn">
      ${iconRefresh()}<span>${choseMap ? 'Open 3D map' : 'Retry graphics'}</span>
    </button>
  </div>`;
}

export function bindWalkEntry(container: HTMLElement, controller: MapSessionController): void {
  container.querySelector<HTMLButtonElement>('[data-testid="walk-btn"]')?.addEventListener('click', () => {
    controller.enterStreetView('walk');
  });
  container.querySelector<HTMLButtonElement>('[data-testid="walk-lirio-btn"]')?.addEventListener('click', () => {
    controller.enterStreetView('walk-lirio');
  });
  container.querySelector<HTMLButtonElement>('[data-testid="fly-btn"]')?.addEventListener('click', () => {
    controller.enterStreetView('fly');
  });
  const retry = container.querySelector<HTMLButtonElement>('[data-testid="walk-retry-graphics-btn"]');
  retry?.addEventListener('click', () => {
    controller.retryGraphics();
    // The card re-renders; keep focus on whichever control replaced this one.
    queueMicrotask(() => {
      (container.querySelector<HTMLButtonElement>('[data-testid="walk-btn"], [data-testid="walk-retry-graphics-btn"]'))?.focus();
    });
  });
}

export interface StreetViewHostOptions {
  readonly loadDetail?: DetailLoaderFn;
  readonly importView?: () => Promise<StreetViewModule>;
}

type HostState = 'hidden' | 'loading' | 'ready' | 'empty' | 'error' | 'unsupported';

/**
 * Full-screen street view layer bound to the shared map session. Only one WebGL
 * view exists at a time: the renderer is created on entry and disposed on exit.
 */
export function mountStreetViewHost(
  shell: HTMLElement,
  controller: MapSessionController,
  options: StreetViewHostOptions = {},
): () => void {
  const session = new DetailSession(options.loadDetail);
  const importView = options.importView ?? (() => import('./streetView'));
  const layer = document.createElement('section');
  layer.className = 'street-layer';
  layer.hidden = true;
  layer.dataset.testid = 'street-view';
  layer.dataset.state = 'hidden';
  layer.dataset.mode = 'walk';
  layer.setAttribute('aria-label', 'Barrigada Heights street view');
  layer.innerHTML = `
    <div class="street-viewport" data-testid="street-viewport" tabindex="0"
      aria-label="Street view of N Sabana Barrigada Drive. Use the arrow keys or W, A, S and D to move, Space or Page Up to climb and C or Page Down to descend when flying, and drag to look around."></div>
    <header class="street-topbar">
      <div class="street-status">
        <span class="street-mode" data-testid="street-mode">${iconWalk()}<span>Walking</span></span>
        <span class="street-location" data-testid="street-location">Barrigada Heights</span>
      </div>
      <nav class="street-controls" aria-label="Street view controls">
        <button type="button" class="control-btn street-mode-btn" data-testid="street-walk-btn" aria-pressed="true" aria-label="Walk on the street">
          ${iconWalk()}<span class="street-btn-label">Walk</span>
        </button>
        <button type="button" class="control-btn street-mode-btn" data-testid="street-fly-btn" aria-pressed="false" aria-label="Fly above the roofs">
          ${iconFly()}<span class="street-btn-label">Fly</span>
        </button>
        <button type="button" class="control-btn" data-testid="street-reset-btn" aria-label="Reset to the starting street">
          ${iconResetView()}<span class="street-btn-label">Reset</span>
        </button>
        <button type="button" class="control-btn" data-testid="street-sources-btn" aria-haspopup="dialog">
          ${iconSources()}<span class="street-btn-label">Sources</span>
        </button>
        <button type="button" class="control-btn control-btn--primary" data-testid="street-island-btn" aria-label="Island: return to the full Guam overview">
          ${iconIsland()}<span class="street-btn-label">Island</span>
        </button>
      </nav>
    </header>
    <div class="street-compass" data-testid="street-compass" role="img" aria-label="North">${compassSvg()}</div>
    <p class="street-limit" data-testid="street-limit" aria-live="polite"></p>
    <div class="street-notice" data-testid="street-notice" role="status" aria-live="polite" hidden>
      <p class="street-notice-text" data-testid="street-notice-text"></p>
      <div class="street-notice-actions">
        <button type="button" class="control-btn street-notice-btn" data-testid="street-fallback-start-btn">
          ${iconResetView()}<span>Return to start</span>
        </button>
        <button type="button" class="control-btn street-notice-close" data-testid="street-notice-dismiss-btn" aria-label="Dismiss notice">
          ${iconDismiss()}
        </button>
      </div>
    </div>
    <div class="street-bottom">
      <p class="street-hints" data-testid="street-hints">
        <span class="hints-walk hints-keys">W or ↑ walk · S or ↓ back · ← → turn · A D step · R F look · Shift run · drag to look · Esc island</span>
        <span class="hints-walk hints-touch">Hold an arrow to walk · drag the view to look</span>
        <span class="hints-fly hints-keys">W or ↑ fly · S or ↓ back · ← → turn · A D strafe · Space / PgUp climb · C / PgDn descend · R F look · Shift fast · drag to look · Esc island</span>
        <span class="hints-fly hints-touch">Hold left up/down buttons for height · right arrows to steer · drag the view to look</span>
      </p>
      <div class="street-controls-bottom">
        <div class="street-altitude" data-testid="street-altitude" role="group" aria-label="Flight altitude" hidden>
          <button type="button" class="alt-btn" data-move="ascend" data-testid="fly-climb-btn" aria-label="Climb higher">${iconClimb()}</button>
          <button type="button" class="alt-btn" data-move="descend" data-testid="fly-descend-btn" aria-label="Descend lower">${iconDescend()}</button>
        </div>
        <div class="street-pad" data-testid="street-pad" role="group" aria-label="Movement">
          <button type="button" class="pad-btn" data-move="turn-left" aria-label="Turn left">${iconTurnLeft()}</button>
          <button type="button" class="pad-btn" data-move="forward" aria-label="Walk forward">${iconArrowUp()}</button>
          <button type="button" class="pad-btn" data-move="turn-right" aria-label="Turn right">${iconTurnRight()}</button>
          <button type="button" class="pad-btn" data-move="turn-around" aria-label="Turn around">${iconTurnAround()}</button>
          <button type="button" class="pad-btn" data-move="back" aria-label="Walk back">${iconArrowDown()}</button>
          <button type="button" class="pad-btn" data-move="run" aria-label="Run" aria-pressed="false">${iconRun()}</button>
        </div>
      </div>
    </div>
    <div class="street-state" data-testid="street-state" hidden></div>
  `;
  shell.appendChild(layer);

  const q = <T extends HTMLElement>(id: string) => layer.querySelector<T>(`[data-testid="${id}"]`)!;
  const viewport = q<HTMLElement>('street-viewport');
  const stateEl = q<HTMLElement>('street-state');
  const walkBtn = q<HTMLButtonElement>('street-walk-btn');
  const flyBtn = q<HTMLButtonElement>('street-fly-btn');
  const resetBtn = q<HTMLButtonElement>('street-reset-btn');
  const sourcesBtn = q<HTMLButtonElement>('street-sources-btn');
  const islandBtn = q<HTMLButtonElement>('street-island-btn');
  const fallbackStartBtn = q<HTMLButtonElement>('street-fallback-start-btn');
  const noticeDismissBtn = q<HTMLButtonElement>('street-notice-dismiss-btn');
  const atlasParts = ['.atlas-topbar', '.atlas-stage', '.atlas-legend', '.atlas-panels']
    .map((sel) => shell.querySelector<HTMLElement>(sel))
    .filter((el): el is HTMLElement => !!el);

  let view: StreetViewHandle | null = null;
  let viewModule: StreetViewModule | null = null;
  let hostState: HostState = 'hidden';
  let enterStarted = 0;
  let importGeneration = 0;
  let wasStreetView = false;
  let wasSourcesOpen = false;
  let streetSourcesOpenedByPointer = false;
  let localModelReadGen = 0;
  let localModelStatus: 'inactive' | 'checking' | 'active' | 'error' = 'inactive';
  let localModelMessage = 'No local model loaded.';

  const localSection = shell.querySelector<HTMLElement>('[data-testid="local-model-section"]');
  const localInput = shell.querySelector<HTMLInputElement>('[data-testid="local-model-input"]');
  const localChooseBtn = shell.querySelector<HTMLButtonElement>('[data-testid="local-model-choose-btn"]');
  const localChooseLabel = shell.querySelector<HTMLElement>('[data-testid="local-model-choose-label"]');
  const localRemoveBtn = shell.querySelector<HTMLButtonElement>('[data-testid="local-model-remove-btn"]');
  const localStatusEl = shell.querySelector<HTMLElement>('[data-testid="local-model-status"]');

  const isLocalModelAvailable = () =>
    controller.getState().streetView && hostState === 'ready' && view !== null;

  const clearLocalInput = () => {
    if (localInput) localInput.value = '';
  };

  const invalidateLocalModelReads = () => {
    localModelReadGen += 1;
    clearLocalInput();
  };

  const activeLocalModelMessage = (handle: StreetViewHandle | null): string => {
    const location = handle?.localModelLocation();
    return location
      ? `Local exterior model active in this tab — ${location}.`
      : 'Local exterior model active in this tab.';
  };

  const withRetainedNote = (message: string, hasPrevious: boolean): string =>
    hasPrevious ? `${message} The previous model is still shown.` : message;

  const syncLocalModelUi = () => {
    if (!localSection || !localInput || !localChooseBtn || !localChooseLabel || !localRemoveBtn || !localStatusEl) {
      return;
    }
    const available = isLocalModelAvailable();
    localSection.hidden = !available;
    localInput.disabled = !available;
    localChooseBtn.disabled = !available;
    const active = available && (view?.hasLocalModel() ?? false);
    localRemoveBtn.disabled = !available || (!active && localModelStatus !== 'checking');
    localChooseLabel.textContent = active ? 'Replace local model' : 'Choose local model';
    localStatusEl.textContent = available ? localModelMessage : '';
    localStatusEl.dataset.status = available ? localModelStatus : 'hidden';
  };

  const resetLocalModelState = (removeFromView: boolean, message = 'No local model loaded.') => {
    invalidateLocalModelReads();
    if (removeFromView) {
      view?.removeLocalModel();
    }
    localModelStatus = 'inactive';
    localModelMessage = message;
    syncLocalModelUi();
  };

  const setHostState = (next: HostState) => {
    hostState = next;
    layer.dataset.state = next;
    const hideControls = next !== 'ready';
    walkBtn.hidden = hideControls;
    flyBtn.hidden = hideControls;
    resetBtn.hidden = hideControls;
    if (next !== 'ready') {
      invalidateLocalModelReads();
      localModelStatus = 'inactive';
      localModelMessage = 'No local model loaded.';
    }
    syncLocalModelUi();
  };

  const destroyView = () => {
    invalidateLocalModelReads();
    view?.dispose();
    view = null;
    localModelStatus = 'inactive';
    localModelMessage = 'No local model loaded.';
    syncLocalModelUi();
  };

  const showCard = (kind: 'loading' | 'empty' | 'error' | 'unsupported', text = '') => {
    stateEl.hidden = false;
    const focusWasInside = stateEl.contains(document.activeElement);
    if (kind === 'loading') {
      stateEl.innerHTML = `<div class="state-card street-card" role="status" data-testid="street-loading">
        <h2 class="state-card-heading"><span class="spinner" aria-hidden="true"></span><span>Loading Barrigada Heights</span></h2>
        <p class="state-card-text">Loading ground, roads and buildings for the 500 m × 750 m sample.</p>
        <div class="street-progress" role="progressbar" aria-label="Street data loaded" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-testid="street-progress">
          <span class="street-progress-bar"></span>
        </div>
        <p class="street-progress-text" data-testid="street-progress-text">Starting…</p>
        <div class="state-card-actions">
          <button type="button" class="control-btn" data-testid="street-cancel-btn">${iconIsland()}<span>Cancel and return to Island</span></button>
        </div>
      </div>`;
      q('street-cancel-btn').addEventListener('click', goIsland);
      return;
    }
    const copies: Record<'empty' | 'error' | 'unsupported', [string, string]> = {
      empty: ['No street data found', 'The street data loaded but holds no roads or buildings to walk. Try loading it again, or return to the island.'],
      error: ['Street view unavailable', text || 'We couldn’t open the Barrigada Heights street data. Try loading it again, or return to the island.'],
      unsupported: ['Street view needs 3D graphics', 'Street view draws the ground, roads and buildings with WebGL 2, and this browser couldn’t start it. Try enabling hardware acceleration, then retry. The island map still works.'],
    };
    const copy = copies[kind];
    stateEl.innerHTML = `<div class="state-card street-card" role="alert" data-testid="street-${kind}">
      <h2 class="state-card-heading">${iconAlert()}<span>${copy[0]}</span></h2>
      <p class="state-card-text">${escapeHtml(copy[1])}</p>
      <div class="state-card-actions">
        <button type="button" class="control-btn control-btn--primary" data-testid="street-retry-btn">${iconRefresh()}<span>Retry</span></button>
        <button type="button" class="control-btn" data-testid="street-card-island-btn">${iconIsland()}<span>Island</span></button>
      </div>
    </div>`;
    stateEl.querySelector<HTMLButtonElement>('[data-testid="street-retry-btn"]')!.addEventListener('click', () => {
      if (kind === 'unsupported') {
        void startView();
      } else {
        void session.retry();
      }
    });
    stateEl.querySelector<HTMLButtonElement>('[data-testid="street-card-island-btn"]')!.addEventListener('click', goIsland);
    if (focusWasInside || layer.contains(document.activeElement) || document.activeElement === document.body) {
      stateEl.querySelector<HTMLButtonElement>('[data-testid="street-retry-btn"]')!.focus();
    }
  };

  const hideCard = () => {
    stateEl.hidden = true;
    stateEl.innerHTML = '';
  };

  const showLoading = () => {
    setHostState('loading');
    if (!stateEl.querySelector('[data-testid="street-loading"]')) showCard('loading');
    const { progress: { loaded, total }, status } = session.getState();
    const bar = stateEl.querySelector<HTMLElement>('.street-progress-bar');
    const text = stateEl.querySelector<HTMLElement>('[data-testid="street-progress-text"]');
    const meter = stateEl.querySelector<HTMLElement>('[data-testid="street-progress"]');
    if (!bar || !text || !meter) return;
    let pct = 0;
    if (status === 'ready') {
      pct = 100;
      text.textContent = 'Preparing street view…';
    } else if (total > 0) {
      pct = Math.min(100, Math.round((loaded / total) * 100));
      text.textContent = `${Math.round(loaded / 1024)} of ${Math.round(total / 1024)} KB`;
    } else {
      text.textContent = 'Starting…';
    }
    bar.style.transform = `scaleX(${pct / 100})`;
    meter.setAttribute('aria-valuenow', String(pct));
  };

  async function startView(): Promise<void> {
    const dataset = session.getState().dataset;
    if (!dataset) return;
    const generation = ++importGeneration;
    destroyView();
    showLoading();
    let mod: StreetViewModule;
    try {
      mod = viewModule ?? (await importView());
      viewModule = mod;
    } catch (error) {
      if (generation !== importGeneration || !controller.getState().streetView) return;
      console.warn('Street view code failed to load', error);
      setHostState('error');
      showCard('error', 'The street view couldn’t start. Try again, or return to the island.');
      return;
    }
    if (generation !== importGeneration || !controller.getState().streetView) return;
    const entry = controller.getState().streetEntry;
    const streetName = entry === 'walk-lirio' ? 'Lirio Avenue' : 'N Sabana Barrigada Drive';
    viewport.setAttribute(
      'aria-label',
      `Street view of ${streetName}. Use the arrow keys or W, A, S and D to move, Space or Page Up to climb and C or Page Down to descend when flying, and drag to look around.`,
    );
    try {
      view = mod.createStreetView(viewport, dataset, {
        entry,
        layer,
        software: controller.getState().softwareGraphics,
        modeBadge: q('street-mode'),
        walkBtn,
        flyBtn,
        location: q('street-location'),
        compass: q('street-compass'),
        limit: q('street-limit'),
        notice: q('street-notice'),
        noticeText: q('street-notice-text'),
        pad: q('street-pad'),
        altitude: q('street-altitude'),
        onContextLost: () => {
          destroyView();
          setHostState('unsupported');
          showCard('unsupported');
        },
      });
    } catch (error) {
      console.warn('Street view graphics failed', error);
      destroyView();
      setHostState('unsupported');
      showCard('unsupported');
      return;
    }
    hideCard();
    setHostState('ready');
    layer.dataset.enterMs = String(Math.round(performance.now() - enterStarted));
    layer.dataset.detailBytes = String(dataset.bytes);
    if (layer.contains(document.activeElement) || document.activeElement === document.body) viewport.focus();
    view.setMode(entry === 'fly' ? 'fly' : 'walk');
    view.setPaused(controller.getState().sourcesOpen);
  }

  session.subscribe((s) => {
    if (!controller.getState().streetView) return;
    if (s.status === 'loading') {
      showLoading();
    } else if (s.status === 'ready') {
      void startView();
    } else if (s.status === 'empty' || s.status === 'error') {
      destroyView();
      setHostState(s.status);
      showCard(s.status);
    }
  });

  function goIsland(): void {
    controller.resetView();
  }

  const open = () => {
    enterStarted = performance.now();
    layer.hidden = false;
    for (const el of atlasParts) el.inert = true;
    showLoading();
    islandBtn.focus();
    // A cached dataset can mount synchronously. Let the island release its context first.
    queueMicrotask(() => {
      if (wasStreetView) void session.open();
    });
  };

  const close = () => {
    importGeneration += 1;
    session.close();
    destroyView();
    hideCard();
    setHostState('hidden');
    layer.hidden = true;
    for (const el of atlasParts) el.inert = false;
  };

  // Same-document history entries for Street view and Sources. Never put coordinates or a pose in history.
  // Entries carry a random token for this page load. After a reload, entries the
  // previous load pushed (a Street entry under a Sources entry, for example) read
  // as island entries, so Back never resumes a street the reload left.
  const loadToken = Math.random().toString(36).slice(2);
  const currentState = (): Record<string, unknown> | null => {
    const state: unknown = window.history.state;
    if (!state || typeof state !== 'object') return null;
    return (state as Record<string, unknown>).exploreGuamLoad === loadToken ? (state as Record<string, unknown>) : null;
  };
  const readHistoryEntry = (): StreetEntryChoice | null => {
    const entry = currentState()?.exploreGuam;
    return isStreetEntryChoice(entry) ? entry : null;
  };
  const isSourcesEntry = () => Boolean(currentState()?.exploreGuamSources);
  // Reload always starts at the island with Sources closed, even when the browser retained an entry.
  const retained: unknown = window.history.state;
  if (
    !controller.getState().streetView &&
    !controller.getState().sourcesOpen &&
    retained &&
    typeof retained === 'object' &&
    ('exploreGuam' in retained || 'exploreGuamSources' in retained)
  ) {
    window.history.replaceState(null, '');
  }

  let pendingBacks = 0;
  let syncingFromPopstate = false;

  const syncHistoryToState = () => {
    if (syncingFromPopstate || pendingBacks > 0) return;
    const state = controller.getState();
    const dEntry: StreetEntryChoice | null = state.streetView ? state.streetEntry : null;
    const dSources = state.sourcesOpen;
    const hEntry = readHistoryEntry();
    const hSources = isSourcesEntry();

    if (hEntry === dEntry && hSources === dSources) return;

    // Pop any Sources entry that should no longer be on top, or when underlying view changed.
    if (hSources && (!dSources || hEntry !== dEntry)) {
      pendingBacks += 1;
      window.history.back();
      return;
    }
    // Pop any Street entry when back on the island.
    if (hEntry !== null && dEntry === null) {
      pendingBacks += 1;
      window.history.back();
      return;
    }
    // Push or update the Street entry if needed.
    if (hEntry === null && dEntry !== null) {
      window.history.pushState({ exploreGuam: dEntry, exploreGuamLoad: loadToken }, '');
    } else if (hEntry !== null && dEntry !== null && hEntry !== dEntry) {
      window.history.replaceState({ exploreGuam: dEntry, exploreGuamLoad: loadToken }, '');
    }
    // Push the Sources entry on top if needed.
    if (dSources && !hSources) {
      window.history.pushState(
        dEntry
          ? { exploreGuam: dEntry, exploreGuamSources: true, exploreGuamLoad: loadToken }
          : { exploreGuamSources: true, exploreGuamLoad: loadToken },
        '',
      );
    }
  };

  const onHistoryChange = () => {
    if (pendingBacks > 0) {
      pendingBacks -= 1;
      if (pendingBacks === 0) syncHistoryToState();
      return;
    }
    const state = controller.getState();
    const hEntry = readHistoryEntry();
    const hSources = isSourcesEntry();

    syncingFromPopstate = true;
    try {
      if (hEntry === null && state.streetView) {
        if (state.sourcesOpen && !hSources) controller.closeSources();
        goIsland();
      } else if (hEntry !== null && !state.streetView) {
        if (state.dataset && state.graphicsStatus === 'webgl2') {
          if (state.sourcesOpen) controller.closeSources();
          controller.selectTarget(state.dataset.pilotTarget.id);
          controller.enterStreetView(hEntry);
        }
      }
      const after = controller.getState();
      if (!hSources && after.sourcesOpen) {
        controller.closeSources();
      } else if (hSources && !after.sourcesOpen && (hEntry !== null) === after.streetView) {
        controller.openSources();
      }
    } finally {
      syncingFromPopstate = false;
    }
  };
  window.addEventListener('popstate', onHistoryChange);

  const onMapState = (state: MapSessionState) => {
    const streetChanged = state.streetView !== wasStreetView;
    const sourcesChanged = state.sourcesOpen !== wasSourcesOpen;

    if (state.streetView && !wasStreetView) {
      wasStreetView = true;
      open();
    } else if (!state.streetView && wasStreetView) {
      wasStreetView = false;
      streetSourcesOpenedByPointer = false;
      const hadFocus = layer.contains(document.activeElement);
      close();
      if (hadFocus || document.activeElement === document.body) {
        // The island is mounted by the next session listener.
        queueMicrotask(() => {
          if (controller.getState().streetView || controller.getState().sourcesOpen) return;
          shell.querySelector<HTMLElement | SVGElement>('[data-testid="target-barrigada-heights"]')?.focus();
        });
      }
    }
    if (state.streetView && sourcesChanged) {
      layer.inert = state.sourcesOpen;
      view?.setPaused(state.sourcesOpen);
      if (!state.sourcesOpen) {
        // Dismissing Sources invalidates any in-flight file read and clears the file input.
        invalidateLocalModelReads();
        if (localModelStatus === 'checking' || localModelStatus === 'error') {
          const active = view?.hasLocalModel() ?? false;
          localModelStatus = active ? 'active' : 'inactive';
          localModelMessage = active ? activeLocalModelMessage(view) : 'No local model loaded.';
        }
        syncLocalModelUi();
        // Return focus to street view when opened by pointer so Space still climbs;
        // keyboard-opened Sources returns focus to its button.
        if (streetSourcesOpenedByPointer) {
          viewport.focus({ preventScroll: true });
        } else {
          sourcesBtn.focus();
        }
        streetSourcesOpenedByPointer = false;
      } else {
        if (view?.hasLocalModel()) {
          localModelStatus = 'active';
          localModelMessage = activeLocalModelMessage(view);
        }
        syncLocalModelUi();
      }
    }
    if (!state.streetView) {
      layer.inert = false;
      syncLocalModelUi();
    }
    wasSourcesOpen = state.sourcesOpen;
    if (streetChanged || sourcesChanged) {
      syncHistoryToState();
    }
  };

  const trackPointerClick = (
    button: HTMLButtonElement,
    handler: (fromPointer: boolean) => void,
  ) => {
    let sawPointerDown = false;
    button.addEventListener('pointerdown', () => { sawPointerDown = true; });
    button.addEventListener('keydown', () => { sawPointerDown = false; });
    button.addEventListener('blur', () => { sawPointerDown = false; });
    button.addEventListener('click', (event) => {
      const fromPointer = event.detail > 0 || sawPointerDown;
      sawPointerDown = false;
      handler(fromPointer);
    });
  };

  for (const [button, mode] of [[walkBtn, 'walk'], [flyBtn, 'fly']] as const) {
    trackPointerClick(button, (fromPointer) => {
      if (!view || button.getAttribute('aria-disabled') === 'true') return;
      view.setMode(mode);
      // After a pointer selection Space should climb. Keyboard users keep button focus.
      if (fromPointer) viewport.focus({ preventScroll: true });
    });
  }
  trackPointerClick(resetBtn, (fromPointer) => {
    view?.reset();
    if (fromPointer) viewport.focus({ preventScroll: true });
  });
  fallbackStartBtn.addEventListener('click', () => {
    view?.reset();
    viewport.focus({ preventScroll: true });
  });
  noticeDismissBtn.addEventListener('click', () => {
    view?.dismissNotice();
    viewport.focus({ preventScroll: true });
  });
  trackPointerClick(sourcesBtn, (fromPointer) => {
    streetSourcesOpenedByPointer = fromPointer;
    controller.openSources();
  });
  islandBtn.addEventListener('click', goIsland);

  const onLocalChooseClick = () => {
    if (!isLocalModelAvailable() || !localInput) return;
    invalidateLocalModelReads();
    if (localModelStatus === 'checking') {
      const active = view?.hasLocalModel();
      localModelStatus = active ? 'active' : 'inactive';
      localModelMessage = active ? activeLocalModelMessage(view) : 'No local model loaded.';
      syncLocalModelUi();
    }
    localInput.click();
  };

  const onLocalFileChange = () => {
    if (!localInput) return;
    const file = localInput.files?.[0] ?? null;
    clearLocalInput();
    if (!file) return;
    if (!isLocalModelAvailable() || !controller.getState().sourcesOpen || !view) return;

    const targetView = view;
    const targetImportGen = importGeneration;
    const sizeError = targetView.checkLocalModelFileSize(file.size);
    if (sizeError) {
      localModelReadGen += 1;
      localModelStatus = 'error';
      localModelMessage = withRetainedNote(sizeError, targetView.hasLocalModel());
      syncLocalModelUi();
      return;
    }

    const readGen = ++localModelReadGen;
    localModelStatus = 'checking';
    localModelMessage = 'Checking local model…';
    syncLocalModelUi();

    const stillCurrent = () =>
      readGen === localModelReadGen && targetImportGen === importGeneration &&
      view === targetView && isLocalModelAvailable() && controller.getState().sourcesOpen;

    void file.arrayBuffer().then((rawBytes) => {
      if (!stillCurrent()) return;
      const result = targetView.applyLocalModel(rawBytes);
      localModelStatus = result.ok ? 'active' : 'error';
      localModelMessage = result.ok
        ? activeLocalModelMessage(targetView)
        : withRetainedNote(result.message, targetView.hasLocalModel());
      syncLocalModelUi();
    }).catch(() => {
      if (!stillCurrent()) return;
      localModelStatus = 'error';
      localModelMessage = withRetainedNote(
        'We couldn’t read that file. Try choosing it again.',
        targetView.hasLocalModel(),
      );
      syncLocalModelUi();
    });
  };

  const onLocalRemoveClick = () => {
    if (!isLocalModelAvailable()) return;
    const hadActive = view?.hasLocalModel() ?? false;
    // Read focus first: some browsers move it to the page as soon as Remove is disabled.
    const hadRemoveFocus = document.activeElement === localRemoveBtn;
    resetLocalModelState(true, hadActive ? 'Local exterior model removed.' : 'No local model loaded.');
    // Remove is now disabled, so keep keyboard focus in the section instead of losing it to the page.
    if (localRemoveBtn?.disabled && hadRemoveFocus) localChooseBtn?.focus();
  };

  const onPageHide = () => {
    resetLocalModelState(true);
  };

  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) {
      resetLocalModelState(true);
    }
  };

  localChooseBtn?.addEventListener('click', onLocalChooseClick);
  localInput?.addEventListener('change', onLocalFileChange);
  localRemoveBtn?.addEventListener('click', onLocalRemoveClick);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);

  const unsubscribe = controller.subscribe(onMapState);
  onMapState(controller.getState());

  return () => {
    localChooseBtn?.removeEventListener('click', onLocalChooseClick);
    localInput?.removeEventListener('change', onLocalFileChange);
    localRemoveBtn?.removeEventListener('click', onLocalRemoveClick);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('popstate', onHistoryChange);
    unsubscribe();
    close();
    layer.remove();
  };
}

/** For tests and records: current host state. */
export type { HostState };
