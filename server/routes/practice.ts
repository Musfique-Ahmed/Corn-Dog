import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireUserId } from '../middleware/currentUser';
import {
  defaultPerfRange,
  fetchQuestionDetail,
  generatePracticeQuestion,
  getPerformanceSnapshot,
  getStats,
  getWeakAreas,
  importExamQuestions,
  listPoolQuestions,
  listQuestions,
  submitAttempt,
} from '../practice/service';
import {
  generateFlashcards,
  listFlashcards,
  deleteFlashcard,
} from '../practice/flashcards';
import { trackEvent } from '../analytics/service';
import { recommendForStudent } from '../recommendations/service';
import type { PoolSort } from '../practice/types';
import type { PracticePool } from '../../shared/types';
import { requireUuidParam } from '../utils/uuid';

const router = asyncRouter();

const VALID_QUESTION_TYPES = new Set([
  'mcq',
  'true_false',
  'sba',
  'short_answer',
  'clinical_reasoning',
  'viva',
  'case_based',
]);
const VALID_DIFFICULTIES = new Set(['easy', 'medium', 'hard']);
const VALID_POOLS: ReadonlySet<PracticePool | 'all'> = new Set(['exam', 'ai', 'all']);
const VALID_SORTS: ReadonlySet<PoolSort> = new Set([
  'importance',
  'probability',
  'most_recent_year',
  'created_at',
]);

router.post(
  '/generate',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const {
      topic,
      difficulty,
      question_type,
      resource_ids,
      source_excerpts,
      pool_type,
    } = req.body ?? {};
    if (!topic || !difficulty || !question_type)
      return fail(res, 'topic, difficulty and question_type are required');
    if (!VALID_QUESTION_TYPES.has(question_type))
      return fail(res, `question_type must be one of ${[...VALID_QUESTION_TYPES].join(', ')}`);
    if (!VALID_DIFFICULTIES.has(difficulty))
      return fail(res, 'difficulty must be easy | medium | hard');

    const pool: PracticePool = pool_type === 'exam' ? 'exam' : 'ai';

    await trackEvent(userId, 'practice_question_started', {
      topic,
      difficulty,
      question_type,
      pool_type: pool,
    });

    const q = await generatePracticeQuestion({
      userId,
      topic,
      difficulty,
      question_type,
      pool_type: pool,
      resource_ids,
      source_excerpts,
    });
    return ok(res, q);
  })
);

router.post(
  '/exam/ingest',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const items = (req.body ?? {}).items;
    if (!Array.isArray(items) || items.length === 0)
      return fail(res, 'items must be a non-empty array of exam questions');
    if (items.length > 1000) return fail(res, 'items exceeds 1000-row batch limit');
    const result = await importExamQuestions(userId, items);
    return ok(res, result);
  })
);

router.get(
  '/questions',
  wrap(async (req, res) => {
    const userId = requireUserId(req);

    const q = req.query;

    const poolRaw = typeof q.pool === 'string' ? q.pool : undefined;
    if (poolRaw && !VALID_POOLS.has(poolRaw as PracticePool | 'all')) {
      return fail(res, 'pool must be exam | ai | all');
    }
    const pool = (poolRaw ?? 'all') as PracticePool | 'all';

    const sortRaw = typeof q.sort === 'string' ? q.sort : 'importance';
    if (!VALID_SORTS.has(sortRaw as PoolSort)) {
      return fail(res, `sort must be one of ${[...VALID_SORTS].join(', ')}`);
    }
    const sort = sortRaw as PoolSort;

    if (pool === 'ai' && (sort === 'most_recent_year' || sort === 'probability')) {
      return fail(res, `sort=${sort} is only available for exam pool questions`);
    }

    const type = typeof q.type === 'string' && VALID_QUESTION_TYPES.has(q.type)
      ? (q.type as any)
      : undefined;
    const difficulty = typeof q.difficulty === 'string' && VALID_DIFFICULTIES.has(q.difficulty)
      ? (q.difficulty as any)
      : undefined;
    const topic = typeof q.topic === 'string' ? q.topic : undefined;
    let answered: boolean | undefined;
    if (q.answered === 'true') answered = true;
    else if (q.answered === 'false') answered = false;

    let resourceIds: string[] | undefined;
    if (typeof q.resource_ids === 'string' && q.resource_ids.length > 0) {
      resourceIds = q.resource_ids.split(',').filter((s) => s.length > 0);
    }

    const limit = q.limit ? Math.min(200, Math.max(1, Number(q.limit))) : 200;

    const items = await listPoolQuestions(
      userId,
      {
        pool: pool as any,
        type,
        difficulty,
        topic,
        answered,
        resource_ids: resourceIds,
      },
      sort,
      limit
    );
    return ok(res, items);
  })
);

