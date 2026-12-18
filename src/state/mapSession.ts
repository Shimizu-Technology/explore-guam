import type { GuamMapDataset } from '../data/types';
import { isValidGuamMapDataset } from '../geo/epsg8693';
import { detectWebGL2Support, type WebGL2ProbeResult } from '../graphics/webgl2';
import { fetchLocalGuamTerrain, type GuamTerrainDataset } from '../island/terrainData';

export type ActiveViewId = 'island' | 'detail';
export type StreetEntryChoice = 'walk' | 'walk-lirio' | 'fly';
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'cancelled' | 'error';
export type TerrainLoadStatus = 'idle' | 'loading' | 'ready' | 'error';
export type GraphicsStatus = 'checking' | 'webgl2' | 'fallback';

export function isStreetEntryChoice(value: unknown): value is StreetEntryChoice {
  return value === 'walk' || value === 'walk-lirio' || value === 'fly';
}

export interface MapSessionState {
  readonly activeView: ActiveViewId;
  readonly loadStatus: LoadStatus;
  readonly loadError: string | null;
  readonly dataset: GuamMapDataset | null;
  readonly terrainStatus: TerrainLoadStatus;
  readonly terrainError: string | null;
  readonly terrain: GuamTerrainDataset | null;
  readonly selectedTargetId: string | null;
  /** Street view of the selected target (second tap after selection). */
  readonly streetView: boolean;
  /** Selected entry choice only. The active street renderer handles later mode switches. */
  readonly streetEntry: StreetEntryChoice;
  readonly resetVersion: number;
  readonly graphicsStatus: GraphicsStatus;
  readonly softwareGraphics: boolean;
  readonly graphicsReason: string;
  readonly graphicsRetryCount: number;
  readonly choseStaticMap: boolean;
  readonly sourcesOpen: boolean;
  readonly statusMessage: string;
}

export type MapLoaderFn = (signal: AbortSignal) => Promise<GuamMapDataset>;
export type TerrainLoaderFn = (signal: AbortSignal) => Promise<GuamTerrainDataset>;
export type WebGL2ProbeFn = () => WebGL2ProbeResult;

export interface MapSessionOptions {
  readonly loadMap?: MapLoaderFn;
  readonly loadTerrain?: TerrainLoaderFn;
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
  private readonly loadTerrainFn: TerrainLoaderFn;
  private readonly probeWebGL2Fn: WebGL2ProbeFn;
  private activeAbortController: AbortController | null = null;
  private terrainAbortController: AbortController | null = null;

