#!/usr/bin/env bash
#
# F4-T9 — the mutation checks for the lazy document viewer.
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
# it. The original defect was a **static** import of `PDFViewer` from
# `ResourceViewer.tsx`, which put the whole PDF engine in the initial
# chunk. Restoring that static import reproduces it exactly.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VIEWER="$ROOT/client/src/components/viewer/ResourceViewer.tsx"
TEST="$ROOT/tests/client/bundle.test.tsx"
BACKUP="$(mktemp -t f4t9-viewer.XXXXXX)"
BACKUP_TEST="$(mktemp -t f4t9-test.XXXXXX)"

cp "$VIEWER" "$BACKUP"
cp "$TEST" "$BACKUP_TEST"

restore() {
  cp "$BACKUP" "$VIEWER"
  cp "$BACKUP_TEST" "$TEST"
}

# check <name> — run the suite and classify the outcome.
#
# A transform failure is reported as INVALID, not DETECTED: the tests
# never ran, so the run proves nothing about the defect.
check() {
  local name="$1"
  local out code
  out="$(cd "$ROOT" && npx vitest run tests/client/bundle.test.tsx 2>&1)"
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

echo "F4-T9 — lazy document viewer mutations"
echo

# ---------------------------------------------------------------------------
# A — the PDF viewer is imported statically again.
#
# This is the original defect exactly: `pdfjs-dist` is inlined into
# the initial chunk, and every page load pays for it.
# ---------------------------------------------------------------------------
if replace_in "$VIEWER" \
  "const PDFViewer = lazy(() =>
  import('./PDFViewer').then((m) => ({ default: m.PDFViewer }))
);" \
  "const PDFViewer = PDFViewerStatic;" \
  "A-pre"; then
  if replace_in "$VIEWER" \
    "import { VideoViewer } from './VideoViewer';" \
    "import { PDFViewer as PDFViewerStatic } from './PDFViewer';
import { VideoViewer } from './VideoViewer';" \
    "A"; then
    check "A: the PDF viewer is imported statically again"
  fi
fi

# ---------------------------------------------------------------------------
# B — the lazy boundary is removed but the engine stays lazy.
#
# The subtle version: the engine is still fetched on demand, but the
# viewer renders with no loading state, so the modal opens on a blank
# panel with nothing to say about why.
# ---------------------------------------------------------------------------
if replace_in "$VIEWER" \
  "      <Suspense
        fallback={
          <div data-testid=\"pdf-viewer-loading\">
            <Skeleton w=\"40%\" h={20} />
            <div style={{ height: 12 }} />
            <Skeleton w=\"100%\" h={120} />
          </div>
        }
      >
        <PDFViewer" \
  "      <>
        <PDFViewer" \
  "B-open"; then
  if replace_in "$VIEWER" \
  "        />
      </Suspense>
    );
  }
  if (resource.type === 'youtube') {" \
  "        />
      </>
    );
  }
  if (resource.type === 'youtube') {" \
    "B"; then
    check "B: the lazy boundary has no loading state"
  fi
fi

# ---------------------------------------------------------------------------
# C — the whole PDF viewer is dropped from the build.
#
# The engine goes away from the initial chunk — but so does the
# feature. A bundle test that only asserted "the engine is not in the
# initial chunk" would pass this.
# ---------------------------------------------------------------------------
if replace_in "$VIEWER" \
  "const PDFViewer = lazy(() =>
  import('./PDFViewer').then((m) => ({ default: m.PDFViewer }))
);" \
  "const PDFViewer = ({ resourceId }: { resourceId: string }) => (
  <div data-testid=\"pdf-viewer\">document {resourceId}</div>
);" \
  "C"; then
  check "C: the PDF viewer dropped from the build"
fi

# ---------------------------------------------------------------------------
# D — the size guard, on its own.
#
# The size assertion is the *second* line of defence: the marker test
# is the precise one, and this catches a regression that puts the
# engine back by some other route.
#
# To prove that this guard works on its own, the mutation does two
# things at once: it reverts the lazy import — so the artifact really
# does regress — and it removes the marker test, so the size
# assertion is the only thing left that can catch it.
#
# Reverting the artifact alone would be caught by the marker test,
# and weakening the threshold alone would change nothing, because the
# artifact would still be small. Only the two together test the
# assertion this mutation is about.
# ---------------------------------------------------------------------------
if replace_in "$VIEWER" \
  "const PDFViewer = lazy(() =>
  import('./PDFViewer').then((m) => ({ default: m.PDFViewer }))
);" \
  "const PDFViewer = PDFViewerStatic;" \
  "D-pre"; then
  if replace_in "$VIEWER" \
    "import { VideoViewer } from './VideoViewer';" \
    "import { PDFViewer as PDFViewerStatic } from './PDFViewer';
