#!/usr/bin/env bash
#
# F4-T11 — the mutation checks for the bounded session lookup.
#
# Each mutation reverts one part of the change and re-runs the server
# suite. The outcomes are:
#
#   DETECTED       the suite failed — the test sees the defect
#   NOT DETECTED   the suite passed — a hole in the suite
#   INVALID        the mutation did not compile — the tests never ran,
#                  so the run proves nothing
#   SETUP FAILED   the mutation could not be applied
#
# A mutation must reproduce the *defect*, not merely touch the code near
# it. The original defect was **one membership query per cohort**: the
# session route fetched the cohort list and then looked each membership
# up on its own. Restoring that lookup reproduces it exactly.
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$ROOT/server/cohorts/repository.ts"
ROUTES="$ROOT/server/routes/auth.ts"
BACKUP_REPO="$(mktemp -t f4t11-repo.XXXXXX)"
BACKUP_ROUTES="$(mktemp -t f4t11-routes.XXXXXX)"

cp "$REPO" "$BACKUP_REPO"
cp "$ROUTES" "$BACKUP_ROUTES"

restore() {
  cp "$BACKUP_REPO" "$REPO"
  cp "$BACKUP_ROUTES" "$ROUTES"
}

# check <name> — run the suite and classify the outcome.
#
# A transform failure is reported as INVALID, not DETECTED: the tests
# never ran, so the run proves nothing about the defect.
check() {
  local name="$1"
  local out code
  out="$(cd "$ROOT" && npm test --silent 2>&1)"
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

echo "F4-T11 — session-lookup mutations"
echo

# add_legacy_import — bring back the two functions the per-cohort
# mutation needs.
#
# Without this the mutation does not compile, and a mutation that does
# not compile proves nothing: the tests never ran. The import has to be
# installed by the mutation itself, so each mutation that reintroduces
# the per-cohort lookup carries it.
add_legacy_import() {
  replace_in "$ROUTES" \
    "import { listCohortsWithRolesForUser } from '../cohorts/repository';" \
    "import { listCohortsWithRolesForUser, listCohortsForUser, getMember } from '../cohorts/repository';" \
    "import"
}

# ---------------------------------------------------------------------------
# A — the route looks each membership up on its own again.
#
# The defect, restored in full: the cohort list is fetched, and then each
# membership is fetched separately, one query per cohort.
# ---------------------------------------------------------------------------
if add_legacy_import; then
  if replace_in "$ROUTES" \
    "    // F4-T11 — one query for the cohorts and their roles. This is the
    // route the client calls on every page load, so it is the one whose
    // query count matters most.
    const cohortRoles = await listCohortsWithRolesForUser(user.id);" \
    "    const cohorts = await listCohortsForUser(user.id);
    const cohortRoles = await Promise.all(
      cohorts.map(async (c) => {
        const m = await getMember(c.id, user.id);
        return { ...c, member_role: (m?.role ?? 'student') as 'student' | 'teacher' | 'ta' };
      })
    );" \
    "A"; then
    check "A: the route looks each membership up on its own"
  fi
fi

# ---------------------------------------------------------------------------
# B — the repository fetches the cohorts, then each membership.
#
# The same defect, moved into the repository: the joined statement no
# longer carries the role, so the role has to be fetched per cohort.
# The route's shape is unchanged — which is the point: the *shape* is
# not what the defect was about.
# ---------------------------------------------------------------------------
if replace_in "$REPO" \
  "  const rows = await query<Cohort & { role: CohortMemberRole | null }>(
    \`SELECT c.id, c.name, c.institution, c.academic_year, c.description,
            c.settings, c.created_at, c.updated_at, m.role
       FROM cohorts c
       JOIN cohort_members m ON m.cohort_id = c.id
      WHERE m.user_id = \$1
      ORDER BY c.name ASC\`,
    [userId]
  );
  return rows.map(({ role, ...cohort }) => ({
    ...cohort,
    member_role: (role ?? 'student') as CohortMemberRole,
  }));" \
  "  const cohorts = await listCohortsForUser(userId);
  const out: CohortWithRole[] = [];
  for (const c of cohorts) {
    const m = await getMember(c.id, userId);
    out.push({ ...c, member_role: (m?.role ?? 'student') as CohortMemberRole });
  }
  return out;" \
  "B"; then
  check "B: the repository looks each membership up on its own"
fi

# ---------------------------------------------------------------------------
# C — the joined statement stops selecting the role.
#
# The role is dropped from the projection, so every cohort reports
# 'student'. The query count is right — one — but the role is wrong.
# ---------------------------------------------------------------------------
if replace_in "$REPO" \
  "            c.settings, c.created_at, c.updated_at, m.role
       FROM cohorts c
       JOIN cohort_members m ON m.cohort_id = c.id" \
  "            c.settings, c.created_at, c.updated_at
       FROM cohorts c
       JOIN cohort_members m ON m.cohort_id = c.id" \
  "C"; then
  check "C: the joined statement stops selecting the role"
fi

# ---------------------------------------------------------------------------
# D — the role is a constant.
#
# The count is right, the columns are right, and the roles are wrong.
# A 'fix' that answered every cohort with 'student' would satisfy a
# count-only test.
# ---------------------------------------------------------------------------
if replace_in "$REPO" \
  "    member_role: (role ?? 'student') as CohortMemberRole," \
  "    member_role: 'student' as CohortMemberRole," \
  "D"; then
  check "D: the role is a constant"
fi

# ---------------------------------------------------------------------------
# E — the session route goes back to the per-cohort lookup at the other
# two call sites (login and sign-up).
#
# The defect is restored on the authentication routes, which are the
# ones a client hits when it first signs in.
# ---------------------------------------------------------------------------
if add_legacy_import; then
  if replace_in "$ROUTES" \
    "    // F4-T11 — one query for the cohorts and their roles. The query
    // count no longer grows with the number of cohorts the user is in.
    const cohortRoles = await listCohortsWithRolesForUser(user.id);" \
    "    const cohorts = await listCohortsForUser(user.id);
    const cohortRoles = await Promise.all(
      cohorts.map(async (c) => {
        const m = await getMember(c.id, user.id);
        return { ...c, member_role: (m?.role ?? 'student') as 'student' | 'teacher' | 'ta' };
      })
    );" \
    "E"; then
    check "E: the login route looks each membership up on its own"
  fi
fi

# ---------------------------------------------------------------------------
# F — the joined statement loses the join.
#
# The membership is no longer part of the statement, so the cohorts are
# no longer the caller's — the query returns every cohort in the
# database. This is the failure mode a "just select the role from the
# cohort" mistake would produce.
#
# The anchor includes the `m.role` projection, because the same join
# text appears in `listCohortsForUser` — which the session route does
# not call. A byte-exact replacement that hit the wrong copy would
# change nothing the test could see, and would report NOT DETECTED for
# a mutation that never touched the defect.
# ---------------------------------------------------------------------------
if replace_in "$REPO" \
  "            c.settings, c.created_at, c.updated_at, m.role
       FROM cohorts c
       JOIN cohort_members m ON m.cohort_id = c.id
      WHERE m.user_id = \$1
      ORDER BY c.name ASC\`," \
  "            c.settings, c.created_at, c.updated_at, m.role
       FROM cohorts c
      WHERE c.id IS NOT NULL
      ORDER BY c.name ASC\`," \
  "F"; then
  check "F: the joined statement loses the membership join"
fi

# ---------------------------------------------------------------------------
# G — the sign-up route looks each membership up on its own.
# ---------------------------------------------------------------------------
if add_legacy_import; then
  if replace_in "$ROUTES" \
    "      // F4-T11 — one query for the cohorts and their roles.
      const cohortRoles = await listCohortsWithRolesForUser(user.id);" \
    "      const cohorts = await listCohortsForUser(user.id);
      const cohortRoles = await Promise.all(
        cohorts.map(async (c) => {
          const m = await getMember(c.id, user.id);
          return { ...c, member_role: (m?.role ?? 'student') as 'student' | 'teacher' | 'ta' };
        })
      );" \
    "G"; then
    check "G: the sign-up route looks each membership up on its own"
  fi
fi

# ---------------------------------------------------------------------------
# H — the dev sign-in route looks each membership up on its own.
# ---------------------------------------------------------------------------
if add_legacy_import; then
  if replace_in "$ROUTES" \
    "    // F4-T11 — one query for the cohorts and their roles. The dev
    // persona route used to fetch the cohorts and then look up each
    // membership separately.
    const cohortRoles = await listCohortsWithRolesForUser(user.id);" \
    "    const cohorts = await listCohortsForUser(user.id);
    const cohortRoles = await Promise.all(
      cohorts.map(async (c) => {
        const m = await getMember(c.id, user.id);
        return { ...c, member_role: (m?.role ?? 'student') as 'student' | 'teacher' | 'ta' };
      })
    );" \
    "H"; then
    check "H: the dev sign-in route looks each membership up on its own"
  fi
fi

restore

# The tree must be exactly as it was found. The check runs before the
# backups are removed.
if ! cmp -s "$BACKUP_REPO" "$REPO" || ! cmp -s "$BACKUP_ROUTES" "$ROUTES"; then
  echo
  echo "FAILED — the script did not restore the tree."
  exit 1
fi

rm -f "$BACKUP_REPO" "$BACKUP_ROUTES"

echo
echo "Done."
