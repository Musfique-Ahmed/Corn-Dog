#!/usr/bin/env bash
# F3-T11 mutation checks.
#
# Each mutation breaks one property of the resource-exhaustion fixes.
# The test suite must FAIL for every one of them; a mutation that the
# suite still passes is a hole in the suite.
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

POOL="server/db/pool.ts"
CURRENT_USER="server/middleware/currentUser.ts"
HEALTH="server/routes/health.ts"

FILES=("$POOL" "$CURRENT_USER" "$HEALTH")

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
  node --test dist/server/tests/reliability.resourceExhaustion.test.js >"$TEST_LOG" 2>&1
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

echo "=== F3-T11 mutation checks ==="

# A. The failed probe does not release its connection, so a database
#    that stays down for a few hundred probes exhausts the pool.
#
#    The mutation is the pre-fix shape: the release sat inside the
#    `try`, after the query, so a query that threw skipped it.
cat >"$ANCHOR_DIR/a.from" <<'EOF'
    c = await pool.connect();
    await c.query('SELECT 1');
    return true;
  } catch (err) {
    log.warn('database ping failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    // A client that was never acquired is not released — `release` on
    // a null client would throw and hide the original fault.
    if (c) {
      try {
        c.release();
      } catch (err) {
        // A release that fails must not replace the answer the caller
        // is waiting for. The connection is broken either way; the
        // pool discards it.
        log.warn('database ping could not release its connection', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
EOF
cat >"$ANCHOR_DIR/a.to" <<'EOF'
    c = await pool.connect();
    await c.query('SELECT 1');
    c.release();
    return true;
  } catch (err) {
    log.warn('database ping failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
EOF
check "A: the failed probe leaks its connection" "$POOL" \
  "$ANCHOR_DIR/a.from" "$ANCHOR_DIR/a.to"

# B. The release is skipped altogether, so every probe — successful or
#    not — takes a connection out of the pool and never gives it back.
cat >"$ANCHOR_DIR/b.from" <<'EOF'
    if (c) {
      try {
        c.release();
      } catch (err) {
        // A release that fails must not replace the answer the caller
        // is waiting for. The connection is broken either way; the
        // pool discards it.
        log.warn('database ping could not release its connection', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
EOF
cat >"$ANCHOR_DIR/b.to" <<'EOF'
    // the connection is never released
EOF
check "B: the probe releases nothing" "$POOL" \
  "$ANCHOR_DIR/b.from" "$ANCHOR_DIR/b.to"

# C. The identifier form of the session guard raises a bare error,
#    which the error handler maps to a 500 — a server fault reported
#    to a caller who simply had not signed in.
cat >"$ANCHOR_DIR/c.from" <<'EOF'
  if (!u) throw HttpError.unauthorized('authentication required');
  return u.id;
EOF
cat >"$ANCHOR_DIR/c.to" <<'EOF'
  if (!u) throw new Error('No current user');
  return u.id;
EOF
check "C: the identifier guard raises a server fault" "$CURRENT_USER" \
  "$ANCHOR_DIR/c.from" "$ANCHOR_DIR/c.to"

# D. The identifier form of the session guard raises the wrong
#    typed error — a 403 rather than a 401.
cat >"$ANCHOR_DIR/d.from" <<'EOF'
  if (!u) throw HttpError.unauthorized('authentication required');
  return u.id;
EOF
cat >"$ANCHOR_DIR/d.to" <<'EOF'
  if (!u) throw HttpError.forbidden('authentication required');
  return u.id;
EOF
check "D: the identifier guard raises the wrong status" "$CURRENT_USER" \
  "$ANCHOR_DIR/d.from" "$ANCHOR_DIR/d.to"

# E. The identifier form of the session guard raises a 404 rather than
#    a 401.
cat >"$ANCHOR_DIR/e.from" <<'EOF'
  if (!u) throw HttpError.unauthorized('authentication required');
  return u.id;
EOF
cat >"$ANCHOR_DIR/e.to" <<'EOF'
  if (!u) throw HttpError.notFound('authentication required');
  return u.id;
EOF
check "E: the identifier guard raises a not-found" "$CURRENT_USER" \
  "$ANCHOR_DIR/e.from" "$ANCHOR_DIR/e.to"

# F. The guard returns an empty identifier instead of raising, so the
#    route continues with no caller at all.
cat >"$ANCHOR_DIR/f.from" <<'EOF'
  if (!u) throw HttpError.unauthorized('authentication required');
  return u.id;
EOF
cat >"$ANCHOR_DIR/f.to" <<'EOF'
  return u?.id ?? '';
EOF
check "F: the identifier guard raises nothing" "$CURRENT_USER" \
  "$ANCHOR_DIR/f.from" "$ANCHOR_DIR/f.to"

# G. The readiness probe reports ready in its body while the
#    database is unreachable, so a consumer that reads the body sees
#    the wrong verdict.
cat >"$ANCHOR_DIR/g.from" <<'EOF'
  const ready = dbOk;
  res.status(ready ? 200 : 503).json({
    ok: ready,
    ready,
EOF
cat >"$ANCHOR_DIR/g.to" <<'EOF'
  const ready = true;
  res.status(ready ? 200 : 503).json({
    ok: ready,
    ready,
EOF
check "G: the readiness probe lies in its body" "$HEALTH" \
  "$ANCHOR_DIR/g.from" "$ANCHOR_DIR/g.to"

# H. The readiness probe reports ready in its status code while the
#    database is unreachable, so an orchestrator that reads only the
#    status keeps routing traffic to an instance that cannot serve.
cat >"$ANCHOR_DIR/h.from" <<'EOF'
  res.status(ready ? 200 : 503).json({
    ok: ready,
    ready,
EOF
cat >"$ANCHOR_DIR/h.to" <<'EOF'
  res.status(200).json({
    ok: ready,
    ready,
EOF
check "H: the readiness probe lies in its status code" "$HEALTH" \
  "$ANCHOR_DIR/h.from" "$ANCHOR_DIR/h.to"

echo
restore
for f in "${FILES[@]}"; do
  if ! cmp -s "$BACKUP_DIR/$(backup_key "$f")" "$f"; then
    echo "RESTORE FAILED — $f differs from its pre-run state"
    exit 1
  fi
done

if [ $invalid -gt 0 ]; then
  echo "$invalid MUTATION(S) WERE INVALID — a mutation that does not compile proves nothing"
  exit 1
fi

if [ $failures -eq 0 ]; then
  echo "ALL MUTATIONS DETECTED"
  exit 0
else
  echo "$failures MUTATION(S) NOT DETECTED"
  exit 1
fi
