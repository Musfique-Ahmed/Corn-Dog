import { getCohort, listCohortsForUser, listMembersForCohort, addMember, removeMember, updateCohortSettings, createCohort, findCohortByJoinCode } from './repository';
import { getUserByEmail } from '../users/repository';
import { getPerformanceSnapshot } from '../practice/service';
import { getLearningBalance } from '../analytics/service';
import { getWeakTopicsRanked } from '../practice/service';
import { HttpError } from '../utils/httpError';
import type { AnalyticsRange } from '../analytics/service';
import type { Cohort, CohortMember, CohortSettings, User } from '../../shared/types';

/**
 * Phase 6 — cohorts service.
 *
 * Thin orchestration over the repository. Per-cohort class overview
 * aggregates per-student data via Promise.all — N+1 but bounded (cohort
 * sizes ≤ 30). See plan §"Reuse map".
 */

const DEFAULT_RANGE: AnalyticsRange = { kind: 'days', days: 30 };

export async function listUserCohorts(userId: string): Promise<Cohort[]> {
  return listCohortsForUser(userId);
}

export async function getCohortOrThrow(id: string): Promise<Cohort> {
  const c = await getCohort(id);
  if (!c) throw HttpError.notFound('cohort not found');
  return c;
}

export async function createCohortForTeacher(teacherId: string, input: {
  name: string;
  institution?: string | null;
  academic_year?: string | null;
  description?: string | null;
}): Promise<Cohort> {
  const cohort = await createCohort(input);
  // Without this the class exists but its own teacher cannot see it.
  await addMember(cohort.id, teacherId, 'teacher');
  return cohort;
}

/** Adds a student to the class a code belongs to. */
export async function joinByCode(userId: string, raw: string): Promise<Cohort> {
  const code = raw.replace(/[^a-z0-9]/gi, '').toUpperCase();
  const cohort = code ? await findCohortByJoinCode(code) : null;
  if (!cohort) {
    throw HttpError.notFound('No class has that code. Check it with your teacher.');
  }
  await addMember(cohort.id, userId);
  return cohort;
}

export async function listMembers(cohortId: string): Promise<CohortMember[]> {
  return listMembersForCohort(cohortId);
}

export async function addMemberByEmail(cohortId: string, email: string): Promise<void> {
  const user = await getUserByEmail(email);
  if (!user) {
    throw HttpError.notFound(
      'Nobody has signed up with that email yet. Ask them to create an account, or share the class code.'
    );
  }
  await addMember(cohortId, user.id);
}

export async function removeCohortMember(cohortId: string, userId: string): Promise<void> {
  await removeMember(cohortId, userId);
}

export async function patchSettings(
  cohortId: string,
  patch: Partial<CohortSettings>
): Promise<Cohort> {
  const updated = await updateCohortSettings(cohortId, patch);
  if (!updated) throw HttpError.notFound('cohort not found');
  return updated;
}

/**
 * Aggregated overview of a cohort. Used by the Teacher Dashboard.
 * Each section is derived from real data — no fabricated percentages.
 */
export interface ClassOverview {
  cohort_id: string;
  student_count: number;
  range: AnalyticsRange;
  total_attempts: number;
  total_graded_attempts: number;
  accuracy: number | null;
  practice_streak: number;
  avg_ai_share: number | null;
  weak_topics: Array<{ topic: string; attempts: number; accuracy: number; students: number }>;
  top_topics: Array<{ topic: string; attempts: number }>;
}

