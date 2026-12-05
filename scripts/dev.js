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
  // Run server. Quote the node binary path because process.execPath on Windows
  // typically contains spaces (e.g. "C:\Program Files\nodejs\node.exe") and
  // shell:true doesn't escape it for us.
  console.log('[dev] starting server...');
  const nodeCmd = process.platform === 'win32' ? `"${process.execPath}"` : process.execPath;
  spawn(nodeCmd, [`"${path.join(root, 'dist/server/server/index.js')}"`], { stdio: 'inherit' });
});
