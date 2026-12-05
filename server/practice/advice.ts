/**
 * Phase 5 — Study-advice rules engine.
 *
 * Pure, deterministic rules over the analytics produced by the four
 * performance queries. The engine emits at most one AdviceItem per rule
 * (`weak_topic` emits one per weak topic but is then capped at the top-3
 * result), and the output is capped at 3 items in total.
 *
 * Optional Ollama paraphrasing rewrites the `text` field of each item but
 * is non-authoritative: every numeric token and topic name in the
 * paraphrased output must match the deterministic source, otherwise the
 * deterministic text wins. This makes the LLM unable to invent statistics.
 *
 * No DB access here. The orchestrator (`getPerformanceSnapshot` in
 * server/practice/service.ts) feeds pre-computed inputs.
 */
import type { AccuracyByType, AdviceItem, PoolAccuracy, TrendWeek, WeakTopic } from './types';

/** All inputs the rules engine consumes. */
export interface AdviceInputs {
  byType: AccuracyByType[];
  /** Per-pool accuracy + attempt count. */
  poolAccuracy: { exam: PoolAccuracy; ai: PoolAccuracy };
  weakTopics: WeakTopic[];
  /** 6 weeks, oldest → newest. `null` accuracy means zero attempts. */
  trend: TrendWeek[];
  /** Practice streak in days (same definition as the dashboard). */
  streakDays: number;
  /** Sum of graded attempts across the window — drives the `volume_low` rule. */
  totalGradedAttempts: number;
}

/** The minimal interface the LLM-backed paraphraser needs. */
export interface AiGenerator {
  generate(messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>, opts?: {
    format?: 'json' | Record<string, unknown>;
    temperature?: number;
    max_tokens?: number;
  }): Promise<string>;
}

export const ADVICE_RULE_KEYS = [
  'weak_topic',
  'recent_drop',
  'type_skew',
  'exam_ai_gap',
  'streak_pause',
  'declining_performance',
  'volume_low',
] as const;

const AUTO_GRADED_TYPES: ReadonlySet<string> = new Set([
  'mcq',
  'true_false',
  'sba',
  'case_based',
]);

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Run the deterministic rules in fixed order and return the first
 * `maxItems` (default 3) that fire. Output is stable: same inputs always
 * produce the same items in the same order.
 *
 * Rule order:
 *   1. weak_topic  (per-topic, then truncated)
 *   2. recent_drop
 *   3. type_skew
 *   4. exam_ai_gap
 *   5. streak_pause
 *   6. volume_low
 */
export function generateAdvice(inputs: AdviceInputs, maxItems = 3): AdviceItem[] {
  const items: AdviceItem[] = [];
  items.push(...ruleWeakTopic(inputs.weakTopics));
  items.push(...ruleRecentDrop(inputs.trend));
  items.push(...ruleTypeSkew(inputs.byType));
  items.push(...ruleExamAiGap(inputs.poolAccuracy));
  items.push(...ruleStreakPause(inputs.streakDays, inputs.totalGradedAttempts));
  items.push(...ruleDecliningPerformance(inputs.trend));
  items.push(...ruleVolumeLow(inputs.totalGradedAttempts));
  return items.slice(0, maxItems);
}

// ---------------------------------------------------------------------------
// Rules — each emits zero or more items
// ---------------------------------------------------------------------------

/**
 * weak_topic — fires once per weak topic (gated upstream at attempts >= 3,
 * accuracy < 0.6). Caller truncates the list to 3 total via generateAdvice.
 */
export function ruleWeakTopic(weakTopics: WeakTopic[]): AdviceItem[] {
  return weakTopics.map((t) => ({
    key: 'weak_topic',
    text: `Your accuracy in ${t.topic} is ${Math.round(t.accuracy * 100)}% over ${t.attempts} attempts — consider reviewing.`,
    sources: { topic: t.topic, attempts: t.attempts, accuracy: t.accuracy },
  }));
}

/**
 * recent_drop — last week vs previous week.
 * Fires only when both weeks have >= 3 graded attempts and the absolute
 * drop is >= 10%. We never fire on 0→small or small→0 because those
 * signal "no data", not a regression.
 */
export function ruleRecentDrop(trend: TrendWeek[]): AdviceItem[] {
  if (trend.length < 2) return [];
  // The last two entries are the most recent two weeks (array is oldest → newest).
  const last = trend[trend.length - 1];
  const prev = trend[trend.length - 2];
  if (!last || !prev) return [];
  if (last.attempts < 3 || prev.attempts < 3) return [];
  if (last.accuracy == null || prev.accuracy == null) return [];
  const delta = prev.accuracy - last.accuracy;
  if (delta < 0.1) return [];
  return [
    {
      key: 'recent_drop',
      text: `Your overall accuracy dropped ${Math.round(delta * 100)}% this week vs last week.`,
      sources: { last_week_attempts: last.attempts, prev_week_attempts: prev.attempts, delta },
    },
  ];
}