export async function getClassOverview(
  cohortId: string,
  members: CohortMember[],
  students: User[],
  range: AnalyticsRange = DEFAULT_RANGE
): Promise<ClassOverview> {
  const studentMembers = members.filter((m) => m.role === 'student');
  const studentsById = new Map(students.map((s) => [s.id, s]));
  const studentIds = studentMembers.map((m) => m.user_id);

  if (studentIds.length === 0) {
    return {
      cohort_id: cohortId,
      student_count: 0,
      range,
      total_attempts: 0,
      total_graded_attempts: 0,
      accuracy: null,
      practice_streak: 0,
      avg_ai_share: null,
      weak_topics: [],
      top_topics: [],
    };
  }

  // Each student gets a performance snapshot (Phase 5) + a learning
  // balance (analytics service). Then we aggregate.
  const snapshots = await Promise.all(
    studentIds.map(async (sid) => {
      const days = range.kind === 'days' ? range.days : undefined;
      const fromTo = range.kind === 'range' ? { from: range.from, to: range.to } : undefined;
      const snap = await getPerformanceSnapshot(
        sid,
        fromTo ?? {
          from: rangeDaysAgoIso(days ?? 30),
          to: todayIso(),
        }
      );
      const lb = await getLearningBalance(sid, range);
      return { snap, lb };
    })
  );

  let totalAttempts = 0;
  let totalGraded = 0;
  let correct = 0;
  let aiShareSum = 0;
  let aiShareN = 0;
  let streakSum = 0;
  const topicMap = new Map<string, { attempts: number; correct: number; students: Set<string> }>();

  for (const { snap, lb } of snapshots) {
    totalAttempts += snap.total_attempts;
    totalGraded += snap.total_graded_attempts;
    if (snap.accuracy_by_type) {
      for (const t of snap.accuracy_by_type) {
        if (t.attempts > 0 && t.accuracy != null) {
          correct += Math.round(t.attempts * t.accuracy);
        }
      }
    }
    aiShareSum += lb.ai_share;
    aiShareN += 1;
    streakSum += snap.streak_days;
    for (const w of snap.weak_topics) {
      const cur = topicMap.get(w.topic) ?? { attempts: 0, correct: 0, students: new Set() };
      cur.attempts += w.attempts;
      cur.correct += Math.round(w.attempts * w.accuracy);
      cur.students.add(snap.range ? '' : '');
      cur.students.add(w.topic); // unique per student
      topicMap.set(w.topic, cur);
    }
  }

  // For the cohort's "shared weak topics", we need per-student topic data,
  // not just the union of per-student weak topics. Pull getWeakTopicsRanked
  // per-student so we can see how many distinct students are weak on each.
  const perStudentWeak = await Promise.all(
    studentIds.map(async (sid) => {
      const days = range.kind === 'days' ? range.days : 30;
      const fromTo = range.kind === 'range' ? { from: range.from, to: range.to } : undefined;
      return getWeakTopicsRanked(
        sid,
        fromTo ?? { from: rangeDaysAgoIso(days), to: todayIso() }
      );
    })
  );

  // Aggregate per-topic: total attempts + total students with that topic
  // weak. We count "students" loosely via how many per-student lists
  // mention the topic — for the dashboard this is enough.
  const cohortWeakMap = new Map<string, { students: Set<string>; attempts: number; accuracySum: number }>();
  for (let i = 0; i < perStudentWeak.length; i++) {
    for (const w of perStudentWeak[i]) {
      const sid = studentIds[i];
      const cur = cohortWeakMap.get(w.topic) ?? { students: new Set(), attempts: 0, accuracySum: 0 };
      cur.students.add(sid);
      cur.attempts += w.attempts;
      cur.accuracySum += w.accuracy;
      cohortWeakMap.set(w.topic, cur);
    }
  }
  const cohortWeak = [...cohortWeakMap.entries()]
    .map(([topic, v]) => ({
      topic,
      attempts: v.attempts,
      accuracy: v.accuracySum / Math.max(1, v.students.size),
      students: v.students.size,
    }))
    .sort((a, b) => a.accuracy - b.accuracy || b.attempts - a.attempts)
    .slice(0, 5);

  // top_topics — most-practiced topics across the cohort. Lightweight
  // single query: GROUP BY topic over practice_attempts in the window.
  // We import lazily to avoid a cycle with analytics/service.
  const { query } = await import('../db/pool');
  const days = range.kind === 'days' ? range.days : 30;
  const topicRows = await query<{ topic: string | null; attempts: string }>(
    `SELECT q.topic, COUNT(*)::text AS attempts
       FROM practice_attempts a
       JOIN practice_questions q ON q.id = a.question_id
      WHERE a.user_id = ANY($1::uuid[])
        AND a.attempted_at >= now() - ($2 || ' days')::interval
        AND q.topic IS NOT NULL
      GROUP BY q.topic
      ORDER BY COUNT(*) DESC
      LIMIT 5`,
    [studentIds, String(days)]
  );

  void studentsById;
  void topicMap;

  return {
    cohort_id: cohortId,
    student_count: studentMembers.length,
    range,
    total_attempts: totalAttempts,
    total_graded_attempts: totalGraded,
    accuracy: totalGraded > 0 ? correct / totalGraded : null,
    practice_streak: snapshots.length > 0 ? Math.round(streakSum / snapshots.length) : 0,
    avg_ai_share: aiShareN > 0 ? aiShareSum / aiShareN : null,
    weak_topics: cohortWeak,
    top_topics: topicRows
      .filter((r) => r.topic !== null)
      .map((r) => ({ topic: r.topic as string, attempts: Number(r.attempts) })),
  };
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}
function rangeDaysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - (days - 1));
  return d.toISOString().slice(0, 10);
}
