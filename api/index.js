/**
 * The Vercel entry point: the whole Express app as one function.
 *
 * It differs from `server/index.ts` in what the platform does instead: it
 * does the listening and the shutting down, and the migrations run once per
 * deployment, in `scripts/vercel-build.js`.
 */

// The only writable directory. It is a cache here — see
// `server/durableStorage.ts`. Set before the configuration is read.
process.env.STORAGE_PATH = process.env.STORAGE_PATH || '/tmp/trustcal';

const { attachDatabasePool } = require('@vercel/functions');
const { assertProductionConfig } = require('../dist/server/server/config');
const { pool } = require('../dist/server/server/db/pool');
const { createApp } = require('../dist/server/server/app');

assertProductionConfig();

// Releases idle connections before an instance is suspended.
attachDatabasePool(pool);

module.exports = createApp();