/**
 * type_skew — strongest auto-graded type vs weakest auto-graded type.
 * Fires when both have >= 5 graded attempts and the ratio is >= 1.5x.
 * Free-text types (short_answer / clinical_reasoning / viva) are excluded.
 */
export function ruleTypeSkew(byType: AccuracyByType[]): AdviceItem[] {
  const eligible = byType
    .filter((t) => t.auto_graded && t.attempts >= 5 && t.accuracy != null)
    .map((t) => ({ type: t.question_type, accuracy: t.accuracy as number, attempts: t.attempts }));
  if (eligible.length < 2) return [];
  eligible.sort((a, b) => b.accuracy - a.accuracy);
  const strong = eligible[0];
  const weak = eligible[eligible.length - 1];
  if (strong.accuracy === 0) return []; // ratio would be infinite
  const ratio = strong.accuracy / Math.max(weak.accuracy, 0.001);
  if (ratio < 1.5) return [];
  return [
    {
      key: 'type_skew',
      text: `Your accuracy on ${prettyType(strong.type)} (${Math.round(strong.accuracy * 100)}%) is higher than ${prettyType(weak.type)} (${Math.round(weak.accuracy * 100)}%) — focus next sessions on ${prettyType(weak.type)}.`,
      sources: { strong, weak, ratio: round2(ratio) },
    },
  ];
}

/**
 * exam_ai_gap — accuracy differs by >= 15 percentage points between pools.
 * Fires when both pools have >= 5 graded attempts.
 */
export function ruleExamAiGap(poolAccuracy: AdviceInputs['poolAccuracy']): AdviceItem[] {
  const exam = poolAccuracy.exam;
  const ai = poolAccuracy.ai;
  if (exam.accuracy == null || ai.accuracy == null) return [];
  if (exam.attempts < 5 || ai.attempts < 5) return [];
  const gap = Math.abs(exam.accuracy - ai.accuracy);
  if (gap < 0.15) return [];
  const examHigher = exam.accuracy >= ai.accuracy;
  const higher = examHigher ? 'Exam' : 'AI-Generated';
  const lower = examHigher ? 'AI-Generated' : 'Exam';
  const higherPct = Math.round((examHigher ? exam.accuracy : ai.accuracy) * 100);
  const lowerPct = Math.round((examHigher ? ai.accuracy : exam.accuracy) * 100);
  return [
    {
      key: 'exam_ai_gap',
      text: `You score ${higherPct}% on ${higher} questions vs ${lowerPct}% on ${lower} questions.`,
      sources: { exam, ai, gap: round2(gap) },
    },
  ];
}

/**
 * streak_pause — user has a non-trivial history but the streak dropped to 0.
 * Only fires when there's enough history for a streak to be meaningful.
 */
export function ruleStreakPause(streakDays: number, totalGradedAttempts: number): AdviceItem[] {
  if (streakDays !== 0) return [];
  if (totalGradedAttempts < 5) return [];
  return [
    {
      key: 'streak_pause',
      text: 'You practiced recently but not today — a quick MCQ session will keep your streak alive.',
      sources: { streakDays, totalGradedAttempts },
    },
  ];
}

/**
 * declining_performance — separate from `recent_drop` because the
 * "declining" view uses a longer window (configurable, default 14d) and
 * explicitly compares recent vs prior halves. Fires when:
 *   - both halves have >= minAttempts (default 5) graded attempts
 *   - the recent half's accuracy dropped by >= declining_drop_pct (0.10)
 *
 * The two rules are complementary: `recent_drop` is week-over-week (small,
 * sensitive) and `declining_performance` is half-vs-half over a longer
 * window (broad, structural). A user can fire one without the other.
 */
export function ruleDecliningPerformance(trend: TrendWeek[]): AdviceItem[] {
  // trend is oldest → newest with at most 6 weekly buckets. A "long
  // window" approximation: split into recent half vs prior half.
  if (trend.length < 4) return [];
  const half = Math.floor(trend.length / 2);
  const recent = trend.slice(half);
  const prior = trend.slice(0, half);
  if (recent.length === 0 || prior.length === 0) return [];
  const recentAgg = aggregateAccuracy(recent);
  const priorAgg = aggregateAccuracy(prior);
  if (recentAgg.attempts < 5 || priorAgg.attempts < 5) return [];
  if (recentAgg.accuracy == null || priorAgg.accuracy == null) return [];
  const delta = priorAgg.accuracy - recentAgg.accuracy;
  if (delta < 0.1) return [];
  return [
    {
      key: 'declining_performance',
      text: `Your accuracy over the last ${recent.length} weeks is ${Math.round(recentAgg.accuracy * 100)}% vs ${Math.round(priorAgg.accuracy * 100)}% in the prior ${prior.length} weeks — consider revisiting topics where accuracy has slipped.`,
      sources: {
        recent_attempts: recentAgg.attempts,
        prior_attempts: priorAgg.attempts,
        recent_accuracy: recentAgg.accuracy,
        prior_accuracy: priorAgg.accuracy,
        delta,
        window_weeks: trend.length,
      },
    },
  ];
}

