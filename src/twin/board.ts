/**
 * A simulated Arduino Uno running firmware: an Arduino sketch (translated and
 * run in simulated time) or a compiled .hex (on an emulated ATmega328P).
 *
 * In the browser the firmware runs in a worker, with the network and storage
 * taken away, so code from anywhere can run without reaching anything; if a
 * slice takes too long the worker is stopped. Tests and headless runs use the
 * same runtimes on the calling thread.
 */
import { createRuntime } from './runtime';
import type { BoardRuntime, Firmware, LoadResult, SliceInput, SliceOutput } from './protocol';

export { createRuntime };

export interface Board {
  load(fw: Firmware): Promise<LoadResult>;
  slice(input: SliceInput): Promise<SliceOutput>;
  dispose(): void;
}

/** Runs the firmware on this thread. */
export class DirectBoard implements Board {
  private rt: BoardRuntime | null = null;
  async load(fw: Firmware) {
    this.rt = createRuntime(fw);
    return this.rt.load();
  }
  slice(input: SliceInput) {
    if (!this.rt) throw new Error('No firmware is loaded.');
    return this.rt.slice(input);
  }
  dispose() { this.rt = null; }
}

/** Real time a slice may take before the board is called stuck, ms. */
const STUCK_MS = 4000;

type Reply = { type: 'loaded'; result: LoadResult } | { type: 'slice'; output: SliceOutput } | { type: 'fault'; message: string };

/** Runs the firmware in a worker. */
export class WorkerBoard implements Board {
  private worker: Worker | null = null;
  private pending: { resolve: (r: Reply) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private now = 0;

  private start() {
    this.dispose();
    const w = new Worker(new URL('./board.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Reply>) => this.settle(e.data);
    w.onerror = (e) => {
      e.preventDefault?.();
      this.settle({ type: 'fault', message: e.message || 'The board stopped.' });
    };
    this.worker = w;
    return w;
  }

  private settle(r: Reply) {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    clearTimeout(p.timer);
    p.resolve(r);
  }

  private ask(msg: unknown): Promise<Reply> {
    const w = this.worker;
    if (!w) return Promise.resolve({ type: 'fault', message: 'No firmware is loaded.' });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        // a slice should take milliseconds; this one is stuck, so stop the worker
        this.dispose();
        resolve({ type: 'fault', message: 'The firmware stopped responding, so the board was reset. A loop that never waits can do this.' });
      }, STUCK_MS);
      this.pending = { resolve, timer };
      w.postMessage(msg);
    });
  }

  async load(fw: Firmware): Promise<LoadResult> {
    this.start();
    this.now = 0;
    const r = await this.ask({ type: 'load', firmware: fw });
    if (r.type === 'loaded') return r.result;
    return { ok: false, errors: [{ line: 1, message: r.type === 'fault' ? r.message : 'The board did not start.' }], warnings: [] };
  }

  async slice(input: SliceInput): Promise<SliceOutput> {
    const r = await this.ask({ type: 'slice', input });
    if (r.type === 'slice') {
      this.now = r.output.now;
      return r.output;
    }
    return { now: this.now, pins: {}, serial: '', warnings: [], stopped: true, error: { message: r.type === 'fault' ? r.message : 'The board stopped.' } };
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    if (this.pending) this.settle({ type: 'fault', message: 'The board was stopped.' });
  }
}

export function makeBoard(): Board {
  return typeof Worker === 'undefined' ? new DirectBoard() : new WorkerBoard();
}
