import type { Effort } from './ai/agent';
import { storage } from './storage';

export interface Settings {
  apiKey: string;
  model: string;
  effort: Effort;
  snapMove: number;
  snapAngle: number;
}

const KEY = 'kerf.settings';

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  model: 'claude-opus-5-5',
  effort: 'medium',
  snapMove: 1,
  snapAngle: 15,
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
