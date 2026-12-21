import type { Effort, ModelTier } from './ai/types';
import { storage } from './storage';

export interface Settings {
  apiKey: string;
  model: string;
  /** The model a Kerf Pro account's assistant runs on (the website with accounts). */
  proModel: string;
  effort: Effort;
  /** Used when Kerf runs inside Claude, in place of model and effort. */
  tier: ModelTier;
  snapMove: number;
  snapAngle: number;
  /** Snap gears into mesh and bores onto shafts when a part is dropped close. */
  autoConnect: boolean;
}

const KEY = 'kerf.settings';

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  model: 'claude-opus-5-5',
  proModel: 'claude-haiku-5-5',
  effort: 'medium',
  tier: 'default',
  snapMove: 1,
  snapAngle: 15,
  autoConnect: true,
};

export function loadSettings(): Settings {
  try {
    const raw = storage.get(KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    /* ignore corrupt settings */
  }
  return { ...DEFAULT_SETTINGS };
}

/** Returns false if the browser would not store the settings. */
export function saveSettings(s: Settings): boolean {
  return storage.set(KEY, JSON.stringify(s));
}