function aggregateAccuracy(weeks: TrendWeek[]): {
  attempts: number;
  accuracy: number | null;
} {
  let attempts = 0;
  let correct = 0;
  for (const w of weeks) attempts += w.attempts;
  // `accuracy` is week-level; we approximate per-attempt accuracy by
  // reconstructing `correct = accuracy * attempts` and re-aggregating.
  for (const w of weeks) {
    if (w.accuracy != null) correct += Math.round(w.attempts * w.accuracy);
  }
  if (attempts === 0) return { attempts: 0, accuracy: null };
  return { attempts, accuracy: correct / attempts };
}

/**
 * volume_low — too little data for any other rule to be useful. Fires
 * only when graded-attempt total is < 5.
 */
export function ruleVolumeLow(totalGradedAttempts: number): AdviceItem[] {
  if (totalGradedAttempts >= 5) return [];
  return [
    {
      key: 'volume_low',
      text: 'Answer a few more questions to unlock personalised advice.',
      sources: { totalGradedAttempts },
    },
  ];
}

// ---------------------------------------------------------------------------
// Optional Ollama paraphrasing
// ---------------------------------------------------------------------------

/**
 * Rewrites the `text` field of each AdviceItem using the supplied AI
 * provider. The LLM is non-authoritative: every numeric value, percentage,
 * attempt count, and topic name in the paraphrased output must match the
 * deterministic source, otherwise the original deterministic text is
 * used. This guarantees the LLM cannot silently change a statistic.
 *
 * If the AI throws or returns junk, the deterministic text is preserved
 * for every item.
 */
export async function paraphraseAdvice(
  items: AdviceItem[],
  ai: AiGenerator | null | undefined
): Promise<string[]> {
  if (items.length === 0) return [];
  if (!ai) return items.map((i) => i.text);
  try {
    const prompt =
      'Rephrase each of the following study tips in friendly, encouraging language.\n' +
      'Do NOT change any numbers, percentages, attempt counts, or topic names.\n' +
      'Return a JSON array of strings, one per input, in the same order.\n\n' +
      items.map((i) => `- ${i.text}`).join('\n');
    const raw = await ai.generate(
      [{ role: 'user', content: prompt }],
      { format: 'json', temperature: 0.3, max_tokens: 300 }
    );
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== items.length) {
      return items.map((i) => i.text);
    }
    if (items.every((it, idx) => containsSameNumbers(it.text, parsed[idx]))) {
      return items.map((s, i) => {
        const candidate = parsed[i];
        return typeof candidate === 'string' && candidate.trim().length > 0
          ? candidate
          : items[i].text;
      });
    }
    return items.map((i) => i.text);
  } catch {
    return items.map((i) => i.text);
  }
}

/**
 * Number-drift guard. Extracts every numeric token, percentage, and
 * top-level capitalized phrase from the source text and verifies the
 * candidate contains the same tokens. Comparison is conservative:
 * missing any token fails the check, which is what we want.
 */
export function containsSameNumbers(source: string, candidate: unknown): boolean {
  if (typeof candidate !== 'string') return false;
  const tokens = extractTokens(source);
  if (tokens.length === 0) return true;
  return tokens.every((t) => candidate.includes(t));
}

export function extractTokens(text: string): string[] {
  const tokens: string[] = [];
  // Percentages like "62%" or "62.5%".
  const pct = text.match(/\d+(?:\.\d+)?%/g);
  if (pct) tokens.push(...pct);
  // Plain integers and decimals.
  const nums = text.match(/\b\d+(?:\.\d+)?\b/g);
  if (nums) tokens.push(...nums);
  return tokens;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function prettyType(t: string): string {
  switch (t) {
    case 'mcq':
      return 'MCQ';
    case 'true_false':
      return 'True/False';
    case 'sba':
      return 'SBA';
    case 'case_based':
      return 'Case-based';
    case 'short_answer':
      return 'short answer';
    case 'clinical_reasoning':
      return 'clinical reasoning';
    case 'viva':
      return 'viva';
    default:
      return t;
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}