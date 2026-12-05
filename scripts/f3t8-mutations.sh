#!/usr/bin/env bash
# F3-T8 mutation checks.
#
# Each mutation breaks one property of the image definition. The test
# suite must FAIL for every one of them; a mutation that the suite
# still passes is a hole in the suite.
#
# The Dockerfile and the ignore file are restored after every mutation,
# and the run verifies at the end that both are exactly as they were
# found.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

DOCKERFILE="Dockerfile"
IGNORE=".dockerignore"

BACKUP_DOCKERFILE="$(mktemp)"
BACKUP_IGNORE="$(mktemp)"
BUILD_LOG="$(mktemp)"
TEST_LOG="$(mktemp)"
cp "$DOCKERFILE" "$BACKUP_DOCKERFILE"
cp "$IGNORE" "$BACKUP_IGNORE"

restore() {
  cp "$BACKUP_DOCKERFILE" "$DOCKERFILE"
  cp "$BACKUP_IGNORE" "$IGNORE"
}
trap 'restore; rm -f "$BACKUP_DOCKERFILE" "$BACKUP_IGNORE" "$BUILD_LOG" "$TEST_LOG"' EXIT

run_tests() {
  npm run build >"$BUILD_LOG" 2>&1 || {
    echo "BUILD FAILED"; tail -20 "$BUILD_LOG"; return 2;
  }
  node --test dist/server/tests/reliability.image.test.js >"$TEST_LOG" 2>&1
  return $?
}

failures=0

# check <name> <file> <from> <to>
check() {
  local name="$1"
  local file="$2"
  local from="$3"
  local to="$4"

  restore
  if ! grep -qF -- "$from" "$file"; then
    echo "SETUP FAILED — anchor not found: $name"
    echo "  anchor: $from"
    failures=$((failures + 1))
    return
  fi
  FILE="$file" FROM="$from" TO="$to" python3 - <<'PY'
import os
path = os.environ['FILE']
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

echo "=== F3-T8 mutation checks ==="

# A. The client is never built, so the image serves no interface.
check "A: the client is never built" "$DOCKERFILE" \
  "RUN npm run build && npm run build:client" \
  "RUN npm run build"

# B. The server is started from the source path rather than the
#    compiled one, so the image has no server to start.
check "B: the server is started from the wrong path" "$DOCKERFILE" \
  'CMD ["node", "dist/server/server/index.js"]' \
  'CMD ["node", "server/index.js"]'

# C. The final stage installs the development dependencies too, so the
#    image carries the compiler and the test tooling.
check "C: the final stage installs the development dependencies" "$DOCKERFILE" \
  "RUN npm ci --omit=dev && npm cache clean --force" \
  "RUN npm ci --include=dev && npm cache clean --force"

# D. The environment file is copied into the image.
check "D: the environment file is copied into the image" "$DOCKERFILE" \
  "COPY --from=builder /app/package.json ./package.json" \
  "COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/.env ./.env"

# E. The process runs as root.
check "E: the process runs as root" "$DOCKERFILE" \
  "USER node" \
  "USER root"

# F. The final stage does not carry the built client, so the image
#    serves the API but no interface.
check "F: the final stage does not carry the built client" "$DOCKERFILE" \
  "COPY --from=builder /app/client/dist ./client/dist" \
  "# the client is not copied"

# G. The ignore file stops excluding the environment file, so a secret
#    would enter the build context.
check "G: the ignore file stops excluding the environment file" "$IGNORE" \
  ".env
.env.*" \
  "# the environment file is not excluded"

# H. The ignore file stops excluding the local data directory, so one
#    deployment's uploads would be baked into every image.
check "H: the ignore file stops excluding the local data directory" "$IGNORE" \
  "data
logs" \
  "logs"

# I. The ignore file stops excluding the version-control directory.
check "I: the ignore file stops excluding the version-control directory" "$IGNORE" \
  ".git
.gitignore" \
  ".gitignore"

# J. The image has only one stage, so the development dependencies
#    reach the runtime.
check "J: the image has only one stage" "$DOCKERFILE" \
  "FROM node:20-bookworm-slim AS runtime" \
  "# the final stage is gone"

echo
restore
if ! cmp -s "$BACKUP_DOCKERFILE" "$DOCKERFILE" || ! cmp -s "$BACKUP_IGNORE" "$IGNORE"; then
  echo "RESTORE FAILED — the image definition differs from its pre-run state"
  exit 1
fi

if [ $failures -eq 0 ]; then
  echo "ALL MUTATIONS DETECTED"
  exit 0
else
  echo "$failures MUTATION(S) NOT DETECTED"
  exit 1
fi
