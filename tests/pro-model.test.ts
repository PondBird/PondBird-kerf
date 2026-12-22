import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../src/settings';
import { sonnetReplies } from '../src/ui/pro';

/** localStorage, played by a map. */
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

beforeEach(() => vi.stubGlobal('localStorage', fakeStorage()));
afterEach(() => vi.unstubAllGlobals());

describe('Kerf Pro: Sonnet 5.5 by default', () => {
  it('starts on Sonnet 5.5', () => {
    expect(DEFAULT_SETTINGS.proModel).toBe('claude-sonnet-5-5');
    expect(loadSettings().proModel).toBe('claude-sonnet-5-5');
  });

  it('moves settings saved with the old Haiku default to Sonnet, and keeps everything else', () => {
    localStorage.setItem('kerf.settings', JSON.stringify({ ...DEFAULT_SETTINGS, version: undefined, proModel: 'claude-haiku-5-5', snapMove: 5 }));
    const s = loadSettings();
    expect(s.proModel).toBe('claude-sonnet-5-5');
    expect(s.snapMove).toBe(5);
    expect(s.version).toBe(2);
  });

  it('keeps a model chosen since', () => {
    saveSettings({ ...loadSettings(), proModel: 'claude-haiku-5-5' });
    expect(loadSettings().proModel).toBe('claude-haiku-5-5');
    saveSettings({ ...loadSettings(), proModel: 'claude-opus-5-5' });
    expect(loadSettings().proModel).toBe('claude-opus-5-5');
  });

  it('says how many Sonnet replies an allowance buys', () => {
    expect(sonnetReplies(2)).toBe('5 to 10');
    expect(sonnetReplies(15)).toBe('40 to 75');
  });
});
