import { ai } from '../ai/ollama';
import { query } from '../db/pool';
import { log } from '../logger';
import { retrieveRelevantChunksForResources } from '../chat/repository';
import { getPreferences } from '../users/repository';
import { trackEvent } from '../analytics/service';
import { sanitizeMessage } from '../utils/describeForCaller';
import { HttpError } from '../utils/httpError';
import {
  computeImportance,
  computeProbability,
} from './scoring';
import { ai as defaultAi } from '../ai/ollama';
import {
  AdviceInputs,
  generateAdvice,
  paraphraseAdvice,
} from './advice';
import { recordAttemptForAssignment } from '../assignments/progress';
import type {
  AccuracyByType,
  AdviceItem,
  ExamIngestResult,
  ExamQuestionIngest,
  PerformanceSnapshot,
  PoolAccuracy,
  PoolFilter,
  PoolListItem,
  PoolSort,
  PoolStats,
  TrendWeek,
  WeakTopic,
} from './types';
import { EXAM_YEARS_REPRESENTED_DEFAULT } from './types';
import type {
  Difficulty,
  PracticeAttempt,
  PracticePool,
  PracticeQuestion,
  QuestionType,
} from '../../shared/types';

interface GenerateQuestionInput {
  userId: string;
  topic: string;
  difficulty: Difficulty;
  question_type: QuestionType;
  pool_type?: PracticePool;
  resource_ids?: string[];
  source_excerpts?: string[];
}

interface GeneratedJson {
  question_type: QuestionType;
  question: string;
  options?: string[];
  correct_answer?: string | number | string[] | boolean;
  explanation?: string;
  difficulty: Difficulty;
  topic: string;
  /** Free-text, educational relevance paragraph. Never claims exam history. */
  why_this_matters?: string;
}

const VALID_TOPIC_DIFFICULTIES: ReadonlySet<Difficulty> = new Set(['easy', 'medium', 'hard']);
const VALID_QUESTION_TYPES: ReadonlySet<QuestionType> = new Set([
  'mcq',
  'true_false',
  'sba',
  'short_answer',
  'clinical_reasoning',
  'viva',
  'case_based',
]);

