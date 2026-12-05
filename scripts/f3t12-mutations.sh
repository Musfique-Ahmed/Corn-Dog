#!/usr/bin/env bash
# F3-T12 mutation checks.
#
# Each mutation breaks one property of the proxy, the not-found
# handler, or the rejection handler. The test suite must FAIL for
# every one of them; a mutation that the suite still passes is a hole
# in the suite.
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

APP="server/app.ts"
CONFIG="server/config.ts"
SHUTDOWN="server/shutdown.ts"
BOOTSTRAP="server/index.ts"

FILES=("$APP" "$CONFIG" "$SHUTDOWN" "$BOOTSTRAP")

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

echo "=== F3-T12 mutation checks ==="

# A. The proxy trust is hardcoded again, so a deployment cannot say
#    how many hops it trusts and a client can forge its own address.
cat >"$ANCHOR_DIR/a.from" <<'EOF'
  app.set('trust proxy', config.server.trustProxy);
EOF
cat >"$ANCHOR_DIR/a.to" <<'EOF'
  app.set('trust proxy', false);
EOF
check "A: the proxy trust is hardcoded to nothing" "$APP" \
  "$ANCHOR_DIR/a.from" "$ANCHOR_DIR/a.to"

# B. The proxy trust trusts every hop, so a client can forge the
#    address the server records and the rate limiter counts against.
cat >"$ANCHOR_DIR/b.from" <<'EOF'
  app.set('trust proxy', config.server.trustProxy);
EOF
cat >"$ANCHOR_DIR/b.to" <<'EOF'
  app.set('trust proxy', true);
EOF
check "B: the proxy trust trusts every hop" "$APP" \
  "$ANCHOR_DIR/b.from" "$ANCHOR_DIR/b.to"

# C. The proxy-trust rule accepts "trust everything", so a deployment
#    can put the server in the unsafe configuration.
cat >"$ANCHOR_DIR/c.from" <<'EOF'
  if (lower === 'true' || lower === 'on' || lower === 'yes') {
    // Refused. See the note above.
    return DEFAULT_TRUST_PROXY;
  }
EOF
cat >"$ANCHOR_DIR/c.to" <<'EOF'
  if (lower === 'true' || lower === 'on' || lower === 'yes') {
    return true;
  }
EOF
check "C: the proxy-trust rule accepts trust-everything" "$CONFIG" \
  "$ANCHOR_DIR/c.from" "$ANCHOR_DIR/c.to"

# D. The not-found handler is removed, so an unmatched application
#    path answers with Express's HTML page instead of the API's shape.
cat >"$ANCHOR_DIR/d.from" <<'EOF'
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next();
    res.status(404).json({
      ok: false,
      error: `not found: ${req.path}`,
    });
  });
EOF
cat >"$ANCHOR_DIR/d.to" <<'EOF'
  app.use((_req: Request, _res: Response, _next: NextFunction) => {
    /* no not-found handler */
  });
EOF
check "D: there is no not-found handler" "$APP" \
  "$ANCHOR_DIR/d.from" "$ANCHOR_DIR/d.to"

# E. The not-found answer carries the wrong status, so a caller
#    cannot tell "no such path" from "the server is unwell".
cat >"$ANCHOR_DIR/e.from" <<'EOF'
    res.status(404).json({
      ok: false,
      error: `not found: ${req.path}`,
    });
EOF
cat >"$ANCHOR_DIR/e.to" <<'EOF'
    res.status(500).json({
      ok: false,
      error: `not found: ${req.path}`,
    });
EOF
check "E: the not-found answer carries a server-fault status" "$APP" \
  "$ANCHOR_DIR/e.from" "$ANCHOR_DIR/e.to"

# F. The not-found answer reports success, so a client that reads the
#    body rather than the status is told the request worked.
cat >"$ANCHOR_DIR/f.from" <<'EOF'
    res.status(404).json({
      ok: false,
      error: `not found: ${req.path}`,
    });
EOF
cat >"$ANCHOR_DIR/f.to" <<'EOF'
    res.status(404).json({
      ok: true,
      error: `not found: ${req.path}`,
    });
EOF
check "F: the not-found answer reports success" "$APP" \
  "$ANCHOR_DIR/f.from" "$ANCHOR_DIR/f.to"

# G. The not-found answer names no path, so an operator reading the
#    log cannot tell which request went missing.
cat >"$ANCHOR_DIR/g.from" <<'EOF'
      error: `not found: ${req.path}`,
EOF
cat >"$ANCHOR_DIR/g.to" <<'EOF'
      error: 'not found',
EOF
check "G: the not-found answer names no path" "$APP" \
  "$ANCHOR_DIR/g.from" "$ANCHOR_DIR/g.to"

# H. The not-found handler is mounted before the routers, so it
#    shadows every route and answers a 404 for all of them.
cat >"$ANCHOR_DIR/h.from" <<'EOF'
  app.use('/api/chats', chatsRouter);
EOF
cat >"$ANCHOR_DIR/h.to" <<'EOF'
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next();
    res.status(404).json({
      ok: false,
      error: `not found: ${req.path}`,
    });
  });
  app.use('/api/chats', chatsRouter);
EOF
check "H: the not-found handler shadows the routers" "$APP" \
  "$ANCHOR_DIR/h.from" "$ANCHOR_DIR/h.to"

# I. The rejection handler does not drain — the process ends where it
#    stands, with the pool unreleased and the streams hanging.
cat >"$ANCHOR_DIR/i.from" <<'EOF'
  void shutdown(UNHANDLED_REJECTION, {
    ...deps,
    exit: (code) => {
      (deps.exit ?? ((c: number) => process.exit(c)))(code === 0 ? 1 : code);
    },
  });
EOF
cat >"$ANCHOR_DIR/i.to" <<'EOF'
  (deps.exit ?? ((c: number) => process.exit(c)))(1);
EOF
check "I: the rejection handler does not drain" "$SHUTDOWN" \
  "$ANCHOR_DIR/i.from" "$ANCHOR_DIR/i.to"

# J. The rejection exits with a success status, so an orchestrator
#    reads the end of the process as a clean stop.
cat >"$ANCHOR_DIR/j.from" <<'EOF'
      (deps.exit ?? ((c: number) => process.exit(c)))(code === 0 ? 1 : code);
EOF
cat >"$ANCHOR_DIR/j.to" <<'EOF'
      (deps.exit ?? ((c: number) => process.exit(c)))(code);
EOF
check "J: the rejection exits with a success status" "$SHUTDOWN" \
  "$ANCHOR_DIR/j.from" "$ANCHOR_DIR/j.to"

# K. The rejection is not recorded, so the operator sees a process
#    that died without ever learning why.
cat >"$ANCHOR_DIR/k.from" <<'EOF'
  log.error('unhandled rejection', { err: message, stack });
EOF
cat >"$ANCHOR_DIR/k.to" <<'EOF'
  void message;
  void stack;
EOF
check "K: the rejection is not recorded" "$SHUTDOWN" \
  "$ANCHOR_DIR/k.from" "$ANCHOR_DIR/k.to"

# L. The bootstrap does not install the rejection handler, so the
#    module has a handler that nothing calls.
cat >"$ANCHOR_DIR/l.from" <<'EOF'
  installSignalHandlers(shutdownDeps);
  installRejectionHandler(shutdownDeps);
EOF
cat >"$ANCHOR_DIR/l.to" <<'EOF'
  installSignalHandlers(shutdownDeps);
EOF
check "L: the bootstrap does not install the rejection handler" "$BOOTSTRAP" \
  "$ANCHOR_DIR/l.from" "$ANCHOR_DIR/l.to"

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
