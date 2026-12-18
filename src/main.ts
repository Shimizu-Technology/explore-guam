import './styles/main.css';
import { MapSessionController, type MapSessionState } from './state/mapSession';
import { renderGuamAtlasSvg } from './ui/atlasView';
import {
  iconAlert,
  iconClose,
  iconRefresh,
  iconResetView,
  iconSources,
} from './ui/icons';
import { getFocusableElements, renderSourcesModalMarkup } from './ui/sourcesModal';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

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
          <p class="atlas-subtitle">EPSG:8693<span class="atlas-subtitle-extra"> · Island Atlas</span></p>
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
    const rect = svg.getBoundingClientRect();
    const scale = Math.min(rect.width / 920, rect.height / 1060);
    if (scale > 0) {
      const widthPx = Math.max(52, Math.min(180, Math.round(scale * 920 * lastScaleBarRatio)));
      scaleBarTrackEl.style.width = `${widthPx}px`;
    }
  }

  let lastFocusedBeforeModal: HTMLElement | null = null;
  let lastRenderedDatasetRef: MapSessionState['dataset'] = null;
  let lastRenderedLoadStatus: MapSessionState['loadStatus'] | null = null;
  let lastRenderedSelection: string | null = null;

  function renderStage(state: MapSessionState): void {
    const needsFullStageRender =
      state.loadStatus !== lastRenderedLoadStatus ||
      state.dataset !== lastRenderedDatasetRef ||
      state.selectedTargetId !== lastRenderedSelection;

    if (!needsFullStageRender) {
      return;
    }

    lastRenderedLoadStatus = state.loadStatus;
    lastRenderedDatasetRef = state.dataset;
    lastRenderedSelection = state.selectedTargetId;

    if (state.loadStatus === 'idle' || state.loadStatus === 'loading') {
      stageEl.innerHTML = `
        <div class="state-overlay" data-testid="loading-state" role="status" aria-live="polite">
          <div class="state-card">
            <h2 class="state-card-heading">
              <span class="spinner" aria-hidden="true"></span>
              <span>Loading Guam atlas</span>
            </h2>
            <p class="state-card-text">
              Reading bundled EPSG:8693 shoreline geometry and Barrigada Heights coordinates.
            </p>
          </div>
        </div>
      `;
      return;
    }

    if (state.loadStatus === 'error' || !state.dataset) {
      const detail = state.loadError ?? 'Unable to load the local Guam map data.';
      stageEl.innerHTML = `
        <div class="state-overlay" data-testid="error-state" role="alert">
          <div class="state-card">
            <h2 class="state-card-heading">
              ${iconAlert()}
              <span>Map data unavailable</span>
            </h2>
            <p class="state-card-text">
              The local Guam atlas data could not be loaded (${escapeHtml(detail)}). Check that the local build assets are intact and retry.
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

    const rendered = renderGuamAtlasSvg(state.dataset, state.selectedTargetId);
    lastScaleBarRatio = rendered.scaleBarWidthRatio;
    stageEl.innerHTML = rendered.svgMarkup;
    syncScaleBarWidth();

    const targetGroup = stageEl.querySelector<SVGGElement>('[data-testid="target-barrigada-heights"]');
    if (targetGroup) {
      const activateTarget = () => {
        controller.selectTarget(state.dataset!.pilotTarget.id);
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

  function renderPanels(state: MapSessionState): void {
    const cards: string[] = [];

    if (state.loadStatus === 'ready' && state.dataset && state.selectedTargetId) {
      const target = state.dataset.pilotTarget;
      cards.push(`
        <section
          class="floating-card"
          data-testid="target-detail-card"
          aria-labelledby="target-card-title"
        >
          <div class="floating-card-header">
            <div>
              <p class="floating-card-kicker">Pilot target</p>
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
            Nominal 500 m neighborhood sample in true-scale EPSG:8693 coordinates. Interactive 3D terrain and street walking connect to this target in the next increment.
          </p>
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
          <p class="target-streets">
            <strong>Reference streets:</strong> ${escapeHtml(target.referenceStreets.join(' · '))}
          </p>
        </section>
      `);
    }

    if (state.loadStatus === 'ready' && state.graphicsStatus === 'fallback') {
      const retrySummary =
        state.graphicsRetryCount > 0
          ? `Checked ${state.graphicsRetryCount} ${state.graphicsRetryCount === 1 ? 'time' : 'times'} · WebGL 2 still unavailable`
          : 'Static EPSG:8693 atlas active';

      cards.push(`
        <section
          class="floating-card"
          data-testid="webgl-fallback-card"
          aria-labelledby="fallback-card-title"
        >
          <div class="floating-card-header">
            <div>
              <p class="floating-card-kicker">Static atlas mode</p>
              <h2 class="floating-card-title" id="fallback-card-title">3D graphics (WebGL 2) unavailable</h2>
            </div>
          </div>
          <p class="floating-card-body">
            ${escapeHtml(state.graphicsReason)} You can still explore the true-scale Guam shoreline, Barrigada Heights bounds, and source credits here.
          </p>
          <div class="fallback-actions">
            <button
              type="button"
              class="control-btn control-btn--primary"
              data-testid="retry-graphics-btn"
            >
              ${iconRefresh()}
              <span>Retry graphics</span>
            </button>
          </div>
          <p class="fallback-status-slot" data-testid="fallback-status-slot">${escapeHtml(retrySummary)}</p>
        </section>
      `);
    }

    // Preserve focus if retry-graphics-btn was focused and re-rendered
    const activeTestId = (document.activeElement as HTMLElement | null)?.dataset?.testid;
    panelsEl.innerHTML = cards.join('\n');

    const closeTargetBtn = panelsEl.querySelector<HTMLButtonElement>('[data-testid="close-target-btn"]');
    closeTargetBtn?.addEventListener('click', () => {
      controller.clearSelection();
      const targetEl = stageEl.querySelector<HTMLElement>('[data-testid="target-barrigada-heights"]');
      targetEl?.focus();
    });

    const retryGraphicsBtn = panelsEl.querySelector<HTMLButtonElement>(
      '[data-testid="retry-graphics-btn"]',
    );
    retryGraphicsBtn?.addEventListener('click', () => {
      controller.retryGraphics();
    });

    if (activeTestId === 'retry-graphics-btn' && retryGraphicsBtn) {
      retryGraphicsBtn.focus();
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
        controller.clearSelection();
        const targetEl = stageEl.querySelector<HTMLElement>('[data-testid="target-barrigada-heights"]');
        targetEl?.focus();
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

  window.addEventListener('resize', syncScaleBarWidth);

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
