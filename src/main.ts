import { escapeHtml } from './ui/escapeHtml';
import './styles/main.css';
import './styles/island.css';
import { mountIslandOverview, type IslandOverviewHandle } from './island/islandOverview';
import { MapSessionController, type MapSessionState } from './state/mapSession';
import { renderGuamAtlasSvg, sizeAtlasSymbols } from './ui/atlasView';
import {
  iconAlert,
  iconClose,
  iconRefresh,
  iconResetView,
  iconSources,
} from './ui/icons';
import { getFocusableElements, renderSourcesModalMarkup } from './ui/sourcesModal';
import { bindWalkEntry, mountStreetViewHost, renderWalkEntry } from './detail/entry';

function renderNorthCueSvg(): string {
  return `<svg viewBox="0 0 28 28" width="24" height="24" aria-hidden="true">
    <path d="M14 2L18.5 14L14 11.4L9.5 14L14 2Z" fill="#f7f3e8" />
    <path d="M14 26L10.4 15.5L14 17.6L17.6 15.5L14 26Z" fill="#8fd2df" />
    <circle cx="14" cy="14" r="2" fill="#c84b28" />
  </svg>`;
}

export function mountExploreGuamApp(
  root: HTMLElement,
  controller: MapSessionController = new MapSessionController(),
): MapSessionController {
  root.innerHTML = `
    <div class="atlas-shell" data-testid="atlas-shell">
      <header class="atlas-topbar">
        <div class="atlas-brand">
          <h1 class="atlas-title">Explore Guam</h1>
          <p class="atlas-subtitle">Island atlas</p>
        </div>
        <nav class="atlas-controls" aria-label="Map controls">
          <button
            type="button"
            class="control-btn"
            data-testid="reset-view-btn"
            aria-label="Reset view to full Guam overview"
          >
            ${iconResetView()}
            <span>Reset view</span>
          </button>
          <button
            type="button"
            class="control-btn"
            data-testid="sources-btn"
            aria-haspopup="dialog"
            aria-expanded="false"
          >
            ${iconSources()}
            <span>Sources</span>
          </button>
        </nav>
      </header>

      <main class="atlas-stage" data-testid="atlas-stage" aria-label="Guam island map"></main>

      <aside class="atlas-legend" aria-label="Map orientation and scale" data-testid="atlas-legend">
        <div class="north-cue" aria-label="North is up">
          <span class="north-cue-label">N</span>
          ${renderNorthCueSvg()}
        </div>
        <div class="scale-bar" role="img" aria-label="Scale bar: 0 to 10 kilometers">
          <div class="scale-bar-track" data-testid="scale-bar-track">
            <span class="scale-bar-seg-dark"></span>
            <span class="scale-bar-seg-light"></span>
          </div>
          <div class="scale-bar-labels">
            <span>0</span>
            <span>5</span>
            <span>10 km</span>
          </div>
        </div>
      </aside>

      <div class="atlas-panels" data-testid="atlas-panels"></div>

      <div class="sr-only" role="status" aria-live="polite" data-testid="live-status"></div>

      ${renderSourcesModalMarkup()}
    </div>
  `;

  const stageEl = root.querySelector<HTMLElement>('[data-testid="atlas-stage"]')!;
  const panelsEl = root.querySelector<HTMLElement>('[data-testid="atlas-panels"]')!;
  const liveStatusEl = root.querySelector<HTMLElement>('[data-testid="live-status"]')!;
  const resetBtn = root.querySelector<HTMLButtonElement>('[data-testid="reset-view-btn"]')!;
  const sourcesBtn = root.querySelector<HTMLButtonElement>('[data-testid="sources-btn"]')!;
  const backdropEl = root.querySelector<HTMLElement>('[data-testid="sources-backdrop"]')!;
  const dialogEl = root.querySelector<HTMLElement>('[data-testid="sources-dialog"]')!;
  const closeSourcesBtn = root.querySelector<HTMLButtonElement>('[data-testid="sources-close-btn"]')!;
  const scaleBarTrackEl = root.querySelector<HTMLElement>('[data-testid="scale-bar-track"]')!;
  const northCueSvgEl = root.querySelector<SVGSVGElement>('.north-cue svg')!;

  let lastScaleBarRatio = 0.2;
  let islandHandle: IslandOverviewHandle | null = null;

  function disposeIslandView(): void {
    if (islandHandle) {
      islandHandle.dispose();
      islandHandle = null;
    }
    northCueSvgEl.style.transform = '';
  }

  const bar = root.querySelector<HTMLElement>('.scale-bar')!;
  const middle = bar.querySelector<HTMLElement>('.scale-bar-labels span:nth-child(2)')!;
  const end = bar.querySelector<HTMLElement>('.scale-bar-labels span:last-child')!;

  function drawScale(width: number, km: number, perspective: boolean): void {
    scaleBarTrackEl.style.width = width.toFixed(1) + 'px';
    const label = km + ' km';
    const description = (perspective ? 'Approximate scale at map center' : 'Scale') + ', 0 to ' + label;
    if (bar.getAttribute('aria-label') === description) return;
    bar.setAttribute('aria-label', description);
    middle.textContent = String(km / 2);
    end.textContent = label;
  }

  function syncIslandScale(metersPerPixel: number): void {
    // Choose a round distance that fits the legend, keeping the label and length in sync.
    const maxKm = 165 * metersPerPixel / 1000;
    const unit = 10 ** Math.floor(Math.log10(maxKm));
    const km = unit * (maxKm >= 5 * unit ? 5 : maxKm >= 2 * unit ? 2 : 1);
    drawScale(km * 1000 / metersPerPixel, km, true);
  }

  function syncScaleBarWidth(): void {
    if (islandHandle) {
      syncIslandScale(islandHandle.getCameraTelemetry().metersPerCssPixel);
      return;
    }
    const svg = stageEl.querySelector<SVGSVGElement>('[data-testid="guam-atlas-svg"]');
    if (svg) drawScale(sizeAtlasSymbols(svg, lastScaleBarRatio), 10, false);
  }

  let lastFocusedBeforeModal: HTMLElement | null = null;
  let lastRenderedDatasetRef: MapSessionState['dataset'] = null;
  let lastRenderedTerrainRef: MapSessionState['terrain'] = null;
  let lastRenderedLoadStatus: MapSessionState['loadStatus'] | null = null;
  let lastRenderedTerrainStatus: MapSessionState['terrainStatus'] | null = null;
  let lastRenderedGraphicsStatus: MapSessionState['graphicsStatus'] | null = null;
  let lastRenderedView: MapSessionState['activeView'] | null = null;
  let lastRenderedResetVersion = 0;
  let lastRenderedSelectedId: string | null = null;

  let selectionTrigger: HTMLElement | null = null;

  function activatePilotTarget(dataset: NonNullable<MapSessionState['dataset']>): void {
    if (!controller.getState().selectedTargetId) {
      selectionTrigger = stageEl.querySelector<HTMLElement>('button:focus');
    }
    controller.selectTarget(dataset.pilotTarget.id);
    panelsEl.querySelector<HTMLButtonElement>('[data-testid="close-target-btn"]')?.focus();
  }

  function renderStage(state: MapSessionState): void {
    if (state.streetView) {
      disposeIslandView();
      lastRenderedTerrainRef = null;
      lastRenderedView = null;
      selectionTrigger = null;
      return;
    }
    // Trigger 3D terrain load automatically once map geometry is ready under WebGL 2
    if (
      state.loadStatus === 'ready' &&
      state.dataset &&
      state.graphicsStatus === 'webgl2' &&
      state.terrainStatus === 'idle'
    ) {
      void controller.loadIslandTerrain();
      return;
    }

    const is3dReady =
      state.loadStatus === 'ready' &&
      state.dataset !== null &&
      state.graphicsStatus === 'webgl2' &&
      state.terrainStatus === 'ready' &&
      state.terrain !== null;

    // Fast path: 3D view is already mounted with the same dataset/terrain
    if (
      is3dReady &&
      islandHandle &&
      state.dataset === lastRenderedDatasetRef &&
      state.terrain === lastRenderedTerrainRef &&
      state.graphicsStatus === lastRenderedGraphicsStatus
    ) {
      if (state.resetVersion !== lastRenderedResetVersion) {
        lastRenderedResetVersion = state.resetVersion;
        lastRenderedSelectedId = state.selectedTargetId;
        islandHandle.resetView();
      } else if (state.selectedTargetId !== lastRenderedSelectedId) {
        lastRenderedSelectedId = state.selectedTargetId;
        islandHandle.setSelectedTarget(state.selectedTargetId);
      }
      lastRenderedView = state.activeView;
      return;
    }

    const needsFullStageRender =
      state.loadStatus !== lastRenderedLoadStatus ||
      state.dataset !== lastRenderedDatasetRef ||
      state.terrainStatus !== lastRenderedTerrainStatus ||
      state.terrain !== lastRenderedTerrainRef ||
      state.graphicsStatus !== lastRenderedGraphicsStatus ||
      (!is3dReady && state.activeView !== lastRenderedView);

    if (!needsFullStageRender) {
      return;
    }

    // Transfer focus only when replacing the control the visitor was using.
    const hadStageFocus = stageEl.contains(document.activeElement) && !state.sourcesOpen;
    lastRenderedLoadStatus = state.loadStatus;
    lastRenderedDatasetRef = state.dataset;
    lastRenderedTerrainStatus = state.terrainStatus;
    lastRenderedTerrainRef = state.terrain;
    lastRenderedGraphicsStatus = state.graphicsStatus;
    lastRenderedView = state.activeView;
    lastRenderedResetVersion = state.resetVersion;
    lastRenderedSelectedId = state.selectedTargetId;

    if (state.loadStatus === 'idle' || state.loadStatus === 'loading') {
      disposeIslandView();
      stageEl.innerHTML = `
        <div class="state-overlay" data-testid="loading-state" role="status" aria-live="polite">
          <div class="state-card">
            <h2 class="state-card-heading">
              <span class="spinner" aria-hidden="true"></span>
              <span>Loading Guam atlas</span>
            </h2>
            <p class="state-card-text">
              Drawing the coastline and locating Barrigada Heights.
            </p>
            <button type="button" class="control-btn" data-testid="cancel-load-btn">Cancel</button>
          </div>
        </div>
      `;
      const cancelBtn = stageEl.querySelector<HTMLButtonElement>('[data-testid="cancel-load-btn"]')!;
      if (hadStageFocus) cancelBtn.focus();
      cancelBtn.addEventListener('click', () => {
        controller.cancelInFlightLoad();
      });
      return;
    }

    const cancelled = state.loadStatus === 'cancelled';
    if (cancelled || state.loadStatus === 'error' || !state.dataset) {
      disposeIslandView();
      const detail = cancelled
        ? 'You can load the map again when you’re ready.'
        : `${state.loadError ?? 'We couldn’t open the Guam map.'} Try loading it again.`;
      stageEl.innerHTML = `
        <div class="state-overlay" data-testid="error-state" role="${cancelled ? 'status' : 'alert'}">
          <div class="state-card">
            <h2 class="state-card-heading">
              ${cancelled ? '' : iconAlert()}
              <span>${cancelled ? 'Loading cancelled' : 'Map data unavailable'}</span>
            </h2>
            <p class="state-card-text">
              ${escapeHtml(detail)}
            </p>
            <div class="state-card-actions">
              <button
                type="button"
                class="control-btn control-btn--primary"
                data-testid="retry-load-btn"
              >
                ${iconRefresh()}
                <span>Retry loading map</span>
              </button>
              <button
                type="button"
                class="control-btn"
                data-testid="error-sources-btn"
              >
                ${iconSources()}
                <span>Sources</span>
              </button>
            </div>
          </div>
        </div>
      `;
      const retryBtn = stageEl.querySelector<HTMLButtonElement>('[data-testid="retry-load-btn"]');
      if (hadStageFocus || (cancelled && !state.sourcesOpen)) retryBtn?.focus();
      retryBtn?.addEventListener('click', () => {
        void controller.retryLoad();
      });
      const errSourcesBtn = stageEl.querySelector<HTMLButtonElement>(
        '[data-testid="error-sources-btn"]',
      );
      errSourcesBtn?.addEventListener('click', () => {
        lastFocusedBeforeModal = errSourcesBtn;
        controller.openSources();
      });
      return;
    }

    // WebGL 2 3D terrain loading / error / active states
    if (state.graphicsStatus === 'webgl2') {
      if (state.terrainStatus === 'loading' || state.terrainStatus === 'idle') {
        disposeIslandView();
        stageEl.innerHTML = `
          <div class="state-overlay" data-testid="terrain-loading-state" role="status" aria-live="polite">
            <div class="state-card">
              <h2 class="state-card-heading">
                <span class="spinner" aria-hidden="true"></span>
                <span>Loading 3D Guam terrain</span>
              </h2>
              <p class="state-card-text">
                Preparing NOAA 2020 ground elevations and coastal relief.
              </p>
              <div class="state-card-actions">
                <button type="button" class="control-btn" data-testid="use-2d-fallback-btn">
                  Open 2D map
                </button>
              </div>
            </div>
          </div>
        `;
        const useMap = stageEl.querySelector<HTMLButtonElement>('[data-testid="use-2d-fallback-btn"]');
        if (hadStageFocus) useMap?.focus();
        useMap?.addEventListener('click', () => {
          controller.useStaticFallback('Opened the 2D Guam atlas while 3D terrain was loading.');
        });
        return;
      }

      if (state.terrainStatus === 'error' || !state.terrain) {
        disposeIslandView();
        stageEl.innerHTML = `
          <div class="state-overlay" data-testid="terrain-error-state" role="alert">
            <div class="state-card">
              <h2 class="state-card-heading">
                ${iconAlert()}
                <span>3D terrain unavailable</span>
              </h2>
              <p class="state-card-text">
                ${escapeHtml(state.terrainError ?? 'We couldn’t load the 3D terrain data.')} Try loading it again, or open the 2D Guam atlas.
              </p>
              <div class="state-card-actions">
                <button
                  type="button"
                  class="control-btn control-btn--primary"
                  data-testid="retry-terrain-btn"
                >
                  ${iconRefresh()}
                  <span>Retry terrain</span>
                </button>
                <button type="button" class="control-btn" data-testid="use-2d-fallback-btn">
                  Open 2D map
                </button>
              </div>
            </div>
          </div>
        `;
        const retryTerrainBtn = stageEl.querySelector<HTMLButtonElement>(
          '[data-testid="retry-terrain-btn"]',
        );
        if (hadStageFocus) retryTerrainBtn?.focus();
        retryTerrainBtn?.addEventListener('click', () => {
          void controller.retryTerrain();
        });
        stageEl
          .querySelector<HTMLButtonElement>('[data-testid="use-2d-fallback-btn"]')
          ?.addEventListener('click', () => {
            controller.useStaticFallback('Showing the 2D Guam atlas while 3D terrain is unavailable.');
          });
        return;
      }

      disposeIslandView();
      const dataset = state.dataset;
      const mounted = mountIslandOverview(stageEl, {
        mapDataset: dataset,
        terrain: state.terrain,
        initialSelectedTargetId: state.selectedTargetId,
        software: state.softwareGraphics,
        onOpenAtlas: () => {
          controller.clearSelection();
          controller.useStaticFallback('');
        },
        onSelectTarget: () => activatePilotTarget(dataset),
        // Let renderStage capture keyboard focus before it disposes the lost context.
        onContextLost: (reason) => controller.reportGraphicsLost(reason),
        onCameraChange: (telemetry) => {
          const deg = (telemetry.pose.azimuth * 180) / Math.PI;
          northCueSvgEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
          syncIslandScale(telemetry.metersPerCssPixel);
        },
      });

      if (!mounted) {
        controller.reportGraphicsLost('Your browser couldn’t start WebGL 2.');
        return;
      }

      islandHandle = mounted;
      if (hadStageFocus) {
        islandHandle.focusStage();
      }
      return;
    }

    // 2D static fallback atlas
    disposeIslandView();
    const rendered = renderGuamAtlasSvg(state.dataset, state.activeView);
    lastScaleBarRatio = rendered.scaleBarWidthRatio;
    stageEl.innerHTML = rendered.svgMarkup;
    syncScaleBarWidth();

    const targetGroup = stageEl.querySelector<SVGGElement>('[data-testid="target-barrigada-heights"]');
    if (targetGroup) {
      if (hadStageFocus) targetGroup.focus();
      const activateTarget = () => activatePilotTarget(state.dataset!);
      targetGroup.addEventListener('click', activateTarget);
      targetGroup.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateTarget();
        }
      });
    }
  }

  function clearSelectionAndRefocus(): void {
    controller.clearSelection();
    const trigger = selectionTrigger;
    selectionTrigger = null;
    if (trigger?.isConnected && !trigger.hidden) {
      trigger.focus();
      return;
    }
    const marker = stageEl.querySelector<HTMLElement>('[data-testid="target-barrigada-heights"]');
    if (marker && !marker.hidden) {
      marker.focus();
      return;
    }
    const fallbackBtn = stageEl.querySelector<HTMLElement>('[data-testid="select-barrigada-btn"]');
    (fallbackBtn ?? resetBtn).focus();
  }

  let panelMarkup = '';
  function renderPanels(state: MapSessionState): void {
    const cards: string[] = [];

    if (!state.streetView && state.loadStatus === 'ready' && state.dataset && state.selectedTargetId) {
      const target = state.dataset.pilotTarget;
      const [road, start, middle, end] = target.referenceStreets.map(escapeHtml);
      cards.push(`
        <section
          class="floating-card"
          data-testid="target-detail-card"
          aria-labelledby="target-card-title"
        >
          <div class="floating-card-header">
            <div>
              <p class="floating-card-kicker">500 m × 750 m</p>
              <h2 class="floating-card-title" id="target-card-title">${escapeHtml(target.name)}</h2>
            </div>
            <button
              type="button"
              class="icon-btn"
              data-testid="close-target-btn"
              aria-label="Close Barrigada Heights details"
            >
              ${iconClose()}
            </button>
          </div>
          <p class="floating-card-body">
            ${road} climbs from ${start} past ${middle} toward ${end}.
          </p>
          ${renderWalkEntry(state)}
          <details>
            <summary>Map coordinates</summary>
            <div class="target-meta-grid">
              <div class="target-meta-row">
                <span class="target-meta-label">NOAA tile</span>
                <span class="target-meta-value">${escapeHtml(target.tileId)}</span>
              </div>
              <div class="target-meta-row">
                <span class="target-meta-label">Easting</span>
                <span class="target-meta-value">${target.bounds.minE}–${target.bounds.maxE} E</span>
              </div>
              <div class="target-meta-row">
                <span class="target-meta-label">Northing</span>
                <span class="target-meta-value">${target.bounds.minN}–${target.bounds.maxN} N</span>
              </div>
            </div>
          </details>
        </section>
      `);
    }

    if (state.loadStatus === 'ready' && !state.selectedTargetId && state.graphicsStatus === 'fallback') {
      const count = state.graphicsRetryCount;
      const choseMap = state.choseStaticMap;
      const retrySummary = count ? `Checked ${count} ${count === 1 ? 'time' : 'times'}` : 'Showing the 2D map';
      const helpText = choseMap
        ? state.graphicsReason
        : `${state.graphicsReason} Try enabling hardware acceleration in your browser, then retry.`;
      const helpMarkup = helpText ? `<p class="graphics-help">${escapeHtml(helpText)}</p>` : '';
      cards.push(`
        <section class="floating-card fallback-card" data-testid="webgl-fallback-card"
          aria-labelledby="fallback-card-title">
          <h2 class="floating-card-title" id="fallback-card-title">${choseMap ? '2D map' : '3D unavailable'}</h2>
          ${helpMarkup}
          <p class="fallback-status-slot" data-testid="fallback-status-slot">${escapeHtml(retrySummary)}</p>
          <button type="button" class="control-btn control-btn--primary" data-testid="retry-graphics-btn">
            ${iconRefresh()}
            <span>${choseMap ? 'Open 3D map' : 'Retry graphics'}</span>
          </button>
        </section>
      `);
    }

    const markup = cards.join('');
    if (panelMarkup === markup) return;
    panelMarkup = markup;
    // Preserve focus if retry-graphics-btn was focused and re-rendered
    const activeTestId = (document.activeElement as HTMLElement | null)?.dataset?.testid;
    panelsEl.innerHTML = markup;
    panelsEl.scrollTop = 0;

    const closeTargetBtn = panelsEl.querySelector<HTMLButtonElement>('[data-testid="close-target-btn"]');
    closeTargetBtn?.addEventListener('click', clearSelectionAndRefocus);
    bindWalkEntry(panelsEl, controller);

    const retryGraphicsBtn = panelsEl.querySelector<HTMLButtonElement>(
      '[data-testid="retry-graphics-btn"]',
    );
    retryGraphicsBtn?.addEventListener('click', () => {
      controller.retryGraphics();
    });

    if (activeTestId === 'retry-graphics-btn') {
      (retryGraphicsBtn ?? resetBtn).focus();
    }
  }

  function syncModal(state: MapSessionState): void {
    const wasHidden = backdropEl.hidden;
    sourcesBtn.setAttribute('aria-expanded', state.sourcesOpen ? 'true' : 'false');

    if (state.sourcesOpen && wasHidden) {
      backdropEl.hidden = false;
      closeSourcesBtn.focus();
    } else if (!state.sourcesOpen && !wasHidden) {
      backdropEl.hidden = true;
      const returnTarget = lastFocusedBeforeModal ?? sourcesBtn;
      lastFocusedBeforeModal = null;
      if (!state.streetView) {
        returnTarget.focus();
      }
    }
  }

  function render(state: MapSessionState): void {
    stageEl.classList.toggle('atlas-stage--fallback',
      state.loadStatus === 'ready' && state.graphicsStatus === 'fallback');
    renderStage(state);
    // Starting terrain or falling back can synchronously render a newer session.
    if (state !== controller.getState()) return;
    renderPanels(state);
    syncModal(state);
    liveStatusEl.textContent = state.statusMessage;
  }

  // Control event listeners
  resetBtn.addEventListener('click', () => {
    controller.resetView();
  });

  sourcesBtn.addEventListener('click', () => {
    lastFocusedBeforeModal = sourcesBtn;
    controller.openSources();
  });

  closeSourcesBtn.addEventListener('click', () => {
    controller.closeSources();
  });

  backdropEl.addEventListener('click', (event) => {
    if (event.target === backdropEl) {
      controller.closeSources();
    }
  });

  const handleGlobalKeydown = (event: KeyboardEvent) => {
    const state = controller.getState();
    if (event.key === 'Escape') {
      if (state.sourcesOpen) {
        event.preventDefault();
        controller.closeSources();
        return;
      }
      if (state.streetView) {
        event.preventDefault();
        controller.resetView();
        return;
      }
      if (state.selectedTargetId) {
        event.preventDefault();
        clearSelectionAndRefocus();
      }
      return;
    }

    if (event.key === 'Tab' && state.sourcesOpen) {
      const focusables = getFocusableElements(dialogEl);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  document.addEventListener('keydown', handleGlobalKeydown);

  new ResizeObserver(syncScaleBarWidth).observe(stageEl);

  // Release the street renderer before the island remounts on return.
  mountStreetViewHost(root.querySelector<HTMLElement>('[data-testid="atlas-shell"]')!, controller);
  controller.subscribe(render);
  render(controller.getState());
  void controller.initialize();

  return controller;
}

if (typeof document !== 'undefined') {
  const rootEl = document.getElementById('app');
  if (rootEl) {
    mountExploreGuamApp(rootEl);
  }
}
