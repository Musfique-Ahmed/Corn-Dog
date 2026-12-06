import type { Request } from 'express';
import { requireUser, requireUserId } from './currentUser';
import { HttpError } from '../utils/httpError';
import { getCohort, getMember } from '../cohorts/repository';
import { getAssignment, studentIsTargeted } from '../assignments/repository';
import { listSharedStudentIds } from '../cohorts/repository';
import { requireUuidParam } from '../utils/uuid';
import type { User, Role, Cohort, Assignment } from '../../shared/types';

/**
 * Phase 6 — authorization helpers.
 *
 * Every helper throws an HttpError so the route handler can stay free of
 * nested if/else checks. The error middleware in server/index.ts maps
 * HttpError.status onto the response code — the first real 403/404
 * paths in the codebase.
 *
 * Each helper takes a Request and returns enough context for the route
 * to proceed. Returning the user/cohort/etc. means handlers don't need
 * to re-fetch.
 */

export function requireRole(req: Request, ...allowed: Role[]): User {
  const user = requireUser(req);
  const role = (user.role ?? 'student') as Role;
  if (!allowed.includes(role)) {
    throw HttpError.forbidden(`role ${role} cannot access this resource`);
  }
  return user;
}

export function requireTeacher(req: Request): User {
  return requireRole(req, 'teacher', 'admin');
}

export function requireAdmin(req: Request): User {
  return requireRole(req, 'admin');
}

/**
 * Returns `{user, cohort}` when the caller is a member of `cohortId`.
 * Admins always pass. Self-targeted assignments (student) also pass.
 */
export async function requireCohortMember(
  req: Request,
  cohortId: string
): Promise<{ user: User; cohort: Cohort }> {
  const user = requireUser(req);
  // A malformed cohort id cannot name a row, and Postgres would answer
  // that with a *query* error — which the error handler turns into a
  // 500. A cohort that does not exist is a 404.
  cohortId = requireUuidParam(cohortId, 'cohort');
  const cohort = await getCohort(cohortId);
  if (!cohort) throw HttpError.notFound('cohort not found');
  if ((user.role ?? 'student') === 'admin') return { user, cohort };
  const m = await getMember(cohortId, user.id);
  if (!m) throw HttpError.forbidden('not a member of this cohort');
  return { user, cohort };
}

/**
 * Returns the assignment when the caller can see it.
 *  - teacher who created it
 *  - admin
 *  - student in the same cohort (cohort-targeted) or in assignment_targets (individual)
 *  - teacher in the same cohort (so co-teachers can see each other's work)
 */
export async function requireAssignmentAccess(
  req: Request,
  assignmentId: string
): Promise<{ user: User; assignment: Assignment }> {
  const user = requireUser(req);
  assignmentId = requireUuidParam(assignmentId, 'assignment');
  const assignment = await getAssignment(assignmentId);
  if (!assignment) throw HttpError.notFound('assignment not found');
  const role = (user.role ?? 'student') as Role;
  if (role === 'admin') return { user, assignment };
  if (assignment.teacher_id === user.id) return { user, assignment };

  // Co-teachers in the same cohort can also view.
  const member = await getMember(assignment.cohort_id, user.id);
  if (member && (member.role === 'teacher' || member.role === 'ta')) {
    return { user, assignment };
  }

  // Students only see assignments addressed to them.
  if (role === 'student' && member) {
    if (assignment.target_kind === 'cohort') return { user, assignment };
    if (assignment.target_kind === 'individual') {
      const ok = await studentIsTargeted(assignmentId, user.id);
      if (ok) return { user, assignment };
    }
  }

  throw HttpError.forbidden('cannot access this assignment');
}

/**
 * Returns `{teacher, student}` when `teacherId` can see `studentId`.
 * Admins always pass; a student can always see themselves.
 *
 * "Visible" means: shared cohort membership with a teacher/TA role.
 */
export async function requireStudentVisibleToTeacher(
  teacherReq: Request,
  studentId: string
): Promise<{ teacher: User; student: User }> {
  const teacher = requireUser(teacherReq);
  studentId = requireUuidParam(studentId, 'student');
  const role = (teacher.role ?? 'student') as Role;
  if (role === 'admin') {
    // Admin: load the student without visibility check.
    const student = await loadStudent(studentId);
    return { teacher, student };
  }
  if (teacher.id === studentId) {
    const student = await loadStudent(studentId);
    return { teacher, student };
  }
  if (role !== 'teacher') {
    throw HttpError.forbidden('only teachers can browse students');
  }
  const sharedIds = await listSharedStudentIds(teacher.id);
  if (!sharedIds.includes(studentId)) {
    throw HttpError.forbidden('student is not in any of your cohorts');
  }
  const student = await loadStudent(studentId);
  return { teacher, student };
}

/**
 * Checks that every named student shares a cohort with the caller.
 *
 * A teacher who names a student in a write — a private note, an assignment
 * target — has to have that student in a cohort they belong to. Without
 * this check, a teacher who learns a student identifier can write about a
 * student who has nothing to do with them: the note lands, the assignment
 * target lands, and both reach past the cohort boundary.
 *
 * The check is all-or-nothing. If any one of the named students is out of
 * scope, none of the write happens, so a caller cannot smuggle a reachable
 * student through alongside an unreachable one.
 *
 * Admins pass, as they do everywhere else. A teacher is scoped by their
 * cohorts; a student caller is refused, because a student has no cohort
 * from which to grant reach over another student.
 */
export async function requireStudentsWithinCohorts(
  req: Request,
  studentIds: string[]
): Promise<User> {
  const user = requireUser(req);
  const role = (user.role ?? 'student') as Role;
  if (role === 'admin') return user;
  if (role !== 'teacher') {
    throw HttpError.forbidden('only teachers can reach students in their cohorts');
  }
  if (studentIds.length === 0) return user;

  const sharedIds = await listSharedStudentIds(user.id);
  const shared = new Set(sharedIds);
  const outOfScope = studentIds.filter((id) => !shared.has(id));
  if (outOfScope.length > 0) {
    throw HttpError.forbidden('student is not in any of your cohorts');
  }
  return user;
}

async function loadStudent(studentId: string): Promise<User> {
  // Reuse ensureDefaultUser style via getUserByEmail-shaped fallback:
  // the most direct path is `getUserById` which we just added to the
  // users repository. Import lazily to avoid a require cycle with
  // middleware/auth.ts → cohorts/repository.ts → users/repository.ts.
  const { getUserById } = await import('../users/repository');
  const u = await getUserById(studentId);
  if (!u) throw HttpError.notFound('student not found');
  return u;
}

/**
 * Returns `{teacher, student}` when the caller (teacher) has a note on
 * `studentId`. Notes are private — used by /api/students/:id/notes.
 */
export async function requireStudentNoteAccess(
  req: Request,
  studentId: string
): Promise<{ teacher: User; student: User }> {
  return requireStudentVisibleToTeacher(req, studentId);
}

export { requireUserId };
