/**
 * The production client build.
 *
 * **Why a script and not an npm inline command.** Setting an environment
 * variable for a child process has to be done in the child's own environment,
 * and the syntax for that differs per shell: `NODE_ENV=production cmd` is
 * bash, and it does not work in PowerShell or in `cmd.exe`. This repository is
 * developed on Windows, so a bash one-liner would be broken exactly where it
 * is used.
 *
 * `cross-env` would solve it, but that is a new dependency, and a dependency is
 * a heavier answer than the problem deserves: setting `process.env` in Node
 * and spawning a child inherits the variable portably, on every platform, with
 * nothing added to the tree.
 *
 * **Why this matters at all.** React's package exports resolve on
 * `process.env.NODE_ENV`. A build run from a shell where `NODE_ENV` was left
 * at `test` — which is what happens right after running the Vitest suite in the
 * same shell — silently bundled the *development* React: a 546KB entry chunk
 * instead of 296KB, complete with the development warnings and the
 * instrumentation that comes with them. Nothing in the build output said so.
 * The build reported success and the only symptom was a slow first paint.
 *
 * `vite.config.ts` pins the same value through `define`, so the bundled code
 * is production React regardless of the shell. This script sets the
 * *process* environment too, so that anything else in the toolchain which
 * reads `process.env.NODE_ENV` directly — esbuild's own conditional
 * resolution, for one — agrees with it.
 *
 * **What it does.**
 *
 *   1. Forces `NODE_ENV=production` in the child's environment.
 *   2. Runs the Vite build with the repository's own configuration.
 *   3. Exits with the child's exit status.
 */

const { spawn } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');

/**
 * The local Vite CLI.
 *
 * Resolved from `node_modules` rather than through `npx`, for the same
 * reason `scripts/test-live.js` resolves the local TypeScript compiler
 * directly: `npx` tries to reach the registry when it cannot resolve the local
 * binary, and on a Windows host that produced an interactive install prompt —
 * a hang, in a script that is supposed to be non-interactive. `vite` is a
 * declared devDependency, so it is always present.
 */
const VITE = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

/**
 * The child's environment.
 *
 * `NODE_ENV` is overwritten rather than merged in: the whole point of this
 * script is that a stale `NODE_ENV=test` inherited from the shell cannot
 * reach the build. Everything else in the environment is inherited as-is.
 */
const env = Object.assign({}, process.env, { NODE_ENV: 'production' });

const child = spawn(process.execPath, [VITE, 'build'], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: false,
});

child.on('error', (err) => {
  console.error(`[build:client] could not start Vite: ${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[build:client] Vite was killed by ${signal}`);
    process.exit(1);
  }
  process.exit(code === null ? 1 : code);
});
