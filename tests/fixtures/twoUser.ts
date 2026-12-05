/**
 * Phase 6 — two-user fixture.
 *
 * The first multi-user fixture in the repo. Tests for require* helpers,
 * cohort visibility, cross-teacher isolation, and notes privacy all build
 * rows off this scaffold so a future change to user/cohort shape propagates
 * from one place.
 *
 * Modeled on `practiceExpose.test.ts` style: pure in-memory rows that mirror
 * the SQL shape 1:1 (UUID-ish strings, snake_case column names).
 */

export interface UserRow {
  id: string;
  email: string;
  name: string;
  role: 'student' | 'teacher' | 'admin';
}

export interface CohortRow {
  id: string;
  name: string;
  institution: string | null;
  academic_year: string | null;
  description: string | null;
}

export interface CohortMemberRow {
  cohort_id: string;
  user_id: string;
  role: 'student' | 'teacher' | 'ta';
}

export interface AssignmentRow {
  id: string;
  cohort_id: string;
  teacher_id: string;
  title: string;
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  question_type: 'sba' | 'true_false' | 'case_based' | 'short_answer';
  due_at: string | null;
  target_kind: 'cohort' | 'individual';
  practice_question_id: string | null;
  status: 'draft' | 'active' | 'closed';
}

export interface AnnouncementRow {
  id: string;
  cohort_id: string;
  teacher_id: string;
  title: string;
  body: string;
  created_at: string;
}

export interface TeacherNoteRow {
  id: string;
  teacher_id: string;
  student_id: string;
  body: string;
  created_at: string;
}

export interface AtRiskAlertRow {
  id: string;
  cohort_id: string;
  student_id: string;
  reason: 'low_accuracy' | 'low_engagement' | 'high_ai_dependency' | 'inactive';
  metric_value: number | null;
  threshold: number | null;
  computed_at: string;
  resolved_at: string | null;
}

/**
 * The canonical two-user scaffold. Alice is the teacher in cohort A;
 * bob + carol are students there. Dave is the teacher in cohort B (no
 * students). Admin has no cohort memberships.
 */
export function buildTwoUserFixture(): {
  users: UserRow[];
  cohorts: CohortRow[];
  members: CohortMemberRow[];
} {
  return {
    users: [
      { id: 'admin-uuid-0000-0000-0000-000000000001', email: 'admin@trustcal.local', name: 'Admin', role: 'admin' },
      { id: 'alice-uuid-0000-0000-0000-000000000002', email: 'teacher.alice@trustcal.local', name: 'Alice', role: 'teacher' },
      { id: 'dave-uuid-0000-0000-0000-000000000003', email: 'teacher.dave@trustcal.local', name: 'Dave', role: 'teacher' },
      { id: 'bob-uuid-0000-0000-0000-000000000004', email: 'student.bob@trustcal.local', name: 'Bob', role: 'student' },
      { id: 'carol-uuid-0000-0000-0000-000000000005', email: 'student.carol@trustcal.local', name: 'Carol', role: 'student' },
    ],
    cohorts: [
      { id: 'cohort-uuid-0000-0000-0000-000000000001', name: 'Cohort A', institution: null, academic_year: null, description: null },
      { id: 'cohort-uuid-0000-0000-0000-000000000002', name: 'Cohort B', institution: null, academic_year: null, description: null },
    ],
    members: [
      { cohort_id: 'cohort-uuid-0000-0000-0000-000000000001', user_id: 'alice-uuid-0000-0000-0000-000000000002', role: 'teacher' },
      { cohort_id: 'cohort-uuid-0000-0000-0000-000000000001', user_id: 'bob-uuid-0000-0000-0000-000000000004', role: 'student' },
      { cohort_id: 'cohort-uuid-0000-0000-0000-000000000001', user_id: 'carol-uuid-0000-0000-0000-000000000005', role: 'student' },
      { cohort_id: 'cohort-uuid-0000-0000-0000-000000000002', user_id: 'dave-uuid-0000-0000-0000-000000000003', role: 'teacher' },
    ],
  };
}

/** The exact IDs — exported so test cases don't typo them. */
export const IDS = {
  adminId: 'admin-uuid-0000-0000-0000-000000000001',
  aliceId: 'alice-uuid-0000-0000-0000-000000000002',
  daveId: 'dave-uuid-0000-0000-0000-000000000003',
  bobId: 'bob-uuid-0000-0000-0000-000000000004',
  carolId: 'carol-uuid-0000-0000-0000-000000000005',
  cohortAId: 'cohort-uuid-0000-0000-0000-000000000001',
  cohortBId: 'cohort-uuid-0000-0000-0000-000000000002',
} as const;
