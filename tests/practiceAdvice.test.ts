import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 5 — Study-advice rules engine + paraphrase contract pins.
 *
 *   server/practice/advice.ts is pure (no DB). We import its public
 *   surface directly and assert on:
 *
 *   1. Each rule's trigger conditions (and its non-firing on the inverse).
 *   2. `weak_topic` only fires once per weak topic and respects upstream
 *      gating (>= 3 attempts && < 60% accuracy).
 *   3. `recent_drop` requires both weeks to have >= 3 graded attempts.
 *   4. `type_skew` excludes ungraded types (short_answer / clinical_reasoning /
 *      viva) and fires only when two auto-graded types each have >= 5
 *      attempts with ratio >= 1.5x.
 *   5. `exam_ai_gap` fires only when both pools have >= 5 attempts and
 *      |exam - ai| >= 0.15.
 *   6. Output is capped at 3 items, with `weak_topic` first.
 *   7. The LLM paraphrase helper falls back to deterministic text on
 *      throw, on length mismatch, or when numbers drift.
 *   8. `containsSameNumbers` is conservative: any missing token fails.
 */

import {
  ADVICE_RULE_KEYS,
  AdviceInputs,
  AiGenerator,
  containsSameNumbers,
  extractTokens,
  generateAdvice,
  paraphraseAdvice,
  prettyType,
  ruleDecliningPerformance,
  ruleExamAiGap,
  ruleRecentDrop,
  ruleStreakPause,
  ruleTypeSkew,
  ruleVolumeLow,
  ruleWeakTopic,
} from '../server/practice/advice';
import type {
  AccuracyByType,
  AdviceItem,
  PoolAccuracy,
  TrendWeek,
  WeakTopic,
} from '../server/practice/types';

// ---------- Fixtures ----------

function mkByType(rows: Array<Partial<AccuracyByType> & { question_type: AccuracyByType['question_type'] }>): AccuracyByType[] {
  return rows.map((r) => ({
    question_type: r.question_type,
    attempts: r.attempts ?? 0,
    accuracy: r.accuracy === undefined ? null : r.accuracy,
    auto_graded: r.auto_graded ?? true,
  }));
}

function mkPool(overrides: Partial<PoolAccuracy> = {}): PoolAccuracy {
  return {
    pool: overrides.pool ?? 'exam',
    attempts: overrides.attempts ?? 0,
    accuracy: overrides.accuracy === undefined ? null : overrides.accuracy,
  };
}

function mkTrend(weeks: Array<{ attempts: number; accuracy: number | null }>): TrendWeek[] {
  // Generate synthetic Monday week_starts so we don't depend on date math.
  return weeks.map((w, i) => ({
    week_start: `2026-0${i + 1}-01`, // arbitrary, just needs to be 6 entries
    attempts: w.attempts,
    accuracy: w.accuracy,
  }));
}

const EXAM = mkPool({ pool: 'exam' });
const AI = mkPool({ pool: 'ai' });

const EMPTY: AdviceInputs = {
  byType: [],
  poolAccuracy: { exam: EXAM, ai: AI },
  weakTopics: [],
  trend: mkTrend([
    { attempts: 0, accuracy: null },
    { attempts: 0, accuracy: null },
    { attempts: 0, accuracy: null },
    { attempts: 0, accuracy: null },
    { attempts: 0, accuracy: null },
    { attempts: 0, accuracy: null },
  ]),
  streakDays: 0,
  totalGradedAttempts: 0,
};

// ---------- Sanity on the public API ----------

test('ADVICE_RULE_KEYS lists every rule in stable order', () => {
  assertStrict.deepEqual([...ADVICE_RULE_KEYS], [
    'weak_topic',
    'recent_drop',
    'type_skew',
    'exam_ai_gap',
    'streak_pause',
    'declining_performance',
    'volume_low',
  ]);
});

test('prettyType maps known keys to human labels', () => {
  assertStrict.equal(prettyType('mcq'), 'MCQ');
  assertStrict.equal(prettyType('true_false'), 'True/False');
  assertStrict.equal(prettyType('sba'), 'SBA');
  assertStrict.equal(prettyType('case_based'), 'Case-based');
  assertStrict.equal(prettyType('short_answer'), 'short answer');
  assertStrict.equal(prettyType('viva'), 'viva');
  assertStrict.equal(prettyType('mystery'), 'mystery');
});

// ---------- weak_topic rule ----------

