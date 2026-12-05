#!/usr/bin/env bash
# Start TrustCal locally without Docker.
#
# The documented path is `docker compose up -d postgres` plus an Ollama
# runtime. Neither is available on every machine — Docker is not always
# installed, and Ollama is a large download. This script uses the
# PostgreSQL binary that `@embedded-postgres/linux-x64` ships (already
# a devDependency, used by the migration test) so the database needs no
# container at all.
#
# pgvector is NOT required: the schema stores embeddings as
# `DOUBLE PRECISION[]`, not as a `vector` column, so the plain
# PostgreSQL build serves the app fine.
#
# The model runtime is a separate matter. Without Ollama the app still
# starts and every route works, but a chat answers with a typed error
# ("the model runtime could not be reached") instead of a reply, and
# ingestion falls back to lexical hash vectors. To get real answers:
#
#     ollama serve
#     ollama pull qwen3:8b
#     ollama pull moondream:latest
#
# Usage:
#   ./scripts/dev-up-local.sh          # start postgres + build + serve
#   ./scripts/dev-up-local.sh stop     # stop postgres
#   ./scripts/dev-up-local.sh status   # report what is running
#
# The server listens on SERVER_PORT (3030 by default) — the app reads
# SERVER_PORT, not PORT.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

PGBIN="$PWD/node_modules/@embedded-postgres/linux-x64/native/bin"
PGDATA="$PWD/data/pgdata"
PGPORT="${DATABASE_PORT:-5433}"
PGUSER="postgres"
PGPASS="postgres"
PGDB="trustcal"

# ---------------------------------------------------------------------------

status() {
  echo "=== postgres ==="
  if "$PGBIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then
    echo "  running on port $PGPORT"
  else
    echo "  stopped"
  fi
  echo "=== server ==="
  if curl -fsS --max-time 3 "http://127.0.0.1:${SERVER_PORT:-3030}/api/health" >/dev/null 2>&1; then
    echo "  running on port ${SERVER_PORT:-3030}"
    curl -fsS --max-time 3 "http://127.0.0.1:${SERVER_PORT:-3030}/api/health"; echo
  else
    echo "  stopped"
  fi
  echo "=== ollama ==="
  if curl -fsS --max-time 3 http://localhost:11434/api/tags >/dev/null 2>&1; then
    echo "  running on port 11434"
  else
    echo "  not running — chats will answer with a typed error"
  fi
}

stop() {
  echo "=== stopping the server ==="
  # The server runs in its own session, so it is found by its own
  # session id rather than by walking the process tree.
  SERVER_PIDS="$(pgrep -f 'dist/server/server/index.js' || true)"
  if [ -n "$SERVER_PIDS" ]; then
    # SIGTERM first, so the server drains in-flight requests and closes
    # the pool — the same path an orchestrator's SIGTERM takes.
    kill -TERM $SERVER_PIDS 2>/dev/null
    for _ in $(seq 1 20); do
      if ! pgrep -f 'dist/server/server/index.js' >/dev/null 2>&1; then
        break
      fi
      sleep 0.5
    done
    if pgrep -f 'dist/server/server/index.js' >/dev/null 2>&1; then
      kill -KILL $SERVER_PIDS 2>/dev/null
    fi
    echo "  stopped"
  else
    echo "  not running"
  fi

  echo "=== stopping postgres ==="
  "$PGBIN/pg_ctl" -D "$PGDATA" stop 2>&1 | tail -3
}

case "${1:-start}" in
  stop)
    stop
    exit 0
    ;;
  status)
    status
    exit 0
    ;;
esac

# ---------------------------------------------------------------------------
# Start
# ---------------------------------------------------------------------------

if [ ! -x "$PGBIN/initdb" ]; then
  echo "NO POSTGRES | $PGBIN/initdb is missing" >&2
  echo "            | the package is an optional dependency and is" >&2
  echo "            | linux-x64 only; run npm ci on linux-x64" >&2
  exit 1
fi

