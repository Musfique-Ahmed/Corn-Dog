import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Builds the client once, before any test file runs.
 *
 * Several test files assert against the built client in `client/dist`.
 * Each used to run its own build in a `beforeAll`. Vitest runs test
 * files in parallel and a build empties `client/dist` before it writes,
 * so one file's build could delete `assets/` while another file was
 * reading it — an intermittent `ENOENT … scandir 'client/dist/assets'`.
 *
 * Building here rather than reading a possibly-stale `dist/` means the
 * tests cannot pass against an artifact from before the change.
 *
 * The build script is run directly, through `process.execPath`, rather
 * than through `npm run`. Two reasons:
 *
 *   1. `npm` is a shell script on POSIX and `npm.cmd` on Windows.
 *      Spawning the bare name `npm` from Node fails with `ENOENT` on a
 *      Windows host — and this repository is developed on one.
 *      `process.execPath` is the running Node binary on every platform,
 *      so there is nothing to resolve.
 *   2. The build has to run with `NODE_ENV=production`. Vite honours an
 *      inherited `NODE_ENV`, and the test runner sets it to `test` —
 *      which makes the build bundle React's *development* build. That
 *      initial chunk is 903.88 kB against the production build's
 *      449.52 kB, so a size assertion made against a `NODE_ENV=test`
 *      build is measuring the wrong artifact.
 *
 * The script runs Vite from the repository root, so it uses the root
 * `vite.config.ts` — the one that carries the aliases the client's `@/`
 * imports resolve through, and the critical-CSS and route-preload
 * plugins.
 *
 * A failed build throws, which fails the whole run.
 */
const ROOT = path.resolve(__dirname, '..', '..');

export default function setup(): void {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-client.js')], {
    cwd: ROOT,
    stdio: 'pipe',
    encoding: 'utf-8',
    env: { ...process.env, NODE_ENV: 'production' },
    timeout: 300_000,
  });
}
