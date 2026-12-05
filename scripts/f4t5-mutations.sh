#!/usr/bin/env bash
# F4-T5 mutation checks.
#
# Each mutation puts back one of the dead paths the task removed, or
# breaks one property the test claims. The test suite must FAIL for
# every one of them; a mutation the suite still passes is a hole in the
# suite.
#
# **The anchors are files, not arguments.** A shell argument cannot
# carry a backtick, a `$`, or a newline without quoting, and a
# mis-quoted anchor is a mutation that cannot be applied — which the
# script would report as "not detected" and blame on the test suite.
# Every anchor here is written by a quoted heredoc, so the shell
# expands nothing and the bytes are exactly what is written.
#
# **A mutation that does not compile is NOT a detected mutation.** The
# compiler failing says nothing about the test suite: the tests never
# ran. Such a mutation is reported as invalid — a defect in the
# mutation script, not a defect in the code.
#
# The one exception is a mutation that *deletes* a file. There the
# test fails for a structural reason (the file is gone), which is the
# defect being restored, so it is a legitimate detection. It is
# reported as detected.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

APP="client/src/App.tsx"
CHAT_COMPOSER="client/src/components/chat/ChatComposer.tsx"
GENERAL_TAB="client/src/pages/practice/GeneralTab.tsx"
GLOBAL_CSS="client/src/styles/global.css"
MANIFEST="package.json"
PUKU="PUKU.md"
DEAD_COMPOSER="client/src/components/chat/Composer.tsx"

FILES=("$APP" "$CHAT_COMPOSER" "$GENERAL_TAB" "$GLOBAL_CSS" "$MANIFEST" "$PUKU")

BACKUP_DIR="$(mktemp -d)"
TEST_LOG="$(mktemp)"
TYPECHECK_LOG="$(mktemp)"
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
  # The deleted composer is restored separately because it does not
  # exist in the backup set — it is recreated when a mutation puts it
  # back, and removed when the mutation is undone.
  rm -f "$DEAD_COMPOSER"
}
trap 'restore; rm -rf "$BACKUP_DIR" "$ANCHOR_DIR"; rm -f "$TEST_LOG" "$TYPECHECK_LOG"' EXIT

for f in "${FILES[@]}"; do
  cp "$f" "$BACKUP_DIR/$(backup_key "$f")"
done

# The client suite. Only the dead-code file is run: the mutation
# touches client source, so the whole suite would be slower without
# detecting more.
run_tests() {
  npx vitest run tests/client/deadCode.test.ts >"$TEST_LOG" 2>&1
  return $?
}

# The typecheck. A mutation that breaks the typecheck is invalid, not
# detected — the tests never ran.
run_typecheck() {
  npx tsc --noEmit >"$TYPECHECK_LOG" 2>&1
  return $?
}

failures=0
invalid=0

# check <name> <file> <from-file> <to-file>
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

  # A mutation that breaks the build is invalid, not detected.
  if ! run_typecheck; then
    echo "INVALID       — $name (the mutation does not compile)"
    invalid=$((invalid + 1))
    restore
    return
  fi

  run_tests
  local rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "NOT DETECTED — $name"
    failures=$((failures + 1))
  else
    local failed
    failed=$(grep -cE "^\s*(×|✗)" "$TEST_LOG")
    if [ "$failed" -eq 0 ]; then
      failed=$(grep -c "AssertionError" "$TEST_LOG")
    fi
    echo "detected     — $name ($failed test(s) failed)"
  fi
  restore
}

# check_append <name> <file> <append-file>
#
# Appends text to the end of a file. Used where the anchor would have
# to sit at the very end of the file, which cannot match because the
# file's last line carries no trailing newline.
check_append() {
  local name="$1"
  local file="$2"
  local append_file="$3"

  restore

  FILE="$file" APPEND_FILE="$append_file" python3 - <<'PY'
import os
path = os.environ['FILE']
with open(os.environ['APPEND_FILE'], 'rb') as fh:
    extra = fh.read().decode('utf-8')
with open(path, 'a', encoding='utf-8') as fh:
    fh.write(extra)
PY
  if [ $? -ne 0 ]; then
    echo "SETUP FAILED — the mutation could not be applied: $name"
    invalid=$((invalid + 1))
    restore
    return
  fi

  if ! run_typecheck; then
    echo "INVALID       — $name (the mutation does not compile)"
    invalid=$((invalid + 1))
    restore
    return
  fi

  run_tests
  local rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "NOT DETECTED — $name"
    failures=$((failures + 1))
  else
    local failed
    failed=$(grep -cE "^\s*(×|✗)" "$TEST_LOG")
    if [ "$failed" -eq 0 ]; then
      failed=$(grep -c "AssertionError" "$TEST_LOG")
    fi
    echo "detected     — $name ($failed test(s) failed)"
  fi
  restore
}

echo "=== F4-T5 mutation checks ==="

# A. The defect comes back: the superseded composer file is restored.
#
#    This is the primary defect. A runtime test cannot see it — a
#    component nobody imports renders nothing and throws nothing — so
#    the test reads the source tree. Restoring the file must make the
#    suite fail.
cat >"$ANCHOR_DIR/a.from" <<'EOF'
EOF
: >"$ANCHOR_DIR/a.empty"
cat >"$DEAD_COMPOSER" <<'EOF'
/**
 * The superseded composer. F4-T5 removed this file; the mutation
 * puts it back to prove the test detects its return.
 */
export function Composer() {
  return null;
}
EOF
run_tests
if [ $? -eq 0 ]; then
  echo "NOT DETECTED — A: the superseded composer file comes back"
  failures=$((failures + 1))
else
  echo "detected     — A: the superseded composer file comes back"