if ! "$PGBIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then
  if [ ! -f "$PGDATA/PG_VERSION" ]; then
    echo "=== initialising postgres ==="
    mkdir -p "$PGDATA"
    "$PGBIN/initdb" -D "$PGDATA" -U "$PGUSER" --auth=trust \
      --pwfile=<(echo "$PGPASS") >/dev/null 2>&1 || {
        echo "initdb failed" >&2; exit 1; }
  fi
  echo "=== starting postgres on $PGPORT ==="
  "$PGBIN/pg_ctl" -D "$PGDATA" -l "$PGDATA/server.log" \
    -o "-p $PGPORT -c listen_addresses=localhost" start 2>&1 | tail -2
  # The server needs the port before anything connects to it.
  for _ in $(seq 1 30); do
    if PGPORT="$PGPORT" node -e "
      const s = require('net').connect(Number(process.env.PGPORT), '127.0.0.1');
      s.on('connect', () => { s.end(); process.exit(0); });
      s.on('error', () => process.exit(1));
    " 2>/dev/null; then
      break
    fi
    sleep 0.3
  done
else
  echo "=== postgres already running ==="
fi

echo "=== ensuring the database exists ==="
# The values are passed through the environment rather than
# interpolated into the source. Interpolating them here means a
# quoting mistake becomes a *silent* wrong value — an escaped `\$PGDB`
# reaches Node as the literal text `$PGDB`, the lookup finds nothing,
# and the CREATE then fails because the database does exist.
PGPORT="$PGPORT" PGUSER="$PGUSER" PGPASS="$PGPASS" PGDB="$PGDB" node -e "
const { Client } = require('pg');
(async () => {
  const port = Number(process.env.PGPORT);
  const user = process.env.PGUSER;
  const pass = process.env.PGPASS;
  const db = process.env.PGDB;
  const c = new Client({ host: 'localhost', port, user, password: pass, database: 'postgres' });
  await c.connect();
  const r = await c.query('SELECT 1 FROM pg_database WHERE datname = \$1', [db]);
  if (r.rowCount === 0) {
    // The database name is a literal, so it cannot be a parameter in a
    // CREATE — and it comes from this script, not from a user.
    await c.query('CREATE DATABASE \"' + db.replace(/\"/g, '\"\"') + '\"');
    console.log('created ' + db);
  } else {
    console.log(db + ' exists');
  }
  await c.end();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
" || exit 1

echo "=== migrating ==="
npm run db:migrate 2>&1 | tail -2

echo "=== building ==="
npm run build 2>&1 | tail -2
NODE_ENV=production npm run build:client 2>&1 | tail -3

echo
echo "=== starting the server on ${SERVER_PORT:-3030} ==="
echo "    NODE_ENV=production refuses to start without TRUSTCAL_COOKIE_SECRET."
echo "    Starting in development mode instead."
echo
echo "    The server binds 0.0.0.0 rather than 127.0.0.1, so it is"
echo "    reachable from another machine on the network as well as from"
echo "    this one. .env sets SERVER_HOST=127.0.0.1; it is overridden"
echo "    here because a browser on another device cannot reach a"
echo "    loopback-only listener."
echo
echo "    The server is started in its own session (setsid), so it keeps"
echo "    running after the shell that started it exits. Its output goes"
echo "    to data/server.log."

mkdir -p "$PWD/data"
setsid nohup env NODE_ENV=development SERVER_HOST=0.0.0.0 \
  node dist/server/server/index.js \
  > "$PWD/data/server.log" 2>&1 < /dev/null &
disown 2>/dev/null || true

# Give the server a moment to bind before reporting on it.
for _ in $(seq 1 40); do
  if curl -fsS --max-time 2 "http://127.0.0.1:${SERVER_PORT:-3030}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

echo
curl -fsS --max-time 5 "http://127.0.0.1:${SERVER_PORT:-3030}/api/health" 2>/dev/null || {
  echo "the server did not come up; see data/server.log" >&2
  exit 1
}
echo
echo "    http://127.0.0.1:${SERVER_PORT:-3030}"
# The LAN address too, so a browser on another device knows where to
# go without having to look it up.
LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
if [ -n "$LAN_IP" ]; then
  echo "    http://${LAN_IP}:${SERVER_PORT:-3030}"
fi
