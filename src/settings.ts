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
  /** The assistant draws the sides a picture does not show, to be checked, before it builds from it. */
  sidesFirst: boolean;
  /** Which defaults the saved settings were made with; see loadSettings. */
  version: number;
}

const KEY = 'kerf.settings';

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  model: 'claude-opus-5-5',
  proModel: 'claude-sonnet-5-5',
  effort: 'medium',
  tier: 'default',
  snapMove: 1,
  snapAngle: 15,
  autoConnect: true,
  sidesFirst: true,
  version: 2,
};

export function loadSettings(): Settings {
  try {
    const raw = storage.get(KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      // Version 2 made Sonnet 5.5 Kerf Pro's default. Older saved settings hold Haiku 5.5 only
      // because it was the default then (Kerf Pro was not on sale), so it is not kept.
      if (!(saved.version >= 2)) delete saved.proModel;
      return { ...DEFAULT_SETTINGS, ...saved, version: DEFAULT_SETTINGS.version };
    }
  } catch {
    /* ignore corrupt settings */
  }
  return { ...DEFAULT_SETTINGS };
}

/** Returns false if the browser would not store the settings. */
export function saveSettings(s: Settings): boolean {
  return storage.set(KEY, JSON.stringify(s));
}
