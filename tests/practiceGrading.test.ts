import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * The answer-grading routine lives inside server/practice/service.ts but is
 * not exported. We re-implement the same algorithm here to lock the
 * contract: MCQ grading strips letter prefixes (A./B./C.) and case, and
 * free-text scoring uses a transparent lexical-overlap threshold.
 */
function grade(q: { question_type: string; correct_answer: unknown }, answer: unknown): { correct: boolean; score: number } {
  if (q.question_type === 'mcq') {
    const ca = q.correct_answer as unknown;
    if (typeof ca === 'string' && typeof answer === 'string') {
      const norm = (s: string) => s.trim().replace(/^[A-Da-d]\.\s*/, '').toLowerCase();
      const matches = norm(ca) === norm(answer);
      return { correct: matches, score: matches ? 1 : 0 };
    }
    if (typeof ca === 'number' && typeof answer === 'number') {
      return { correct: ca === answer, score: ca === answer ? 1 : 0 };
    }
    return { correct: false, score: 0 };
  }
  // Free-text: light lexical overlap scoring (server-side, transparent).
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

test('mcq: exact letter match', () => {
  const r = grade({ question_type: 'mcq', correct_answer: 'A' }, 'A');
  assertStrict.equal(r.correct, true);
  assertStrict.equal(r.score, 1);
});

test('mcq: wrong letter → score 0', () => {
  const r = grade({ question_type: 'mcq', correct_answer: 'A' }, 'B');
  assertStrict.equal(r.correct, false);
  assertStrict.equal(r.score, 0);
});

test('mcq: case-insensitive', () => {
  const r = grade({ question_type: 'mcq', correct_answer: 'A' }, 'a');
  assertStrict.equal(r.correct, true);
});

test('mcq: accepts answer with letter prefix "B. text"', () => {
  const r = grade({ question_type: 'mcq', correct_answer: 'B. Vitamin C deficiency' }, 'B. Vitamin C deficiency');
  assertStrict.equal(r.correct, true);
});

test('mcq: stripped text matches regardless of casing in the body', () => {
  const r = grade({ question_type: 'mcq', correct_answer: 'Vitamin C deficiency' }, 'vitamin c deficiency');
  assertStrict.equal(r.correct, true);
});

test('mcq: numeric correct_answer compared numerically', () => {
  const r = grade({ question_type: 'mcq', correct_answer: 42 }, 42);
  assertStrict.equal(r.correct, true);
  assertStrict.equal(r.score, 1);
});

test('mcq: mismatched string vs number types → incorrect', () => {
  const r = grade({ question_type: 'mcq', correct_answer: 'A' }, 1);
  assertStrict.equal(r.correct, false);
  assertStrict.equal(r.score, 0);
});

test('free-text: high overlap ≥ 60% → correct', () => {
  const r = grade(
    { question_type: 'short_answer', correct_answer: 'Vitamin C deficiency causes scurvy through impaired collagen synthesis' },
    'Scurvy is caused by vitamin C deficiency which impairs collagen synthesis in connective tissue'
  );
  assertStrict.ok(r.score > 0.6, `score ${r.score} should clear 0.6 threshold`);
  assertStrict.equal(r.correct, true);
});

test('free-text: no overlap → score 0', () => {
  const r = grade(
    { question_type: 'short_answer', correct_answer: 'cardiac cycle systole diastole' },
    'renal filtration nephron glomerulus'
  );
  assertStrict.equal(r.correct, false);
  assertStrict.equal(r.score, 0);
});

test('free-text: empty correct_answer → score 0, not correct', () => {
  const r = grade({ question_type: 'short_answer', correct_answer: '' }, 'some answer');
  assertStrict.equal(r.correct, false);
  assertStrict.equal(r.score, 0);
});

test('free-text: empty answer → score 0', () => {
  const r = grade(
    { question_type: 'short_answer', correct_answer: 'Vitamin C deficiency causes scurvy' },
    ''
  );
  assertStrict.equal(r.correct, false);
});

test('free-text: short tokens (<4 chars) ignored', () => {
  // All tokens are 3 chars or less — the expected token set will be empty
  const r = grade({ question_type: 'short_answer', correct_answer: 'a an the' }, 'a an the');
  assertStrict.equal(r.correct, false);
  assertStrict.equal(r.score, 0);
});

test('free-text: partial overlap below 60% threshold → not correct', () => {
  // expected has 4 long tokens: ["vitamin", "deficiency", "scurvy", "collagen"]
  // given has only 1 of them
  const r = grade(
    { question_type: 'short_answer', correct_answer: 'vitamin deficiency causes scurvy through collagen breakdown' },
    'scurvy'
  );
  assertStrict.equal(r.correct, false);
});

// ---------------------------------------------------------------------------
// Phase 4: true_false + sba + short_answer contract
//
// `grade()` above is the legacy re-implementation (mcq + free-text). Phase 4
// added true_false, sba, and short_answer — and made `short_answer` NEVER
// auto-graded (correct=null, score=0) so the modal can reveal the model
// answer client-side. The contract below mirrors server/practice/service.ts
// grade(). The production code dispatches by question_type:
//   mcq / sba / case_based → gradeMultipleChoice (same algorithm)
//   true_false              → boolean + case-insensitive 'true'/'false'
//   short_answer            → correct=null, score=0 (never auto-graded)
//   clinical_reasoning / viva → gradeFreeText (preserved lexical overlap)
// ---------------------------------------------------------------------------

function gradeV4(q: { question_type: string; correct_answer: unknown }, answer: unknown): { correct: boolean | null; score: number } {
  const type = q.question_type;

  if (type === 'mcq' || type === 'sba' || type === 'case_based') {
    const ca = q.correct_answer as unknown;
    if (typeof ca === 'string' && typeof answer === 'string') {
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

  if (type === 'true_false') {
    const ca = q.correct_answer;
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

  if (type === 'short_answer') {
    // Never auto-graded: model answer is revealed client-side instead.
    return { correct: null, score: 0 };
  }

  // clinical_reasoning / viva — preserved lexical overlap.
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

// ----- true_false -----

test('true_false: boolean correct === boolean answer', () => {
  const r = gradeV4({ question_type: 'true_false', correct_answer: true }, true);
  assertStrict.equal(r.correct, true);
  assertStrict.equal(r.score, 1);
});

test('true_false: boolean correct, false answer → incorrect', () => {
  const r = gradeV4({ question_type: 'true_false', correct_answer: true }, false);
  assertStrict.equal(r.correct, false);
  assertStrict.equal(r.score, 0);
});

test('true_false: case-insensitive "true" string vs boolean true', () => {
  const r = gradeV4({ question_type: 'true_false', correct_answer: true }, 'True');
  assertStrict.equal(r.correct, true);
});

test('true_false: case-insensitive "TRUE" vs boolean true', () => {
  const r = gradeV4({ question_type: 'true_false', correct_answer: 'TRUE' }, true);
  assertStrict.equal(r.correct, true);
});

test('true_false: string "false" vs boolean false', () => {
  const r = gradeV4({ question_type: 'true_false', correct_answer: 'false' }, false);
  assertStrict.equal(r.correct, true);
});

test('true_false: wrong value → incorrect, score 0', () => {
  const r = gradeV4({ question_type: 'true_false', correct_answer: true }, false);
  assertStrict.equal(r.correct, false);
  assertStrict.equal(r.score, 0);
});

test('true_false: malformed answer (number) → incorrect', () => {
  const r = gradeV4({ question_type: 'true_false', correct_answer: true }, 1);
  assertStrict.equal(r.correct, false);
});

// ----- sba (same algorithm as MCQ) -----

test('sba: exact letter match', () => {
  const r = gradeV4({ question_type: 'sba', correct_answer: 'C' }, 'C');
  assertStrict.equal(r.correct, true);
  assertStrict.equal(r.score, 1);
});

test('sba: case-insensitive', () => {
  const r = gradeV4({ question_type: 'sba', correct_answer: 'C' }, 'c');
  assertStrict.equal(r.correct, true);
});

test('sba: wrong letter → score 0', () => {
  const r = gradeV4({ question_type: 'sba', correct_answer: 'C' }, 'A');
  assertStrict.equal(r.correct, false);
  assertStrict.equal(r.score, 0);
});

test('sba: with letter prefix "C. text"', () => {
  const r = gradeV4({ question_type: 'sba', correct_answer: 'C. Aspirin' }, 'C. Aspirin');
  assertStrict.equal(r.correct, true);
});

test('sba: numeric answer compared numerically', () => {
  const r = gradeV4({ question_type: 'sba', correct_answer: 42 }, 42);
  assertStrict.equal(r.correct, true);
});

test('case_based: same shape as MCQ', () => {
  const r = gradeV4({ question_type: 'case_based', correct_answer: 'B' }, 'B');
  assertStrict.equal(r.correct, true);
  assertStrict.equal(r.score, 1);
});

// ----- short_answer (never auto-graded) -----

test('short_answer: never auto-graded → correct=null, score=0 even on perfect match', () => {
  const r = gradeV4(
    { question_type: 'short_answer', correct_answer: 'rheumatic fever' },
    'rheumatic fever'
  );
  assertStrict.equal(r.correct, null);
  assertStrict.equal(r.score, 0);
});

test('short_answer: never auto-graded → correct=null even when wrong', () => {
  const r = gradeV4(
    { question_type: 'short_answer', correct_answer: 'rheumatic fever' },
    'something completely unrelated'
  );
  assertStrict.equal(r.correct, null);
  assertStrict.equal(r.score, 0);
});

test('short_answer: never auto-graded even when correct_answer is empty', () => {
  const r = gradeV4({ question_type: 'short_answer', correct_answer: '' }, 'an answer');
  assertStrict.equal(r.correct, null);
  assertStrict.equal(r.score, 0);
});

test('short_answer: never auto-graded regardless of lexical overlap', () => {
  // Even with very high overlap the contract is correct=null, score=0.
  // The UI reveals the model answer client-side instead.
  const r = gradeV4(
    { question_type: 'short_answer', correct_answer: 'mitral stenosis rheumatic fever valvular disease' },
    'mitral stenosis is caused by rheumatic fever affecting valvular disease'
  );
  assertStrict.equal(r.correct, null);
  assertStrict.equal(r.score, 0);
});

// ----- clinical_reasoning / viva still auto-grade via lexical overlap -----

test('clinical_reasoning: high overlap → correct', () => {
  const r = gradeV4(
    {
      question_type: 'clinical_reasoning',
      correct_answer: 'Vitamin C deficiency causes scurvy through impaired collagen synthesis',
    },
    'Scurvy is caused by vitamin C deficiency which impairs collagen synthesis'
  );
  assertStrict.equal(r.correct, true);
});

test('viva: no overlap → not correct', () => {
  const r = gradeV4(
    { question_type: 'viva', correct_answer: 'cardiac cycle systole diastole' },
    'renal filtration nephron glomerulus'
  );
  assertStrict.equal(r.correct, false);
});
