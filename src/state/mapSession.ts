import type { GuamMapDataset } from '../data/types';
import { isValidGuamMapDataset } from '../geo/epsg8693';
import { detectWebGL2Support, type WebGL2ProbeResult } from '../graphics/webgl2';

export type ActiveViewId = 'island' | 'detail';
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';
export type GraphicsStatus = 'checking' | 'webgl2' | 'fallback';

/**
 * Extension point for future Three.js 3D island overview and Barrigada Heights walk modules.
 * Only one view module is active at a time.
 */
export interface MapViewModule {
  readonly id: ActiveViewId;
  mount(container: HTMLElement, dataset: GuamMapDataset): void | Promise<void>;
  unmount(): void;
}

export interface MapSessionState {
  readonly activeView: ActiveViewId;
  readonly loadStatus: LoadStatus;
  readonly loadError: string | null;
  readonly dataset: GuamMapDataset | null;
  readonly selectedTargetId: string | null;
  readonly graphicsStatus: GraphicsStatus;
  readonly graphicsReason: string;
  readonly graphicsRetryCount: number;
  readonly sourcesOpen: boolean;
  readonly statusMessage: string;
  readonly viewRevision: number;
}

export type MapLoaderFn = (signal: AbortSignal) => Promise<GuamMapDataset>;
export type WebGL2ProbeFn = () => WebGL2ProbeResult;

export interface MapSessionOptions {
  readonly loadMap?: MapLoaderFn;
  readonly probeWebGL2?: WebGL2ProbeFn;
}

export async function fetchLocalGuamMap(signal: AbortSignal): Promise<GuamMapDataset> {
  const response = await fetch('/data/guam-map.json', {
    signal,
    cache: 'no-cache',
    credentials: 'same-origin',
  });
  if (!response.ok) {
    throw new Error(`Map data request returned HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  if (!isValidGuamMapDataset(payload)) {
    throw new Error('Map data file is missing required EPSG:8693 Guam geometry.');
  }
  return payload;
}

export class MapSessionController {
  private state: MapSessionState;
  private readonly listeners = new Set<(state: MapSessionState) => void>();
  private readonly loadMapFn: MapLoaderFn;
  private readonly probeWebGL2Fn: WebGL2ProbeFn;
  private readonly viewModules = new Map<ActiveViewId, MapViewModule>();
  private activeAbortController: AbortController | null = null;
  private requestToken = 0;

  constructor(options: MapSessionOptions = {}) {
    this.loadMapFn = options.loadMap ?? fetchLocalGuamMap;
    this.probeWebGL2Fn = options.probeWebGL2 ?? detectWebGL2Support;
    this.state = {
      activeView: 'island',
      loadStatus: 'idle',
      loadError: null,
      dataset: null,
      selectedTargetId: null,
      graphicsStatus: 'checking',
      graphicsReason: 'Checking browser graphics support…',
      graphicsRetryCount: 0,
      sourcesOpen: false,
      statusMessage: 'Loading Guam atlas…',
      viewRevision: 0,
    };
  }

  getState(): MapSessionState {
    return this.state;
  }

  subscribe(listener: (state: MapSessionState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  registerViewModule(module: MapViewModule): void {
    this.viewModules.set(module.id, module);
  }

  getRegisteredViewModule(id: ActiveViewId): MapViewModule | undefined {
    return this.viewModules.get(id);
  }

  private setState(patch: Partial<MapSessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  /**
   * Starts initial graphics probe and loads the local Guam map dataset.
   */
  async initialize(): Promise<void> {
    this.checkGraphics(false);
    await this.loadIslandMap();
  }

  /**
   * Loads (or reloads) the island map dataset with cancellation and stale-response protection.
   * Any previous in-flight request is aborted, and late arrivals are ignored.
   */
  async loadIslandMap(): Promise<void> {
    this.cancelInFlightLoad();

    const token = ++this.requestToken;
    const controller = new AbortController();
    this.activeAbortController = controller;

    this.setState({
      activeView: 'island',
      loadStatus: 'loading',
      loadError: null,
      statusMessage: 'Loading Guam shoreline and coordinates…',
    });

    try {
      const dataset = await this.loadMapFn(controller.signal);
      if (token !== this.requestToken || controller.signal.aborted) {
        return;
      }
      this.activeAbortController = null;
      this.setState({
        activeView: 'island',
        loadStatus: 'ready',
        loadError: null,
        dataset,
        statusMessage: 'Guam atlas ready.',
      });
    } catch (error) {
      if (token !== this.requestToken || controller.signal.aborted) {
        return;
      }
      this.activeAbortController = null;
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Unable to load the local Guam map dataset.';
      this.setState({
        activeView: 'island',
        loadStatus: 'error',
        loadError: message,
        statusMessage: 'Map data could not be loaded. Retry to reload local assets.',
      });
    }
  }

  /**
   * Cancels any active load request so late arrivals are ignored.
   */
  cancelInFlightLoad(): void {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    this.requestToken += 1;
  }

  async retryLoad(): Promise<void> {
    await this.loadIslandMap();
  }

  checkGraphics(isRetry = false): WebGL2ProbeResult {
    const result = this.probeWebGL2Fn();
    const retryCount = isRetry ? this.state.graphicsRetryCount + 1 : this.state.graphicsRetryCount;
    const graphicsStatus: GraphicsStatus = result.available ? 'webgl2' : 'fallback';
    const statusMessage = result.available
      ? isRetry
        ? 'WebGL 2 graphics are now available.'
        : this.state.statusMessage
      : isRetry
        ? `WebGL 2 is still unavailable (checked ${retryCount} ${retryCount === 1 ? 'time' : 'times'}). Showing the static Guam atlas.`
        : 'WebGL 2 is unavailable. Showing the static Guam atlas.';

    this.setState({
      graphicsStatus,
      graphicsReason: result.reason,
      graphicsRetryCount: retryCount,
      statusMessage,
    });
    return result;
  }

  retryGraphics(): WebGL2ProbeResult {
    return this.checkGraphics(true);
  }

  /**
   * Selects a named map target (e.g. 'barrigada-heights') while preserving single active view.
   */
  selectTarget(targetId: string): void {
    if (!this.state.dataset || this.state.loadStatus !== 'ready') {
      return;
    }
    if (targetId !== this.state.dataset.pilotTarget.id) {
      return;
    }
    this.setState({
      selectedTargetId: targetId,
      statusMessage: `${this.state.dataset.pilotTarget.name} selected (500 m sample in EPSG:8693).`,
    });
  }

  clearSelection(): void {
    if (this.state.selectedTargetId === null) {
      return;
    }
    this.setState({
      selectedTargetId: null,
      statusMessage: 'Returned to full Guam overview.',
    });
  }

  /**
   * Resets selection, cancels any in-flight transition, and returns to the default
   * full-island EPSG:8693 framing.
   */
  resetView(): void {
    if (this.state.loadStatus === 'loading') {
      this.cancelInFlightLoad();
    }
    this.setState({
      activeView: 'island',
      selectedTargetId: null,
      viewRevision: this.state.viewRevision + 1,
      statusMessage: 'Island view reset to default Guam framing.',
    });
  }

  openSources(): void {
    if (this.state.sourcesOpen) {
      return;
    }
    this.setState({
      sourcesOpen: true,
    });
  }

  closeSources(): void {
    if (!this.state.sourcesOpen) {
      return;
    }
    this.setState({
      sourcesOpen: false,
    });
  }

  dispose(): void {
    this.cancelInFlightLoad();
    for (const module of this.viewModules.values()) {
      module.unmount();
    }
    this.listeners.clear();
  }
}
