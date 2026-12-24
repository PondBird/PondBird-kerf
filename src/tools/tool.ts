/**
 * Building tools: modes in the 3D view that do one job with a click, such as
 * rounding an edge, drilling a hole, drawing an outline or connecting two
 * parts. Each has a bar of settings above the view and a hint in the status
 * bar. Escape steps back, and ends the tool when there is nothing to undo.
 */
import type { App } from '../app';
import type { PickTool } from '../viewport/viewport';
import { storage } from '../storage';
import { h } from '../ui/dom';

export type ToolKind = 'edges' | 'drill' | 'draw' | 'pipe' | 'connect' | 'combine' | 'mirror' | 'bend';

export interface BuildTool extends PickTool {
  readonly kind: ToolKind;
  label: string;
  /** The settings bar shown above the view. */
  readonly bar: HTMLElement;
  /** What to do next, for the status bar. */
  hint(): string;
  /** Steps back one stage (a drawn point, a first pick). False when there is nothing to step back. */
  back?(): boolean;
  /** Keys while the tool is on. True when the key was used. */
  key?(e: KeyboardEvent): boolean;
  /** The Bend command while this tool is drawing a line: bends that line. */
  bend?(): void;
  /** The design or selection changed. */
  refresh?(): void;
  /** Clears what the tool draws in the view. */
  stop(): void;
}

export type ToolFactory = (app: App) => BuildTool;

/** A remembered setting. */
export function setting<T>(key: string, fallback: T): { get(): T; set(v: T): void } {
  let value: T = fallback;
  try {
    const s = storage.get(`kerf.tool.${key}`);
    if (s !== null) value = JSON.parse(s) as T;
  } catch { /* the default */ }
  return {
    get: () => value,
    set: (v: T) => { value = v; storage.set(`kerf.tool.${key}`, JSON.stringify(v)); },
  };
}

/** A row of buttons, one of which is on. */
export function segmented<T extends string>(label: string, options: Array<[T, string, string?]>, get: () => T, set: (v: T) => void) {
  const btns = options.map(([value, text, title]) => h('button', {
    class: 'seg', type: 'button', role: 'radio', title, dataset: { value },
    onclick: () => { set(value); update(); },
  }, text));
  const el = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label }, btns);
  const update = () => { for (const b of btns) b.setAttribute('aria-checked', String(b.dataset.value === get())); };
  update();
  return { el, update };
}

/** A labelled number field in mm (or another unit). */
export function numberField(label: string, unit: string, get: () => number, set: (v: number) => void, opts: { min?: number; max?: number; step?: number; width?: number } = {}) {
  const input = h('input', {
    type: 'number', class: 'tool-num', value: String(get()), min: opts.min ?? 0, max: opts.max, step: opts.step ?? 0.5,
    style: `width:${opts.width ?? 64}px`, 'aria-label': label,
    onchange: () => {
      const v = Number(input.value);
      if (Number.isFinite(v) && v >= (opts.min ?? 0) && (opts.max === undefined || v <= opts.max)) set(v);
      else input.value = String(get());
    },
  });
  const el = h('label', { class: 'tool-field' }, h('span', {}, label), input, unit ? h('span', { class: 'tool-unit' }, unit) : null);
  return { el, input, update: () => { if (document.activeElement !== input) input.value = String(get()); } };
}
