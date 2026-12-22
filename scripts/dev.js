/**
 * Simple dev launcher: compiles the server with tsc --watch in background,
 * then runs the compiled server. The Vite dev server is launched separately
 * via `npm run dev:client` (or both via `npm run dev` which spawns both).
 */
const { spawn: childSpawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const root = path.resolve(__dirname, '..');

function spawn(cmd, args, opts = {}) {
  // shell: true on Windows so npx/npm resolve correctly through the .cmd shims.
  const isWindows = process.platform === 'win32';
  const p = childSpawn(cmd, args, { cwd: root, stdio: 'inherit', shell: isWindows, ...opts });
  p.on('exit', (code) => {
    if (code !== 0) console.log(`[${cmd}] exited ${code}`);
  });
  return p;
}

// Build first
console.log('[dev] compiling server...');
const tsc = spawn('npx', ['tsc', '-p', 'tsconfig.server.json'], { stdio: 'inherit' });
tsc.on('exit', (code) => {
  if (code !== 0) {
    console.error('[dev] tsc failed');
    process.exit(code || 1);
  }
  // Run server. node is a real executable, not a .cmd shim, so it needs no
  // shell on any platform — and without a shell, paths containing spaces
  // need no quoting (quotes would become part of the path).
  console.log('[dev] starting server...');
  spawn(process.execPath, [path.join(root, 'dist/server/server/index.js')], { shell: false });
});
