import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Two pages: the home page at the site root and the app at /app/.
// Relative paths (base './') let the same build run at any URL, such as a GitHub Pages project site.
export default defineConfig({
  base: './',
  optimizeDeps: { exclude: ['manifold-3d'] },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
    rolldownOptions: {
      input: {
        home: resolve(import.meta.dirname, 'index.html'),
        app: resolve(import.meta.dirname, 'app/index.html'),
      },
    },
  },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
