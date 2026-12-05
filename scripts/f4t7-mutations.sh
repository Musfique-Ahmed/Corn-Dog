#!/usr/bin/env bash
#
# F4-T7 — the mutation checks for the keyboard-reachable upload control
# and the settings page cleanup.
#
# Each mutation reverts one part of the correction and re-runs the
# client suite. The outcomes are:
#
#   DETECTED       the suite failed — the test sees the defect
#   NOT DETECTED   the suite passed — a hole in the suite
#   INVALID        the mutation did not compile — the tests never ran,
#                  so the run proves nothing
#   SETUP FAILED   the mutation could not be applied
#
# A mutation must reproduce the *defect*, not merely touch the code near
# it. Replacing the drop zone's `<button>` with a `div` carrying
# `role="button"` and `tabIndex={0}` reproduces the original defect —
# it is focusable but does not activate on Enter or Space, because
# that behaviour has to be hand-written.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UPLOAD="$ROOT/client/src/components/upload/UploadModal.tsx"
SETTINGS="$ROOT/client/src/pages/SettingsPage.tsx"
BACKUP_UPLOAD="$(mktemp -t f4t7-upload.XXXXXX)"
BACKUP_SETTINGS="$(mktemp -t f4t7-settings.XXXXXX)"

cp "$UPLOAD" "$BACKUP_UPLOAD"
cp "$SETTINGS" "$BACKUP_SETTINGS"

restore() {
  cp "$BACKUP_UPLOAD" "$UPLOAD"
  cp "$BACKUP_SETTINGS" "$SETTINGS"
}

