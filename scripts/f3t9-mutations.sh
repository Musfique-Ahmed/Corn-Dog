#!/usr/bin/env bash
# F3-T9 mutation checks.
#
# Each mutation breaks one property of the compose stack. The test
# suite must FAIL for every one of them; a mutation that the suite
# still passes is a hole in the suite.
#
# The compose file and the project guidance are restored after every
# mutation, and the run verifies at the end that both are exactly as
# they were found.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

COMPOSE="docker-compose.yml"
GUIDANCE="PUKU.md"

BACKUP_COMPOSE="$(mktemp)"
BACKUP_GUIDANCE="$(mktemp)"
TEST_LOG="$(mktemp)"
cp "$COMPOSE" "$BACKUP_COMPOSE"
cp "$GUIDANCE" "$BACKUP_GUIDANCE"

restore() {
  cp "$BACKUP_COMPOSE" "$COMPOSE"
  cp "$BACKUP_GUIDANCE" "$GUIDANCE"
}
trap 'restore; rm -f "$BACKUP_COMPOSE" "$BACKUP_GUIDANCE" "$TEST_LOG"' EXIT

run_tests() {
  npm run build >/dev/null 2>&1 || {
    echo "BUILD FAILED"; return 2;
  }
  node --test dist/server/tests/reliability.compose.test.js >"$TEST_LOG" 2>&1
  return $?
}

failures=0

# check <name> <file> <from> <to>
#
# The anchors are written to temporary files and read back as bytes,
# then decoded as UTF-8. Passing them through the environment and
# decoding with `unicode_escape` mangles any non-ASCII character in
# them — an em dash in a comment becomes mojibake, and the anchor no
# longer matches the file it was taken from. The other mutation
# scripts happen to use ASCII anchors only, so the fault never showed
# there; it shows here.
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

  local from_file
  local to_file
  from_file="$(mktemp)"
  to_file="$(mktemp)"
  printf '%s' "$from" >"$from_file"
  printf '%s' "$to" >"$to_file"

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

  rm -f "$from_file" "$to_file"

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

echo "=== F3-T9 mutation checks ==="

# A. The application waits for the model runtime's health, so a degraded
#    model runtime stops the application instead of degrading it.
check "A: the application waits for the model runtime to report healthy" "$COMPOSE" \
  "      ollama:
        # Started, but not waited for. The model runtime is
        # optional — the application starts without it and reports it
        # as unavailable.
        condition: service_started" \
  "      ollama:
        # Started, but not waited for. The model runtime is
        # optional — the application starts without it and reports it
        # as unavailable.
        condition: service_healthy"

# B. The application does not wait for the database's health, so it
#    starts before the database can take a query.
check "B: the application does not wait for the database's health" "$COMPOSE" \
  "        condition: service_healthy" \
  "        condition: service_started"

# C. The database has no health check, so nothing waits for it.
check "C: the database has no health check" "$COMPOSE" \
  "    healthcheck:
      # \`pg_isready\` returns 0 when the server accepts connections.
      # The retries cover the cold start: Postgres initialises its
      # data directory on first run, which takes longer than the
      # default 30-second allowance would like to assume.
      test: [\"CMD-SHELL\", \"pg_isready -U postgres -d trustcal\"]
      interval: 5s
      timeout: 5s
      retries: 12
      start_period: 10s" \
  "    healthcheck:
      test: [\"CMD-SHELL\", \"true\"]"

# D. The storage is mounted on a bind mount instead of a named volume,
#    so the uploaded files are lost when the image is rebuilt.
check "D: the storage is not on a named volume" "$COMPOSE" \
  "      - trustcal_data:/app/data" \
  "      - ./data:/app/data"

# E. The named volume is removed from the file's volume list, so the
#    mount names a volume that does not exist.
check "E: the named volume is not declared" "$COMPOSE" \
  "  trustcal_ollama_models:
  trustcal_data:" \
  "  trustcal_ollama_models:"

# F. The application is not built from the image definition.
check "F: the application is not built from the image definition" "$COMPOSE" \
  "    build:
      context: .
      dockerfile: Dockerfile" \
  "    build:
      context: ./elsewhere"

# G. The project guidance names a port the compose file does not
#    publish, so a person following it reaches nothing.
check "G: the project guidance names the wrong port" "$GUIDANCE" \
  "| \`app\` | http://localhost:3060 |" \
  "| \`app\` | http://localhost:9999 |"

# H. The application listens on a port it does not publish.
check "H: the application listens on a port it does not publish" "$COMPOSE" \
  "      SERVER_PORT: \"3060\"" \
  "      SERVER_PORT: \"4000\""

# I. The application binds only the loopback interface, so the published
#    port is unreachable from outside the container.
check "I: the application binds only the loopback interface" "$COMPOSE" \
  "      SERVER_HOST: \"0.0.0.0\"" \
  "      SERVER_HOST: \"127.0.0.1\""

# J. The model runtime is addressed by a name the compose network does
#    not resolve.
check "J: the model runtime is addressed by a name the network does not resolve" "$COMPOSE" \
  "      OLLAMA_BASE_URL: http://ollama:11434" \
  "      OLLAMA_BASE_URL: http://model-runtime:11434"

# K. The storage root the application is configured with is not the
#    one that is mounted, so the application writes into the image
#    layer instead of the volume.
check "K: the configured storage root is not the mounted one" "$COMPOSE" \
  "      STORAGE_PATH: /app/data" \
  "      STORAGE_PATH: /app/var/data"

# L. One of the three services is missing.
check "L: the model runtime service is missing" "$COMPOSE" \
  "  ollama:
    image: ollama/ollama:latest" \
  "  ollama-model:
    image: ollama/ollama:latest"

echo
restore
if ! cmp -s "$BACKUP_COMPOSE" "$COMPOSE" || ! cmp -s "$BACKUP_GUIDANCE" "$GUIDANCE"; then
  echo "RESTORE FAILED — the stack definition differs from its pre-run state"
  exit 1
fi

if [ $failures -eq 0 ]; then
  echo "ALL MUTATIONS DETECTED"
  exit 0
else
  echo "$failures MUTATION(S) NOT DETECTED"
  exit 1
fi
