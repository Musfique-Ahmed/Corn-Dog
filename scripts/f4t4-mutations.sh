#!/usr/bin/env bash
# F4-T4 mutation checks.
#
# Each mutation breaks one property of the source-kind work, or puts
# back the defect the task removed. The test suites must FAIL for
# every one of them; a mutation the suites still pass is a hole in
# them.
#
# **The anchors are files, not arguments.** A shell argument cannot
# carry a backtick, a `$`, or a newline without quoting, and a
# mis-quoted anchor is a mutation that cannot be applied — which the
# script would report as "not detected" and blame on the test suite.
# Every anchor here is written by a quoted heredoc, so the shell
# expands nothing and the bytes are exactly what is written.
#
# **A mutation that does not compile is INVALID, not detected.** The
# compiler failing means the tests never ran.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

CONFIDENCE="server/chat/confidence.ts"
REPOSITORY="server/chat/repository.ts"
SERVICE="server/chat/service.ts"
SHARED_TYPES="shared/types.ts"
CLIENT_KIND="client/src/components/chat/sourceKind.ts"
MIGRATION="db/migrations/017_source_kind.sql"

FILES=("$CONFIDENCE" "$REPOSITORY" "$SERVICE" "$SHARED_TYPES" "$CLIENT_KIND" "$MIGRATION")

BACKUP_DIR="$(mktemp -d)"
SERVER_LOG="$(mktemp)"
CLIENT_LOG="$(mktemp)"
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
trap 'restore; rm -rf "$BACKUP_DIR" "$ANCHOR_DIR"; rm -f "$SERVER_LOG" "$CLIENT_LOG" "$BUILD_LOG"' EXIT

for f in "${FILES[@]}"; do
  cp "$f" "$BACKUP_DIR/$(backup_key "$f")"
done

# The server suite for this task.
run_server_tests() {
  npm run build >"$BUILD_LOG" 2>&1 || return 2
  node --test dist/server/tests/sourceKind.test.js >"$SERVER_LOG" 2>&1
  return $?
}

# The client suite for this task.
run_client_tests() {
  npx vitest run tests/client/sourceKind.test.tsx >"$CLIENT_LOG" 2>&1
  return $?
}

failures=0
invalid=0

# check <name> <file> <from-file> <to-file> [server|client|both]
#
# The last argument names which suite must fail. The default is both.
check() {
  local name="$1"
  local file="$2"
  local from_file="$3"
  local to_file="$4"
  local which="${5:-both}"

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

  local detected=0
  local detail=""

  if [ "$which" = "server" ] || [ "$which" = "both" ]; then
    run_server_tests
    local rc=$?
    if [ "$rc" -eq 2 ]; then
      echo "INVALID       — $name (the mutation does not compile)"
      invalid=$((invalid + 1))
      restore
      return
    fi
    if [ "$rc" -ne 0 ]; then
      detected=1
      detail="server"
    fi
  fi

  if [ "$which" = "client" ] || [ "$which" = "both" ]; then
    run_client_tests
    local rc=$?
    if [ "$rc" -ne 0 ]; then
      detected=1
      detail="${detail:+$detail,}client"
    fi
  fi

  if [ "$detected" -eq 1 ]; then
    echo "detected     — $name ($detail failed)"
  else
    echo "NOT DETECTED — $name"
    failures=$((failures + 1))
  fi
  restore
}

echo "=== F4-T4 mutation checks ==="

