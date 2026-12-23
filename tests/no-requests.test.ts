import { describe, expect, it, vi } from 'vitest';
import { loadImage } from '../src/ai/picture';

const sources = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

describe('inside Claude a page may request nothing but its own files', () => {
  it('drawings are decoded without a request', async () => {
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    vi.stubGlobal('createImageBitmap', async (b: Blob) => ({ type: b.type, size: b.size }));
    try {
      expect(await loadImage('data:image/png;base64,AAECAw==')).toEqual({ type: 'image/png', size: 4 });
      expect(asked).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('only the account code uses fetch', () => {
    const users = Object.keys(sources).filter((p) => /\bfetch\(/.test(sources[p].replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
    expect(users).toEqual(['../src/account.ts']);
  });
});
