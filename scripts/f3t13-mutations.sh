#!/usr/bin/env bash
# F3-T13 mutation checks.
#
# Each mutation breaks one property of the migration runner, or puts
# back the defect the task removed. The test suite must FAIL for every
# one of them; a mutation that the suite still passes is a hole in the
# suite.
#
# The source files are restored after every mutation, and the run
# verifies at the end that every one of them is exactly as it was
# found.
#
# **The anchors are files, not arguments.** A shell argument cannot
# carry a backtick, a `$`, or a newline without quoting, and a
# mis-quoted anchor is a mutation that cannot be applied — which the
# script would report as "not detected" and blame on the test suite.
# Every anchor here is written by a quoted heredoc, so the shell
# expands nothing and the bytes are exactly what is written.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

MIGRATE="scripts/migrate.ts"
MIGRATION_DIR="db/migrations"
SAMPLE_MIGRATION="$MIGRATION_DIR/013_leaderboard_denorm.sql"

FILES=("$MIGRATE" "$SAMPLE_MIGRATION")

BACKUP_DIR="$(mktemp -d)"
TEST_LOG="$(mktemp)"
BUILD_LOG="$(mktemp)"
ANCHOR_DIR="$(mktemp -d)"

# The key a file is stored under in the backup directory.
#
# It is the path with the separators replaced, NOT the basename. The
# basename is not unique across the files a script copies, and a
# backup keyed by basename stores one over the other — so the restore
# step would copy the wrong file over the wrong path.
backup_key() {
  printf '%s' "$1" | tr '/' '_'
}

restore() {
  for f in "${FILES[@]}"; do
    cp "$BACKUP_DIR/$(backup_key "$f")" "$f"
  done
}
trap 'restore; rm -rf "$BACKUP_DIR" "$ANCHOR_DIR"; rm -f "$TEST_LOG" "$BUILD_LOG"' EXIT

for f in "${FILES[@]}"; do
  cp "$f" "$BACKUP_DIR/$(backup_key "$f")"
done

run_tests() {
  npm run build >"$BUILD_LOG" 2>&1 || {
    echo "BUILD FAILED"
    tail -5 "$BUILD_LOG"
    return 2
  }
  node --test dist/server/tests/reliability.migrations.test.js >"$TEST_LOG" 2>&1
  return $?
}

failures=0
invalid=0

# check <name> <file> <from-file> <to-file>
#
# The from/to arguments are paths to files holding the anchor text.
# Both are read back as bytes and decoded as UTF-8, so a non-ASCII
# character in an anchor — an em dash in a comment — survives intact.
#
# A mutation that does not compile is **not** a detected mutation. The
# compiler failing says nothing about the test suite: the tests never
# ran. Counting it as detected would let a broken mutation masquerade
# as a passing check, which is the same false result in a different
# shape. Such a mutation is reported as invalid, and it is a defect in
# the mutation script rather than in the code.
check() {
  local name="$1"
  local file="$2"
  local from_file="$3"
  local to_file="$4"

  restore

  if ! grep -qF -f "$from_file" "$file"; then
    echo "SETUP FAILED — anchor not found: $name"
    invalid=$((invalid + 1))
    return
  fi

  FILE="$file" FROM_FILE="$from_file" TO_FILE="$to_file" python3 - <<'PY'
import os
path = os.environ['FILE']
with open(os.environ['FROM_FILE'], 'rb') as fh:
    frm = fh.read().decode('utf-8')
with open(os.environ['TO_FILE'], 'rb') as fh:
    to = fh.read().decode('utf-8')
src = open(path, encoding='utf-8').read()
assert frm in src, 'anchor missing'
open(path, 'w', encoding='utf-8').write(src.replace(frm, to, 1))
PY
  if [ $? -ne 0 ]; then
    echo "SETUP FAILED — the mutation could not be applied: $name"
    invalid=$((invalid + 1))
    restore
    return
  fi

  run_tests
  local rc=$?
  if [ $rc -eq 2 ]; then
    echo "INVALID       — $name (the mutation does not compile)"
    invalid=$((invalid + 1))
  elif [ $rc -eq 0 ]; then
    echo "NOT DETECTED — $name"
    failures=$((failures + 1))
  else
    local failed
    failed=$(grep -c "^not ok" "$TEST_LOG")
    echo "detected     — $name ($failed test(s) failed)"
  fi
  restore
}

echo "=== F3-T13 mutation checks ==="

# A. The defect comes back: a migration file carries its own COMMIT,
#    which ends the runner's transaction early and orphans the
#    tracking insert.
cat >"$ANCHOR_DIR/a.from" <<'EOF'
CREATE INDEX IF NOT EXISTS idx_practice_attempts_user_attempted
  ON practice_attempts (user_id, attempted_at DESC);
EOF
cat >"$ANCHOR_DIR/a.to" <<'EOF'
CREATE INDEX IF NOT EXISTS idx_practice_attempts_user_attempted
  ON practice_attempts (user_id, attempted_at DESC);

COMMIT;
EOF
check "A: a migration file carries its own COMMIT again" "$SAMPLE_MIGRATION" \
  "$ANCHOR_DIR/a.from" "$ANCHOR_DIR/a.to"

