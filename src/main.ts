import { escapeHtml } from './ui/escapeHtml';
import './styles/main.css';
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
        <div class="scale-bar" aria-label="Scale bar: 0 to 10 kilometers">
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

  let lastScaleBarRatio = 0.2;

  function syncScaleBarWidth(): void {
    const svg = stageEl.querySelector<SVGSVGElement>('[data-testid="guam-atlas-svg"]');
    if (!svg) {
      return;
    }
    scaleBarTrackEl.style.width = `${sizeAtlasSymbols(svg, lastScaleBarRatio)}px`;
  }

  let lastFocusedBeforeModal: HTMLElement | null = null;
  let lastRenderedDatasetRef: MapSessionState['dataset'] = null;
  let lastRenderedLoadStatus: MapSessionState['loadStatus'] | null = null;
  let lastRenderedView: MapSessionState['activeView'] | null = null;

  function renderStage(state: MapSessionState): void {
    const needsFullStageRender =
      state.loadStatus !== lastRenderedLoadStatus ||
      state.dataset !== lastRenderedDatasetRef ||
      state.activeView !== lastRenderedView;

    if (!needsFullStageRender) {
      return;
    }

    // Transfer focus only when replacing the control the visitor was using.
    const hadStageFocus = stageEl.contains(document.activeElement) && !state.sourcesOpen;
    lastRenderedLoadStatus = state.loadStatus;
    lastRenderedDatasetRef = state.dataset;
    lastRenderedView = state.activeView;

    if (state.loadStatus === 'idle' || state.loadStatus === 'loading') {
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

    const rendered = renderGuamAtlasSvg(state.dataset, state.activeView);
    lastScaleBarRatio = rendered.scaleBarWidthRatio;
    stageEl.innerHTML = rendered.svgMarkup;
    syncScaleBarWidth();

    const targetGroup = stageEl.querySelector<SVGGElement>('[data-testid="target-barrigada-heights"]');
    if (targetGroup) {
      if (hadStageFocus) targetGroup.focus();
      const activateTarget = () => {
        controller.selectTarget(state.dataset!.pilotTarget.id);
        panelsEl.querySelector<HTMLButtonElement>('[data-testid="close-target-btn"]')?.focus();
      };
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
    stageEl.querySelector<SVGGElement>('[data-testid="target-barrigada-heights"]')?.focus();
  }

  let panelMarkup = '';
  function renderPanels(state: MapSessionState): void {
    const cards: string[] = [];

    if (state.loadStatus === 'ready' && state.dataset && state.selectedTargetId) {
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
              <p class="floating-card-kicker">500 m × 500 m</p>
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
      const retrySummary = count ? `Checked ${count} ${count === 1 ? 'time' : 'times'}` : 'Showing the 2D map';
      cards.push(`
        <section class="floating-card fallback-card" data-testid="webgl-fallback-card"
          aria-labelledby="fallback-card-title">
          <h2 class="floating-card-title" id="fallback-card-title">3D unavailable</h2>
          <p class="graphics-help">${escapeHtml(state.graphicsReason)} Try enabling hardware acceleration in your browser, then retry.</p>
          <p class="fallback-status-slot" data-testid="fallback-status-slot">${escapeHtml(retrySummary)}</p>
          <button type="button" class="control-btn control-btn--primary" data-testid="retry-graphics-btn">
            ${iconRefresh()}
            <span>Retry graphics</span>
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
      returnTarget.focus();
    }
  }

  function render(state: MapSessionState): void {
    stageEl.classList.toggle('atlas-stage--fallback',
      state.loadStatus === 'ready' && state.graphicsStatus === 'fallback');
    renderStage(state);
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

  controller.subscribe(render);
  mountStreetViewHost(root.querySelector<HTMLElement>('[data-testid="atlas-shell"]')!, controller);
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
