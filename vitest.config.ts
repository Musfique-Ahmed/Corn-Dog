import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

/**
 * F4-T13 — the client test suite's own runner configuration.
 *
 * The client suite is deliberately **separate** from the server suite.
 * The server suite runs on `node --test` over compiled CommonJS; the
 * client suite runs on Vitest over the source, with jsdom for the DOM
 * and Testing Library for the queries. They have different runners,
 * different environments, and different compilation, so a single
 * configuration would have to be a compromise for both.
 *
 * The alias block mirrors `vite.config.ts` and `tsconfig.json` — the
 * client imports through `@/` and `@shared/`, and a test that imports
 * a client module has to resolve those the same way the client does.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'client/src'),
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  test: {
    /**
     * The client runs in a browser. jsdom supplies the DOM.
     */
    environment: 'jsdom',
    /**
     * The suite lives beside the server's tests, in `tests/client/`.
     */
    include: ['tests/client/**/*.test.{ts,tsx}'],
    /**
     * Builds the client once per run. Test files run in parallel, so
     * none of them may build into the shared `client/dist` itself.
     */
    globalSetup: ['tests/client/globalSetup.ts'],
    setupFiles: ['tests/client/setup.ts'],
    globals: true,
    /**
     * The client's own files are not covered by the server's
     * TypeScript project, so Vitest transpiles them without checking
     * their types. `npm run typecheck` does the checking.
     */
    css: false,
    /**
     * The suite must not hang on a pending timer or an open handle.
     */
    teardownTimeout: 10_000,
  },
});
