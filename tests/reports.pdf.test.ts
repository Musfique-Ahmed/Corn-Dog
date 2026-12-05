import test from 'node:test';
import assertStrict from 'node:assert/strict';
import {
  generateClassReport,
  generateStudentReport,
} from '../server/reports/pdf';
import type {
  Cohort,
  User,
  AtRiskAlert,
  PerformanceSnapshot,
} from '../shared/types';
import type { AnalyticsRange } from '../server/analytics/service';

/**
 * Phase 6 — PDF report contract pins.
 *
 * Pins:
 *  - Both generators return a Buffer (not a string, not a stream).
 *  - Output starts with the `%PDF` magic bytes (RFC 8110 §7.5.2).
 *  - Output is at least 1 KB (real content, not a stub).
 *  - Generators don't throw on minimal input.
 *  - Generators tolerate null accuracy / null AI share (rendered as "—").
 */

const RANGE: AnalyticsRange = { kind: 'days', days: 30 };

function mkCohort(name: string): Cohort {
  return {
    id: 'c1',
    name,
    institution: null,
    academic_year: null,
    description: null,
    settings: {},
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function mkUser(name: string): User {
  return {
    id: 'u1',
    email: `${name.toLowerCase()}@trustcal.local`,
    name,
    role: 'student',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function mkSnapshot(): PerformanceSnapshot {
  return {
    range: { from: '2026-01-01', to: '2026-01-30' },
    accuracy_by_type: [
      { question_type: 'sba', attempts: 20, accuracy: 0.7, auto_graded: true },
      { question_type: 'true_false', attempts: 15, accuracy: 0.6, auto_graded: true },
      { question_type: 'case_based', attempts: 10, accuracy: 0.5, auto_graded: false },
      { question_type: 'short_answer', attempts: 5, accuracy: 0.4, auto_graded: false },
    ],
    pool_accuracy: [
      { pool: 'exam', attempts: 25, accuracy: 0.64 },
      { pool: 'ai', attempts: 25, accuracy: 0.56 },
    ],
    weak_topics: [{ topic: 'DKA', attempts: 12, accuracy: 0.42 }],
    trend_weeks: [
      { week_start: '2026-01-06', attempts: 10, accuracy: 0.5 },
      { week_start: '2026-01-13', attempts: 12, accuracy: 0.65 },
    ],
    advice: [{ key: 'weak_topic', text: 'Focus on DKA.' }],
    total_attempts: 50,
    total_graded_attempts: 50,
    streak_days: 4,
  };
}

test('generateClassReport: returns a Buffer', async () => {
  const buf = await generateClassReport({
    cohort: mkCohort('Cohort A'),
    range: RANGE,
    studentCount: 12,
    totalAttempts: 348,
    accuracy: 0.72,
    practiceStreak: 4,
    avgAiShare: 0.18,
    weakTopics: [
      { topic: 'DKA', attempts: 64, accuracy: 0.42, students: 9 },
    ],
    topTopics: [{ topic: 'ECG', attempts: 88 }],
    alerts: [],
  });
  assertStrict.ok(Buffer.isBuffer(buf));
});

test('generateClassReport: starts with %PDF magic bytes', async () => {
  const buf = await generateClassReport({
    cohort: mkCohort('Cohort A'),
    range: RANGE,
    studentCount: 1,
    totalAttempts: 0,
    accuracy: null,
    practiceStreak: 0,
    avgAiShare: null,
    weakTopics: [],
    topTopics: [],
    alerts: [],
  });
  const head = buf.subarray(0, 4).toString('ascii');
  assertStrict.equal(head, '%PDF');
});

test('generateClassReport: size > 1 KB', async () => {
  const buf = await generateClassReport({
    cohort: mkCohort('Cohort A'),
    range: RANGE,
    studentCount: 5,
    totalAttempts: 100,
    accuracy: 0.7,
    practiceStreak: 3,
    avgAiShare: 0.2,
    weakTopics: [{ topic: 'DKA', attempts: 10, accuracy: 0.5, students: 2 }],
    topTopics: [{ topic: 'ECG', attempts: 40 }],
    alerts: [],
  });
  assertStrict.ok(buf.byteLength > 1024, `expected > 1KB, got ${buf.byteLength}`);
});

test('generateClassReport: with one alert — output grows past the alert-free baseline', async () => {
  const alert: AtRiskAlert = {
    id: 'a1',
    cohort_id: 'c1',
    student_id: 's1',
    reason: 'low_accuracy',
    metric_value: 0.4,
    threshold: 0.55,
    computed_at: '2026-01-15T00:00:00Z',
    resolved_at: null,
  };
  const base = await generateClassReport({
    cohort: mkCohort('Cohort A'),
    range: RANGE,
    studentCount: 3,
    totalAttempts: 50,
    accuracy: 0.6,
    practiceStreak: 2,
    avgAiShare: 0.3,
    weakTopics: [],
    topTopics: [],
    alerts: [],
  });
  const withAlert = await generateClassReport({
    cohort: mkCohort('Cohort A'),
    range: RANGE,
    studentCount: 3,
    totalAttempts: 50,
    accuracy: 0.6,
    practiceStreak: 2,
    avgAiShare: 0.3,
    weakTopics: [],
    topTopics: [],
    alerts: [alert],
  });
  assertStrict.ok(
    withAlert.byteLength > base.byteLength,
    `expected alert PDF (${withAlert.byteLength}) > baseline (${base.byteLength})`
  );
});

test('generateStudentReport: returns a Buffer starting with %PDF, size > 1 KB', async () => {
  const buf = await generateStudentReport({
    student: mkUser('Bob'),
    range: RANGE,
    snapshot: mkSnapshot(),
  });
  assertStrict.ok(Buffer.isBuffer(buf));
  assertStrict.equal(buf.subarray(0, 4).toString('ascii'), '%PDF');
  assertStrict.ok(buf.byteLength > 1024, `expected > 1KB, got ${buf.byteLength}`);
});

test('generateStudentReport: minimal snapshot (all zeros, null accuracies) — no throw', async () => {
  const buf = await generateStudentReport({
    student: mkUser('S'),
    range: RANGE,
    snapshot: {
      range: { from: '2026-01-01', to: '2026-01-30' },
      accuracy_by_type: [
        { question_type: 'sba', attempts: 0, accuracy: null, auto_graded: true },
        { question_type: 'true_false', attempts: 0, accuracy: null, auto_graded: true },
        { question_type: 'case_based', attempts: 0, accuracy: null, auto_graded: false },
        { question_type: 'short_answer', attempts: 0, accuracy: null, auto_graded: false },
      ],
      pool_accuracy: [
        { pool: 'exam', attempts: 0, accuracy: null },
        { pool: 'ai', attempts: 0, accuracy: null },
      ],
      weak_topics: [],
      trend_weeks: [],
      advice: [],
      total_attempts: 0,
      total_graded_attempts: 0,
      streak_days: 0,
    },
  });
  assertStrict.equal(buf.subarray(0, 4).toString('ascii'), '%PDF');
});
