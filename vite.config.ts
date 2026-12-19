import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';

const here = (p: string) => resolve(import.meta.dirname, p);

// Two builds:
// - the website (default): the home page at the site root and the app at /app/, with the
//   assistant on each person's own Anthropic API key.
// - the Claude artifact (vite build --mode artifact): the app alone at index.html in
//   dist-artifact/, with the assistant on the viewer's own Claude account.
// Relative paths (base './') let either build run at any URL.
export default defineConfig(({ mode }) => {
  const artifact = mode === 'artifact';
  // Kerf accounts are on when the website is built with the account server's address
  // (src/account.ts). The home page's text about accounts follows, with no flash.
  const accounts = !artifact && !!(process.env.VITE_KERF_SERVER || loadEnv(mode, here('.'), 'VITE_').VITE_KERF_SERVER);
  return {
    plugins: [{
      name: 'kerf-accounts',
      transformIndexHtml: (html: string, ctx: { path: string }) => {
        if (!accounts) return html;
        // The app page: someone with no sign-in in this browser goes to the home page to sign
        // in before the app's code downloads (src/ui/account-screen.ts sendToSignIn does the
        // same check in full once it loads). 'kerf.session' is TOKEN_KEY in src/account.ts.
        if (ctx.path.endsWith('app/index.html')) {
          return html.replace('<head>', `<head>\n    <script>try { if (!localStorage.getItem('kerf.session')) location.replace('../?signin=1&next=' + encodeURIComponent('app/' + location.search)); } catch (e) {}</script>`);
        }
        return html.replace('<html lang="en">', '<html lang="en" class="accounts">').replace('aria-labelledby="key-title"', 'aria-labelledby="key-title-accounts"');
      },
    }],
    base: './',
    // the app page is the root of the artifact build, so it is emitted as index.html
    root: artifact ? here('app') : here('.'),
    define: { __ARTIFACT__: JSON.stringify(artifact) },
    resolve: {
      alias: { '@backend': here(artifact ? 'src/ai/backend.claude.ts' : 'src/ai/backend.ts') },
    },
    optimizeDeps: { exclude: ['manifold-3d'] },
    build: {
      target: 'es2022',
      // the physics engine (about 4.3 MB, its WebAssembly inlined) loads on its own the first time Physics opens
      chunkSizeWarningLimit: 4500,
      outDir: here(artifact ? 'dist-artifact' : 'dist'),
      emptyOutDir: true,
      rolldownOptions: {
        input: artifact
          ? { app: here('app/index.html') }
          : { home: here('index.html'), app: here('app/index.html') },
      },
    },
    // geometry and physics tests are heavy, and CI machines are slower than a desk
    test: { environment: 'node', include: ['tests/**/*.test.ts'], root: here('.'), testTimeout: 30000 },
  } as any;
});