export async function generatePracticeQuestion(
  input: GenerateQuestionInput
): Promise<PracticeQuestion> {
  // Gather source excerpts from chat-scoped resources.
  let excerpts: string[] = input.source_excerpts ?? [];
  let retrievalResourceIds: string[] = [];
  if (excerpts.length === 0 && input.resource_ids && input.resource_ids.length > 0) {
    const retrieved = await retrieveRelevantChunksForResources(
      input.topic,
      input.userId,
      input.resource_ids,
      5
    );
    excerpts = retrieved.map((r) => r.content);
    retrievalResourceIds = Array.from(new Set(retrieved.map((r) => r.resource_id)));
    // Fall back to the user-supplied set if retrieval returned nothing.
    if (retrievalResourceIds.length === 0) retrievalResourceIds = [...input.resource_ids];
  }

  const prefs = await getPreferences(input.userId);
  const pool = input.pool_type ?? 'ai';

  // The prompt has to describe the same shape the validator accepts and
  // the client renders.
  //
  // `mcq`, `sba` and `case_based` are all answered by picking one of the
  // options — the client renders all three with the same letter-based
  // picker (`PracticeAnswerCard`), and `validate()` requires an options
  // array for exactly those three. The prompt used to treat `sba` and
  // `case_based` as free-text types and told the model to answer with
  // `"options": null`, which the validator then rejected — so every
  // single-best-answer question failed to generate, and the route
  // answered 500.
  const isOptionPick = input.question_type === 'mcq'
    || input.question_type === 'sba'
    || input.question_type === 'case_based';
  const isTrueFalse = input.question_type === 'true_false';

  const optionsShape = isOptionPick
    ? '["A. ...", "B. ...", "C. ...", "D. ..."]'
    : isTrueFalse
      ? '["True", "False"]'
      : 'null';
  const correctAnswerShape = isOptionPick
    ? '"A"'
    : isTrueFalse
      ? 'true'
      : '"<expected answer>"';
  const optionsInstruction = isOptionPick
    ? 'Give exactly four options and set "correct_answer" to the letter of the single best option ("A", "B", "C" or "D").'
    : isTrueFalse
      ? 'Set "correct_answer" to the boolean true or false.'
      : 'Set "options" to null and provide a free-text correct_answer. For short_answer, the correct_answer is a model answer; the UI reveals it instead of auto-grading.';

  const sys = `You are TrustCal AI, generating a ${input.difficulty} ${input.question_type.toUpperCase()} question on "${input.topic}" for a ${prefs.study_level} medical student.

This is an AI-Generated practice question. Do NOT claim it is a verified historical exam item. Do NOT mention any year, exam name, or frequency in your output.

EVIDENCE (cite these in your explanation):
${excerpts.length === 0 ? '(no source materials in scope — generate a generally accepted question on the topic, suitable for a ${input.difficulty}-level MBBS student)' : excerpts.map((e, i) => `[${i + 1}] ${e.slice(0, 700)}`).join('\n\n')}

Return STRICT JSON only (no prose), with this exact shape:
{
  "question_type": "${input.question_type}",
  "question": "<the question prompt>",
  "options": ${optionsShape},
  "correct_answer": ${correctAnswerShape},
  "explanation": "<short educational explanation referencing [1] [2] where appropriate>",
  "difficulty": "${input.difficulty}",
  "topic": "${input.topic.replace(/"/g, '\\"')}",
  "why_this_matters": "<one-paragraph educational relevance, no exam-frequency claims>"
}

${optionsInstruction}`;

  let attempts = 0;
  let lastErr: unknown = null;
  while (attempts < 2) {
    attempts++;
    try {
      const raw = await ai.generate(
        [
          { role: 'system', content: sys },
          { role: 'user', content: `Generate a ${input.difficulty} ${input.question_type} question on "${input.topic}".` },
        ],
        { format: 'json', temperature: 0.4, max_tokens: 800 }
      );

      const parsed = parseAndRepair(raw, input);
      if (!parsed) {
        lastErr = new Error('Failed to parse model JSON');
        continue;
      }
      const stored = await persistQuestion(
        input.userId,
        parsed,
        pool,
        retrievalResourceIds
      );
      return stored;
    } catch (err) {
      // A missing key or a used-up limit: the message is for the user, and a
      // second attempt would fail the same way.
      if (err instanceof HttpError) throw err;
      lastErr = err;
      log.warn('question generation attempt failed', {
        attempt: attempts,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  log.error('question generation failed', {
    err: lastErr instanceof Error ? lastErr.message : String(lastErr),
  });
  throw new HttpError(502, 'The AI did not return a usable question. Try again, or reword the topic.');
}

function parseAndRepair(raw: string, input: GenerateQuestionInput): GeneratedJson | null {
  for (const text of [raw, raw.match(/\{[\s\S]*\}/)?.[0]]) {
    if (!text) continue;
    let j: unknown;
    try {
      j = JSON.parse(text);
    } catch {
      continue;
    }
    if (!validate(j, input)) continue;
    // What was asked for is known; the model does not always repeat it, and a
    // reworded topic would split the student's results for it.
    const question: GeneratedJson = {
      ...j,
      question_type: input.question_type,
      difficulty: input.difficulty,
      topic: input.topic,
    };
    if (Array.isArray(question.options) && input.question_type !== 'true_false') {
      const letter = optionLetter(question.correct_answer, question.options);
      if (!letter) continue;
      question.correct_answer = letter;
    }
    return question;
  }
  return null;
}

/**
 * The letter of the option an answer names.
 *
 * Accepts the letter itself, a labelled option ("A. Preload") or the option's
 * text, because questions reach the database in all three forms.
 */
export function optionLetter(answer: unknown, options: unknown): string | null {
  if (typeof answer !== 'string') return null;
  const labelled = answer.trim().match(/^([A-H])(?:[.):]|$)/i);
  if (labelled) return labelled[1].toUpperCase();
  if (!Array.isArray(options)) return null;
  const text = (v: unknown) => String(v).replace(/^\s*[A-H][.):]\s*/i, '').trim().toLowerCase();
  const index = options.findIndex((o) => text(o) === text(answer));
  return index >= 0 ? String.fromCharCode(65 + index) : null;
}

function validate(j: unknown, input: GenerateQuestionInput): j is GeneratedJson {
  if (!j || typeof j !== 'object') return false;
  const o = j as Record<string, unknown>;
  if (typeof o.question !== 'string' || o.question.trim().length === 0) return false;
  if (input.question_type === 'mcq' || input.question_type === 'sba' || input.question_type === 'case_based') {
    if (!Array.isArray(o.options) || o.options.length < 2) return false;
    if (o.correct_answer === undefined) return false;
  } else if (input.question_type === 'true_false') {
    if (o.correct_answer === undefined) return false;
  } else {
    // short_answer / clinical_reasoning / viva
    if (o.correct_answer === undefined) return false;
  }
  return true;
}

async function persistQuestion(
  userId: string,
  j: GeneratedJson,
  pool: PracticePool,
  resourceIds: string[]
): Promise<PracticeQuestion> {
  const rows = await query<PracticeQuestion>(
    `INSERT INTO practice_questions
       (user_id, pool_type, resource_id, topic, difficulty, question_type,
        question, options, correct_answer, explanation, source_chunk_ids,
        why_this_matters, exam_years, frequency, probability, importance, most_recent_year)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING *`,
    [
      userId,
      pool,
      resourceIds[0] ?? null,
      j.topic ?? null,
      j.difficulty ?? null,
      j.question_type,
      j.question,
      j.options ? JSON.stringify(j.options) : null,
      JSON.stringify(j.correct_answer ?? null),
      j.explanation ?? null,
      [],
      j.why_this_matters ?? null,
      [],
      0,
      0,
      0,
      null,
    ]
  );
  const question = rows[0];
  if (resourceIds.length > 0) {
    await linkQuestionResources(question.id, resourceIds);
  }
  return question;
}

async function linkQuestionResources(questionId: string, resourceIds: string[]): Promise<void> {
  if (resourceIds.length === 0) return;
  const dedup = Array.from(new Set(resourceIds));
  // ON CONFLICT DO NOTHING keeps the M:N idempotent for re-imports.
  for (const resourceId of dedup) {
    await query(
      `INSERT INTO practice_question_resources (question_id, resource_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [questionId, resourceId]
    );
  }
}

// ---------------------------------------------------------------------------
// Exam question ingest (POST /api/practice/exam/ingest)
// ---------------------------------------------------------------------------

const ALLOWED_INGEST_TYPES: ReadonlySet<QuestionType> = new Set([
  'mcq',
  'true_false',
  'sba',
  'short_answer',
  'case_based',
]);

/**
 * Ingests a batch of exam-pool questions. Each row is validated independently
 * and skipped on shape errors — never does a single bad row fail the whole
 * batch. Idempotent via the (topic, question) lookup before INSERT.
 *
 * Emits the `exam_bank_ingested` analytics event on success.
 */
export async function importExamQuestions(
  userId: string,
  rows: ExamQuestionIngest[]
): Promise<ExamIngestResult> {
  const result: ExamIngestResult = { ingested: 0, skipped: 0, errors: [] };
  if (!Array.isArray(rows) || rows.length === 0) return result;

  const currentYear = new Date().getUTCFullYear();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      if (!row || typeof row !== 'object') {
        result.errors.push({ index: i, reason: 'row is not an object' });
        continue;
      }
      if (typeof row.topic !== 'string' || row.topic.trim().length === 0) {
        result.errors.push({ index: i, reason: 'topic required' });
        continue;
      }
      if (!VALID_TOPIC_DIFFICULTIES.has(row.difficulty)) {
        result.errors.push({ index: i, reason: 'difficulty must be easy|medium|hard' });
        continue;
      }
      if (!ALLOWED_INGEST_TYPES.has(row.question_type)) {
        result.errors.push({ index: i, reason: `question_type ${row.question_type} not allowed` });
        continue;
      }
      if (typeof row.question !== 'string' || row.question.trim().length === 0) {
        result.errors.push({ index: i, reason: 'question text required' });
        continue;
      }
      if (!Array.isArray(row.exam_years) || row.exam_years.length === 0) {
        result.errors.push({ index: i, reason: 'exam_years (non-empty array) required' });
        continue;
      }
      if (!Number.isFinite(row.frequency) || row.frequency <= 0) {
        result.errors.push({ index: i, reason: 'frequency must be positive integer' });
        continue;
      }
      if (!Number.isFinite(row.most_recent_year)) {
        result.errors.push({ index: i, reason: 'most_recent_year required' });
        continue;
      }
      if (row.most_recent_year > currentYear) {
        result.errors.push({ index: i, reason: `most_recent_year ${row.most_recent_year} is in the future` });
        continue;
      }
      if (row.question_type === 'mcq' || row.question_type === 'sba' || row.question_type === 'case_based') {
        if (!Array.isArray(row.options) || row.options.length < 2) {
          result.errors.push({ index: i, reason: `${row.question_type} requires options (>=2)` });
          continue;
        }
      }
      if (row.correct_answer === undefined || row.correct_answer === null) {
        result.errors.push({ index: i, reason: 'correct_answer required' });
        continue;
      }

      const yearsRepresented = row.years_represented ?? EXAM_YEARS_REPRESENTED_DEFAULT;
      const probability = computeProbability(row.exam_years, yearsRepresented);
      const importance = computeImportance({
        frequency: row.frequency,
        mostRecentYear: row.most_recent_year,
        currentYear,
      });

      // Skip duplicates by (topic, question).
      const existing = await query<{ id: string }>(
        `SELECT id FROM practice_questions
         WHERE user_id = $1 AND pool_type = 'exam'
           AND topic = $2 AND question = $3
         LIMIT 1`,
        [userId, row.topic, row.question]
      );
      if (existing.length > 0) {
        result.skipped++;
        continue;
      }

      const inserted = await query<PracticeQuestion>(
        `INSERT INTO practice_questions
           (user_id, pool_type, topic, subtopic, difficulty, question_type,
            question, options, correct_answer, explanation,
            exam_years, frequency, probability, importance, most_recent_year)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING *`,
        [
          userId,
          'exam',
          row.topic,
          row.subtopic ?? null,
          row.difficulty,
          row.question_type,
          row.question,
          row.options ? JSON.stringify(row.options) : null,
          JSON.stringify(row.correct_answer ?? null),
          row.explanation ?? null,
          row.exam_years,
          row.frequency,
          probability,
          importance,
          row.most_recent_year,
        ]
      );
      const question = inserted[0];

      if (Array.isArray(row.resource_ids) && row.resource_ids.length > 0) {
        await linkQuestionResources(question.id, row.resource_ids);
      }
      result.ingested++;
    } catch (err) {
      // F3-T4 — the reason is returned to the caller, so it names the
      // failure but not the internals. The detail goes to the log.
      const raw = err instanceof Error ? err.message : String(err);
      log.warn('exam bank row rejected', { index: i, err: raw });
      result.errors.push({
        index: i,
        reason: sanitizeMessage(raw),
      });
    }
  }

  if (result.ingested > 0) {
    await trackEvent(userId, 'exam_bank_ingested', {
      ingested: result.ingested,
      skipped: result.skipped,
      error_count: result.errors.length,
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// List + filter + sort (Library tab)
// ---------------------------------------------------------------------------

const SORT_COLUMN: Record<PoolSort, string> = {
  importance: 'importance DESC',
  probability: 'probability DESC',
  most_recent_year: 'most_recent_year DESC NULLS LAST',
  created_at: 'created_at DESC',
};

/**
 * Returns the user's questions filtered by `filter`, sorted by `sort`,
 * capped at `limit`. When `filter.resource_ids` is supplied, only
 * questions whose `practice_question_resources` intersect that set are
 * returned; questions with no resource mapping are returned only when no
 * resource filter is applied.
 *
 * For the `answered` filter, a LEFT JOIN to `practice_attempts` is used.
 */
export async function listPoolQuestions(
  userId: string,
  filter: PoolFilter = {},
  sort: PoolSort = 'importance',
  limit: number = 200
): Promise<PoolListItem[]> {
  const params: unknown[] = [userId];
  const where: string[] = ['q.user_id = $1'];

  if (filter.pool && filter.pool !== 'all') {
    params.push(filter.pool);
    where.push(`q.pool_type = $${params.length}`);
  }

  if (filter.type) {
    params.push(filter.type);
    where.push(`q.question_type = $${params.length}`);
  }

  if (filter.difficulty) {
    params.push(filter.difficulty);
    where.push(`q.difficulty = $${params.length}`);
  }

  if (filter.topic && filter.topic.trim().length > 0) {
    params.push(`%${filter.topic.trim()}%`);
    where.push(`q.topic ILIKE $${params.length}`);
  }

  // Resource scoping via M:N. If no filter supplied, include questions
  // with empty resource_ids too — they're unscoped but valid.
  let joinClause = '';
  if (filter.resource_ids && filter.resource_ids.length > 0) {
    params.push(filter.resource_ids);
    joinClause = `JOIN practice_question_resources pqr
                  ON pqr.question_id = q.id AND pqr.resource_id = ANY($${params.length}::uuid[])`;
  }

  if (filter.answered === true) {
    where.push(`EXISTS (SELECT 1 FROM practice_attempts a WHERE a.question_id = q.id AND a.user_id = $1)`);
  } else if (filter.answered === false) {
    where.push(`NOT EXISTS (SELECT 1 FROM practice_attempts a WHERE a.question_id = q.id AND a.user_id = $1)`);
  }

  // Reject sorts that don't apply when the active pool is ai.
  // The check is performed by the caller (the route), not here — by the
  // time we reach the SQL builder the sort key has already been validated.

  const cap = Math.min(Math.max(limit, 1), 200);
  params.push(cap);

  const sql = `
    SELECT q.*,
           EXISTS (SELECT 1 FROM practice_attempts a WHERE a.question_id = q.id AND a.user_id = $1) AS answered
    FROM practice_questions q
    ${joinClause}
    WHERE ${where.join(' AND ')}
    ORDER BY ${SORT_COLUMN[sort]}
    LIMIT $${params.length}
  `;

  const rows = await query<PoolListItem>(sql, params);
  if (rows.length > 0) {
    await hydrateResourceIds(rows);
  }
  return rows;
}

async function hydrateResourceIds(rows: PracticeQuestion[]): Promise<void> {
  if (rows.length === 0) return;
  const ids = rows.map((r) => r.id);
  const links = await query<{ question_id: string; resource_id: string }>(
    `SELECT question_id, resource_id FROM practice_question_resources
     WHERE question_id = ANY($1::uuid[])`,
    [ids]
  );
  const byQ = new Map<string, string[]>();
  for (const l of links) {
    const list = byQ.get(l.question_id) ?? [];
    list.push(l.resource_id);
    byQ.set(l.question_id, list);
  }
  for (const row of rows) {
    row.resource_ids = byQ.get(row.id) ?? [];
  }
}

/** Fetches a single question with `resource_ids` populated. */
/**
 * The assignments through which `$2` was given question `q`: the ones for a
 * class they are in, or addressed to them.
 */
const ASSIGNED_TO_STUDENT = `
  SELECT a.id FROM assignments a
   WHERE a.practice_question_id = q.id
     AND a.status IN ('active', 'closed')
     AND CASE a.target_kind
           WHEN 'cohort' THEN EXISTS (
             SELECT 1 FROM cohort_members m
              WHERE m.cohort_id = a.cohort_id AND m.user_id = $2 AND m.role = 'student')
           ELSE EXISTS (
             SELECT 1 FROM assignment_targets t
              WHERE t.assignment_id = a.id AND t.student_id = $2)
         END`;

/** A question the user owns, or one their teacher assigned to them. */
async function findQuestionFor(userId: string, id: string): Promise<PracticeQuestion | null> {
  const rows = await query<PracticeQuestion>(
    `SELECT q.* FROM practice_questions q
      WHERE q.id = $1 AND (q.user_id = $2 OR EXISTS (${ASSIGNED_TO_STUDENT}))`,
    [id, userId]
  );
  return rows[0] ?? null;
}

export async function fetchQuestionDetail(userId: string, id: string): Promise<PracticeQuestion | null> {
  const question = await findQuestionFor(userId, id);
  if (!question) return null;
  await hydrateResourceIds([question]);
  if (question.user_id !== userId) {
    // The teacher's question: its answer comes with the student's own.
    const tried = await query(
      `SELECT 1 FROM practice_attempts WHERE user_id = $1 AND question_id = $2 LIMIT 1`,
      [userId, id]
    );
    if (tried.length === 0) return { ...question, correct_answer: null, explanation: null };
  }
  return question;
}

/**
 * Legacy thin wrapper for the existing `GET /api/practice/questions` route.
 * Maps `topic` to a topic-filtered pool list with `created_at` sort.
 */
export async function listQuestions(
  userId: string,
  opts: { topic?: string; limit?: number } = {}
): Promise<PracticeQuestion[]> {
  const items = await listPoolQuestions(
    userId,
    { topic: opts.topic },
    'created_at',
    opts.limit ?? 50
  );
  return items;
}

// ---------------------------------------------------------------------------
// Attempt submission + grading
// ---------------------------------------------------------------------------

export async function submitAttempt(input: {
  userId: string;
  questionId: string;
  answer: unknown;
  response_time_ms?: number;
}): Promise<PracticeAttempt> {
  const q = await findQuestionFor(input.userId, input.questionId);
  if (!q) throw HttpError.notFound('Question not found');

  const { correct, score } = grade(q, input.answer);

  const rows = await query<PracticeAttempt>(
    `INSERT INTO practice_attempts
       (user_id, question_id, answer, correct, score, response_time,
        pool_type, question_topic, question_difficulty, question_question_type)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      input.userId,
      input.questionId,
      JSON.stringify(input.answer ?? null),
      correct,
      score,
      input.response_time_ms ?? null,
      q.pool_type ?? 'ai',
      q.topic ?? null,
      q.difficulty ?? null,
      q.question_type,
    ]
  );
  const attempt = rows[0];

  // Tell the teacher's side. A failure here must not lose the answer.
  try {
    const assigned = await query<{ id: string }>(
      `SELECT x.id FROM practice_questions q, LATERAL (${ASSIGNED_TO_STUDENT}) x WHERE q.id = $1`,
      [input.questionId, input.userId]
    );
    for (const { id } of assigned) {
      await recordAttemptForAssignment({
        assignmentId: id,
        studentId: input.userId,
        attemptId: attempt.id,
        score: correct === null ? null : score,
      });
    }
  } catch (err) {
    log.warn('recordAttemptForAssignment failed', {
      question_id: input.questionId,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  return attempt;
}

interface GradeResult {
  correct: boolean | null;
  score: number;
}

/**
 * Grading per question type. `short_answer` returns `correct=null, score=0`
 * — the model answer is revealed client-side rather than auto-scored.
 * All other types attempt an automatic comparison.
 */
function grade(q: PracticeQuestion, answer: unknown): GradeResult {
  const type = q.question_type;

  if (type === 'mcq' || type === 'sba' || type === 'case_based') {
    return gradeMultipleChoice(q, answer);
  }

  if (type === 'true_false') {
    return gradeTrueFalse(q, answer);
  }

  if (type === 'short_answer' || type === 'clinical_reasoning' || type === 'viva') {
    // Free-text: lexical overlap (preserved from Phase 1) for
    // clinical_reasoning / viva; short_answer is never auto-graded.
    if (type === 'short_answer') {
      return { correct: null, score: 0 };
    }
    return gradeFreeText(q, answer);
  }

  // Unknown / future type: never auto-grade.
  return { correct: null, score: 0 };
}

function gradeMultipleChoice(q: PracticeQuestion, answer: unknown): GradeResult {
  const ca = q.correct_answer as unknown;
  if (typeof ca === 'string' && typeof answer === 'string') {
    const expected = optionLetter(ca, q.options);
    const given = optionLetter(answer, q.options);
    if (expected && given) {
      return { correct: expected === given, score: expected === given ? 1 : 0 };
    }
    const norm = (s: string) => s.trim().replace(/^[A-Da-d]\.\s*/, '').toLowerCase();
    const matches = norm(ca) === norm(answer);
    return { correct: matches, score: matches ? 1 : 0 };
  }
  if (typeof ca === 'number' && typeof answer === 'number') {
    const matches = ca === answer;
    return { correct: matches, score: matches ? 1 : 0 };
  }
  return { correct: false, score: 0 };
}

function gradeTrueFalse(q: PracticeQuestion, answer: unknown): GradeResult {
  const ca = q.correct_answer;
  // Accept boolean or string ('true' / 'false', case-insensitive).
  const expected =
    typeof ca === 'boolean'
      ? ca
      : typeof ca === 'string'
      ? ca.trim().toLowerCase() === 'true'
      : null;
  const given =
    typeof answer === 'boolean'
      ? answer
      : typeof answer === 'string'
      ? answer.trim().toLowerCase() === 'true'
      : null;
  if (expected === null || given === null) return { correct: false, score: 0 };
  const matches = expected === given;
  return { correct: matches, score: matches ? 1 : 0 };
}

function gradeFreeText(q: PracticeQuestion, answer: unknown): GradeResult {
  const expected = (q.correct_answer ?? '').toString().toLowerCase();
  const given = (answer ?? '').toString().toLowerCase();
  if (!expected) return { correct: false, score: 0 };
  const expTokens = new Set(expected.split(/\W+/).filter((w) => w.length > 3));
  const givenTokens = given.split(/\W+/).filter((w) => w.length > 3);
  if (expTokens.size === 0) return { correct: false, score: 0 };
  const hits = givenTokens.filter((t) => expTokens.has(t)).length;
  const score = Math.min(1, hits / Math.max(2, expTokens.size / 2));
  return { correct: score >= 0.6, score };
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

export async function getStats(
  userId: string,
  opts: { pool?: PracticePool } = {}
): Promise<PoolStats> {
  const poolFilter = opts.pool;
  const poolClause = poolFilter ? ` AND q.pool_type = '${poolFilter}'` : '';

  // The denominator counts **graded** attempts only.
  //
  // An attempt on a `short_answer` question — or on any question type
  // the auto-grader does not handle — is recorded with `correct = NULL`,
  // because there is no automatic answer to compare against. The old
  // query counted every attempt in the denominator while counting only
  // `correct = TRUE` in the numerator, so those ungraded attempts
  // dragged the accuracy down as if they were wrong answers.
  //
  // The effect was not marginal: a student answering ten short-answer
  // questions and getting ten auto-graded questions right was shown as
  // 50% accurate. The `low_accuracy` at-risk predicate reads this
  // number, so the defect could flag a student who was doing well.
  const counts = await query<{ answered: string; total_attempts: string; total_questions: string; correct: string }>(
    `SELECT
      (SELECT COUNT(*) FROM practice_attempts a
        JOIN practice_questions q ON q.id = a.question_id
        WHERE a.user_id = $1${poolClause}) AS answered,
      (SELECT COUNT(*) FROM practice_attempts a
        JOIN practice_questions q ON q.id = a.question_id
        WHERE a.user_id = $1 AND a.correct IS NOT NULL${poolClause}) AS total_attempts,
      (SELECT COUNT(*) FROM practice_questions WHERE user_id = $1${poolFilter ? ` AND pool_type = '${poolFilter}'` : ''}) AS total_questions,
      (SELECT COUNT(*) FROM practice_attempts a
        JOIN practice_questions q ON q.id = a.question_id
        WHERE a.user_id = $1 AND a.correct = TRUE${poolClause}) AS correct`,
    [userId]
  );
  const totalAttempts = Number(counts[0]?.total_attempts ?? 0);
  const totalQuestions = Number(counts[0]?.total_questions ?? 0);
  const correct = Number(counts[0]?.correct ?? 0);
  const accuracy = totalAttempts > 0 ? correct / totalAttempts : 0;

  const topics = await query<{ topic: string | null; attempts: string; correct: string }>(
    `SELECT q.topic,
            COUNT(*) FILTER (WHERE a.correct IS NOT NULL) AS attempts,
            SUM(CASE WHEN a.correct THEN 1 ELSE 0 END) AS correct
     FROM practice_attempts a
     JOIN practice_questions q ON q.id = a.question_id
     WHERE a.user_id = $1${poolClause} AND q.topic IS NOT NULL
     GROUP BY q.topic
     ORDER BY attempts DESC
     LIMIT 20`,
    [userId]
  );

  const byTopic = topics.map((t) => {
    const a = Number(t.attempts);
    const c = Number(t.correct);
    const acc = a > 0 ? c / a : 0;
    // Transparent mastery formula:
    //   60% accuracy + 30% volume adjustment + 10% baseline.
    const volume = Math.min(1, a / 10);
    const mastery = clamp01(0.6 * acc + 0.3 * volume + 0.1);
    return {
      topic: t.topic as string,
      attempts: a,
      accuracy: acc,
      mastery: round2(mastery),
    };
  });

  const recent = await query<PracticeAttempt & { question_text: string | null; question_topic: string | null }>(
    `SELECT a.*, q.question AS question_text, q.topic AS question_topic
       FROM practice_attempts a
       JOIN practice_questions q ON q.id = a.question_id
      WHERE a.user_id = $1${poolClause}
      ORDER BY a.attempted_at DESC LIMIT 10`,
    [userId]
  );

  // Streak: days with attempts (regardless of pool).
  const streakDays = await query<{ day: string }>(
    `SELECT DISTINCT to_char(date_trunc('day', attempted_at), 'YYYY-MM-DD') AS day
     FROM practice_attempts WHERE user_id = $1
     ORDER BY day DESC LIMIT 365`,
    [userId]
  );
  const practice_streak = computeStreak(streakDays.map((r) => r.day));

  const result: PoolStats = {
    answered: Number(counts[0]?.answered ?? 0),
    total_attempts: totalAttempts,
    total_questions: totalQuestions,
    accuracy,
    practice_streak,
    by_topic: byTopic,
    recent_attempts: recent,
  };

  if (poolFilter) {
    const byType = await query<{ question_type: QuestionType; attempts: string; correct: string }>(
      `SELECT q.question_type,
              COUNT(*) FILTER (WHERE a.correct IS NOT NULL) AS attempts,
              SUM(CASE WHEN a.correct THEN 1 ELSE 0 END) AS correct
       FROM practice_attempts a
       JOIN practice_questions q ON q.id = a.question_id
       WHERE a.user_id = $1 AND q.pool_type = $2
       GROUP BY q.question_type
       ORDER BY attempts DESC`,
      [userId, poolFilter]
    );
    result.by_type = byType.map((r) => {
      const a = Number(r.attempts);
      const c = Number(r.correct);
      return {
        question_type: r.question_type,
        attempts: a,
        accuracy: a > 0 ? c / a : 0,
      };
    });
    result.exam_accuracy = poolFilter === 'exam' ? accuracy : undefined;
    result.ai_accuracy = poolFilter === 'ai' ? accuracy : undefined;
  }

  return result;
}

/**
 * Given a list of distinct practice days in `YYYY-MM-DD` form, sorted DESCENDING,
 * return the number of consecutive days ending today (or yesterday, if no attempt
 * today) that the user has practiced.
 */
function computeStreak(daysDesc: string[]): number {
  if (daysDesc.length === 0) return 0;
  const today = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  const firstDay = daysDesc[0];
  const dayBefore = new Date(today);
  dayBefore.setDate(today.getDate() - 1);
  if (firstDay !== fmt(today) && firstDay !== fmt(dayBefore)) return 0;

  const set = new Set(daysDesc);
  let cursor = firstDay === fmt(today) ? new Date(today) : new Date(dayBefore);
  let streak = 0;
  while (set.has(fmt(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Returns topics the user might benefit from reviewing, based on:
 *  - low accuracy on attempted topics
 *  - low attempt volume
 *  - declining recent accuracy (delegated to ruleDecliningPerformance in
 *    advice.ts for the dedicated rule; this surface uses overall accuracy
 *    over the topic for breadth)
 */
export async function getWeakAreas(
  userId: string,
  opts: { pool?: PracticePool } = {}
): Promise<Array<{ topic: string; reason: string; pool_type?: PracticePool }>> {
  const stats = await getStats(userId, opts);
  const out: Array<{ topic: string; reason: string; pool_type?: PracticePool }> = [];
  for (const t of stats.by_topic) {
    if (t.attempts >= 3 && t.accuracy < 0.6) {
      out.push({
        topic: t.topic,
        reason: `Recent practice suggests you may benefit from reviewing ${t.topic}. Accuracy is ${Math.round(t.accuracy * 100)}% over ${t.attempts} attempts.`,
        pool_type: opts.pool,
      });
    }
  }
  if (stats.total_attempts < 5) {
    out.push({
      topic: 'General',
      reason:
        'Practice data is still limited. Answer more questions to see topic-level insights.',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Phase 5 — Performance snapshot
//
// Four small queries + a deterministic advice engine. The 6-week trend is
// padded server-side to exactly 6 entries so the client renders an honest
// chart (no fabricated percentages, no missing weeks).
// ---------------------------------------------------------------------------

const NON_AUTO_GRADED_TYPES: ReadonlySet<QuestionType> = new Set([
  'short_answer',
  'clinical_reasoning',
  'viva',
]);

/**
 * Canonical rendering order for the AccuracyByType section. The output
 * always contains these five types in this exact order, even when some
 * have zero attempts. The full 7-type list is also possible if the user
 * has data for `clinical_reasoning` or `viva`, but they all share the
 * `auto_graded: false` flag.
 */
const TYPE_ORDER: ReadonlyArray<QuestionType> = [
  'mcq',
  'true_false',
  'sba',
  'short_answer',
  'case_based',
  'clinical_reasoning',
  'viva',
];

/** Range filter used by all four performance queries. */
export interface PerfRange {
  /** ISO YYYY-MM-DD inclusive lower bound. */
  from: string;
  /** ISO YYYY-MM-DD inclusive upper bound. */
  to: string;
}

/** Default range when the caller omits one: last 90 days. */
export function defaultPerfRange(): PerfRange {
  const now = new Date();
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - 89); // 90-day window inclusive of `to`.
  return {
    from: isoDateUtc(from),
    to: isoDateUtc(to),
  };
}

function isoDateUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function rangeParams(range: PerfRange): [string, string, string, string] {
  // attempt attempted_at at start-of-day UTC of `from` to start-of-day UTC
  // of `to`+1 day (so the picked end day is fully included).
  return [range.from, range.to, range.from, range.to];
}

/**
 * Per-type accuracy, gated by `correct IS NOT NULL` so ungraded types
 * don't pollute the column. `accuracy` is `null` for types with zero
 * graded attempts (honest empty state, never 0%) and for non-auto-graded
 * types (`short_answer`, `clinical_reasoning`, `viva`).
 *
 * Output is always 5-7 rows in the canonical type order.
 */
export async function getAccuracyByType(
  userId: string,
  range: PerfRange
): Promise<AccuracyByType[]> {
  const [fromDate, toDate] = rangeParams(range);
  const rows = await query<{
    question_type: QuestionType;
    graded_attempts: string;
    graded_correct: string;
  }>(
    `SELECT q.question_type,
            COUNT(*) FILTER (WHERE a.correct IS NOT NULL) AS graded_attempts,
            SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END) AS graded_correct
     FROM practice_attempts a
     JOIN practice_questions q ON q.id = a.question_id
     WHERE a.user_id = $1
       AND a.attempted_at >= ($2::date)
       AND a.attempted_at < (($3::date) + INTERVAL '1 day')
     GROUP BY q.question_type`,
    [userId, fromDate, toDate]
  );
  const byType = new Map<QuestionType, { attempts: number; correct: number }>();
  for (const r of rows) {
    byType.set(r.question_type, {
      attempts: Number(r.graded_attempts),
      correct: Number(r.graded_correct),
    });
  }

  const out: AccuracyByType[] = [];
  for (const t of TYPE_ORDER) {
    const stats = byType.get(t);
    const attempts = stats?.attempts ?? 0;
    const correct = stats?.correct ?? 0;
    const autoGraded = !NON_AUTO_GRADED_TYPES.has(t);
    out.push({
      question_type: t,
      attempts,
      accuracy: autoGraded && attempts > 0 ? correct / attempts : null,
      auto_graded: autoGraded,
    });
  }
  return out;
}

/**
 * Per-pool accuracy — always two rows: `{pool: 'exam'}` and `{pool: 'ai'}`.
 * Pools with zero attempts render `accuracy: null` (honest empty state).
 */
export async function getPoolAccuracy(
  userId: string,
  range: PerfRange
): Promise<PoolAccuracy[]> {
  const [fromDate, toDate] = rangeParams(range);
  const rows = await query<{
    pool_type: PracticePool;
    graded_attempts: string;
    graded_correct: string;
  }>(
    `SELECT q.pool_type,
            COUNT(*) FILTER (WHERE a.correct IS NOT NULL) AS graded_attempts,
            SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END) AS graded_correct
     FROM practice_attempts a
     JOIN practice_questions q ON q.id = a.question_id
     WHERE a.user_id = $1
       AND a.attempted_at >= ($2::date)
       AND a.attempted_at < (($3::date) + INTERVAL '1 day')
       AND q.pool_type IN ('exam','ai')
     GROUP BY q.pool_type`,
    [userId, fromDate, toDate]
  );
  const map = new Map<PracticePool, { attempts: number; correct: number }>();
  for (const r of rows) {
    map.set(r.pool_type, {
      attempts: Number(r.graded_attempts),
      correct: Number(r.graded_correct),
    });
  }
  const result: PoolAccuracy[] = [];
  for (const pool of ['exam', 'ai'] as PracticePool[]) {
    const s = map.get(pool);
    const attempts = s?.attempts ?? 0;
    const correct = s?.correct ?? 0;
    result.push({
      pool,
      attempts,
      accuracy: attempts > 0 ? correct / attempts : null,
    });
  }
  return result;
}

/**
 * Weak topics — gated server-side to `attempts >= 3 AND accuracy < 0.6`.
 * The threshold is documented inline here and surfaced in the UI subtitle.
 * Output is capped at 5 rows. A topic with NULL on the question side is
 * never returned.
 *
 * `attempts` counts graded attempts only. An attempt the auto-grader
 * could not judge is recorded with `correct = NULL`; counting it in
 * the denominator — and in the `HAVING` clause that decides what
 * counts as weak — made a topic look weak because of the *kind* of
 * question it contained rather than because the student answered it
 * badly.
 */
export async function getWeakTopicsRanked(
  userId: string,
  range: PerfRange
): Promise<WeakTopic[]> {
  const [fromDate, toDate] = rangeParams(range);
  const rows = await query<{ topic: string; attempts: string; correct: string }>(
    `SELECT q.topic,
            COUNT(*) FILTER (WHERE a.correct IS NOT NULL) AS attempts,
            SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END) AS correct
     FROM practice_attempts a
     JOIN practice_questions q ON q.id = a.question_id
     WHERE a.user_id = $1
       AND a.attempted_at >= ($2::date)
       AND a.attempted_at < (($3::date) + INTERVAL '1 day')
       AND q.topic IS NOT NULL
     GROUP BY q.topic
     HAVING COUNT(*) FILTER (WHERE a.correct IS NOT NULL) >= 3
        AND (SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END)::float
             / COUNT(*) FILTER (WHERE a.correct IS NOT NULL)) < 0.6
     ORDER BY (SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END)::float
               / COUNT(*) FILTER (WHERE a.correct IS NOT NULL)) ASC,
              COUNT(*) FILTER (WHERE a.correct IS NOT NULL) DESC
     LIMIT 5`,
    [userId, fromDate, toDate]
  );
  return rows.map((r) => ({
    topic: r.topic,
    attempts: Number(r.attempts),
    accuracy: Number(r.correct) / Number(r.attempts),
  }));
}

/**
 * 6-week accuracy trend, oldest → newest. Weeks are ISO-aligned (Monday).
 * Empty weeks are kept in the output as `{attempts: 0, accuracy: null}`
 * so the chart never fabricates a percentage.
 *
 * Week boundaries are computed in UTC for determinism: clients in
 * different timezones see the same chart.
 */
export async function getAccuracyTrend(
  userId: string,
  range: PerfRange
): Promise<TrendWeek[]> {
  // Compute the bucket range: 6 Mondays ending with the Monday on/before `to`.
  const toDate = new Date(`${range.to}T00:00:00Z`);
  const lastMonday = isoWeekMonday(toDate);
  const sixBuckets: Date[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(lastMonday);
    d.setUTCDate(d.getUTCDate() - i * 7);
    sixBuckets.push(d);
  }
  const windowStart = sixBuckets[0];
  const windowEndExclusive = new Date(lastMonday);
  windowEndExclusive.setUTCDate(windowEndExclusive.getUTCDate() + 7);

  const rows = await query<{
    week_start: string;
    graded_attempts: string;
    graded_correct: string;
  }>(
    `SELECT date_trunc('week', a.attempted_at)::date AS week_start,
            COUNT(*) FILTER (WHERE a.correct IS NOT NULL) AS graded_attempts,
            SUM(CASE WHEN a.correct IS TRUE THEN 1 ELSE 0 END) AS graded_correct
     FROM practice_attempts a
     WHERE a.user_id = $1
       AND a.attempted_at >= $2
       AND a.attempted_at < $3
     GROUP BY 1
     ORDER BY 1`,
    [userId, isoDateUtc(windowStart), isoDateUtc(windowEndExclusive)]
  );
  const byWeek = new Map<string, { attempts: number; correct: number }>();
  for (const r of rows) {
    byWeek.set(toIsoDateString(r.week_start), {
      attempts: Number(r.graded_attempts),
      correct: Number(r.graded_correct),
    });
  }
  const out: TrendWeek[] = sixBuckets.map((d) => {
    const key = isoDateUtc(d);
    const s = byWeek.get(key);
    const attempts = s?.attempts ?? 0;
    const correct = s?.correct ?? 0;
    return {
      week_start: key,
      attempts,
      accuracy: attempts > 0 ? correct / attempts : null,
    };
  });
  return out;
}

/** Returns the Monday (UTC) on or before the supplied date. */
function isoWeekMonday(d: Date): Date {
  const out = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // Postgres' date_trunc('week', ...) returns Monday in the server timezone.
  // We mirror that on the JS side using UTC day-of-week: 0=Sun,1=Mon,...,6=Sat.
  const day = out.getUTCDay();
  const diff = (day + 6) % 7; // days since Monday
  out.setUTCDate(out.getUTCDate() - diff);
  return out;
}

/** Accepts either a YYYY-MM-DD string or a Date and returns YYYY-MM-DD. */
function toIsoDateString(v: string | Date): string {
  if (typeof v === 'string') return v.slice(0, 10);
  return isoDateUtc(v);
}

/**
 * Orchestrator. Runs the four small queries, computes totals + streak,
 * runs the rules engine, and optionally paraphrases the advice via Ollama
 * (graceful fallback to deterministic text on any AI failure).
 *
 * `totalAttempts` and `totalGradedAttempts` echo back to the UI so it can
 * render "based on N attempts" without a second fetch.
 */
export async function getPerformanceSnapshot(
  userId: string,
  range: PerfRange = defaultPerfRange()
): Promise<PerformanceSnapshot> {
  const [fromDate, toDate] = rangeParams(range);
  // Counts: total attempts and graded attempts in the window.
  const counts = await query<{ total_attempts: string; graded_attempts: string }>(
    `SELECT COUNT(*) AS total_attempts,
            COUNT(*) FILTER (WHERE correct IS NOT NULL) AS graded_attempts
     FROM practice_attempts a
     WHERE a.user_id = $1
       AND a.attempted_at >= ($2::date)
       AND a.attempted_at < (($3::date) + INTERVAL '1 day')`,
    [userId, fromDate, toDate]
  );
  const totalAttempts = Number(counts[0]?.total_attempts ?? 0);
  const totalGradedAttempts = Number(counts[0]?.graded_attempts ?? 0);

  const [byType, poolAccuracy, weakTopics, trend] = await Promise.all([
    getAccuracyByType(userId, range),
    getPoolAccuracy(userId, range),
    getWeakTopicsRanked(userId, range),
    getAccuracyTrend(userId, range),
  ]);

  // Streak is global (not window-scoped) and reuses the dashboard's logic.
  const streakDays = await computeStreakDaysForUser(userId);

  // Map poolAccuracy[] into the structured form the rules engine expects.
  const examRow = poolAccuracy.find((p) => p.pool === 'exam') ?? { pool: 'exam' as const, attempts: 0, accuracy: null };
  const aiRow = poolAccuracy.find((p) => p.pool === 'ai') ?? { pool: 'ai' as const, attempts: 0, accuracy: null };

  const inputs: AdviceInputs = {
    byType,
    poolAccuracy: { exam: examRow, ai: aiRow },
    weakTopics,
    trend,
    streakDays,
    totalGradedAttempts,
  };

  const deterministic = generateAdvice(inputs, 3);
  let advice: AdviceItem[];
  try {
    const paraphrased = await paraphraseAdvice(deterministic, defaultAi);
    advice = deterministic.map((item, i) => ({ key: item.key, text: paraphrased[i] ?? item.text }));
  } catch {
    advice = deterministic;
  }

  return {
    range: { from: range.from, to: range.to },
    accuracy_by_type: byType,
    pool_accuracy: poolAccuracy,
    weak_topics: weakTopics,
    trend_weeks: trend,
    advice,
    total_attempts: totalAttempts,
    total_graded_attempts: totalGradedAttempts,
    streak_days: streakDays,
  };
}

/**
 * Same algorithm as the dashboard's `computeStreak` (server/practice/service.ts)
 * but operates on DB rows instead of a pre-fetched list. Returns 0 when the
 * user has never practiced.
 */
async function computeStreakDaysForUser(userId: string): Promise<number> {
  const rows = await query<{ day: string }>(
    `SELECT DISTINCT to_char(date_trunc('day', attempted_at), 'YYYY-MM-DD') AS day
     FROM practice_attempts WHERE user_id = $1
     ORDER BY day DESC LIMIT 365`,
    [userId]
  );
  return computeStreakFromDays(rows.map((r) => r.day));
}

/**
 * Given distinct practice days (YYYY-MM-DD, DESC), return the count of
 * consecutive days ending today (or yesterday) on which the user practiced.
 * Mirrors `computeStreak` in this file so the dashboard and the performance
 * snapshot agree on the streak definition.
 */
function computeStreakFromDays(daysDesc: string[]): number {
  if (daysDesc.length === 0) return 0;
  const today = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const firstDay = daysDesc[0];
  const dayBefore = new Date(today);
  dayBefore.setDate(today.getDate() - 1);
  if (firstDay !== fmt(today) && firstDay !== fmt(dayBefore)) return 0;
  const set = new Set(daysDesc);
  let cursor = firstDay === fmt(today) ? new Date(today) : new Date(dayBefore);
  let streak = 0;
  while (set.has(fmt(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}