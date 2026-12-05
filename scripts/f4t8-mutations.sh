#!/usr/bin/env bash
#
# F4-T8 — the mutation checks for the keyboard-operable tab set and the
# focus-trap consolidation.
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
# it. The original defect was a row of `<button role="tab">` with a
# click handler and nothing else — no key handler at all. Removing the
# `onKeyDown` reproduces it exactly.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TABS="$ROOT/client/src/components/ui/Tabs.tsx"
MODAL="$ROOT/client/src/components/ui/Modal.tsx"
HOOK="$ROOT/client/src/components/ui/useFocusTrap.ts"
BACKUP_TABS="$(mktemp -t f4t8-tabs.XXXXXX)"
BACKUP_MODAL="$(mktemp -t f4t8-modal.XXXXXX)"
BACKUP_HOOK="$(mktemp -t f4t8-hook.XXXXXX)"

cp "$TABS" "$BACKUP_TABS"
cp "$MODAL" "$BACKUP_MODAL"
cp "$HOOK" "$BACKUP_HOOK"

restore() {
  cp "$BACKUP_TABS" "$TABS"
  cp "$BACKUP_MODAL" "$MODAL"
  cp "$BACKUP_HOOK" "$HOOK"
}

# check <name> — run the suite and classify the outcome.
#
# A transform failure is reported as INVALID, not DETECTED: the tests
# never ran, so the run proves nothing about the defect.
check() {
  local name="$1"
  local out code
  out="$(cd "$ROOT" && npx vitest run tests/client/tabs.test.tsx 2>&1)"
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

echo "F4-T8 — tab set and focus trap mutations"
echo

# ---------------------------------------------------------------------------
# A — the tab set loses its key handler.
#
# This is the original defect exactly: a row of buttons with a click
# handler and nothing else. A keyboard user could select a tab with
# Enter or Space but could not move along the set.
# ---------------------------------------------------------------------------
if replace_in "$TABS" \
  '      onKeyDown={onKeyDown}' \
  '' \
  "A"; then
  check "A: the tab set has no key handler"
fi

# ---------------------------------------------------------------------------
# B — the key handler exists but does nothing.
#
# The subtle version of the defect: the handler is attached, so the
# component looks correct, but the arrows move nothing.
# ---------------------------------------------------------------------------
if replace_in "$TABS" \
  '  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    switch (event.key) {' \
  '  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (true) return;
    switch (event.key) {' \
  "B"; then
  check "B: the key handler does nothing"
fi

# ---------------------------------------------------------------------------
# C — the move selects the next tab but does not focus it.
#
# The pattern requires the focused tab to be the selected one. A move
# that selects without focusing leaves the keyboard user pressing
# arrows on a tab that is no longer the one they are on.
# ---------------------------------------------------------------------------
if replace_in "$TABS" \
  '    onChange(next.value);
    focusTab(next.value);
  }

  /**
   * Moves to the first or the last enabled tab.' \
  '    onChange(next.value);
  }

  /**
   * Moves to the first or the last enabled tab.' \
  "C"; then
  check "C: the move selects without focusing"
fi

# ---------------------------------------------------------------------------
# D — the move focuses the next tab but does not select it.
#
# The mirror of C: focus moves, but the panel does not follow, so the
# selected tab and the focused tab disagree.
# ---------------------------------------------------------------------------
if replace_in "$TABS" \
  '    onChange(next.value);
    focusTab(next.value);
  }

  /**
   * Moves to the first or the last enabled tab.' \
  '    focusTab(next.value);
  }

  /**
   * Moves to the first or the last enabled tab.' \
  "D"; then
  check "D: the move focuses without selecting"
fi

# ---------------------------------------------------------------------------
# E — the disabled tabs are not skipped.
#
# The original defect did not have the concept at all, but the task
# requires it: a disabled tab is not a stop and not a selection.
# ---------------------------------------------------------------------------
if replace_in "$TABS" \
  '    const enabled = items.filter((item) => !item.disabled);
    if (enabled.length === 0) return;

    // The walk starts from the focused tab' \
  '    const enabled = items;
    if (enabled.length === 0) return;

    // The walk starts from the focused tab' \
  "E"; then
  check "E: the disabled tabs are not skipped"
fi

# ---------------------------------------------------------------------------
# F — the movement does not wrap around.
#
# The set must be a cycle rather than a dead end at either end.
# ---------------------------------------------------------------------------
if replace_in "$TABS" \
  '    const next = enabled[(start + offset + enabled.length) % enabled.length];' \
  '    const next = enabled[start + offset];' \
  "F"; then
  check "F: the movement does not wrap around"
fi

# ---------------------------------------------------------------------------
# G — Home and End do nothing.
#
# The pattern requires Home to move to the first tab and End to the
# last, so a keyboard user can reach the ends of a long set without
# pressing an arrow key thirty times.
# ---------------------------------------------------------------------------
if replace_in "$TABS" \
  "      case 'Home':
        event.preventDefault();
        moveToEdge('first');
        break;
      case 'End':
        event.preventDefault();
        moveToEdge('last');
        break;" \
  "      case 'Home':
        break;
      case 'End':
        break;" \
  "G"; then
  check "G: Home and End do nothing"
fi

# ---------------------------------------------------------------------------
# H — the arrow keys are not consumed.
#
# If the tab set does not prevent the default, the arrow keys scroll
# the page — which is what a reader would experience as the tab set
# fighting the scroll.
# ---------------------------------------------------------------------------
if replace_in "$TABS" \
  "      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        move(1);
        break;" \
  "      case 'ArrowRight':
      case 'ArrowDown':
        move(1);
        break;" \
  "H"; then
  check "H: the arrow keys are not consumed"
fi

# ---------------------------------------------------------------------------
# I — the modal's focus trap is a local copy again.
#
# The original defect: a second implementation of the trap inside the
# modal, alongside the hook.
# ---------------------------------------------------------------------------
if replace_in "$MODAL" \
  "import { ReactNode, useRef, useCallback } from 'react';" \
  "import { ReactNode, useRef, useCallback, useEffect } from 'react';" \
  "I-import"; then
if replace_in "$MODAL" \
  '  useFocusTrap(dialogRef, open, { onEscape: onClose, lockScroll: true });' \
  '  // The trap was a local copy.
  useEffect(() => {
    if (!open) return;
    const el = dialogRef.current;
    if (!el) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '"'"'Escape'"'"') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === '"'"'Tab'"'"' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          '"'"'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'"'"',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('"'"'keydown'"'"', onKey);
    const t = window.setTimeout(() => {
      const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
        '"'"'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled])'"'"',
      );
      focusables?.[0]?.focus();
    }, 0);
    return () => {
      document.removeEventListener('"'"'keydown'"'"', onKey);
      document.body.style.overflow = '"'"''"'"';
      window.clearTimeout(t);
      previouslyFocused?.focus?.();
    };
  }, [open, onClose]);' \
  "I"; then
  check "I: the modal carries its own focus trap again"
fi
fi

# ---------------------------------------------------------------------------
# J — the trap's activation effect depends on the escape handler's
# identity.
#
# The re-run hazard the consolidation exposed: a parent that passes an
# inline `onClose` produces a new identity on every render, so an
# effect that depends on it tears down and restarts. Its cleanup
# restores focus to whatever was focused at that moment, and its
# restart moves focus back to the first focusable — throwing the
# user's focus to the top of the dialog mid-interaction.
#
# This mutation merges the two effects back into one that depends on
# `onEscape`, which is the shape the hazard had before the split.
# ---------------------------------------------------------------------------
if replace_in "$HOOK" \
  '  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;' \
  '' \
  "J-pre"; then
  if replace_in "$HOOK" \
    '      if (e.key === '"'"'Escape'"'"' && escapeRef.current) {
        e.stopPropagation();
        escapeRef.current();
        return;
      }' \
    '      if (e.key === '"'"'Escape'"'"' && onEscape) {
        e.stopPropagation();
        onEscape();
        return;
      }' \
    "J-handler"; then
    if replace_in "$HOOK" \
      '  }, [active, lockScroll, ref]);' \
      '  }, [active, lockScroll, onEscape, ref]);' \
      "J-deps"; then
      check "J: the trap's activation effect depends on the escape handler's identity"
    fi
  fi
fi

# ---------------------------------------------------------------------------
# K — the trap's Tab cycling no longer wraps.
#
# Without the wrap, Tab from the last focusable leaves the dialog and
# moves into the page behind it, so the focus trap leaks.
# ---------------------------------------------------------------------------
if replace_in "$HOOK" \
  '      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }' \
  '      if (false) {
        // The wrap is gone.
      }' \
  "K"; then
  check "K: the Tab cycle does not wrap"
fi

# ---------------------------------------------------------------------------
# L — Escape no longer closes the dialog.
# ---------------------------------------------------------------------------
if replace_in "$HOOK" \
  '      if (e.key === '"'"'Escape'"'"' && escapeRef.current) {
        e.stopPropagation();
        escapeRef.current();
        return;
      }' \
  '      if (e.key === '"'"'Escape'"'"') {
        e.stopPropagation();
        return;
      }' \
  "L"; then
  check "L: Escape no longer closes the dialog"
fi

restore
rm -f "$BACKUP_TABS" "$BACKUP_MODAL" "$BACKUP_HOOK"
echo
echo "Done."