# check <name> <suite> — run the suite and classify the outcome.
#
# A transform failure is reported as INVALID, not DETECTED: the tests
# never ran, so the run proves nothing about the defect.
check() {
  local name="$1" suite="$2"
  local out code
  out="$(cd "$ROOT" && npx vitest run "$suite" 2>&1)"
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

# revert_drop_zone <name> <opening> — turn the drop zone back into a
# `div`, with the given opening tag.
revert_drop_zone() {
  local name="$1" opening="$2"
  replace_in "$UPLOAD" \
    '          <button
            type="button"
            onDragOver={(e) => e.preventDefault()}' \
    "$opening" \
    "$name" || return 1
  replace_in "$UPLOAD" \
    '          </button>
          {/*
            The picker was `display: none`' \
    '          </div>
          {/*
            The picker was `display: none`' \
    "$name-closing" || return 1
  # The button's own reset styles are gone with the button.
  replace_in "$UPLOAD" \
    '              cursor: '"'"'pointer'"'"',
              width: '"'"'100%'"'"',
              // The drop zone is a button, so it inherits the UA'"'"'s
              // button styling unless it is reset. These put back
              // what the `div` it replaced had: the card'"'"'s own
              // background, the inherited font and colour, and no
              // default border (the dashed border above is the
              // visible one).
              background: '"'"'var(--surface)'"'"',
              color: '"'"'inherit'"'"',
              font: '"'"'inherit'"'"',' \
    '              cursor: '"'"'pointer'"'"',' \
    "$name-styles" || return 1
  return 0
}

echo "F4-T7 — upload and settings mutations"
echo

# ---------------------------------------------------------------------------
# A — the drop zone reverted to a `div`.
#
# This is the original defect exactly: a `div` with an `onClick` is
# not focusable and does not respond to Enter or Space.
# ---------------------------------------------------------------------------
if revert_drop_zone "A" '          <div
            onDragOver={(e) => e.preventDefault()}'; then
  check "A: the drop zone reverted to a div" "tests/client/upload.test.tsx"
fi

# ---------------------------------------------------------------------------
# B — the drop zone is a `div` with `role="button"` and `tabIndex={0}`.
#
# This is the subtle version of the defect: the control is focusable
# and announced as a button, but it does not activate on Enter or
# Space, because that behaviour belongs to the element and not the
# role. This is the mutation that proves the test checks the
# *behaviour* and not merely the tag name.
# ---------------------------------------------------------------------------
if revert_drop_zone "B" '          <div
            role="button"
            tabIndex={0}
            onDragOver={(e) => e.preventDefault()}'; then
  check "B: the drop zone is a div with role=button and tabIndex" "tests/client/upload.test.tsx"
fi

# ---------------------------------------------------------------------------
# C — the drop zone loses its click handler.
#
# The element is still a button, but the handler is removed — the
# state the original defect left the control in: focusable, but
# inert.
# ---------------------------------------------------------------------------
if replace_in "$UPLOAD" \
  '            onClick={() => document.getElementById('"'"'file-picker'"'"')?.click()}' \
  '            onClick={() => {}}' \
  "C"; then
  check "C: the drop zone no longer opens the picker" "tests/client/upload.test.tsx"
fi

# ---------------------------------------------------------------------------
# D — the picker is hidden with `display: none` again.
#
# The picker was reachable by the keyboard only after it was changed
# from `display: none` to the visually-hidden technique. This restores
# the original defect on the input side.
# ---------------------------------------------------------------------------
if replace_in "$UPLOAD" \
  '            style={{
              position: '"'"'absolute'"'"',
              width: 1,
              height: 1,
              padding: 0,
              margin: -1,
              overflow: '"'"'hidden'"'"',
              clip: '"'"'rect(0, 0, 0, 0)'"'"',
              whiteSpace: '"'"'nowrap'"'"',
              border: 0,
            }}' \
  '            style={{ display: '"'"'none'"'"' }}' \
  "D"; then
  check "D: the picker hidden with display:none" "tests/client/upload.test.tsx"
fi

# ---------------------------------------------------------------------------
# E — the picker is nested inside the button again.
#
# A `<button>`'s content model forbids interactive descendants, and a
# nested file input re-triggers the button's own click handler —
# opening the picker twice.
# ---------------------------------------------------------------------------
if replace_in "$UPLOAD" \
  '            <div className="subtle" style={{ marginTop: 4 }}>
              PDF, DOCX, TXT, MD, or image
            </div>
          </button>' \
  '            <div className="subtle" style={{ marginTop: 4 }}>
              PDF, DOCX, TXT, MD, or image
            </div>
            <input
              id="file-picker"
              type="file"
              accept=".pdf"
              style={{ display: '"'"'none'"'"' }}
              onChange={() => {}}
            />
          </button>' \
  "E"; then
  check "E: the picker nested inside the button" "tests/client/upload.test.tsx"
fi

# ---------------------------------------------------------------------------
# F — the password row restored.
#
# The original defect: two password inputs with no way to submit
# them.
# ---------------------------------------------------------------------------
if replace_in "$SETTINGS" \
  '      {/*
        F4-T7 — the "Change password (local)" row and the' \
  '      <Row label="Change password (local)">
        <Input
          type="password"
          placeholder="Current"
          aria-label="Current password"
          value=""
          onChange={() => {}}
        />
        <Input
          type="password"
          placeholder="New"
          aria-label="New password"
          value=""
          onChange={() => {}}
          style={{ marginTop: 6 }}
        />
      </Row>
      {/*
        F4-T7 — the "Change password (local)" row and the' \
  "F"; then
  check "F: the password row restored" "tests/client/settings.test.tsx"
fi

# ---------------------------------------------------------------------------
# G — the two-factor row restored.
# ---------------------------------------------------------------------------
if replace_in "$SETTINGS" \
  '      {/*
        F4-T7 — the "Change password (local)" row and the' \
  '      <Row label="Two-factor authentication">
        <span className="subtle">Disabled (local-first single user).</span>
      </Row>
      {/*
        F4-T7 — the "Change password (local)" row and the' \
  "G"; then
  check "G: the two-factor row restored" "tests/client/settings.test.tsx"
fi

# ---------------------------------------------------------------------------
# H — a password input restored under a different label.
#
# A password field with a different label is still a password field
# with no way to submit it. The test asserts on the *input*, not only
# on the visible text.
# ---------------------------------------------------------------------------
if replace_in "$SETTINGS" \
  '      {/*
        F4-T7 — the "Change password (local)" row and the' \
  '      <Row label="Security">
        <Input
          type="password"
          placeholder="Current"
          aria-label="Current secret"
          value=""
          onChange={() => {}}
        />
      </Row>
      {/*
        F4-T7 — the "Change password (local)" row and the' \
  "H"; then
  check "H: a password input restored under a different label" "tests/client/settings.test.tsx"
fi

# ---------------------------------------------------------------------------
# I — the dead password state restored.
#
# The state hook that collected the password is gone with the rows
# that used it. A state hook that nothing reads is dead code.
# ---------------------------------------------------------------------------
if replace_in "$SETTINGS" \
  '  const [savingName, setSavingName] = useState(false);' \
  '  const [savingName, setSavingName] = useState(false);
  const [p, setP] = useState<{ current: string; next: string }>({ current: '"'"''"'"', next: '"'"''"'"' });' \
  "I"; then
  check "I: the dead password state restored" "tests/client/settings.test.tsx"
fi

restore
rm -f "$BACKUP_UPLOAD" "$BACKUP_SETTINGS"
echo
echo "Done."
