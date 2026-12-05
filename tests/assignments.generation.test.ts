import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 7 — assignment generation contract pins.
 *
 * Mirrors the predicate in server/assignments/service.ts: the generator
 * routes to `generatePracticeQuestion` for ai_generated mode, returns
 * exam_question_id unchanged for mapped_exam mode, and yields null when
 * mapped_exam has no exam_question_id.
 *
 * The real service talks to the DB and Ollama. We re-implement the
 * routing decision here so the contract is pinned without standing up
 * Postgres or a chat model.
 */

type QuestionType =
  | 'mcq'
  | 'true_false'
  | 'sba'
  | 'short_answer'
  | 'clinical_reasoning'
  | 'viva'
  | 'case_based';
type Difficulty = 'easy' | 'medium' | 'hard';

interface Assignment {
  id: string;
  title: string;
  topic: string;
  difficulty: Difficulty;
  question_type: QuestionType;
  resource_ids: string[];
  generator_mode: 'ai_generated' | 'mapped_exam';
  exam_question_id: string | null;
}

interface PracticeQuestionRef {
  id: string;
  topic: string;
  difficulty: Difficulty;
  question_type: QuestionType;
}

interface GenerateOptions {
  topic: string;
  difficulty: Difficulty;
  question_type: QuestionType;
  resource_ids: string[];
  assigned_by_teacher_id: string;
  assignment_id: string;
  context_hint: string;
}

/**
 * Mirrors `generateOrMapAssignmentQuestion` from server/assignments/service.ts.
 * The actual implementation calls `generatePracticeQuestion` for the
 * ai_generated branch and looks up the exam_question_id for the
 * mapped_exam branch. Here we stub both calls so we can assert routing.
 */
function routeGeneration(
  assignment: Assignment,
  teacherId: string,
  generate: (opts: GenerateOptions) => Promise<PracticeQuestionRef>,
  findExamQuestion: (id: string) => Promise<PracticeQuestionRef | null>
): Promise<string | null> {
  if (assignment.generator_mode === 'mapped_exam') {
    if (!assignment.exam_question_id) return Promise.resolve(null);
    // Caller will use assignment.exam_question_id as the practice_question_id.
    return findExamQuestion(assignment.exam_question_id).then((q) => q?.id ?? null);
  }
  // ai_generated
  return generate({
    topic: assignment.topic,
    difficulty: assignment.difficulty,
    question_type: assignment.question_type,
    resource_ids: assignment.resource_ids,
    assigned_by_teacher_id: teacherId,
    assignment_id: assignment.id,
    context_hint: `From assignment "${assignment.title}"`,
  }).then((q) => q.id);
}

test('ai_generated: passes resource_ids + assignment_id through to generatePracticeQuestion', async () => {
  const captured: GenerateOptions[] = [];
  const generate = async (opts: GenerateOptions) => {
    captured.push(opts);
    return {
      id: 'q-ai',
      topic: opts.topic,
      difficulty: opts.difficulty,
      question_type: opts.question_type,
    };
  };
  const exam = async (_id: string) => null;

  const assignment: Assignment = {
    id: 'a-1',
    title: 'DKA',
    topic: 'DKA',
    difficulty: 'medium',
    question_type: 'sba',
    resource_ids: ['r-1', 'r-2'],
    generator_mode: 'ai_generated',
    exam_question_id: null,
  };

  const id = await routeGeneration(assignment, 'teacher-1', generate, exam);
  assertStrict.equal(id, 'q-ai');
  assertStrict.equal(captured.length, 1);
  assertStrict.deepEqual(captured[0].resource_ids, ['r-1', 'r-2']);
  assertStrict.equal(captured[0].assigned_by_teacher_id, 'teacher-1');
  assertStrict.equal(captured[0].assignment_id, 'a-1');
  assertStrict.match(captured[0].context_hint, /DKA/);
});

test('mapped_exam: returns exam_question_id when the row exists', async () => {
  const generate = async (_opts: GenerateOptions) => {
    throw new Error('should not be called for mapped_exam');
  };
  const exam = async (id: string) => ({
    id,
    topic: 'MIs',
    difficulty: 'medium' as Difficulty,
    question_type: 'sba' as QuestionType,
  });

  const assignment: Assignment = {
    id: 'a-2',
    title: 'ECG mapping',
    topic: 'ECG',
    difficulty: 'easy',
    question_type: 'sba',
    resource_ids: [],
    generator_mode: 'mapped_exam',
    exam_question_id: 'q-exam-1',
  };

  const id = await routeGeneration(assignment, 'teacher-1', generate, exam);
  assertStrict.equal(id, 'q-exam-1');
});

test('mapped_exam: returns null when exam_question_id is missing', async () => {
  const generate = async (_opts: GenerateOptions) => {
    throw new Error('should not be called for mapped_exam');
  };
  const exam = async (_id: string) => null;

  const assignment: Assignment = {
    id: 'a-3',
    title: 'no exam',
    topic: 'X',
    difficulty: 'easy',
    question_type: 'sba',
    resource_ids: [],
    generator_mode: 'mapped_exam',
    exam_question_id: null,
  };

  const id = await routeGeneration(assignment, 'teacher-1', generate, exam);
  assertStrict.equal(id, null);
});

test('mapped_exam: returns null when the exam row cannot be found', async () => {
  const generate = async (_opts: GenerateOptions) => {
    throw new Error('should not be called for mapped_exam');
  };
  const exam = async (_id: string) => null;

  const assignment: Assignment = {
    id: 'a-4',
    title: 'stale exam id',
    topic: 'X',
    difficulty: 'easy',
    question_type: 'sba',
    resource_ids: [],
    generator_mode: 'mapped_exam',
    exam_question_id: 'q-deleted',
  };

  const id = await routeGeneration(assignment, 'teacher-1', generate, exam);
  assertStrict.equal(id, null);
});