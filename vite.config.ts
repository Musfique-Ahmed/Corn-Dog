import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { inlineCriticalCss } from './scripts/inline-critical-css.mjs';
import { prefetchRouteChunks } from './scripts/prefetch-route-chunks.mjs';

export default defineConfig({
  /*
   * `NODE_ENV` is pinned to `production` for every build.
   *
   * React's package exports resolve on `process.env.NODE_ENV`, and the
   * value Vite sees is the one inherited from the shell. A build run from
   * a shell where `NODE_ENV` was left at `test` — which is what happens
   * right after running the Vitest suite in the same shell — silently
   * bundled the *development* React: a 546KB entry chunk instead of
   * 296KB, complete with the development warnings and instrumentation.
   *
   * Nothing in the build output said so. The build reported success and
   * the only symptom was a slow first paint. Pinning the value here
   * makes the build identical whatever the shell happens to be holding.
   */
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  plugins: [
    react(),
    /*
     * The entry stylesheet is 114KB and a `<link rel="stylesheet">` blocks
     * rendering: the browser will not paint until it has been fetched and
     * parsed. On a throttled mobile connection that cost ~1.6s of first
     * contentful paint.
     *
     * This plugin inlines the critical subset into the document head and
     * defers the full sheet, so the first paint no longer waits on it.
     */
    inlineCriticalCss(),
    /*
     * The route chunks are lazy-loaded, so the browser would only learn
     * their URLs after the entry chunk had been downloaded and executed —
     * which puts each route chunk *behind* the entry chunk in the request
     * queue. `modulepreload` fetches them in parallel instead.
     */
    prefetchRouteChunks(),
  ],
  root: path.resolve(__dirname, 'client'),
  build: {
    outDir: path.resolve(__dirname, 'client/dist'),
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'client/src'),
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  server: {
    port: Number(process.env.CLIENT_PORT || 5173),
    host: '127.0.0.1',
    proxy: {
      '/api': {
        // Default 3030 matches .env (SERVER_PORT=3030). Vite does not auto-load
        // project-root .env files, so set SERVER_PORT in the shell or rely on this
        // default. Override at startup: SERVER_PORT=4000 npx vite
        target: `http://127.0.0.1:${Number(process.env.SERVER_PORT || 3030)}`,
        changeOrigin: true,
      },
    },
  },
});
