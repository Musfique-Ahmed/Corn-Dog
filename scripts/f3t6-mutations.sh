#!/usr/bin/env bash
# F3-T6 mutation checks.
#
# Each mutation reverts one behaviour of the request-identifier work.
# The test suite must FAIL for every one of them; a mutation that the
# suite still passes is a hole in the suite.
#
# The file is restored after every mutation, so the run is atomic per
# mutation and the tree is left as it was found.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

TARGET="server/middleware/requestContext.ts"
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
  node --test dist/server/tests/reliability.logging.test.js >"$TEST_LOG" 2>&1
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
  # Replace only the first occurrence, using a python one-liner so the
  # replacement is literal rather than a regular expression.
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

echo "=== F3-T6 mutation checks ==="

# A. The supplied identifier is ignored — the server always generates its
#    own. A client that reports a failure with its own identifier could
#    then not be matched to the server's record.
check "A: a supplied identifier is ignored" \
  "  if (isAcceptableRequestId(candidate)) return candidate;" \
  "  // mutated: the supplied identifier is ignored"

# B. The character set is relaxed to admit JSON punctuation, so a
#    supplied identifier can close the log record and write one of its
#    own.
check "B: the character set admits JSON punctuation" \
  "const SAFE_REQUEST_ID = /^[A-Za-z0-9._:@/+ -]+\$/;" \
  "const SAFE_REQUEST_ID = /^[\\x20-\\x7e]+\$/;"

# C. The length bound is removed, so the log can be used to write a
#    novel.
check "C: the length bound is removed" \
  "    value.length <= MAX_REQUEST_ID_LENGTH &&
" \
  ""

# D. The identifier is not returned in the response header, so a caller
#    has nothing to quote in a report.
check "D: the identifier is not returned in the response header" \
  "    res.setHeader(REQUEST_ID_HEADER, requestId);" \
  "    // mutated: the response carries no identifier"

# E. The access log carries a different identifier from the one the
#    response header returned, so the two cannot be joined up.
check "E: the access log carries a different identifier" \
  "        request_id: requestId," \
  "        request_id: 'unrelated',"

# F. The access log records the full path with its query string, which
#    can carry a token or a search term.
check "F: the access log records the query string" \
  "    const path = loggedPath(req);" \
  "    const path = req.originalUrl;"

# G. The access log does not record the resolved caller, so a request
#    cannot be attributed to a user.
check "G: the access log does not record the caller" \
  "        user_id: callerId(req)," \
  "        user_id: null,"

# H. The access log does not record the status, so a failed request
#    looks like a successful one.
check "H: the access log does not record the status" \
  "        status: res.statusCode," \
  "        status: 200,"

# I. The `written` guard is removed, so a request produces two access
#    lines — one from `finish` and one from `close`.
check "I: the one-line guard is removed" \
  "      if (written) return;
" \
  ""

# J. The duration is not recorded, so a slow request cannot be found.
check "J: the access log does not record the duration" \
  "        duration_ms: Math.round(durationMs * 100) / 100," \
  "        duration_ms: 0,"

# K. The identifier is not attached to the request, so a handler cannot
#    quote it in its own log lines.
check "K: the identifier is not attached to the request" \
  "    (req as Request & { requestId?: string }).requestId = requestId;" \
  "    // mutated: the request carries no identifier"

# L. The length bound is off by one, so an identifier one character
#    over the limit is accepted.
check "L: the length bound is off by one" \
  "    value.length <= MAX_REQUEST_ID_LENGTH &&" \
  "    value.length <= MAX_REQUEST_ID_LENGTH + 1 &&"

# M. The identifier is generated but the generation is not random, so
#    every request carries the same identifier and the log cannot
#    distinguish them.
check "M: every request carries the same identifier" \
  "  return randomUUID();" \
  "  return 'fixed';"

# N. The path is read when the response finishes rather than when the
#    middleware runs, so Express's rewrite of `req.url` inside a
#    mounted router leaves a path relative to the mount point.
check "N: the path is read at finish rather than at the middleware" \
  "    const path = loggedPath(req);" \
  "    const path = '';"

echo
# The tree must be left exactly as it was found. A mutation script that
# fails to restore leaves a defect in the working tree, and the next
# commit ships it — which happened once, with a mutation from an
# earlier session left applied in `server/notifications/bus.ts`.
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