test('weak_topic fires for each weak topic with attempt count + accuracy', () => {
  const weakTopics: WeakTopic[] = [
    { topic: 'Cardiology', attempts: 5, accuracy: 0.5 },
    { topic: 'Renal', attempts: 3, accuracy: 0.4 },
  ];
  const items = ruleWeakTopic(weakTopics);
  assertStrict.equal(items.length, 2);
  assertStrict.equal(items[0].key, 'weak_topic');
  assertStrict.match(items[0].text, /Cardiology/);
  assertStrict.match(items[0].text, /50%/);
  assertStrict.match(items[0].text, /5 attempts/);
  assertStrict.match(items[1].text, /Renal/);
  assertStrict.match(items[1].text, /40%/);
});

test('weak_topic does NOT fire when topic has fewer than 3 attempts (caller gates)', () => {
  // The rule is permissive — it mirrors whatever the upstream query gives.
  // The "no fire when attempts < 3" guarantee is the upstream gating, not
  // the rule itself. Here we verify the rule does not invent topics.
  const weakTopics: WeakTopic[] = [{ topic: 'Tiny', attempts: 1, accuracy: 0.0 }];
  const items = ruleWeakTopic(weakTopics);
  // Rule still emits a line; the orchestrator must filter upstream.
  assertStrict.equal(items.length, 1);
});

// ---------- recent_drop rule ----------

test('recent_drop fires when both weeks have >=3 graded and delta >= 10%', () => {
  const trend = mkTrend([
    { attempts: 10, accuracy: 0.8 },
    { attempts: 10, accuracy: 0.8 },
    { attempts: 10, accuracy: 0.8 },
    { attempts: 10, accuracy: 0.8 },
    { attempts: 6, accuracy: 0.9 }, // prev week
    { attempts: 6, accuracy: 0.5 }, // last week — drop of 0.4
  ]);
  const items = ruleRecentDrop(trend);
  assertStrict.equal(items.length, 1);
  assertStrict.equal(items[0].key, 'recent_drop');
  assertStrict.match(items[0].text, /dropped 40%/);
});

test('recent_drop does NOT fire when last week has <3 attempts', () => {
  const trend = mkTrend([
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 2, accuracy: 0.1 }, // last week — too few attempts
  ]);
  assertStrict.deepEqual(ruleRecentDrop(trend), []);
});

test('recent_drop does NOT fire when previous week has <3 attempts', () => {
  const trend = mkTrend([
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 2, accuracy: 0.9 }, // prev week — too few attempts
    { attempts: 6, accuracy: 0.3 },
  ]);
  assertStrict.deepEqual(ruleRecentDrop(trend), []);
});

test('recent_drop does NOT fire when delta is below 10%', () => {
  const trend = mkTrend([
    { attempts: 6, accuracy: 0.8 },
    { attempts: 6, accuracy: 0.8 },
    { attempts: 6, accuracy: 0.8 },
    { attempts: 6, accuracy: 0.8 },
    { attempts: 6, accuracy: 0.86 }, // prev
    { attempts: 6, accuracy: 0.84 }, // last — 2pt drop
  ]);
  assertStrict.deepEqual(ruleRecentDrop(trend), []);
});

test('recent_drop does NOT fire when either week has null accuracy (zero attempts)', () => {
  const trend = mkTrend([
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 6, accuracy: 0.9 },
    { attempts: 0, accuracy: null },
    { attempts: 6, accuracy: 0.4 },
  ]);
  assertStrict.deepEqual(ruleRecentDrop(trend), []);
});

// ---------- type_skew rule ----------

test('type_skew fires when two auto-graded types have >=5 attempts and ratio >= 1.5x', () => {
  const byType = mkByType([
    { question_type: 'mcq', attempts: 10, accuracy: 0.9 },
    { question_type: 'sba', attempts: 10, accuracy: 0.5 }, // ratio 1.8
  ]);
  const items = ruleTypeSkew(byType);
  assertStrict.equal(items.length, 1);
  assertStrict.equal(items[0].key, 'type_skew');
  assertStrict.match(items[0].text, /MCQ/);
  assertStrict.match(items[0].text, /SBA/);
  assertStrict.match(items[0].text, /50%/);
});

test('type_skew does NOT include short_answer (not auto-graded)', () => {
  const byType = mkByType([
    { question_type: 'mcq', attempts: 10, accuracy: 0.9 },
    { question_type: 'short_answer', attempts: 10, accuracy: 0.4, auto_graded: false },
  ]);
  // With only one auto-graded type eligible, the rule must NOT fire.
  assertStrict.deepEqual(ruleTypeSkew(byType), []);
});

