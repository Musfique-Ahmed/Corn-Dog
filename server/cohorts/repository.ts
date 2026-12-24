import crypto from 'node:crypto';
import { query } from '../db/pool';
import type {
  Cohort,
  CohortMember,
  CohortMemberRole,
  CohortSettings,
  CohortWithRole,
} from '../../shared/types';

/**
 * Phase 6 — cohorts repository.
 *
 * Thin layer over SQL; the service layer adds authorization, but the
 * repository stays pure (no req, no role checks) so it's unit-testable
 * against in-memory rows like the rest of the codebase.
 */

export async function getCohort(id: string): Promise<Cohort | null> {
  const rows = await query<Cohort>(
    `SELECT id, name, institution, academic_year, description, settings,
            created_at, updated_at
       FROM cohorts WHERE id = $1`,
    [id]
  );
  if (rows.length === 0) return null;
  return rows[0];
}

export async function listCohortsForUser(userId: string): Promise<Cohort[]> {
  return query<Cohort>(
    `SELECT c.id, c.name, c.institution, c.academic_year, c.description,
            c.settings, c.created_at, c.updated_at
       FROM cohorts c
       JOIN cohort_members m ON m.cohort_id = c.id
      WHERE m.user_id = $1
      ORDER BY c.name ASC`,
    [userId]
  );
}

/**
 * The user's cohorts *and* their membership role in each, in one query.
 *
 * F4-T11 — the session routes used to call `listCohortsForUser` and then
 * look up each membership with `getMember`, one query per cohort. The
 * number of queries therefore grew with the number of cohorts the user
 * belonged to: a user in three cohorts issued four queries, a user in
 * one issued two. The join is already there — the membership row is what
 * the join is *on* — so reading `m.role` from it costs nothing extra and
 * the count becomes fixed at one.
 *
 * The shape is unchanged: the same cohort columns, in the same order, with
 * the role attached as `member_role`. A membership row always exists for a
 * joined cohort, so the role is never absent; `student` remains the
 * fallback for a row that somehow carries no role.
 */
export async function listCohortsWithRolesForUser(
  userId: string
): Promise<CohortWithRole[]> {
  const rows = await query<Cohort & { role: CohortMemberRole | null }>(
    `SELECT c.id, c.name, c.institution, c.academic_year, c.description,
            c.settings, c.created_at, c.updated_at, m.role
       FROM cohorts c
       JOIN cohort_members m ON m.cohort_id = c.id
      WHERE m.user_id = $1
      ORDER BY c.name ASC`,
    [userId]
  );
  return rows.map(({ role, ...cohort }) => ({
    ...cohort,
    member_role: (role ?? 'student') as CohortMemberRole,
  }));
}

export async function listMembersForCohort(cohortId: string): Promise<CohortMember[]> {
  return query<CohortMember>(
    `SELECT cohort_id, user_id, role, joined_at
       FROM cohort_members
      WHERE cohort_id = $1
      ORDER BY joined_at ASC`,
    [cohortId]
  );
}

export async function getMember(
  cohortId: string,
  userId: string
): Promise<CohortMember | null> {
  const rows = await query<CohortMember>(
    `SELECT cohort_id, user_id, role, joined_at
       FROM cohort_members WHERE cohort_id = $1 AND user_id = $2`,
    [cohortId, userId]
  );
  return rows[0] ?? null;
}

export async function addMember(
  cohortId: string,
  userId: string,
  role: CohortMemberRole = 'student'
): Promise<void> {
  await query(
    `INSERT INTO cohort_members (cohort_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (cohort_id, user_id) DO NOTHING`,
    [cohortId, userId, role]
  );
}

export async function removeMember(cohortId: string, userId: string): Promise<void> {
  await query(
    `DELETE FROM cohort_members WHERE cohort_id = $1 AND user_id = $2`,
    [cohortId, userId]
  );
}

