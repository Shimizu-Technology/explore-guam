import {
  EmptyDetailError,
  fetchDetailDataset,
  type DetailLoaderFn,
  type DetailProgress,
} from './detailData';
import type { DetailDataset } from './types';

export type DetailStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

export interface DetailSessionState {
  readonly status: DetailStatus;
  readonly progress: DetailProgress;
  readonly dataset: DetailDataset | null;
  /** Milliseconds from open() to ready, for the time-to-enter record. */
  readonly loadMs: number | null;
}

/**
 * Loads the street data on demand. close() cancels the request; anything that
 * arrives after a close or a newer open is ignored.
 */
export class DetailSession {
  private state: DetailSessionState = { status: 'idle', progress: { loaded: 0, total: 0 }, dataset: null, loadMs: null };
  private readonly listeners = new Set<(s: DetailSessionState) => void>();
  private abort: AbortController | null = null;
  private generation = 0;
  private cached: DetailDataset | null = null;

  constructor(
    private readonly load: DetailLoaderFn = fetchDetailDataset,
    private readonly now: () => number = () => performance.now(),
  ) {}

  getState(): DetailSessionState {
    return this.state;
  }

  subscribe(fn: (s: DetailSessionState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<DetailSessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  async open(): Promise<void> {
    if (this.state.status === 'loading' || this.state.status === 'ready') return;
    const generation = ++this.generation;
    const started = this.now();
    if (this.cached) {
      this.set({ status: 'ready', dataset: this.cached, loadMs: this.now() - started });
      return;
    }
    const controller = new AbortController();
    this.abort = controller;
    this.set({ status: 'loading', progress: { loaded: 0, total: 0 }, dataset: null, loadMs: null });
    try {
      const dataset = await this.load(controller.signal, (progress) => {
        if (generation === this.generation) this.set({ progress });
      });
      if (generation !== this.generation || controller.signal.aborted) return;
      this.abort = null;
      this.cached = dataset;
      this.set({ status: 'ready', dataset, loadMs: this.now() - started });
    } catch (error) {
      if (generation !== this.generation || controller.signal.aborted) return;
      this.abort = null;
      if (!(error instanceof EmptyDetailError)) console.warn('Street data load failed', error);
      this.set({ status: error instanceof EmptyDetailError ? 'empty' : 'error', dataset: null });
    }
  }

  close(): void {
    this.generation += 1;
    this.abort?.abort();
    this.abort = null;
    if (this.state.status !== 'idle') this.set({ status: 'idle', dataset: null, progress: { loaded: 0, total: 0 } });
  }

  async retry(): Promise<void> {
    this.close();
    await this.open();
  }
}
