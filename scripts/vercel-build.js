/**
 * The Vercel build.
 *
 *   1. Compiles the server and builds the client.
 *   2. Applies the database migrations, on a production deployment only, so
 *      a preview never changes the live database. A failed migration fails
 *      the deployment and the previous version stays up.
 *   3. Copies the client's files to the directory Vercel serves, without
 *      `index.html`. The server has to send that one itself, because it
 *      stamps a fresh security nonce into it for every response.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const node = (...args) =>
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });

node(path.join('node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.server.json');
node(path.join('scripts', 'build-client.js'));

if (process.env.VERCEL_ENV === 'production') {
  node(path.join('dist', 'server', 'scripts', 'migrate.js'));
}

const from = path.join(root, 'client', 'dist');
const to = path.join(root, '.vercel-static');
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, {
  recursive: true,
  filter: (file) => file !== path.join(from, 'index.html'),
});