# A. The defect comes back: every source is a direct quote, whatever
#    the answer says.
cat >"$ANCHOR_DIR/a.from" <<'EOF'
export function classifySourceKind(args: {
  answer: string;
  excerpt: string;
  wasCited: boolean;
}): SourceKind {
  const { answer, excerpt, wasCited } = args;
EOF
cat >"$ANCHOR_DIR/a.to" <<'EOF'
export function classifySourceKind(args: {
  answer: string;
  excerpt: string;
  wasCited: boolean;
}): SourceKind {
  const { answer, excerpt, wasCited } = args;
  void answer;
  void excerpt;
  void wasCited;
  return 'direct';
EOF
check "A: every source is a direct quote" "$CONFIDENCE" \
  "$ANCHOR_DIR/a.from" "$ANCHOR_DIR/a.to" server

# B. The classification ignores whether the source was cited, so a
#    source surfaced as context is labelled as support.
cat >"$ANCHOR_DIR/b.from" <<'EOF'
  // Not cited: the source is context, not support for a claim.
  if (!wasCited) return 'secondary';
EOF
cat >"$ANCHOR_DIR/b.to" <<'EOF'
  // Not cited: the source is context, not support for a claim.
EOF
check "B: an uncited source is not marked secondary" "$CONFIDENCE" \
  "$ANCHOR_DIR/b.from" "$ANCHOR_DIR/b.to" server

# C. A short coincidence is enough to call it a quotation, so a
#    paraphrase that shares a few words is labelled a direct quote.
cat >"$ANCHOR_DIR/c.from" <<'EOF'
const MIN_QUOTED_RUN = 24;
EOF
cat >"$ANCHOR_DIR/c.to" <<'EOF'
const MIN_QUOTED_RUN = 3;
EOF
check "C: a short coincidence counts as a quotation" "$CONFIDENCE" \
  "$ANCHOR_DIR/c.from" "$ANCHOR_DIR/c.to" server

# D. The comparison is case- and whitespace-sensitive, so a quotation
#    that changed case or spanned a line break is missed.
cat >"$ANCHOR_DIR/d.from" <<'EOF'
function normalizeForQuotation(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}
EOF
cat >"$ANCHOR_DIR/d.to" <<'EOF'
function normalizeForQuotation(text: string): string {
  return text.trim();
}
EOF
check "D: the comparison is case- and whitespace-sensitive" "$CONFIDENCE" \
  "$ANCHOR_DIR/d.from" "$ANCHOR_DIR/d.to" server

# E. The write path stops recording the kind.
cat >"$ANCHOR_DIR/e.from" <<'EOF'
        // F4-T4 — the kind is recorded with the attribution. A record
        // written without one is a direct quote: that is what the
        // pipeline produced before the kind existed.
        s.source_kind ?? 'direct',
EOF
cat >"$ANCHOR_DIR/e.to" <<'EOF'
        'direct',
EOF
check "E: the write path stops recording the kind" "$REPOSITORY" \
  "$ANCHOR_DIR/e.from" "$ANCHOR_DIR/e.to" server

# F. The read path stops returning the kind.
cat >"$ANCHOR_DIR/f.from" <<'EOF'
    // F4-T4 — the kind comes back with the attribution. A row
    // written before the column existed reads as `direct`, which is
    // what it was.
    source_kind: (r.source_kind ?? 'direct') as SourceAttribution['source_kind'],
EOF
cat >"$ANCHOR_DIR/f.to" <<'EOF'
EOF
check "F: the read path stops returning the kind" "$REPOSITORY" \
  "$ANCHOR_DIR/f.from" "$ANCHOR_DIR/f.to" server

# G. The answer path stops classifying.
cat >"$ANCHOR_DIR/g.from" <<'EOF'
      source_kind: classifySourceKind({
        answer: full,
        excerpt: trimExcerpt(r.content),
        wasCited: citedSet.has(idx + 1),
      }),
EOF
cat >"$ANCHOR_DIR/g.to" <<'EOF'
      source_kind: 'direct' as const,
EOF
check "G: the answer path stops classifying" "$SERVICE" \
  "$ANCHOR_DIR/g.from" "$ANCHOR_DIR/g.to" server

# H. The shared type's `SourceKind` union stops naming the kinds the
#    chip knows about, so the field is declared but no kind the server
#    writes can be read back.
#
#    Removing the field outright would not compile — the client and
#    the server both read it — and changing the union's *values* does
#    not compile either, because the server returns those very
#    literals. So the mutation removes the union's name and inlines a
#    widened one: the server still compiles (its literals are members
#    of the widened union), the client still compiles, and the
#    declared type no longer *is* the four kinds.
cat >"$ANCHOR_DIR/h.from" <<'EOF'
export type SourceKind = 'direct' | 'paraphrase' | 'synthesis' | 'secondary';
EOF
cat >"$ANCHOR_DIR/h.to" <<'EOF'
export type SourceKind = 'direct' | 'paraphrase' | 'synthesis' | 'secondary' | 'unknown';
EOF
check "H: the shared type's union widens past the chip's kinds" "$SHARED_TYPES" \
  "$ANCHOR_DIR/h.from" "$ANCHOR_DIR/h.to" both

# I. The client goes back to reading the kind through a cast — the
#    shape the task removed.
cat >"$ANCHOR_DIR/i.from" <<'EOF'
  const kind = s.source_kind;
EOF
cat >"$ANCHOR_DIR/i.to" <<'EOF'
  const kind = (s as unknown as { source_kind?: string }).source_kind as
    | SourceKind
    | undefined;
EOF
check "I: the client reads the kind through a cast again" "$CLIENT_KIND" \
  "$ANCHOR_DIR/i.from" "$ANCHOR_DIR/i.to" both

# J. The migration stops defaulting the column, so an existing row
#    would have no kind and the read path's fallback would be the only
#    thing keeping it consistent.
cat >"$ANCHOR_DIR/j.from" <<'EOF'
  ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'direct';
EOF
cat >"$ANCHOR_DIR/j.to" <<'EOF'
  ADD COLUMN IF NOT EXISTS source_kind TEXT;
EOF
check "J: the migration stops defaulting the column" "$MIGRATION" \
  "$ANCHOR_DIR/j.from" "$ANCHOR_DIR/j.to" server

# K. The migration stops constraining the values, so a typo could be
#    written into the column.
cat >"$ANCHOR_DIR/k.from" <<'EOF'
      CHECK (source_kind IN ('direct', 'paraphrase', 'synthesis', 'secondary'));
EOF
cat >"$ANCHOR_DIR/k.to" <<'EOF'
      CHECK (source_kind IS NOT NULL);
EOF
check "K: the migration stops constraining the values" "$MIGRATION" \
  "$ANCHOR_DIR/k.from" "$ANCHOR_DIR/k.to" server

# L. The migration carries transaction control again, which would end
#    the runner's transaction early and orphan the tracking insert.
cat >"$ANCHOR_DIR/l.from" <<'EOF'
ALTER TABLE sources_used
  ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'direct';
EOF
cat >"$ANCHOR_DIR/l.to" <<'EOF'
BEGIN;
ALTER TABLE sources_used
  ADD COLUMN IF NOT EXISTS source_kind TEXT NOT NULL DEFAULT 'direct';
COMMIT;
EOF
check "L: the migration carries transaction control" "$MIGRATION" \
  "$ANCHOR_DIR/l.from" "$ANCHOR_DIR/l.to" server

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