# B. The guard stops reporting a COMMIT, so a file that carries one
#    would slip through the scan that is supposed to catch it.
cat >"$ANCHOR_DIR/b.from" <<'EOF'
const TRANSACTION_STATEMENT = /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\b/i;
EOF
cat >"$ANCHOR_DIR/b.to" <<'EOF'
const TRANSACTION_STATEMENT = /^\s*(BEGIN|ROLLBACK|START\s+TRANSACTION)\b/i;
EOF
check "B: the guard stops reporting a COMMIT" "$MIGRATE" \
  "$ANCHOR_DIR/b.from" "$ANCHOR_DIR/b.to"

# C. The guard starts reporting a PL/pgSQL BEGIN, so a migration with
#    a DO-block would be wrongly rejected.
cat >"$ANCHOR_DIR/c.from" <<'EOF'
    const opener = line.match(/\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$/);
    if (opener) {
      inDollarQuote = true;
      tag = opener[0];
      continue;
    }
EOF
cat >"$ANCHOR_DIR/c.to" <<'EOF'
    const opener = line.match(/\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$/);
EOF
check "C: the guard reports a PL/pgSQL BEGIN" "$MIGRATE" \
  "$ANCHOR_DIR/c.from" "$ANCHOR_DIR/c.to"

# D. The tracking insert runs outside the transaction, so a failure
#    between the statements and the insert leaves the schema changed
#    and the migration unrecorded.
cat >"$ANCHOR_DIR/d.from" <<'EOF'
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1)',
          [file]
        );
        await client.query('COMMIT');
EOF
cat >"$ANCHOR_DIR/d.to" <<'EOF'
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('COMMIT');
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1)',
          [file]
        );
EOF
check "D: the tracking insert runs outside the transaction" "$MIGRATE" \
  "$ANCHOR_DIR/d.from" "$ANCHOR_DIR/d.to"

# E. The migration is recorded before its statements run, so a
#    migration that fails part-way is still recorded as applied.
cat >"$ANCHOR_DIR/e.from" <<'EOF'
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1)',
          [file]
        );
EOF
cat >"$ANCHOR_DIR/e.to" <<'EOF'
      await client.query('BEGIN');
      try {
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1)',
          [file]
        );
        await client.query(sql);
EOF
check "E: the migration is recorded before its statements run" "$MIGRATE" \
  "$ANCHOR_DIR/e.from" "$ANCHOR_DIR/e.to"

# F. A failing migration is not rolled back, so its partial changes
#    stay in the schema.
cat >"$ANCHOR_DIR/f.from" <<'EOF'
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
EOF
cat >"$ANCHOR_DIR/f.to" <<'EOF'
        try {
        } catch (rollbackError) {
EOF
check "F: a failing migration is not rolled back" "$MIGRATE" \
  "$ANCHOR_DIR/f.from" "$ANCHOR_DIR/f.to"

# G. A rollback that fails replaces the original fault, so the
#    operator is told about the rollback instead of the real cause.
cat >"$ANCHOR_DIR/g.from" <<'EOF'
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          log.warn('the migration rollback failed', {
            file,
            err:
              rollbackError instanceof Error
                ? rollbackError.message
                : String(rollbackError),
          });
        }
        throw new MigrationFailedError(file, e);
EOF
cat >"$ANCHOR_DIR/g.to" <<'EOF'
        await client.query('ROLLBACK');
        throw new MigrationFailedError(file, e);
EOF
check "G: a failing rollback replaces the original fault" "$MIGRATE" \
  "$ANCHOR_DIR/g.from" "$ANCHOR_DIR/g.to"

# H. An already-applied migration is applied again, so a second run
#    re-applies every file.
cat >"$ANCHOR_DIR/h.from" <<'EOF'
      if (rows.length > 0) {
        log.debug(`migration already applied: ${file}`);
        skipped.push(file);
        continue;
      }
EOF
cat >"$ANCHOR_DIR/h.to" <<'EOF'
      if (rows.length > 0) {
        log.debug(`migration already applied: ${file}`);
        skipped.push(file);
      }
EOF
check "H: an already-applied migration is applied again" "$MIGRATE" \
  "$ANCHOR_DIR/h.from" "$ANCHOR_DIR/h.to"

# I. The connection is not released, so the pool's connections are
#    consumed one per migration run.
cat >"$ANCHOR_DIR/i.from" <<'EOF'
  } finally {
    const releasable = client as { release?: () => void };
    if (typeof releasable.release === 'function') releasable.release();
  }
EOF
cat >"$ANCHOR_DIR/i.to" <<'EOF'
  } finally {
  }
EOF
check "I: the connection is not released" "$MIGRATE" \
  "$ANCHOR_DIR/i.from" "$ANCHOR_DIR/i.to"

# J. The failure does not name the file that failed, so an operator
#    is left searching sixteen files.
cat >"$ANCHOR_DIR/j.from" <<'EOF'
        throw new MigrationFailedError(file, e);
EOF
cat >"$ANCHOR_DIR/j.to" <<'EOF'
        throw e;
EOF
check "J: the failure does not name the file" "$MIGRATE" \
  "$ANCHOR_DIR/j.from" "$ANCHOR_DIR/j.to"

# --- The summary -----------------------------------------------------------

echo
echo "=== summary ==="
echo "not detected : $failures"
echo "invalid      : $invalid"

# Every source file must be exactly as it was found.
restore
for f in "${FILES[@]}"; do
  if ! cmp -s "$f" "$BACKUP_DIR/$(backup_key "$f")"; then
    echo "RESTORE FAILED — $f was not restored"
    exit 1
  fi
done
echo "all sources restored"

if [ "$failures" -gt 0 ] || [ "$invalid" -gt 0 ]; then
  exit 1
fi
echo "all mutations detected"
