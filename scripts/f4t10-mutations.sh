#!/usr/bin/env bash
#
# F4-T10 — the mutation checks for the single announcement-count
# source.
#
# Each mutation reverts one part of the change and re-runs the client
# suite. The outcomes are:
#
#   DETECTED       the suite failed — the test sees the defect
#   NOT DETECTED   the suite passed — a hole in the suite
#   INVALID        the mutation did not compile — the tests never ran,
#                  so the run proves nothing
#   SETUP FAILED   the mutation could not be applied
#
# A mutation must reproduce the *defect*, not merely touch the code near
# it. The original defect was **two components each polling for the
# count on their own 30-second timer**, and the bell additionally
# opening its own event stream. Restoring that polling reproduces it
# exactly.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CTX="$ROOT/client/src/context/NotificationContext.tsx"
BELL="$ROOT/client/src/components/common/Bell.tsx"
SIDEBAR="$ROOT/client/src/components/sidebar/Sidebar.tsx"
BACKUP_CTX="$(mktemp -t f4t10-ctx.XXXXXX)"
BACKUP_BELL="$(mktemp -t f4t10-bell.XXXXXX)"
BACKUP_SIDEBAR="$(mktemp -t f4t10-sidebar.XXXXXX)"

cp "$CTX" "$BACKUP_CTX"
cp "$BELL" "$BACKUP_BELL"
cp "$SIDEBAR" "$BACKUP_SIDEBAR"

restore() {
  cp "$BACKUP_CTX" "$CTX"
  cp "$BACKUP_BELL" "$BELL"
  cp "$BACKUP_SIDEBAR" "$SIDEBAR"
}

# check <name> — run the suite and classify the outcome.
#
# A transform failure is reported as INVALID, not DETECTED: the tests
# never ran, so the run proves nothing about the defect.
check() {
  local name="$1"
  local out code
  out="$(cd "$ROOT" && npx vitest run tests/client/announcements.test.tsx 2>&1)"
  code=$?

  if printf '%s' "$out" | grep -qE "error TS|ERROR: Unexpected|Failed to parse|SyntaxError"; then
    echo "INVALID       $name — the mutation did not compile"
    restore
    return
  fi

  if [ "$code" -ne 0 ]; then
    echo "DETECTED      $name"
  else
    echo "NOT DETECTED  $name"
  fi
  restore
}

# replace_in <file> <old> <new> <name> — a byte-exact replacement.
#
# A failed replacement restores the tree and reports SETUP FAILED. It
# does **not** return nonzero to the caller, because a caller that
# ignores the status would then run `check` against an unmutated tree
# and record a false "NOT DETECTED".
replace_in() {
  local file="$1" old="$2" new="$3" name="$4"
  if ! python3 - "$file" "$old" "$new" <<'PY'
import sys
path, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, 'r', encoding='utf-8') as fh:
    src = fh.read()
if old not in src:
    sys.exit(1)
src = src.replace(old, new, 1)
with open(path, 'w', encoding='utf-8') as fh:
    fh.write(src)
PY
  then
    echo "SETUP FAILED  $name — the anchor was not found"
    restore
    return 1
  fi
  return 0
}

echo "F4-T10 — announcement-count mutations"
echo

# ---------------------------------------------------------------------------
# A — the timer runs whether or not the stream is connected.
#
# The defect's shape: the count was polled on a timer regardless of
# whether the stream was up. The stream is the fast path; polling
# while it is connected is a second mechanism doing the same job.
# ---------------------------------------------------------------------------
if replace_in "$CTX" \
  "    if (connected !== false) return undefined;
    const id = window.setInterval(refresh, POLL_INTERVAL_MS);" \
  "    const id = window.setInterval(refresh, POLL_INTERVAL_MS);" \
  "A"; then
  check "A: the timer runs while the stream is connected"
fi

# ---------------------------------------------------------------------------
# B — the timer never runs.
#
# The mirror: the count is only ever read when the server pushes an
# event, so a dropped stream freezes the badge at whatever it was.
# ---------------------------------------------------------------------------
if replace_in "$CTX" \
  "    if (connected !== false) return undefined;
    const id = window.setInterval(refresh, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);" \
  "    return undefined;" \
  "B"; then
  check "B: the timer never runs"
fi

# ---------------------------------------------------------------------------
# C — the stream's connection state is never read.
#
# The context opens a stream but does not listen to it, so it does not
# know whether the stream is up. This is the state the timer's
# decision depends on.
#
# Both listeners are removed, not just one: the context handles the
# browser's `open` event *and* the server's `ready` event, and either
# one alone is enough to establish that the stream is up. Removing
# only the `open` listener leaves the `ready` listener doing the
# work, so the connection state is still tracked and nothing fails —
# the mutation does not reproduce the defect.
# ---------------------------------------------------------------------------
if replace_in "$CTX" \
  "    es.addEventListener('open', () => {
      if (!closed) setConnected(true);
    });

    // The server sends a \`ready\` event as soon as the stream is
    // established. Some browsers only fire \`open\` for the HTTP
    // response, so both are handled.
    es.addEventListener('ready', () => {
      if (!closed) setConnected(true);
    });" \
  "    // The connection state is not tracked." \
  "C"; then
  check "C: the stream's connection state is not tracked"
