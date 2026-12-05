#!/usr/bin/env bash
# F3-T10 mutation checks.
#
# Each mutation breaks one property of the backup and restore. The
# test suite must FAIL for every one of them; a mutation that the
# suite still passes is a hole in the suite.
#
# The source files are restored after every mutation, and the run
# verifies at the end that every one of them is exactly as it was
# found.

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

FORMAT="server/backup/format.ts"
BACKUP="server/backup/backup.ts"
RESTORE="server/backup/restore.ts"
SCRIPT="scripts/restore.ts"

FILES=("$FORMAT" "$BACKUP" "$RESTORE" "$SCRIPT")

BACKUP_DIR="$(mktemp -d)"
TEST_LOG="$(mktemp)"
BUILD_LOG="$(mktemp)"

# The key a file is stored under in the backup directory.
#
# It is the path with the separators replaced, NOT the basename. The
# basename is not unique here: `server/backup/restore.ts` and
# `scripts/restore.ts` share one, and a backup keyed by basename
# stores the second over the first — so the restore step copies one
# file over both, and the tree is left with the wrong content in two
# places. The script's own restore must not be able to do the damage
# it is checking for.
backup_key() {
  printf '%s' "$1" | tr '/' '_'
}

restore() {
  for f in "${FILES[@]}"; do
    cp "$BACKUP_DIR/$(backup_key "$f")" "$f"
  done
}
trap 'restore; rm -rf "$BACKUP_DIR"; rm -f "$TEST_LOG" "$BUILD_LOG"' EXIT

for f in "${FILES[@]}"; do
  cp "$f" "$BACKUP_DIR/$(backup_key "$f")"
done

run_tests() {
  npm run build >"$BUILD_LOG" 2>&1 || {
    echo "BUILD FAILED"
    tail -5 "$BUILD_LOG"
    return 2
  }
  node --test dist/server/tests/reliability.backup.test.js >"$TEST_LOG" 2>&1
  return $?
}

failures=0
invalid=0

# check <name> <file> <from> <to>
#
# The anchors are written to temporary files and read back as bytes,
# then decoded as UTF-8. Passing them through the environment and
# decoding with `unicode_escape` mangles any non-ASCII character in
# them — an em dash in a comment becomes mojibake, and the anchor no
# longer matches the file it was taken from. A mutation script that
# cannot apply its mutation reports a false result.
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
  local from="$3"
  local to="$4"

  restore
  if ! grep -qF -- "$from" "$file"; then
    echo "SETUP FAILED — anchor not found: $name"
    echo "  anchor: $from"
    invalid=$((invalid + 1))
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

echo "=== F3-T10 mutation checks ==="

# A. The backup does not report where it went, so nobody knows which
#    file to restore.
check "A: the backup does not report its path" "$BACKUP" \
  "  return { path: path.resolve(params.destination), document, rowCount };" \
  "  return { path: '', document, rowCount };"

# B. The backup writes no file at all.
check "B: the backup writes no file" "$BACKUP" \
  "  fs.writeFileSync(temporary, text, 'utf-8');" \
  "  // the backup writes no file"

# C. The backup writes straight to its own name, so an interrupted
#    backup leaves a half-written file that looks like a backup.
check "C: the backup is not written atomically" "$BACKUP" \
  "  const temporary = \`\${params.destination}.partial\`;" \
  "  const temporary = params.destination;"

# D. The restore does not empty a table before refilling it, so the
#    old rows and the new rows are mixed together.
check "D: the restore does not empty the table first" "$RESTORE" \
  "    steps.push({ text: truncateStatement(table.name) });" \
  "    steps.push({ text: 'SELECT 1' });"

# E. The restore writes the rows before it empties the table.
check "E: the restore writes the rows before emptying the table" "$RESTORE" \
  "    steps.push({ text: truncateStatement(table.name) });

    for (const row of table.rows) {" \
  "    for (const row of table.rows) {"

# F. The restore names no target, so an operator cannot tell what is
#    about to be overwritten.
check "F: the restore names no target" "$SCRIPT" \
  "  write(describeRestoreTarget(document, file));" \
  "  write('');"

# G. The restore command writes before it describes.
check "G: the restore writes before it describes" "$SCRIPT" \
  "  write(describeRestoreTarget(document, file));

  const result = await restoreBackup({" \
  "  const result = await restoreBackup({"

# H. A file with the wrong format marker is accepted, so a restore
#    reads a document it does not understand.
check "H: a file with the wrong format marker is accepted" "$FORMAT" \
  "  if (doc.format !== BACKUP_FORMAT) {" \
  "  if (doc.format === BACKUP_FORMAT) {"

# I. A file with an unknown version is accepted, so a restore reads a
#    document whose shape it does not know.
check "I: a file with an unknown version is accepted" "$FORMAT" \
  "  if (doc.version !== BACKUP_VERSION) {" \
  "  if (doc.version === BACKUP_VERSION) {"

# J. A document that is not JSON is accepted.
check "J: a document that is not JSON is accepted" "$FORMAT" \
  "      'the text is not valid JSON'," \
  "      'the text is fine',"

# K. The identifier is not quoted, so a table name is interpreted as
#    SQL rather than as a name.
check "K: the identifier is not quoted" "$FORMAT" \
  "  return \`\"\${name.replace(/\"/g, '\"\"')}\"\`;" \
  "  return name;"

# L. A table that does not exist fails the whole backup, so one
#    missing table loses every other table's data too.
check "L: a missing table fails the whole backup" "$BACKUP" \
  "      if (isMissingTable(message)) {" \
  "      if (message.length >= 0) {"

# M. The backup reads the migration tracking table, which belongs to
#    the schema rather than to the data.
check "M: the backup reads the migration tracking table" "$BACKUP" \
  "  return BACKUP_TABLES.filter((t) => !SKIPPED_TABLES.includes(t));" \
  "  return [...BACKUP_TABLES, 'schema_migrations'];"

# N. The truncate does not cascade, so a table that references another
#    cannot be emptied on its own.
check "N: the truncate does not cascade" "$FORMAT" \
  "  return \`TRUNCATE TABLE \${quoteIdentifier(table)} CASCADE\`;" \
  "  return \`TRUNCATE TABLE \${quoteIdentifier(table)}\`;"

# O. The insert names no columns, so the values land in whatever
#    columns the table happens to have.
check "O: the insert names no columns" "$FORMAT" \
  "  const cols = columns.map(quoteIdentifier).join(', ');" \
  "  const cols = '';"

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
