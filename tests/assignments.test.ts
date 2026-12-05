import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 6 — assignments contract pins.
 *
 * Mirrors the predicate in server/assignments/repository.ts (cohort-vs-
 * individual targeting join) and server/assignments/service.ts (status
 * badge computation).
 */

interface Assignment {
  id: string;
  cohort_id: string;
  target_kind: 'cohort' | 'individual';
  practice_question_id: string | null;
  status: 'draft' | 'active' | 'closed';
  due_at: string | null;
}

function listForStudent(
  assignments: Assignment[],
  targets: Array<{ assignment_id: string; student_id: string }>,
  memberCohortIds: string[],
  studentId: string
): Assignment[] {
  // cohort-targeted AND student is in the cohort
  const cohort = assignments.filter(
    (a) => a.target_kind === 'cohort' && memberCohortIds.includes(a.cohort_id)
  );
  // individual-targeted AND student is in the targets table
  const individualIds = new Set(
    targets.filter((t) => t.student_id === studentId).map((t) => t.assignment_id)
  );
  const individual = assignments.filter((a) => a.target_kind === 'individual' && individualIds.has(a.id));
  return [...cohort, ...individual].filter((a) => a.status !== 'draft');
}

function computeBadge(
  assignment: Assignment,
  hasAttempt: boolean,
  now: Date
): 'closed' | 'completed' | 'assigned' | 'due-soon' | 'due-today' | 'overdue' {
  if (assignment.status === 'closed') return 'closed';
  if (hasAttempt) return 'completed';
  if (!assignment.due_at) return 'assigned';
  const due = new Date(assignment.due_at);
  const startOfToday = new Date(now);
  startOfToday.setUTCHours(0, 0, 0, 0);
  const startOfDue = new Date(due);
  startOfDue.setUTCHours(0, 0, 0, 0);
  const msPerDay = 1000 * 60 * 60 * 24;
  const diff = Math.floor((startOfDue.getTime() - startOfToday.getTime()) / msPerDay);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'due-today';
  if (diff <= 3) return 'due-soon';
  return 'assigned';
}

const a: Assignment = {
  id: 'a1', cohort_id: 'A', target_kind: 'cohort', practice_question_id: 'q1',
  status: 'active', due_at: null,
};

test('listForStudent: cohort-targeted, member of cohort → included', () => {
  const out = listForStudent([a], [], ['A'], 'bob');
  assertStrict.equal(out.length, 1);
});

test('listForStudent: cohort-targeted, NOT a member → excluded', () => {
  const out = listForStudent([a], [], ['B'], 'bob');
  assertStrict.equal(out.length, 0);
});

test('listForStudent: individual-targeted, listed in targets → included', () => {
  const indiv: Assignment = { ...a, id: 'a2', target_kind: 'individual' };
  const out = listForStudent([indiv], [{ assignment_id: 'a2', student_id: 'bob' }], [], 'bob');
  assertStrict.equal(out.length, 1);
});

test('listForStudent: individual-targeted, NOT listed → excluded', () => {
  const indiv: Assignment = { ...a, id: 'a2', target_kind: 'individual' };
  const out = listForStudent([indiv], [], [], 'bob');
  assertStrict.equal(out.length, 0);
});

test('listForStudent: draft status excluded; active+closed included', () => {
  const drafts: Assignment = { ...a, id: 'draft', status: 'draft' };
  const out = listForStudent([a, drafts], [], ['A'], 'bob');
  assertStrict.deepEqual(out.map((x) => x.id).sort(), ['a1']);
});

test('computeBadge: status=closed wins over everything', () => {
  const closed: Assignment = { ...a, status: 'closed' };
  // Even with hasAttempt=true, closed still wins.
  assertStrict.equal(computeBadge(closed, true, new Date('2026-01-01')), 'closed');
});

test('computeBadge: hasAttempt=true wins over due-date triage', () => {
  const overdue: Assignment = { ...a, due_at: '2020-01-01T00:00:00Z' };
  assertStrict.equal(computeBadge(overdue, true, new Date('2026-01-01')), 'completed');
});

test('computeBadge: no due_at → assigned', () => {
  assertStrict.equal(computeBadge(a, false, new Date('2026-01-01')), 'assigned');
});

test('computeBadge: due in 2 days → due-soon', () => {
  const due: Assignment = { ...a, due_at: '2026-01-03T00:00:00Z' };
  assertStrict.equal(computeBadge(due, false, new Date('2026-01-01T00:00:00Z')), 'due-soon');
});

test('computeBadge: due today → due-today', () => {
  const due: Assignment = { ...a, due_at: '2026-01-01T15:00:00Z' };
  assertStrict.equal(computeBadge(due, false, new Date('2026-01-01T00:00:00Z')), 'due-today');
});

test('computeBadge: due in the past → overdue', () => {
  const due: Assignment = { ...a, due_at: '2025-12-30T00:00:00Z' };
  assertStrict.equal(computeBadge(due, false, new Date('2026-01-01T00:00:00Z')), 'overdue');
});

test('computeBadge: due in 4+ days → assigned (no longer due-soon)', () => {
  const due: Assignment = { ...a, due_at: '2026-01-10T00:00:00Z' };
  assertStrict.equal(computeBadge(due, false, new Date('2026-01-01T00:00:00Z')), 'assigned');
});