fi

# ---------------------------------------------------------------------------
# D — the bell polls for the count again.
#
# The original defect: the bell had its own copy of the count and its
# own 30-second timer.
# ---------------------------------------------------------------------------
if replace_in "$BELL" \
  "import { useNotifications } from '@/context/NotificationContext';" \
  "import { useNotifications } from '@/context/NotificationContext';
import { api } from '@/lib/api';" \
  "D-import"; then
  if replace_in "$BELL" \
    "  const { count } = useNotifications();" \
    "  const { count: contextCount } = useNotifications();
  const [count, setCount] = React.useState(0);
  React.useEffect(() => {
    const tick = async () => {
      try {
        const r = await api.announcements.unreadCount();
        setCount(Number(r?.count ?? 0));
      } catch {
        /* swallow */
      }
    };
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);" \
    "D"; then
    check "D: the bell polls for the count again"
  fi
fi

# ---------------------------------------------------------------------------
# E — the sidebar polls for the count again.
#
# The other half of the original defect.
# ---------------------------------------------------------------------------
if replace_in "$SIDEBAR" \
  "  const { count: unreadCount } = useNotifications();" \
  "  const { count: contextCount } = useNotifications();
  const [unreadCount, setUnreadCount] = React.useState(0);
  React.useEffect(() => {
    const tick = async () => {
      try {
        const r = await api.announcements.unreadCount();
        setUnreadCount(Number(r?.count ?? 0));
      } catch {
        /* ignore */
      }
    };
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);" \
  "E"; then
  check "E: the sidebar polls for the count again"
fi

# ---------------------------------------------------------------------------
# F — the two readers get different numbers.
#
# Two copies of one number are two things that can disagree. The
# context is what makes them agree.
# ---------------------------------------------------------------------------
if replace_in "$CTX" \
  "  const value = useMemo<NotificationState>(
    () => ({ count, connected, refresh }),
    [count, connected, refresh]
  );" \
  "  const value = useMemo<NotificationState>(
    () => ({ count: count + 1, connected, refresh }),
    [count, connected, refresh]
  );" \
  "F"; then
  check "F: the readers get different numbers"
fi

# ---------------------------------------------------------------------------
# G — the count is fetched once per reader.
#
# The context fetches once; the readers read. A context that fetched
# per reader would issue two requests.
# ---------------------------------------------------------------------------
if replace_in "$CTX" \
  "  const refresh = useCallback(() => {
    if (inFlightRef.current) return;" \
  "  const refresh = useCallback(() => {
    if (inFlightRef.current) return;
    unreadCount();
    unreadCount();" \
  "G"; then
  check "G: the count is fetched twice per refresh"
fi

# ---------------------------------------------------------------------------
# H — the stream pushes no refresh.
#
# The stream is the fast path. Without the handler, an announcement
# only shows up on the next poll — or never, if the stream is up and
# the timer is not running.
# ---------------------------------------------------------------------------
if replace_in "$CTX" \
  "    es.addEventListener('announcement', () => {
      refresh();
    });" \
  "    es.addEventListener('announcement', () => {
      // The push is not acted on.
    });" \
  "H"; then
  check "H: the stream pushes no refresh"
fi

# ---------------------------------------------------------------------------
# I — the Inbox page's refresh event is ignored.
# ---------------------------------------------------------------------------
if replace_in "$CTX" \
  "    const onRefresh = () => refresh();
    window.addEventListener('trustcal:refresh-unread', onRefresh);
    return () => {
      window.removeEventListener('trustcal:refresh-unread', onRefresh);
    };" \
  "    return undefined;" \
  "I"; then
  check "I: the Inbox page's refresh event is ignored"
fi

# ---------------------------------------------------------------------------
# J — the context opens two streams.
#
# One stream, one owner. The bell used to open its own.
# ---------------------------------------------------------------------------
if replace_in "$CTX" \
  "    try {
      es = new EventSource('/api/notifications/stream');
    } catch {" \
  "    try {
      es = new EventSource('/api/notifications/stream');
      new EventSource('/api/notifications/stream');
    } catch {" \
  "J"; then
  check "J: the context opens two streams"
fi

restore

# The tree must be exactly as it was found. The check runs before the
# backups are removed.
if ! cmp -s "$BACKUP_CTX" "$CTX" ||
  ! cmp -s "$BACKUP_BELL" "$BELL" ||
  ! cmp -s "$BACKUP_SIDEBAR" "$SIDEBAR"; then
  echo
  echo "FAILED — the script did not restore the tree."
  exit 1
fi

rm -f "$BACKUP_CTX" "$BACKUP_BELL" "$BACKUP_SIDEBAR"

echo
echo "Done."