/**
 * Returns the cohort ids where `userId` is a teacher (per-cohort role).
 * Used by requireAssignmentAccess / requireStudentVisibleToTeacher to
 * decide if the caller has visibility into another user.
 */
export async function listTeacherCohortIds(userId: string): Promise<string[]> {
  const rows = await query<{ cohort_id: string }>(
    `SELECT cohort_id FROM cohort_members
      WHERE user_id = $1 AND role IN ('teacher','ta')`,
    [userId]
  );
  return rows.map((r) => r.cohort_id);
}

/**
 * Returns the set of user_ids that share at least one cohort with
 * `teacherId`. Used by requireStudentVisibleToTeacher to decide if the
 * teacher can see a given student.
 */
export async function listSharedStudentIds(teacherId: string): Promise<string[]> {
  const rows = await query<{ user_id: string }>(
    `SELECT DISTINCT cm2.user_id
       FROM cohort_members cm1
       JOIN cohort_members cm2 ON cm2.cohort_id = cm1.cohort_id
      WHERE cm1.user_id = $1
        AND cm1.role IN ('teacher','ta')
        AND cm2.user_id <> $1`,
    [teacherId]
  );
  return rows.map((r) => r.user_id);
}

/**
 * Shallow-merge `patch` over the cohort's current JSONB settings.
 * Postgres' `||` operator on JSONB only adds/overrides keys, never
 * drops them, which is the contract documented in the plan.
 */
export async function updateCohortSettings(
  cohortId: string,
  patch: Partial<CohortSettings>
): Promise<Cohort | null> {
  const rows = await query<Cohort>(
    `UPDATE cohorts
        SET settings = settings || $2::jsonb
      WHERE id = $1
      RETURNING id, name, institution, academic_year, description,
                settings, created_at, updated_at`,
    [cohortId, JSON.stringify(patch)]
  );
  return rows[0] ?? null;
}

/**
 * Phase 7 — Shallow-merge into `settings.at_risk`. Wraps the supplied
 * fields in `{at_risk: {...}}` so callers only pass the at-risk sub-keys.
 */
export async function updateAtRiskSettings(
  cohortId: string,
  patch: Record<string, number | undefined>
): Promise<Cohort | null> {
  const cleaned: Record<string, number> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      cleaned[k] = v;
    }
  }
  if (Object.keys(cleaned).length === 0) return getCohort(cohortId);
  return updateCohortSettings(cohortId, { at_risk: cleaned });
}

/** Letters and digits that are not mistaken for one another when read aloud. */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXY23456789';

function newJoinCode(): string {
  return Array.from({ length: 6 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
}

/** The code students join with. For the class's teachers only. */
export async function getJoinCode(cohortId: string): Promise<string | null> {
  const rows = await query<{ join_code: string | null }>(
    `SELECT join_code FROM cohorts WHERE id = $1`,
    [cohortId]
  );
  return rows[0]?.join_code ?? null;
}

/** Replaces the code, so an old one that got around stops working. */
export async function resetJoinCode(cohortId: string): Promise<string> {
  const code = newJoinCode();
  await query(`UPDATE cohorts SET join_code = $2 WHERE id = $1`, [cohortId, code]);
  return code;
}

export async function findCohortByJoinCode(code: string): Promise<Cohort | null> {
  const rows = await query<Cohort>(
    `SELECT id, name, institution, academic_year, description, settings,
            created_at, updated_at
       FROM cohorts WHERE join_code = $1`,
    [code]
  );
  return rows[0] ?? null;
}

export async function createCohort(input: {
  name: string;
  institution?: string | null;
  academic_year?: string | null;
  description?: string | null;
}): Promise<Cohort> {
  const rows = await query<Cohort>(
    `INSERT INTO cohorts (name, institution, academic_year, description, join_code)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, institution, academic_year, description,
               settings, created_at, updated_at`,
    [
      input.name,
      input.institution ?? null,
      input.academic_year ?? null,
      input.description ?? null,
      newJoinCode(),
    ]
  );
  return rows[0];
}
