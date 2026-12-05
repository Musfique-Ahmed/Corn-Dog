#!/usr/bin/env bash
#
# F4-T14 — the mutation checks for the YouTube video id.
#
# Each mutation reverts one part of the change and re-runs the suites
# that cover it. The outcomes are:
#
#   DETECTED       the suite failed — the test sees the defect
#   NOT DETECTED   the suite passed — a hole in the suite
#   INVALID        the mutation did not compile — the tests never ran,
#                  so the run proves nothing
#   SETUP FAILED   the mutation could not be applied
#
# A mutation must reproduce the *defect*, not merely touch the code near
# it. The original defect was **an unconstrained video id reaching the
# embed path**: the submitted URL's id was taken as-is, and it was
# interpolated into the iframe's `src` and into the watch-page URL the
# server fetched. Restoring that reproduces it exactly.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER="$ROOT/server/resources/ingest.ts"
ROUTES="$ROOT/server/routes/resources.ts"
CLIENT="$ROOT/client/src/components/viewer/YouTubeEmbed.tsx"
SHARED="$ROOT/shared/types.ts"

BACKUP_SERVER="$(mktemp -t f4t14-server.XXXXXX)"
BACKUP_ROUTES="$(mktemp -t f4t14-routes.XXXXXX)"
BACKUP_CLIENT="$(mktemp -t f4t14-client.XXXXXX)"
BACKUP_SHARED="$(mktemp -t f4t14-shared.XXXXXX)"

cp "$SERVER" "$BACKUP_SERVER"
cp "$ROUTES" "$BACKUP_ROUTES"
cp "$CLIENT" "$BACKUP_CLIENT"
cp "$SHARED" "$BACKUP_SHARED"

restore() {
  cp "$BACKUP_SERVER" "$SERVER"
  cp "$BACKUP_ROUTES" "$ROUTES"
  cp "$BACKUP_CLIENT" "$CLIENT"
  cp "$BACKUP_SHARED" "$SHARED"
}

# check <name> <suite> — run a suite and classify the outcome.
#
# `suite` is "server" or "client".
#
# A transform failure is reported as INVALID, not DETECTED: the tests
# never ran, so the run proves nothing about the defect.
check() {
  local name="$1"
  local suite="$2"
  local out code
  if [ "$suite" = "client" ]; then
    out="$(cd "$ROOT" && npx vitest run tests/client/youtubeId.test.tsx 2>&1)"
  else
    out="$(cd "$ROOT" && npm test --silent 2>&1)"
  fi
  code=$?

  if printf '%s' "$out" | grep -qE "error TS|ERROR: Unexpected|Failed to parse|SyntaxError|Transform failed"; then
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

# replace_all_in <file> <old> <new> <name> — replaces every occurrence.
#
# Used where the anchor legitimately appears more than once and every
# occurrence is part of the defect.
replace_all_in() {
  local file="$1" old="$2" new="$3" name="$4"
  if ! python3 - "$file" "$old" "$new" <<'PY'
import sys
path, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, 'r', encoding='utf-8') as fh:
    src = fh.read()
if old not in src:
    sys.exit(1)
src = src.replace(old, new)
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

echo "F4-T14 — YouTube video-id mutations"
echo

# ---------------------------------------------------------------------------
# A — the shared rule accepts any string.
#
# The defect, restored in full: nothing constrains the id's shape, so
# `../../evil` and `"onload="alert(1)` are both accepted as video ids.
# ---------------------------------------------------------------------------
if replace_in "$SHARED" \
  "export function isYouTubeVideoId(value: unknown): value is string {
  return typeof value === 'string' && YOUTUBE_ID_PATTERN.test(value);
}" \
  "export function isYouTubeVideoId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}" \
  "A"; then
  check "A: the shared rule accepts any string" server
fi

# ---------------------------------------------------------------------------
# B — the server's parser accepts any id.
#
# The server is the boundary: an id that reaches the watch-page fetch
# URL is a path segment in a URL the server opens.
# ---------------------------------------------------------------------------
if replace_in "$SERVER" \
  "  if (!id) return null;
  return isYouTubeVideoId(id) ? id : null;" \
  "  if (!id) return null;
  return id;" \
  "B"; then
  check "B: the server's parser accepts any id" server