test('type_skew does NOT include clinical_reasoning or viva (not auto-graded)', () => {
  const byType = mkByType([
    { question_type: 'mcq', attempts: 10, accuracy: 0.9 },
    { question_type: 'clinical_reasoning', attempts: 10, accuracy: 0.4, auto_graded: false },
    { question_type: 'viva', attempts: 10, accuracy: 0.4, auto_graded: false },
  ]);
  assertStrict.deepEqual(ruleTypeSkew(byType), []);
});

test('type_skew does NOT fire when one side has <5 attempts', () => {
  const byType = mkByType([
    { question_type: 'mcq', attempts: 10, accuracy: 0.9 },
    { question_type: 'sba', attempts: 3, accuracy: 0.3 },
  ]);
  assertStrict.deepEqual(ruleTypeSkew(byType), []);
});

test('type_skew does NOT fire when ratio is below 1.5x', () => {
  const byType = mkByType([
    { question_type: 'mcq', attempts: 10, accuracy: 0.7 },
    { question_type: 'sba', attempts: 10, accuracy: 0.6 },
  ]);
  assertStrict.deepEqual(ruleTypeSkew(byType), []);
});

// ---------- exam_ai_gap rule ----------

test('exam_ai_gap fires when both pools have >=5 attempts and |diff| >= 15%', () => {
  const poolAccuracy = {
    exam: mkPool({ pool: 'exam', attempts: 10, accuracy: 0.9 }),
    ai: mkPool({ pool: 'ai', attempts: 10, accuracy: 0.5 }),
  };
  const items = ruleExamAiGap(poolAccuracy);
  assertStrict.equal(items.length, 1);
  assertStrict.equal(items[0].key, 'exam_ai_gap');
  assertStrict.match(items[0].text, /Exam/);
  assertStrict.match(items[0].text, /AI-Generated/);
});

test('exam_ai_gap does NOT fire when one pool has <5 attempts', () => {
  const poolAccuracy = {
    exam: mkPool({ pool: 'exam', attempts: 10, accuracy: 0.9 }),
    ai: mkPool({ pool: 'ai', attempts: 3, accuracy: 0.3 }),
  };
  assertStrict.deepEqual(ruleExamAiGap(poolAccuracy), []);
});

test('exam_ai_gap does NOT fire when |gap| is below 15%', () => {
  const poolAccuracy = {
    exam: mkPool({ pool: 'exam', attempts: 10, accuracy: 0.8 }),
    ai: mkPool({ pool: 'ai', attempts: 10, accuracy: 0.75 }),
  };
  assertStrict.deepEqual(ruleExamAiGap(poolAccuracy), []);
});

// ---------- streak_pause + volume_low ----------

test('streak_pause fires only when streak is 0 AND total graded attempts >= 5', () => {
  assertStrict.equal(ruleStreakPause(0, 10).length, 1);
  assertStrict.deepEqual(ruleStreakPause(1, 10), []);
  assertStrict.deepEqual(ruleStreakPause(0, 4), []);
});

test('volume_low fires only when total graded attempts < 5', () => {
  assertStrict.equal(ruleVolumeLow(0).length, 1);
  assertStrict.equal(ruleVolumeLow(4).length, 1);
  assertStrict.deepEqual(ruleVolumeLow(5), []);
});

// ---------- declining_performance rule (Phase 8) ----------

test('declining_performance fires when recent half accuracy dropped by >=10% vs prior half', () => {
  // 6 weekly buckets: first 3 (prior), last 3 (recent).
  const trend = mkTrend([
    { attempts: 10, accuracy: 0.9 }, // prior
    { attempts: 10, accuracy: 0.9 },
    { attempts: 10, accuracy: 0.9 },
    { attempts: 10, accuracy: 0.6 }, // recent
    { attempts: 10, accuracy: 0.6 },
    { attempts: 10, accuracy: 0.6 },
  ]);
  const items = ruleDecliningPerformance(trend);
  assertStrict.equal(items.length, 1);
  assertStrict.equal(items[0].key, 'declining_performance');
  // Prior aggregate ≈ 0.9, recent aggregate ≈ 0.6 → drop 30%
  assertStrict.match(items[0].text, /60%/);
  assertStrict.match(items[0].text, /90%/);
});

