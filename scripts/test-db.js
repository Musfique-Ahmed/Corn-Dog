// Runs the tests that need a real database: `npm run test:db`.
//
// They make their own accounts and remove them again, but use a development
// database all the same, never the live one.
const { spawnSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const { status } = spawnSync(
  process.execPath,
  ['--test', '--test-force-exit', path.join(root, 'dist/server/tests/db.classroom.test.js')],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, TRUSTCAL_TEST_DB: '1', TRUSTCAL_TEACHER_CODE: 'TEST-TEACHER' },
  }
);
process.exit(status ?? 1);
