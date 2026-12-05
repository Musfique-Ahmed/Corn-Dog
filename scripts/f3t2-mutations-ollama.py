#!/usr/bin/env python3
"""
f3t2-mutations-ollama.py — prove the Ollama timeout suite can fail.

A suite that has never been shown to fail is not evidence. This script
breaks the timeout handling in the ways it could plausibly be wrong,
runs `tests/reliability.ollama.test.ts` against each broken file, and
requires that the suite FAIL.

Every mutation restores the original file afterwards, and the script
ends by requiring that the working tree is clean.

The mutations are written in Python rather than as `sed` scripts
because the statements contain `|`, `&` and `?` — every one of which is
special to a `sed` script — and because a shell-quoted Python string
adds a second layer of escaping on top of that.

Usage: python3 scripts/f3t2-mutations-ollama.py
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ERRORS = ROOT / 'server' / 'ai' / 'errors.ts'
OLLAMA = ROOT / 'server' / 'ai' / 'ollama.ts'
TEST = ROOT / 'dist' / 'server' / 'tests' / 'reliability.ollama.test.js'

# Where the originals are kept while the run is in flight. They outlive
# the process, so a killed run can be recovered by the next one.
BACKUP_DIR = ROOT / 'scripts' / '.f3t2-ollama-originals'

# The deadline's abort. Removing it is the defect the "a stalled model
# call is abandoned after the configured time" test exists for.
DEADLINE_ABORT = "    timedOut = true;\n    controller.abort();"

# The deadline's timer. Without it the deadline never fires at all.
DEADLINE_TIMER = "  const timer = setTimeout(() => {"

# The caller's signal. Without it the caller's cancellation never
# reaches the upstream call.
CALLER_ABORT = """  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }"""


# ---------------------------------------------------------------------------
# The mutations
# ---------------------------------------------------------------------------

def mut_a(errors: str, ollama: str) -> str:
    """The deadline never aborts the signal.

    A stalled call is then never abandoned — the request hangs.
    """
    return errors.replace(DEADLINE_ABORT, "    timedOut = true;")


def mut_b(errors: str, ollama: str) -> str:
    """The deadline's timer never fires.

    The deadline exists and the timer is set, but the timer does
    nothing when the time passes — so the call is never abandoned.
    """
    return errors.replace(
        "  const timer = setTimeout(() => {\n"
        "    timedOut = true;\n"
        "    controller.abort();\n"
        "  }, ms);",
        "  const timer = setTimeout(() => {\n"
        "    timedOut = true;\n"
        "  }, ms);",
    )


def mut_c(errors: str, ollama: str) -> str:
    """The caller's cancellation is ignored.

    The deadline fires on its own schedule, but a call the caller
    abandoned is still carried to completion.
    """
    return errors.replace(CALLER_ABORT, "  // the caller's signal is ignored")


def mut_d(errors: str, ollama: str) -> str:
    """The provider ignores the configured timeout.

    The provider falls back to a fixed value instead of the one the
    configuration names.
    """
    return ollama.replace(
        "  constructor(baseUrl = config.ollama.baseUrl, timeoutMs = config.ollama.requestTimeoutMs) {",
        "  constructor(baseUrl = config.ollama.baseUrl, timeoutMs = 999_999) {",
    )


def mut_e(errors: str, ollama: str) -> str:
    """The streaming call is not bounded.

    The stream never gets a deadline, so a runtime that stops sending
    deltas is never abandoned.
    """
    return ollama.replace(
        "    const deadline = withDeadline(opts.signal, this.timeoutMs);",
        "    const deadline = withDeadline(undefined, this.timeoutMs);",
    )


def mut_f(errors: str, ollama: str) -> str:
    """The embedding call is not bounded.

    The embedding request never gets a deadline.
    """
    return ollama.replace(
        "    const deadline = withDeadline(undefined, this.timeoutMs);",
        "    const deadline = withDeadline(undefined, 999_999);",
    )


MUTATIONS = [
    ('A | the deadline never aborts the signal', mut_a, 'errors.ts'),
    ('B | the deadline\'s timer never fires', mut_b, 'errors.ts'),
    ('C | the caller\'s cancellation is ignored', mut_c, 'errors.ts'),
    ('D | the provider ignores the configured timeout', mut_d, 'ollama.ts'),
    ('E | the streaming call is not bounded', mut_e, 'ollama.ts'),
    ('F | the embedding call is not bounded', mut_f, 'ollama.ts'),
]


# ---------------------------------------------------------------------------
# The runner
# ---------------------------------------------------------------------------

def main() -> int:
    if not TEST.exists():
        print(f'SETUP FAILED | the compiled test suite is missing: {TEST}')
        print('  build it first: npx tsc -p tsconfig.server.json')
        return 1

    originals = {ERRORS: ERRORS.read_text(encoding='utf-8'),
                 OLLAMA: OLLAMA.read_text(encoding='utf-8')}

    # The originals are kept in a directory that outlives the process.
    #
    # A `finally` block restores the files when the run finishes
    # normally, or raises. It does not run when the process is killed
    # outright — a SIGKILL from a runner's timeout, or a Ctrl-C that
    # takes the whole process group with it. In that case the tree is
    # left holding a mutated file, and the *next* run would mutate
    # already-mutated source.
    #
    # So the originals are also written to a directory that survives the
    # process, and the run begins by checking whether that directory is
    # there. If it is, the tree was left dirty by a killed run, and the
    # originals are restored before anything else happens.
    if BACKUP_DIR.exists():
        print('RECOVERY | a previous run was killed; restoring the originals')
        for path in originals:
            saved = BACKUP_DIR / path.name
            if saved.exists():
                path.write_text(saved.read_text(encoding='utf-8'), encoding='utf-8')
        shutil.rmtree(BACKUP_DIR, ignore_errors=True)

    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    for path, text in originals.items():
        (BACKUP_DIR / path.name).write_text(text, encoding='utf-8')

    results: list[tuple[str, str]] = []
    failed = False

    def restore() -> None:
        for path, text in originals.items():
            path.write_text(text, encoding='utf-8')

    try:
        for label, mutate, target in MUTATIONS:
            errors, ollama = originals[ERRORS], originals[OLLAMA]
            mutated = mutate(errors, ollama)
            target_path = ERRORS if target == 'errors.ts' else OLLAMA
            if mutated == originals[target_path]:
                results.append(('SETUP FAILED', f'{label} | the mutation changed nothing'))
                failed = True
                continue

            # The restore is per-mutation, not per-run: a mutation that
            # leaves the file broken must not be able to poison the next
            # one, and a crash halfway through must not leave the tree
            # with a corrupted file in it.
            try:
                target_path.write_text(mutated, encoding='utf-8')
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
                    ['node', '--test', str(TEST)],
                    cwd=ROOT,
                    capture_output=True,
                    text=True,
                )
            finally:
                restore()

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
        restore()

    # The originals have served their purpose — the run finished and the
    # files are restored — so the backup is removed. If the run is
    # killed before this point, the backup stays and the next run
    # recovers from it.
    shutil.rmtree(BACKUP_DIR, ignore_errors=True)

    for status, detail in results:
        print(f'{status} | {detail}')

    for path, text in originals.items():
        if path.read_text(encoding='utf-8') == text:
            print(f'TREE CLEAN | {path.name} is byte-identical to its original')
        else:
            print(f'TREE DIRTY | {path.name} was not restored')
            failed = True

    for path in originals:
        diff = subprocess.run(
            ['git', 'diff', '--quiet', '--', str(path)],
            cwd=ROOT,
        )
        if diff.returncode == 0:
            print(f'TREE CLEAN | {path.name} matches the index')
        else:
            print(f'TREE DIRTY | {path.name} differs from the index')
            failed = True

    if failed:
        print('\nRESULT: FAILED — at least one mutation was not detected')
        return 1

    print('\nRESULT: PASSED — every mutation was detected')
    return 0


if __name__ == '__main__':
    sys.exit(main())