fi

# ---------------------------------------------------------------------------
# C — the client's parser accepts any id.
#
# The client is the second boundary: the id it accepts is interpolated
# into the iframe's `src`.
# ---------------------------------------------------------------------------
if replace_in "$CLIENT" \
  "  if (!id || !isYouTubeVideoId(id)) return null;
  return id;" \
  "  if (!id) return null;
  return id;" \
  "C"; then
  check "C: the client's parser accepts any id" client
fi

# ---------------------------------------------------------------------------
# D — the route stops checking the id.
#
# The route is where the submission is refused. Without the check, a
# malformed URL is stored verbatim and reaches both boundaries later.
# ---------------------------------------------------------------------------
if replace_in "$ROUTES" \
  "    const videoId = parseYouTubeVideoId(url);
    if (!videoId) {" \
  "    const videoId = parseYouTubeVideoId(url) ?? 'dQw4w9WgXcQ';
    if (!videoId) {" \
  "D"; then
  check "D: the route stops checking the id" server
fi

# ---------------------------------------------------------------------------
# E — the route stores the submitted URL rather than the canonical one.
#
# The stored value is what the client later reads. Storing the raw
# submission means the extra query parameters and the fragment ride
# along into the value the client parses.
# ---------------------------------------------------------------------------
if replace_in "$ROUTES" \
  "      source_url: canonicalUrl," \
  "      source_url: url," \
  "E"; then
  check "E: the route stores the submitted URL" server
fi

# ---------------------------------------------------------------------------
# F — the client's host check accepts any host containing youtube.com.
#
# The old check was `hostname.includes('youtube.com')`, which
# `evil-youtube.com` satisfies. This restores it.
# ---------------------------------------------------------------------------
if replace_in "$CLIENT" \
  "  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let id: string | null = null;
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    id = u.searchParams.get('v');
  } else if (host === 'youtu.be') {
    id = u.pathname.slice(1).split('/')[0] || null;
  }" \
  "  let id: string | null = null;
  if (u.hostname.includes('youtube.com')) {
    id = u.searchParams.get('v');
  } else if (u.hostname === 'youtu.be') {
    id = u.pathname.slice(1).split('/')[0] || null;
  }" \
  "F"; then
  check "F: the client's host check accepts any youtube.com host" client
fi

# ---------------------------------------------------------------------------
# G — the server's host check accepts any host containing youtube.com.
# ---------------------------------------------------------------------------
if replace_in "$SERVER" \
  "  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let id: string | null = null;
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    id = u.searchParams.get('v');
  } else if (host === 'youtu.be') {
    id = u.pathname.slice(1).split('/')[0] || null;
  }" \
  "  let id: string | null = null;
  if (u.hostname.includes('youtube.com')) {
    id = u.searchParams.get('v');
  } else if (u.hostname === 'youtu.be') {
    id = u.pathname.slice(1).split('/')[0] || null;
  }" \
  "G"; then
  check "G: the server's host check accepts any youtube.com host" server
fi

# ---------------------------------------------------------------------------
# H — the shared rule accepts a longer id.
#
# YouTube's ids are exactly eleven characters. A rule that accepts
# twelve is looser than the shape it claims to enforce, and a path
# segment of twelve characters is still a path segment.
# ---------------------------------------------------------------------------
if replace_in "$SHARED" \
  "export const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;" \
  "export const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;" \
  "H"; then
  check "H: the shared rule accepts an over-long id" server
fi

# ---------------------------------------------------------------------------
# The tree must be exactly as it was found.
# ---------------------------------------------------------------------------
echo
for pair in "$SERVER:$BACKUP_SERVER" "$ROUTES:$BACKUP_ROUTES" \
            "$CLIENT:$BACKUP_CLIENT" "$SHARED:$BACKUP_SHARED"; do
  file="${pair%%:*}"
  backup="${pair##*:}"
  if cmp -s "$file" "$backup"; then
    echo "TREE CLEAN    ${file#"$ROOT"/}"
  else
    echo "TREE DIRTY    ${file#"$ROOT"/}"
  fi
done