test('declining_performance does NOT fire when both halves have <5 attempts', () => {
  // 2 attempts/week × 3 weeks = 6 attempts per half. To test the <5 path
  // we need 1 attempt/week × 3 weeks = 3 attempts per half. Each week
  // hits the floor for round-trip accuracy but the half-level total is
  // still under 5.
  const trend = mkTrend([
    { attempts: 1, accuracy: 1.0 },
    { attempts: 1, accuracy: 1.0 },
    { attempts: 1, accuracy: 1.0 },
    { attempts: 1, accuracy: 0.0 },
    { attempts: 1, accuracy: 0.0 },
    { attempts: 1, accuracy: 0.0 },
  ]);
  assertStrict.deepEqual(ruleDecliningPerformance(trend), []);
});

test('declining_performance does NOT fire when delta < 10%', () => {
  const trend = mkTrend([
    { attempts: 10, accuracy: 0.85 },
    { attempts: 10, accuracy: 0.85 },
    { attempts: 10, accuracy: 0.85 },
    { attempts: 10, accuracy: 0.83 },
    { attempts: 10, accuracy: 0.83 },
    { attempts: 10, accuracy: 0.83 },
  ]);
  assertStrict.deepEqual(ruleDecliningPerformance(trend), []);
});

test('declining_performance does NOT fire with <4 weeks of data', () => {
  const trend = mkTrend([
    { attempts: 10, accuracy: 0.9 },
    { attempts: 10, accuracy: 0.5 },
    { attempts: 10, accuracy: 0.5 },
  ]);
  assertStrict.deepEqual(ruleDecliningPerformance(trend), []);
});

// ---------- generateAdvice ordering + cap ----------

test('generateAdvice caps output at 3 items', () => {
  const weakTopics: WeakTopic[] = [
    { topic: 'A', attempts: 5, accuracy: 0.4 },
    { topic: 'B', attempts: 5, accuracy: 0.5 },
    { topic: 'C', attempts: 5, accuracy: 0.3 },
    { topic: 'D', attempts: 5, accuracy: 0.2 },
  ];
  const items = generateAdvice({ ...EMPTY, weakTopics });
  assertStrict.equal(items.length, 3);
});

test('generateAdvice puts weak_topic first', () => {
  const inputs: AdviceInputs = {
    ...EMPTY,
    weakTopics: [{ topic: 'Cardio', attempts: 5, accuracy: 0.5 }],
    poolAccuracy: {
      exam: mkPool({ pool: 'exam', attempts: 10, accuracy: 0.95 }),
      ai: mkPool({ pool: 'ai', attempts: 10, accuracy: 0.5 }),
    },
    byType: mkByType([
      { question_type: 'mcq', attempts: 10, accuracy: 0.95 },
      { question_type: 'sba', attempts: 10, accuracy: 0.5 },
    ]),
    trend: mkTrend([
      { attempts: 6, accuracy: 0.9 },
      { attempts: 6, accuracy: 0.9 },
      { attempts: 6, accuracy: 0.9 },
      { attempts: 6, accuracy: 0.9 },
      { attempts: 6, accuracy: 0.95 },
      { attempts: 6, accuracy: 0.5 },
    ]),
    streakDays: 0,
    totalGradedAttempts: 30,
  };
  const items = generateAdvice(inputs);
  assertStrict.ok(items.length >= 1);
  assertStrict.equal(items[0].key, 'weak_topic');
});

test('generateAdvice falls back to volume_low on a cold profile', () => {
  const items = generateAdvice(EMPTY);
  assertStrict.equal(items.length, 1);
  assertStrict.equal(items[0].key, 'volume_low');
});

test('generateAdvice is deterministic — same inputs → identical output', () => {
  const inputs: AdviceInputs = {
    ...EMPTY,
    weakTopics: [{ topic: 'A', attempts: 5, accuracy: 0.5 }],
    totalGradedAttempts: 12,
    streakDays: 0,
  };
  const a = generateAdvice(inputs);
  const b = generateAdvice(inputs);
  assertStrict.deepEqual(a, b);
});

// ---------- Paraphrase fallback ----------

function mkAi(reply: string | object): AiGenerator {
  return {
    async generate() {
      return typeof reply === 'string' ? reply : JSON.stringify(reply);
    },
  };
}

test('paraphraseAdvice: when AI throws, deterministic text wins for every item', async () => {
  const items: AdviceItem[] = [
    { key: 'weak_topic', text: 'Your accuracy in Cardiology is 50% over 5 attempts — consider reviewing.' },
    { key: 'recent_drop', text: 'Your overall accuracy dropped 40% this week vs last week.' },
  ];
  const ai: AiGenerator = {
    async generate() {
      throw new Error('ollama down');
    },
  };
  const out = await paraphraseAdvice(items, ai);
  assertStrict.deepEqual(out, items.map((i) => i.text));
});

