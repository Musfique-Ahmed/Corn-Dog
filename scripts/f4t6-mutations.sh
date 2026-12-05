#!/usr/bin/env bash
#
# F4-T6 — the mutation checks for the contrast correction.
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
# it. Restoring the old amber and the old tints reproduces the original
# 2.74:1 measurement; restoring only the text colour and leaving the
# tint corrected would measure a different number and would not be the
# same defect.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CSS="$ROOT/client/src/styles/global.css"
BACKUP="$(mktemp -t f4t6-css.XXXXXX)"
TMP="$(mktemp -d)"

cp "$CSS" "$BACKUP"

restore() {
  cp "$BACKUP" "$CSS"
}

# check <name> — run the suite and classify the outcome.
check() {
  local name="$1"
  local out
  out="$(cd "$ROOT" && npx vitest run tests/client/contrast.test.ts 2>&1)"
  local code=$?

  if printf '%s' "$out" | grep -q "error TS"; then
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

# replace <name> <old> <new> — a byte-exact replacement, or SETUP FAILED.
replace() {
  local name="$1" old="$2" new="$3"
  python3 - "$CSS" "$old" "$new" <<'PY'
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
  if [ $? -ne 0 ]; then
    echo "SETUP FAILED  $name — the anchor was not found"
    restore
    return 1
  fi
  return 0
}

echo "F4-T6 — contrast mutations"
echo

# ---------------------------------------------------------------------------
# A — the amber accent, reverted.
#
# `--accent-ai` carries the paraphrase chip's text. The old value is
# `#B8863B` and the old tint is `rgba(184, 134, 59, 0.10)`; reverting
# both restores the original 2.74:1 measurement.
# ---------------------------------------------------------------------------
if replace "A" \
  '  --accent-ai:        #9A5538;' \
  '  --accent-ai:        #B8863B;' &&
   replace "A" \
  '  --evidence-paraphrase-subtle: rgba(154, 85, 56, 0.10);' \
  '  --evidence-paraphrase-subtle: rgba(184, 134, 59, 0.10);'; then
  check "A: the amber accent reverted (the paraphrase chip)"
fi

# ---------------------------------------------------------------------------
# B — the amber's tint reverted but the text kept.
#
# The text is correct; the background it sits on is not. The tint is
# replaced with a neutral one, which is what a chip would have if the
# tint were not derived from the chip's own colour: the text then sits
# on a near-neutral background and the ratio drops to 4.20:1.
#
# This is the mutation that proves the test composites the translucent
# background rather than reading the token's nominal colour. Swapping
# in the *green* tint would not do it — a green tint raises the ratio
# against an amber text, so that mutation would pass, and a mutation
# that passes proves nothing about the defect.
# ---------------------------------------------------------------------------
if replace "B" \
  '  --evidence-paraphrase-subtle: rgba(154, 85, 56, 0.10);' \
  '  --evidence-paraphrase-subtle: rgba(0, 0, 0, 0.10);'; then
  check "B: the paraphrase chip's background reverted"
fi

# ---------------------------------------------------------------------------
# C — the warning token reverted.
# ---------------------------------------------------------------------------
if replace "C" \
  '  --warning: #9D541B;' \
  '  --warning: #A8651B;' &&
   replace "C" \
  '  --evidence-secondary-subtle:  rgba(157, 84, 27, 0.10);' \
  '  --evidence-secondary-subtle:  rgba(168, 101, 27, 0.10);'; then
  check "C: the warning token reverted (the secondary chip)"
fi

# ---------------------------------------------------------------------------
# D — the synthesis colour reverted.
# ---------------------------------------------------------------------------
if replace "D" \
  '  --evidence-synthesis:         #6B50D4;' \
  '  --evidence-synthesis:         #6E5BD8;' &&
   replace "D" \
  '  --evidence-synthesis-subtle:  rgba(107, 80, 212, 0.10);' \
  '  --evidence-synthesis-subtle:  rgba(110, 91, 216, 0.10);'; then
  check "D: the synthesis colour reverted"
fi

# ---------------------------------------------------------------------------
# E — the success token reverted.
# ---------------------------------------------------------------------------
if replace "E" \
  '  --success: #1F754D;' \
  '  --success: #1F7A4D;' &&
   replace "E" \
  '  --evidence-direct-subtle:     rgba(31, 117, 77, 0.10);' \
  '  --evidence-direct-subtle:     rgba(31, 122, 77, 0.10);'; then
  check "E: the success token reverted (the direct chip)"
fi

# ---------------------------------------------------------------------------
# F — the light low-emphasis text token reverted.
# ---------------------------------------------------------------------------
if replace "F" \
  '  --text-tertiary: #6A6C80;' \
  '  --text-tertiary: #6B7280;'; then
  check "F: the light low-emphasis text token reverted"
fi

# ---------------------------------------------------------------------------
# G — the dark low-emphasis text token reverted.
# ---------------------------------------------------------------------------
if replace "G" \
  '  --text-tertiary: #7D8F92;' \
  '  --text-tertiary: #7A8190;'; then
  check "G: the dark low-emphasis text token reverted"
fi

# ---------------------------------------------------------------------------
# H — the dark token moved the *wrong way*.
#
# Darkening a dark theme's muted token moves it further from the
# background and further from the threshold. The dark fix is to lighten.
# This mutation proves the test catches the mistake rather than the
# particular value.
# ---------------------------------------------------------------------------
if replace "H" \
  '  --text-tertiary: #7D8F92;' \
  '  --text-tertiary: #6A6C80;'; then
  check "H: the dark low-emphasis token darkened instead of lightened"
fi

# ---------------------------------------------------------------------------
# I — the accent token, which the task says to leave alone, is changed.
#
# Darkening `--accent` on a light theme *raises* its contrast, so a
# threshold assertion alone would not notice: the second "fix" would
# still pass every ratio check while quietly changing a brand colour
# nobody asked to change. The test pins the accent's value, and this
# mutation changes it.
# ---------------------------------------------------------------------------
if replace "I" \
  '  --accent: #3D4E6B;' \
  '  --accent: #2A374F;'; then
  check "I: the accent token darkened (it was supposed to be left alone)"
fi

# ---------------------------------------------------------------------------
# I2 — the accent token *lightened*, which does drop it below the
# threshold on `--accent-soft`.
#
# This is the other direction, and it is the one a threshold assertion
# can catch on its own.
# ---------------------------------------------------------------------------
if replace "I2" \
  '  --accent: #3D4E6B;' \
  '  --accent: #7C8FAF;'; then
  check "I2: the accent token lightened below the threshold"
fi

# ---------------------------------------------------------------------------
# J — the light theme's block replaced with the dark theme's tokens.
#
# A wholesale theme mix-up. The light theme's measurements would be
# taken against the dark theme's surfaces.
# ---------------------------------------------------------------------------
python3 - "$CSS" "$TMP" <<'PY'
import re, sys
path, tmp = sys.argv[1], sys.argv[2]
with open(path, 'r', encoding='utf-8') as fh:
    src = fh.read()
m = re.search(r"(\[data-theme=['\"]dark['\"]\])\s*\{[\s\S]*?\n\}", src)
if not m:
    sys.exit(1)
block = m.group(0)
# Swap the dark block's `--surface-secondary` for the light one.
mutated = block.replace('--surface-secondary: #20242C;', '--surface-secondary: #F1F2F4;')
if mutated == block:
    sys.exit(1)
src = src.replace(block, mutated, 1)
with open(path, 'w', encoding='utf-8') as fh:
    fh.write(src)
PY
if [ $? -ne 0 ]; then
  echo "SETUP FAILED  J — the dark theme block was not found"
  restore
else
  check "J: the dark theme's secondary surface replaced"
fi

# ---------------------------------------------------------------------------
# K — the whole stylesheet's light theme lost its low-emphasis token.
#
# A token that is *removed* must fail the resolution, not silently
# measure as zero. The test resolves the token and asserts it exists.
# ---------------------------------------------------------------------------
if replace "K" \
  '  --text-tertiary: #6A6C80;' \
  ''; then
  check "K: the light low-emphasis token removed"
fi

restore
rm -rf "$TMP" "$BACKUP"
echo
echo "Done."