fi
restore

# B. The composer alias that re-exported the surviving composer under
#    the dead file's historical name comes back.
cat >"$ANCHOR_DIR/b.append" <<'EOF'

/** Back-compat: Composer is the historical name. */
export { ChatComposer as Composer };
EOF
check_append "B: the composer alias comes back" "$CHAT_COMPOSER" \
  "$ANCHOR_DIR/b.append"

# C. The unreachable forbidden branch comes back — a state that is
#    only ever set to null, with a branch that renders it.
cat >"$ANCHOR_DIR/c.from" <<'EOF'
  const [resources, setResources] = useState<Resource[]>([]);
EOF
cat >"$ANCHOR_DIR/c.to" <<'EOF'
  const [resources, setResources] = useState<Resource[]>([]);
  const [forbidden, setForbidden] = useState<string | null>(null);
  void setForbidden;
EOF
check "C: the forbidden state comes back" "$APP" \
  "$ANCHOR_DIR/c.from" "$ANCHOR_DIR/c.to"

# D. The practice page reads a token that no stylesheet defines.
cat >"$ANCHOR_DIR/d.from" <<'EOF'
  const iconColor = ungraded ? 'var(--text-secondary)' : correct ? 'var(--accent)' : 'var(--danger)';
EOF
cat >"$ANCHOR_DIR/d.to" <<'EOF'
  const iconColor = ungraded ? 'var(--text-subtle)' : correct ? 'var(--accent)' : 'var(--danger)';
EOF
check "D: the practice page reads the undefined token" "$GENERAL_TAB" \
  "$ANCHOR_DIR/d.from" "$ANCHOR_DIR/d.to"

# E. The stylesheet reads a token that no stylesheet defines.
cat >"$ANCHOR_DIR/e.from" <<'EOF'
  color: var(--text-secondary);
EOF
cat >"$ANCHOR_DIR/e.to" <<'EOF'
  color: var(--text-subtle, var(--text-secondary));
EOF
check "E: the stylesheet reads the undefined token" "$GLOBAL_CSS" \
  "$ANCHOR_DIR/e.from" "$ANCHOR_DIR/e.to"

# F. A colour token that no stylesheet defines comes back into use.
#
#    This is the `--text` defect: 23 sites read `var(--text)`, and no
#    stylesheet declared `--text`, so every one of those declarations
#    resolved to nothing. The mutation restores the broken form at one
#    site; the test must notice that a required token is undefined.
cat >"$ANCHOR_DIR/f.from" <<'EOF'
  color: var(--text-primary);
EOF
cat >"$ANCHOR_DIR/f.to" <<'EOF'
  color: var(--text);
EOF
check "F: a required colour token is undefined" "$GLOBAL_CSS" \
  "$ANCHOR_DIR/f.from" "$ANCHOR_DIR/f.to"

# G. The unused runtime dependency comes back into the manifest.
cat >"$ANCHOR_DIR/g.from" <<'EOF'
    "cookie-parser": "^1.4.7",
EOF
cat >"$ANCHOR_DIR/g.to" <<'EOF'
    "agent-browser": "^0.38.1",
    "cookie-parser": "^1.4.7",
EOF
check "G: the unused runtime dependency comes back" "$MANIFEST" \
  "$ANCHOR_DIR/g.from" "$ANCHOR_DIR/g.to"

# H. The project guidance names a directory that does not exist.
cat >"$ANCHOR_DIR/h.from" <<'EOF'
- `server/chat/repository.ts` — retrieval-augmented generation pipeline (embeddings, cosine, context assembly); the fallback embedding path is `server/utils/embeddingFallback.ts`
EOF
cat >"$ANCHOR_DIR/h.to" <<'EOF'
- `server/rag/` — retrieval-augmented generation pipeline (embeddings, cosine, context assembly)
EOF
check "H: the guidance names a directory that does not exist" "$PUKU" \
  "$ANCHOR_DIR/h.from" "$ANCHOR_DIR/h.to"

# I. The empty server directory comes back, and the guidance names it.
cat >"$ANCHOR_DIR/i.from" <<'EOF'
- `server/chat/repository.ts` — retrieval-augmented generation pipeline (embeddings, cosine, context assembly); the fallback embedding path is `server/utils/embeddingFallback.ts`
EOF
cat >"$ANCHOR_DIR/i.to" <<'EOF'
- `server/rag/` — retrieval-augmented generation pipeline (embeddings, cosine, context assembly)
EOF
mkdir -p server/rag
PUKU="$PUKU" FROM_FILE="$ANCHOR_DIR/i.from" TO_FILE="$ANCHOR_DIR/i.to" python3 - <<'PY'
import os
path = os.environ['PUKU']
with open(os.environ['FROM_FILE'], 'rb') as fh:
    frm = fh.read().decode('utf-8')
with open(os.environ['TO_FILE'], 'rb') as fh:
    to = fh.read().decode('utf-8')
src = open(path, encoding='utf-8').read()
assert frm in src, 'anchor missing'
open(path, 'w', encoding='utf-8').write(src.replace(frm, to, 1))
PY
run_tests
if [ $? -eq 0 ]; then
  echo "NOT DETECTED — I: the empty server directory comes back"
  failures=$((failures + 1))
else
  echo "detected     — I: the empty server directory comes back"
fi
restore
rmdir server/rag 2>/dev/null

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
if [ -e "$DEAD_COMPOSER" ]; then
  echo "RESTORE FAILED — $DEAD_COMPOSER was not removed"
  exit 1
fi
echo "all sources restored"

if [ "$failures" -gt 0 ] || [ "$invalid" -gt 0 ]; then
  exit 1
fi
echo "all mutations detected"