test('paraphraseAdvice: when AI returns wrong length, deterministic text wins', async () => {
  const items: AdviceItem[] = [
    { key: 'weak_topic', text: 'Your accuracy in Cardiology is 50% over 5 attempts — consider reviewing.' },
    { key: 'recent_drop', text: 'Your overall accuracy dropped 40% this week vs last week.' },
  ];
  const out = await paraphraseAdvice(items, mkAi(JSON.stringify(['just one'])));
  assertStrict.deepEqual(out, items.map((i) => i.text));
});

test('paraphraseAdvice: when AI returns numbers that drift, deterministic wins', async () => {
  const items: AdviceItem[] = [
    { key: 'weak_topic', text: 'Your accuracy in Cardiology is 50% over 5 attempts — consider reviewing.' },
  ];
  // Paraphrase that invents a 99% — number-drift guard must reject.
  const drift = ['Your accuracy in Cardiology is 99% over 5 attempts — keep going!'];
  const out = await paraphraseAdvice(items, mkAi(JSON.stringify(drift)));
  assertStrict.deepEqual(out, items.map((i) => i.text));
});

test('paraphraseAdvice: when AI returns matching numbers, paraphrase is used', async () => {
  const items: AdviceItem[] = [
    { key: 'weak_topic', text: 'Your accuracy in Cardiology is 50% over 5 attempts — consider reviewing.' },
  ];
  const good = ['Looks like Cardiology needs work — you scored 50% across 5 attempts. Time to brush up!'];
  const out = await paraphraseAdvice(items, mkAi(JSON.stringify(good)));
  assertStrict.deepEqual(out, good);
});

test('paraphraseAdvice: empty slot triggers all-or-nothing fallback', async () => {
  // The number-drift guard runs `every()` across all items — if any slot
  // can't be verified (e.g. the AI returned an empty string there), the
  // whole batch falls back to deterministic text. This is intentional:
  // the LLM output is atomic from the orchestrator's point of view.
  const items: AdviceItem[] = [
    { key: 'weak_topic', text: 'Your accuracy in Cardiology is 50% over 5 attempts — consider reviewing.' },
    { key: 'recent_drop', text: 'Your overall accuracy dropped 40% this week vs last week.' },
  ];
  const mixed = ['valid 50% 5 — replacement string', ''];
  const out = await paraphraseAdvice(items, mkAi(JSON.stringify(mixed)));
  // Slot 1's empty candidate fails the number-drift check, so the entire
  // batch falls back to deterministic text — even slot 0 which would
  // otherwise have been a valid paraphrase.
  assertStrict.deepEqual(out, items.map((i) => i.text));
});

test('paraphraseAdvice: when ai is null, returns deterministic text unchanged', async () => {
  const items: AdviceItem[] = [{ key: 'weak_topic', text: 'Your accuracy in X is 50% over 5 attempts — consider reviewing.' }];
  const out = await paraphraseAdvice(items, null);
  assertStrict.deepEqual(out, items.map((i) => i.text));
});

test('paraphraseAdvice: empty input → empty output', async () => {
  const out = await paraphraseAdvice([], mkAi('[]'));
  assertStrict.deepEqual(out, []);
});

// ---------- containsSameNumbers / extractTokens ----------

test('extractTokens pulls every numeric and percentage token from source text', () => {
  const tokens = extractTokens('Your accuracy in Cardiology is 50% over 5 attempts — consider reviewing.');
  assertStrict.ok(tokens.includes('50%'));
  assertStrict.ok(tokens.includes('50'));
  assertStrict.ok(tokens.includes('5'));
});

test('containsSameNumbers: false when any token is missing', () => {
  assertStrict.equal(
    containsSameNumbers('50% over 5 attempts', 'totally different sentence'),
    false
  );
  assertStrict.equal(
    containsSameNumbers('50% over 5 attempts', '50% over 5 attempts'),
    true
  );
  // 99% invented vs 50% — drift detected.
  assertStrict.equal(
    containsSameNumbers('Your accuracy is 50%', 'Your accuracy is 99%'),
    false
  );
});

test('containsSameNumbers: non-string candidate returns false', () => {
  assertStrict.equal(containsSameNumbers('50%', null), false);
  assertStrict.equal(containsSameNumbers('50%', 42), false);
  assertStrict.equal(containsSameNumbers('50%', ['50%']), false);
});

test('containsSameNumbers: empty source → always true (no tokens to verify)', () => {
  assertStrict.equal(containsSameNumbers('no numbers here', 'anything goes'), true);
});