  constructor(options: MapSessionOptions = {}) {
    this.loadMapFn = options.loadMap ?? fetchLocalGuamMap;
    this.loadTerrainFn = options.loadTerrain ?? fetchLocalGuamTerrain;
    this.probeWebGL2Fn = options.probeWebGL2 ?? detectWebGL2Support;
    this.state = {
      activeView: 'island',
      loadStatus: 'idle',
      loadError: null,
      dataset: null,
      terrainStatus: 'idle',
      terrainError: null,
      terrain: null,
      selectedTargetId: null,
      streetView: false,
      streetEntry: 'walk',
      resetVersion: 0,
      graphicsStatus: 'checking',
      softwareGraphics: false,
      graphicsReason: 'Checking browser graphics support…',
      graphicsRetryCount: 0,
      choseStaticMap: false,
      sourcesOpen: false,
      statusMessage: 'Loading Guam atlas…',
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
    this.activeAbortController?.abort();
    this.terrainAbortController?.abort();
    this.terrainAbortController = null;
    const controller = new AbortController();
    this.activeAbortController = controller;

    this.setState({
      activeView: 'island',
      loadStatus: 'loading',
      terrainStatus: 'idle',
      terrain: null,
      terrainError: null,
      selectedTargetId: null,
      streetView: false,
      streetEntry: 'walk',
      dataset: null,
      loadError: null,
      statusMessage: 'Loading Guam shoreline and coordinates…',
    });

    try {
      const dataset = await this.loadMapFn(controller.signal);
      if (controller.signal.aborted) {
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
      if (controller.signal.aborted) {
        return;
      }
      this.activeAbortController = null;
      console.warn('Guam map load failed', error);
      this.setState({
        activeView: 'island',
        loadStatus: 'error',
        loadError: 'We couldn’t open the Guam map.',
        statusMessage: 'We couldn’t open the Guam map. Try loading it again.',
      });
    }
  }

  /**
   * Loads (or reloads) the 3D Guam terrain dataset with cancellation and stale-response protection.
   */
  async loadIslandTerrain(): Promise<void> {
    this.terrainAbortController?.abort();
    const controller = new AbortController();
    this.terrainAbortController = controller;

    this.setState({
      terrainStatus: 'loading',
      terrainError: null,
      terrain: null,
      statusMessage: 'Loading 3D Guam elevation terrain…',
    });

    try {
      const terrain = await this.loadTerrainFn(controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      this.terrainAbortController = null;
      this.setState({
        terrainStatus: 'ready',
        terrainError: null,
        terrain,
        statusMessage: '3D Guam island overview ready.',
      });
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      this.terrainAbortController = null;
      console.warn('Guam 3D terrain load failed', error);
      this.setState({
        terrainStatus: 'error',
        terrainError: 'We couldn’t load the 3D terrain data.',
        terrain: null,
        statusMessage: 'We couldn’t load the 3D terrain data. Try loading it again or open the 2D map.',
      });
    }
  }

  async retryTerrain(): Promise<void> {
    await this.loadIslandTerrain();
  }

  /**
   * Cancels any active load request so late arrivals are ignored.
   */
  cancelInFlightLoad(): void {
    if (this.terrainAbortController) {
      this.useStaticFallback('3D loading cancelled. Showing the 2D map.');
    }
    if (!this.activeAbortController) return;
    this.activeAbortController.abort();
    this.activeAbortController = null;
    this.setState({
      loadStatus: 'cancelled',
      loadError: null,
      statusMessage: 'Map loading cancelled. Retry when ready.',
    });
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
        : this.state.choseStaticMap ? '3D map ready.' : this.state.statusMessage
      : isRetry
        ? `WebGL 2 is still unavailable (checked ${retryCount} ${retryCount === 1 ? 'time' : 'times'}). Showing the static Guam atlas.`
        : 'WebGL 2 is unavailable. Showing the static Guam atlas.';

    this.setState({
      graphicsStatus,
      graphicsReason: result.reason,
      softwareGraphics: result.software ?? false,
      choseStaticMap: false,
      graphicsRetryCount: retryCount,
      statusMessage,
    });
    return result;
  }

  retryGraphics(): WebGL2ProbeResult {
    return this.checkGraphics(!this.state.choseStaticMap);
  }

  reportGraphicsLost(reason = 'Your browser lost the 3D WebGL 2 graphics context.'): void {
    this.terrainAbortController?.abort();
    this.terrainAbortController = null;
    this.setState({
      graphicsStatus: 'fallback',
      terrainStatus: this.state.terrain ? 'ready' : 'idle',
      terrainError: null,
      graphicsReason: reason,
      statusMessage: '3D graphics were interrupted. Showing the static Guam atlas.',
    });
  }

  useStaticFallback(reason = 'Switched to the static 2D Guam atlas.'): void {
    this.terrainAbortController?.abort();
    this.terrainAbortController = null;
    this.setState({
      graphicsStatus: 'fallback',
      terrainStatus: this.state.terrain ? 'ready' : 'idle',
      terrainError: null,
      graphicsReason: reason,
      choseStaticMap: true,
      graphicsRetryCount: 0,
      statusMessage: 'Showing the static Guam atlas.',
    });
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
      activeView: 'detail',
      selectedTargetId: targetId,
      statusMessage: `${this.state.dataset.pilotTarget.name} selected (500 m × 750 m sample in EPSG:8693).`,
    });
  }

  /**
   * Opens street view for the selected target. Requires a prior selectTarget and WebGL 2.
   */
  enterStreetView(streetEntry: StreetEntryChoice = 'walk'): void {
    const { dataset, selectedTargetId, streetView, graphicsStatus } = this.state;
    if (streetView || !dataset || selectedTargetId !== dataset.pilotTarget.id || graphicsStatus !== 'webgl2') {
      return;
    }
    this.setState({
      streetView: true,
      streetEntry,
      sourcesOpen: false,
      // The street loading card owns its live status until it is dismissed.
      statusMessage: '',
    });
  }

  clearSelection(): void {
    if (this.state.selectedTargetId === null) {
      return;
    }
    this.setState({
      activeView: 'island',
      selectedTargetId: null,
      streetView: false,
      streetEntry: 'walk',
      statusMessage: 'Returned to full Guam overview.',
    });
  }

  resetView(): void {
    this.setState({
      activeView: 'island',
      selectedTargetId: null,
      streetView: false,
      streetEntry: 'walk',
      resetVersion: this.state.resetVersion + 1,
      statusMessage: 'Returned to full Guam overview.',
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
    this.listeners.clear();
    this.cancelInFlightLoad();
  }
}
