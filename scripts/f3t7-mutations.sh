#!/usr/bin/env bash
# F3-T7 mutation checks.
#
# Each mutation reverts one behaviour of the probe work. The test
# suite must FAIL for every one of them; a mutation that the suite
# still passes is a hole in the suite.
#
# The file is restored after every mutation, and the run verifies at the
# end that the tree is exactly as it was found.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

TARGET="server/routes/health.ts"
BACKUP="$(mktemp)"
BUILD_LOG="$(mktemp)"
TEST_LOG="$(mktemp)"
cp "$TARGET" "$BACKUP"

restore() { cp "$BACKUP" "$TARGET"; }
trap 'restore; rm -f "$BACKUP" "$BUILD_LOG" "$TEST_LOG"' EXIT

run_tests() {
  npm run build >"$BUILD_LOG" 2>&1 || {
    echo "BUILD FAILED"; tail -20 "$BUILD_LOG"; return 2;
  }
  node --test dist/server/tests/reliability.probes.test.js >"$TEST_LOG" 2>&1
  return $?
}

failures=0

check() {
  local name="$1"
  local from="$2"
  local to="$3"

  restore
  if ! grep -qF -- "$from" "$TARGET"; then
    echo "SETUP FAILED — anchor not found: $name"
    echo "  anchor: $from"
    failures=$((failures + 1))
    return
  fi
  TARGET="$TARGET" FROM="$from" TO="$to" python3 - <<'PY'
import os
path = os.environ['TARGET']
# The anchors are read as bytes and decoded as UTF-8. Decoding them
# with `unicode_escape` mangles any non-ASCII character in them — an
# em dash in a comment becomes mojibake and the anchor stops matching
# the file it was taken from. Every anchor here is ASCII today, so the
# fault is latent rather than active; the fix keeps it from becoming
# active the first time someone writes an anchor with a dash in it.
frm = os.environ['FROM'].encode('utf-8', 'surrogateescape').decode('utf-8')
to = os.environ['TO'].encode('utf-8', 'surrogateescape').decode('utf-8')
src = open(path, encoding='utf-8').read()
assert frm in src, 'anchor missing'
open(path, 'w', encoding='utf-8').write(src.replace(frm, to, 1))
PY

  run_tests
  local rc=$?
  if [ $rc -eq 0 ]; then
    echo "NOT DETECTED — $name"
    failures=$((failures + 1))
  else
    local failed
    failed=$(grep -c "^not ok" "$TEST_LOG")
    echo "detected     — $name ($failed test(s) failed)"
  fi
  restore
}

echo "=== F3-T7 mutation checks ==="

# A. The liveness probe consults the database, so a database that is
#    down takes the process out of rotation — a liveness probe that
#    restarts a perfectly healthy process.
check "A: the liveness probe consults the database" \
  "healthRouter.get('/live', (_req: Request, res: Response) => {
  res.status(200).json({" \
  "healthRouter.get('/live', async (_req: Request, res: Response) => {
  await pingDatabase();
  res.status(200).json({"

# B. The liveness probe consults the model runtime, for the same
#    reason.
check "B: the liveness probe consults the model runtime" \
  "healthRouter.get('/live', (_req: Request, res: Response) => {
  res.status(200).json({" \
  "healthRouter.get('/live', async (_req: Request, res: Response) => {
  await ai.ping();
  res.status(200).json({"

# C. The readiness probe consults the model runtime and lets it decide
#    the verdict, so a degraded generation feature takes the process
#    out of rotation.
check "C: the readiness probe lets the model runtime decide the verdict" \
  "  const ready = dbOk;" \
  "  const ready = dbOk && modelOk;"

# D. The readiness probe's verdict is not in the status code, so an
#    orchestrator has to parse the body to learn it.
check "D: the readiness probe does not report the verdict in the status code" \
  "  res.status(ready ? 200 : 503).json({" \
  "  res.status(200).json({"

# E. The readiness probe always answers ready, so a lost database never
#    takes the process out of rotation.
check "E: the readiness probe always answers ready" \
  "  const ready = dbOk;" \
  "  const ready = true;"

# F. The public health response publishes the absolute storage path.
check "F: the public health response publishes the storage path" \
  "    storage_configured: Boolean(config.storage.root)," \
  "    storage: config.storage.root,"

# G. The public health response's field names are changed, breaking the
#    project's own tooling, which reads `db` and `ollama`.
check "G: the public health response renames its fields" \
  "    db: dbOk,
    ollama: ollamaOk," \
  "    database: dbOk,
    model: ollamaOk,"

# H. The public health response's overall verdict follows the model
#    runtime as well as the database, so a degraded model runtime
#    reports the application as down.
check "H: the public verdict follows the model runtime" \
  "    ok: dbOk, // do not report overall ok unless DB ok" \
  "    ok: dbOk && ollamaOk,"

echo
restore
if ! cmp -s "$BACKUP" "$TARGET"; then
  echo "RESTORE FAILED — $TARGET differs from its pre-run state"
  exit 1
fi

if [ $failures -eq 0 ]; then
  echo "ALL MUTATIONS DETECTED"
  exit 0
else
  echo "$failures MUTATION(S) NOT DETECTED"
  exit 1
fi