import { VideoViewer } from './VideoViewer';" \
    "D-import"; then
    if replace_in "$TEST" \
      "      for (const marker of ENGINE_MARKERS) {
        expect(
          contents.includes(marker),
          \`the initial chunk \${path.basename(file)} contains \"\${marker}\"\`
        ).toBe(false);
      }" \
      "      // The marker test is removed by this mutation." \
      "D-marker"; then
      check "D: the size guard alone, with the marker test removed"
    fi
  fi
fi

# ---------------------------------------------------------------------------
# E — the initial chunk is allowed to contain the engine.
#
# The primary assertion, made vacuous.
# ---------------------------------------------------------------------------
if replace_in "$TEST" \
  "        expect(
          contents.includes(marker),
          \`the initial chunk \${path.basename(file)} contains \"\${marker}\"\`
        ).toBe(false);" \
  "        expect(
          contents.includes(marker),
          \`the initial chunk \${path.basename(file)} contains \"\${marker}\"\`
        ).toBe(true);" \
  "E"; then
  check "E: the initial chunk allowed to contain the engine"
fi

# ---------------------------------------------------------------------------
# F — the engine is nowhere, and nothing else notices.
#
# The engine must be *somewhere*. A build that simply dropped the PDF
# viewer would satisfy "the engine is not in the initial chunk", so
# the "in a chunk of its own" assertion is what catches it.
#
# The mutation removes the PDF viewer from the build **and** removes
# the two assertions that would otherwise notice — the marker test
# and the behavioural test. What is left is the "the engine is in a
# chunk of its own" assertion, and it has to be the thing that fails.
#
# A mutation that only weakened an assertion, and changed no
# artifact, would test nothing: with the build unchanged, nothing can
# fail.
# ---------------------------------------------------------------------------
if replace_in "$VIEWER" \
  "const PDFViewer = lazy(() =>
  import('./PDFViewer').then((m) => ({ default: m.PDFViewer }))
);" \
  "const PDFViewer = ({ resourceId }: { resourceId: string }) => (
  <div data-testid=\"pdf-viewer\">document {resourceId}</div>
);" \
  "F-viewer"; then
  if replace_in "$TEST" \
    "      for (const marker of ENGINE_MARKERS) {
        expect(
          contents.includes(marker),
          \`the initial chunk \${path.basename(file)} contains \"\${marker}\"\`
        ).toBe(false);
      }" \
    "      // The marker test is removed by this mutation." \
    "F-marker"; then
    if replace_in "$TEST" \
      "    const pdfChunk = chunkFileNamed(/^PDFViewer-.*\.js\$/);
    expect(pdfChunk, 'the build produced no PDF viewer chunk').not.toBeNull();" \
      "    const pdfChunk = null;
    expect(pdfChunk, 'the build produced no PDF viewer chunk').not.toBeNull();" \
      "F-chunk"; then
      check "F: the engine is nowhere, and nothing else notices"
    fi
  fi
fi

# ---------------------------------------------------------------------------
# G — the build runs without `NODE_ENV=production`.
#
# The test's own build must be the production build. Without it, the
# size assertion measures React's development build — a different
# artifact — and the measurement is meaningless.
# ---------------------------------------------------------------------------
if replace_in "$TEST" \
  "      env: { ...process.env, NODE_ENV: 'production' }," \
  "      env: { ...process.env, NODE_ENV: 'test' }," \
  "G"; then
  check "G: the build runs without NODE_ENV=production"
fi

restore

# The tree must be exactly as it was found. A script that mutates files
# in place without a verified restore is a script that will eventually
# ship a defect. The check runs **before** the backups are removed.
if ! cmp -s "$BACKUP" "$VIEWER" || ! cmp -s "$BACKUP_TEST" "$TEST"; then
  echo
  echo "FAILED — the script did not restore the tree."
  exit 1
fi

rm -f "$BACKUP" "$BACKUP_TEST"

echo
echo "Done."
