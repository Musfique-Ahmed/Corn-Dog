#!/usr/bin/env python3
"""
f4t15-mutations.py — prove the YouTube migration suite can fail.

A suite that has never been shown to fail is not evidence. This script
breaks `db/migrations/018_youtube_source_url.sql` in the ways the
migration could plausibly be wrong, runs the suite against each broken
file, and requires that the suite FAIL.

Every mutation restores the original file afterwards, and the script ends
by requiring that the working tree is clean.

The mutations are written in Python rather than as `sed` scripts because
the migration's statements contain `|`, `&` and `?` — every one of which
is special to a `sed` script, and because a shell-quoted Python string
has its own layer of escaping on top of that.

Usage: python3 scripts/f4t15-mutations.py
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIGRATION = ROOT / 'db' / 'migrations' / '018_youtube_source_url.sql'
TEST = ROOT / 'dist' / 'server' / 'tests' / 'reliability.youtubeMigration.test.js'

# The guard that stops an already-canonical row from being rewritten. It
# appears in both canonicalisation statements, so the mutations that touch
# it use `.replace(..., count)` to pick the first and the second.
SKIP_GUARD = (
    "   AND resources.source_url <> "
    "'https://www.youtube.com/watch?v=' || u.video_id;"
)

# The guard that stops the clearing statement from firing on a row that is
# already canonical.
CLEAR_GUARD = (
    "   AND source_url !~ "
    r"'^https://www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}$';"
)

ERROR_MESSAGE = (
    'The stored YouTube link was not a valid video link and has been cleared'
)


# ---------------------------------------------------------------------------
# The mutations
# ---------------------------------------------------------------------------

def mut_a(src: str) -> str:
    """The watch-form canonicalisation does nothing.

    The `youtu.be` form still canonicalises and the clearing statement
    still fires, so a suite that only checks one of the three statements
    would still pass.
    """
    return src.replace(SKIP_GUARD, '   AND false;', 1)


def mut_b(src: str) -> str:
    """The `youtu.be` canonicalisation does nothing.

    The `youtu.be` URL then falls through to the clearing statement and
    its link is dropped instead of rewritten.
    """
    out = src.replace(SKIP_GUARD, '   AND false;', 1)
    return out.replace(SKIP_GUARD, '   AND false;', 1)


def mut_c(src: str) -> str:
    """The id length constraint is loosened from exactly eleven.

    A short or over-long id is then accepted, and the traversal-bearing
    URL is canonicalised rather than cleared.
    """
    return src.replace('{11}', '{1,}')


def mut_d(src: str) -> str:
    """The id character class is loosened to allow a path separator.

    `v=../../evil` is then treated as a well-formed id.
    """
    return src.replace('[A-Za-z0-9_-]', 'A-Za-z0-9_.-/')


def mut_e(src: str) -> str:
    """The clearing statement never fires.

    A malformed URL then keeps its attacker-chosen path segment.
    """
    return src.replace(CLEAR_GUARD, '   AND false;')


def mut_f(src: str) -> str:
    """The migration touches every resource, not only the YouTube ones."""
    return src.replace("WHERE type = 'youtube'", 'WHERE true')


def mut_g(src: str) -> str:
    """The canonicalisation writes a URL that still carries extra material.

    The row ends up with `...&extra=1` on it, so the value the client
    parses still carries something the canonical form does not.
    """
    return src.replace(
        "SET source_url = 'https://www.youtube.com/watch?v=' || u.video_id",
        "SET source_url = 'https://www.youtube.com/watch?v=' || u.video_id || '&extra=1'",
    )


def mut_h(src: str) -> str:
    """The clearing statement records no reason.

    A cleared row carries no explanation of what happened to it.
    """
    return src.replace(ERROR_MESSAGE, "''")


def mut_i(src: str) -> str:
    """The migration no longer applies.

    The `WHERE` clause of the clearing statement loses its operand, so
    the statement is a syntax error and the whole migration — every
    statement in it — fails to run.
    """
    return src.replace(CLEAR_GUARD, "   AND source_url IS NOT NULL AND;")


def mut_j(src: str) -> str:
    """The `youtu.be` pattern also accepts a non-YouTube host.

    The host portion of the pattern is loosened so that a URL on any
    host with the id in the path is treated as a YouTube link and
    canonicalised, rather than cleared.
    """
    return src.replace(
        r"'^https?://(www\.)?youtu\.be/([A-Za-z0-9_-]{11})(?:[/?#]|$)'",
        r"'^https?://[^/]+/([A-Za-z0-9_-]{11})(?:[/?#]|$)'",
    )


MUTATIONS = [
    ('A | the watch-form canonicalisation is removed', mut_a),
    ('B | the youtu.be canonicalisation is removed', mut_b),
    ('C | the id length constraint is loosened', mut_c),
    ('D | the id character class allows a path separator', mut_d),
    ('E | the clearing statement is disabled', mut_e),
    ('F | the migration is not restricted to youtube resources', mut_f),
    ('G | the canonicalisation writes a non-canonical URL', mut_g),
    ('H | the clearing statement records no reason', mut_h),
    ('I | the migration no longer applies', mut_i),
    ('J | the youtu.be pattern accepts any host', mut_j),
]


# ---------------------------------------------------------------------------
# The runner
# ---------------------------------------------------------------------------

def main() -> int:
    if not TEST.exists():
        print(f'SETUP FAILED | the compiled test suite is missing: {TEST}')
        print('  build it first: npx tsc -p tsconfig.server.json')
        return 1

    original = MIGRATION.read_text(encoding='utf-8')

    backup_dir = Path(tempfile.mkdtemp(prefix='trustcal-mig-'))
    backup = backup_dir / MIGRATION.name
    backup.write_text(original, encoding='utf-8')

    results: list[tuple[str, str]] = []
    failed = False

    try:
        for label, mutate in MUTATIONS:
            mutated = mutate(original)
            if mutated == original:
                results.append(('SETUP FAILED', f'{label} | the mutation changed nothing'))
                failed = True
                continue

            # The restore is per-mutation, not per-run: a mutation that
            # leaves the file broken must not be able to poison the next
            # one, and a crash halfway through must not leave the tree
            # with a corrupted migration in it.
            try:
                MIGRATION.write_text(mutated, encoding='utf-8')
                proc = subprocess.run(
                    ['node', '--test', str(TEST)],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                )
            finally:
                MIGRATION.write_text(original, encoding='utf-8')

            if proc.returncode == 0:
                results.append(('NOT DETECTED', f'{label} | the suite still passed'))
                failed = True
            else:
                count = '?'
                for line in proc.stdout.splitlines():
                    if line.startswith('# fail '):
                        count = line.split()[2]
                results.append(
                    ('DETECTED', f'{label} | the suite failed ({count} failing)')
                )
    finally:
        MIGRATION.write_text(original, encoding='utf-8')
        shutil.rmtree(backup_dir, ignore_errors=True)

    for status, detail in results:
        print(f'{status} | {detail}')

    # The tree must be clean: the migration restored, nothing else touched.
    if MIGRATION.read_text(encoding='utf-8') == original:
        print('TREE CLEAN | the migration file is byte-identical to its original')
    else:
        print('TREE DIRTY | the migration file was not restored')
        failed = True

    # The file must also match what git has, so a mutation that escaped the
    # restore is caught even when the file is untracked.
    tracked = subprocess.run(
        ['git', 'diff', '--quiet', '--', str(MIGRATION)],
        cwd=ROOT,
    )
    if tracked.returncode == 0:
        print('TREE CLEAN | the migration matches the index')
    else:
        print('TREE DIRTY | the migration differs from the index')
        failed = True

    if failed:
        print('\nRESULT: FAILED — at least one mutation was not detected')
        return 1

    print('\nRESULT: PASSED — every mutation was detected')
    return 0


if __name__ == '__main__':
    sys.exit(main())
