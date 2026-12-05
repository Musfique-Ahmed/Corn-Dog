#!/usr/bin/env python3
"""
f2t6-mutations-ssrf.py — prove the URL-ingestion suite can fail.

A suite that has never been shown to fail is not evidence. This script
breaks the URL-ingestion safety properties — the body cap, the address
check, the redirect handling and the connection pinning — and runs the
suite against each broken file, requiring that the suite FAIL.

Every mutation restores the original file afterwards, and the script
ends by requiring that the working tree is clean.

The mutations are written in Python rather than as `sed` scripts
because the statements contain `|`, `&` and `?` — every one of which is
special to a `sed` script — and because a shell-quoted Python string
adds a second layer of escaping on top of that.

Usage: python3 scripts/f2t6-mutations-ssrf.py
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SAFETY = ROOT / 'server' / 'resources' / 'urlSafety.ts'

# Both files are run, because they cover different call sites and a
# mutation can be detected by either.
#
# `security.ssrf.test.ts` calls `fetchPublic` directly and spells the
# limits out at the call site, so it exercises the guard's own rules.
# `security.urlIngest.test.ts` calls `ingestUrl` — the production call
# site — which passes no limits and therefore takes the *defaults*.
#
# Running only the first file leaves a real gap: the default body cap
# can be raised with no test failing, because the guard's tests all
# pass their own `maxBytes` and never reach the default.
TESTS = [
    ROOT / 'dist' / 'server' / 'tests' / 'security.ssrf.test.js',
    ROOT / 'dist' / 'server' / 'tests' / 'security.urlIngest.test.js',
]

# Where the original is kept while the run is in flight. It outlives
# the process, so a killed run can be recovered by the next one.
BACKUP = ROOT / 'scripts' / '.f2t6-ssrf.original'

# The body cap's comparison. Raising the cap above what the test
# produces means the oversized body is accepted.
CAP_COMPARISON = "      if (total > maxBytes) {"

# The default body cap.
DEFAULT_CAP = "  maxBytes: 10 * 1024 * 1024,"

# The refusal of a private or link-local address.
REFUSED_CHECK = "    if (isRefusedAddress(address)) {"

# The pinning: the socket is opened to the address the guard vouched
# for, rather than to whatever the resolver says now.
PINNED_LOOKUP = "            callback(null, destination, family);"


# ---------------------------------------------------------------------------
# The mutations
# ---------------------------------------------------------------------------

def mut_a(src: str) -> str:
    """The body cap never fires.

    An oversized response is buffered whole instead of being abandoned.
    """
    return src.replace(
        CAP_COMPARISON,
        "      if (false) {",
    )


def mut_b(src: str) -> str:
    """The body cap is raised above what the test produces.

    The oversized body is then accepted rather than refused.
    """
    return src.replace(
        DEFAULT_CAP,
        "  maxBytes: 1024 * 1024 * 1024,",
    )


def mut_c(src: str) -> str:
    """The private-address check is dropped.

    A link-local or metadata address is fetched like any other.
    """
    return src.replace(
        REFUSED_CHECK,
        "    if (false) {",
    )


def mut_d(src: str) -> str:
    """The check runs only on the first resolved address.

    A host that resolves to both a public and a private address is
    judged on its public answer alone.
    """
    return src.replace(
        "  for (const address of addresses) {",
        "  for (const address of addresses.slice(0, 1)) {",
    )


def mut_e(src: str) -> str:
    """The connection pinning is dropped.

    The socket is opened to whatever the resolver says now, rather than
    to the address that was checked.
    """
    return src.replace(
        "  const destination = connector(address);",
        "  const destination = url.hostname;",
    )


def mut_f(src: str) -> str:
    """The redirect hop's check is dropped.

    A permitted first hop that redirects to a private address is
    followed without being checked.
    """
    return src.replace(
        "  for (const address of addresses) {\n"
        "    if (isRefusedAddress(address)) {",
        "  for (const address of addresses.slice(0, 0)) {\n"
        "    if (isRefusedAddress(address)) {",
    )


MUTATIONS = [
    ('A | the body cap never fires', mut_a),
    ('B | the body cap is raised above what the test produces', mut_b),
    ('C | the private-address check is dropped', mut_c),
    ('D | only the first resolved address is checked', mut_d),
    ('E | the connection pinning is dropped', mut_e),
    ('F | the redirect hop\'s check is dropped', mut_f),
]


# ---------------------------------------------------------------------------
# The runner
# ---------------------------------------------------------------------------

def main() -> int:
    for test in TESTS:
        if not test.exists():
            print(f'SETUP FAILED | the compiled test suite is missing: {test}')
            print('  build it first: npx tsc -p tsconfig.server.json')
            return 1

    original = SAFETY.read_text(encoding='utf-8')

    # The backup lives beside the script rather than in a temporary
    # directory, because a temporary directory does not survive a kill.
    #
    # A `finally` block restores the file when the run finishes
    # normally, or raises. It does not run when the process is killed
    # outright — a SIGKILL from a runner's timeout, or a Ctrl-C that
    # takes the whole process group with it. In that case the tree is
    # left holding a mutated file, and the *next* run would mutate
    # already-mutated source.
    #
    # So the original is also written to a file that survives the
    # process, and the run begins by checking whether that file is
    # there. If it is, the tree was left dirty by a killed run, and the
    # original is restored before anything else happens.
    backup = BACKUP
    if backup.exists():
        print(f'RECOVERY | a previous run was killed; restoring {SAFETY.name}')
        SAFETY.write_text(backup.read_text(encoding='utf-8'), encoding='utf-8')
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
            # with a corrupted file in it.
            try:
                SAFETY.write_text(mutated, encoding='utf-8')
                build = subprocess.run(
                    ['npx', 'tsc', '-p', 'tsconfig.server.json'],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                )
                if build.returncode != 0:
                    # A mutation that does not compile proves nothing.
                    results.append(
                        ('INVALID', f'{label} | the mutation does not compile')
                    )
                    failed = True
                    continue

                proc = subprocess.run(
                    ['node', '--test', *[str(t) for t in TESTS]],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                )
            finally:
                SAFETY.write_text(original, encoding='utf-8')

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
        SAFETY.write_text(original, encoding='utf-8')

    # The backup has served its purpose — the run finished and the file
    # is restored — so it is removed. If the run is killed before this
    # point, the backup stays and the next run recovers from it.
    BACKUP.unlink(missing_ok=True)

    for status, detail in results:
        print(f'{status} | {detail}')

    if SAFETY.read_text(encoding='utf-8') == original:
        print('TREE CLEAN | urlSafety.ts is byte-identical to its original')
    else:
        print('TREE DIRTY | urlSafety.ts was not restored')
        failed = True

    diff = subprocess.run(
        ['git', 'diff', '--quiet', '--', str(SAFETY)],
        cwd=ROOT,
    )
    if diff.returncode == 0:
        print('TREE CLEAN | urlSafety.ts matches the index')
    else:
        print('TREE DIRTY | urlSafety.ts differs from the index')
        failed = True

    if failed:
        print('\nRESULT: FAILED — at least one mutation was not detected')
        return 1

    print('\nRESULT: PASSED — every mutation was detected')
    return 0


if __name__ == '__main__':
    sys.exit(main())