router.get(
  '/questions/:id',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const q = await fetchQuestionDetail(userId, requireUuidParam(req.params.id, 'question'));
    if (!q) return fail(res, 'Question not found', 404);
    return ok(res, q);
  })
);

router.post(
  '/submit',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { question_id, answer, response_time_ms } = req.body ?? {};
    if (!question_id) return fail(res, 'question_id required');
    const a = await submitAttempt({
      userId,
      questionId: question_id,
      answer,
      response_time_ms,
    });
    await trackEvent(userId, 'practice_question_submitted', {
      question_id,
      correct: a.correct,
      pool_type: a.pool_type,
      question_type: a.question_question_type,
    });
    // answer_correct / answer_incorrect only for boolean outcomes.
    if (a.correct === true) {
      await trackEvent(userId, 'answer_correct', { question_id, pool_type: a.pool_type });
    } else if (a.correct === false) {
      await trackEvent(userId, 'answer_incorrect', { question_id, pool_type: a.pool_type });
    }
    return ok(res, a);
  })
);

router.get(
  '/stats',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const poolRaw = typeof req.query.pool === 'string' ? req.query.pool : undefined;
    if (poolRaw && poolRaw !== 'exam' && poolRaw !== 'ai') {
      return fail(res, 'pool must be exam | ai');
    }
    const stats = await getStats(userId, { pool: poolRaw as PracticePool | undefined });
    return ok(res, stats);
  })
);

router.get(
  '/weak-areas',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const poolRaw = typeof req.query.pool === 'string' ? req.query.pool : undefined;
    if (poolRaw && poolRaw !== 'exam' && poolRaw !== 'ai') {
      return fail(res, 'pool must be exam | ai');
    }
    const items = await getWeakAreas(userId, { pool: poolRaw as PracticePool | undefined });
    return ok(res, items);
  })
);

/**
 * GET /api/practice/performance
 *
 * Phase 5 — single endpoint that powers the Profile page's five new
 * sections. Accepts the same range shape as /analytics/usage:
 *   ?days=N                 → rolling window (default 90)
 *   ?from=YYYY-MM-DD&to=YYYY-MM-DD  → explicit window
 *
 * Returns the full snapshot — accuracy by type, exam vs AI, weak topics,
 * 6-week trend, and deterministic study advice. The LLM paraphrasing
 * step is best-effort; on failure the deterministic text wins.
 */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.get(
  '/performance',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const from = typeof req.query.from === 'string' ? req.query.from : '';
    const to = typeof req.query.to === 'string' ? req.query.to : '';

    let range: { from: string; to: string };
    if (ISO_DATE_RE.test(from) && ISO_DATE_RE.test(to) && from <= to) {
      range = { from, to };
    } else {
      // Rolling window; clamp to [1, 365] days to keep the trend chart sensible.
      const raw = Number(req.query.days ?? 90);
      const days = Number.isFinite(raw) ? Math.min(Math.max(1, Math.floor(raw)), 365) : 90;
      const now = new Date();
      const toD = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const fromD = new Date(toD);
      fromD.setUTCDate(fromD.getUTCDate() - (days - 1));
      range = {
        from: `${fromD.getUTCFullYear()}-${String(fromD.getUTCMonth() + 1).padStart(2, '0')}-${String(fromD.getUTCDate()).padStart(2, '0')}`,
        to: `${toD.getUTCFullYear()}-${String(toD.getUTCMonth() + 1).padStart(2, '0')}-${String(toD.getUTCDate()).padStart(2, '0')}`,
      };
    }

    const snapshot = await getPerformanceSnapshot(userId, range);
    return ok(res, snapshot);
  })
);

// keep `defaultPerfRange` referenced so it isn't tree-shaken before tests.
void defaultPerfRange;

// Flashcards
router.post(
  '/flashcards',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { count, from_answer, resource_ids, topic } = req.body ?? {};
    const cards = await generateFlashcards({
      userId,
      count: Number(count) || 5,
      from_answer,
      resource_ids,
      topic,
    });
    await trackEvent(userId, 'flashcards_created', { count: cards.length });
    return ok(res, cards);
  })
);

router.get(
  '/flashcards',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const cards = await listFlashcards(userId, Number(req.query.limit) || 100);
    return ok(res, cards);
  })
);

router.delete(
  '/flashcards/:id',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    await deleteFlashcard(userId, requireUuidParam(req.params.id, 'flashcard'));
    return ok(res, { deleted: true });
  })
);

/**
 * GET /api/practice/recommended — Phase 7. Server-curated practice for the
 * signed-in user, deduped by topic and capped at `limit`.
 * Query: ?limit=N (default 10, max 50).
 *
 * Lives here (under /api/practice) so the client-side api.ts surface reads
 * naturally; the heavy lifting is in server/recommendations/service.ts.
 */
router.get(
  '/recommended',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 10)));
    const list = await recommendForStudent(userId, limit);
    return ok(res, list);
  })
);

export default router;
