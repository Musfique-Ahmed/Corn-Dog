/**
 * The hermetic test runner.
 *
 * **Why a script and not an npm inline command.** The suite is the
 * compiled output of the TypeScript sources, and the files to run have
 * to be *enumerated* rather than named by a pattern — see below.
 *
 * **Why the enumeration is not a glob.**
 *
 * The runner used to be:
 *
 *     node --test "dist/server/tests/*.test.js" "!dist/server/tests/live.*.test.js"
 *
 * Quoting the pattern is what `node --test` wants — its documentation
 * says the glob "should be enclosed in double quotes on the command
 * line to prevent shell globbing" — but the feature it relies on does
 * not exist on every Node the project runs on. Node's own glob support
 * for `--test` arrived in Node 22; on Node 20 the argument is taken
 * literally and the runner fails with
 *
 *     Could not find 'dist/server/tests/*.test.js'
 *
 * CI runs Node 20, so the suite passed locally on Node 24 and failed
 * in the pipeline. The version difference was invisible in the script
 * and obvious only in the failure.
 *
 * Leaving the pattern unquoted does not work either: the shell expands
 * it, and the shell's expansion is not portable — it does not understand
 * the `!` exclusion at all, and on Windows it is `cmd.exe` rather than
 * a POSIX shell that does the expanding.
 *
 * So the file list is built here, where it is explicit about what it
 * includes and excludes, and the runner is invoked with that list.
 * This works on every Node version and every platform.
 *
 * **What it excludes.** The `live.*` files reach a deployed AI
 * backend and a real database. They are run by `npm run test:live`,
 * against a deployment, by a person who has chosen to. They must never
 * run as part of the hermetic suite — a test suite that reaches the
 * network is a suite whose result depends on someone else's uptime.
 *
 * **What it does not do.** It does not build. The build is a separate
 * step in `npm test`, so that a compile failure and a test failure are
 * reported as what they are.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

/** Where the server build lands. Mirrors `tsconfig.server.json`. */
const TEST_DIR = path.join(root, 'dist', 'server', 'tests');

/**
 * The compiled test files, minus the live ones.
 *
 * Sorted so that the run order is the same on every machine. The
 * runner is otherwise free to run the files in any order, and a suite
 * whose order changes between runs is a suite whose failures are hard
 * to reproduce.
 */
function hermeticTestFiles() {
  if (!fs.existsSync(TEST_DIR)) {
    throw new Error(
      `${path.relative(root, TEST_DIR)} does not exist; the server build did not run`
    );
  }

  const files = fs
    .readdirSync(TEST_DIR)
    .filter((name) => name.endsWith('.test.js'))
    // The live files talk to a deployed backend. See the note above.
    .filter((name) => !name.startsWith('live.'))
    .sort();

  if (files.length === 0) {
    throw new Error(
      `${path.relative(root, TEST_DIR)} holds no test files; the server build did not run`
    );
  }

  return files.map((name) => path.join('dist', 'server', 'tests', name));
}

const files = hermeticTestFiles();

/**
 * The test runner is invoked through the current Node binary, so there
 * is no `.cmd` shim to resolve and no shell to quote for — and a shell
 * would split a path like `C:\Program Files\nodejs\node.exe` on the
 * space.
 */
const child = spawn(process.execPath, ['--test', ...files], {
  cwd: root,
  stdio: 'inherit',
  shell: false,
});

child.on('error', (err) => {
  console.error(`[test] could not start the test runner: ${err.message}`);
  process.exit(1);
});

child.on('exit', (code) => process.exit(code ?? 1));
