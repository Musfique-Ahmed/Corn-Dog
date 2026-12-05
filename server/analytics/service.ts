import { query } from '../db/pool';

export type EventType =
  | 'chat_started'
  | 'message_sent'
  | 'ai_response_generated'
  | 'source_opened'
  | 'source_previewed'
  | 'source_location_opened'
  | 'resource_viewed'
  | 'video_seek_to_source'
  | 'practice_question_started'
  | 'practice_question_submitted'
  | 'answer_correct'
  | 'answer_incorrect'
  | 'resource_uploaded'
  | 'resource_used'
  | 'flashcards_created'
  | 'flashcards_reviewed'
  | 'audiobook_toggled'
  | 'audio_playback_started'
  | 'audio_playback_completed'
  | 'tts_generation_failed'
  | 'exam_bank_ingested'
  | 'practice_question_filtered'
  | 'practice_question_detail_opened'
  | 'study_advice_viewed';

/**
 * Date range used by analytics queries. Either provide a fixed window via
 * `days` (rolling, e.g. last 7 days) or an explicit `from`/`to` ISO window.
 * `from` is inclusive at 00:00 UTC; `to` is exclusive at 00:00 UTC of the
 * day after the chosen end day (so the picked end day is fully included).
 */
export type AnalyticsRange =
  | { kind: 'days'; days: number }
  | { kind: 'range'; from: string; to: string };

export function rangeToWhere(range: AnalyticsRange): {
  sql: string;
  params: unknown[];
} {
  if (range.kind === 'days') {
    return {
      sql: `created_at > now() - ($1 || ' days')::interval`,
      params: [String(range.days)],
    };
  }
  // Inclusive of `from` day (00:00 UTC), exclusive of `to`+1day (00:00 UTC).
  return {
    sql: `created_at >= ($1::date) AND created_at < (($2::date) + INTERVAL '1 day')`,
    params: [range.from, range.to],
  };
}

export async function trackEvent(userId: string | null, type: EventType, metadata: Record<string, unknown> = {}): Promise<void> {
  try {
    await query(
      `INSERT INTO analytics_events (user_id, event_type, metadata) VALUES ($1, $2, $3)`,
      [userId, type, JSON.stringify(metadata)]
    );
  } catch {
    // Analytics must never block the main flow.
  }
}

export async function getUsageSummary(
  userId: string,
  range: AnalyticsRange = { kind: 'days', days: 7 }
): Promise<{
  totals: Record<string, number>;
  daily: Array<{ day: string; event_type: string; count: number }>;
}> {
  const w = rangeToWhere(range);
  const userOffset = w.params.length;
  const totals = await query<{ event_type: string; count: string }>(
    `SELECT event_type, COUNT(*) AS count
     FROM analytics_events
     WHERE user_id = $${userOffset + 1} AND ${w.sql}
     GROUP BY event_type`,
    [...w.params, userId]
  );
  const totalMap: Record<string, number> = {};
  for (const t of totals) totalMap[t.event_type] = Number(t.count);

  const daily = await query<{ day: string; event_type: string; count: string }>(
    `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
            event_type,
            COUNT(*) AS count
     FROM analytics_events
     WHERE user_id = $${userOffset + 1} AND ${w.sql}
     GROUP BY day, event_type
     ORDER BY day ASC`,
    [...w.params, userId]
  );

  return {
    totals: totalMap,
    daily: daily.map((d) => ({ day: d.day, event_type: d.event_type, count: Number(d.count) })),
  };
}

/**
 * AI-assisted learning balance metric.
 *
 *  Inputs:
 *   - ai_messages: count of assistant responses
 *   - source_verifications: count of source_opened + source_previewed events
 *   - practice_attempts: count of practice attempts
 *
 *  Formula:
 *   ratio = ai_messages / max(1, ai_messages + practice_attempts + source_verifications)
 *  Interpretation:
 *   - low ratio  → student is mostly practicing/verifying (independent)
 *   - high ratio → student is mostly asking AI (more AI-dependent)
 *
 *  This is a transparent ratio, not a clinical measure. Reported as
 *  "AI-assisted learning share" rather than a diagnostic.
 */
export async function getLearningBalance(
  userId: string,
  range: AnalyticsRange = { kind: 'days', days: 7 }
): Promise<{
  ai_share: number;
  ai_messages: number;
  practice_attempts: number;
  source_verifications: number;
  interpretation: string;
  range: AnalyticsRange;
}> {
  const summary = await getUsageSummary(userId, range);
  const ai = summary.totals['ai_response_generated'] ?? 0;
  const practice =
    (summary.totals['practice_question_submitted'] ?? 0) +
    (summary.totals['answer_correct'] ?? 0) +
    (summary.totals['answer_incorrect'] ?? 0);
  const sources =
    (summary.totals['source_opened'] ?? 0) +
    (summary.totals['source_previewed'] ?? 0);
  const denom = ai + practice + sources;
  const share = denom > 0 ? ai / denom : 0;
  const interpretation =
    practice === 0 && sources === 0
      ? 'No practice or source-verification activity yet. Try a quiz or open a source to balance AI use.'
      : share >= 0.75
      ? 'AI-assisted learning share is high. Consider more independent practice or source verification.'
      : share >= 0.5
      ? 'AI-assisted learning share is moderate. A balanced mix of practice and source verification is recommended.'
      : 'AI-assisted learning share is low — you are mostly practicing and verifying sources.';
  return {
    ai_share: round2(share),
    ai_messages: ai,
    practice_attempts: practice,
    source_verifications: sources,
    interpretation,
    range,
  };
}

/**
 * Generates neutral, non-judgmental learning insights from real events.
 */
function rangeLabel(range: AnalyticsRange): string {
  if (range.kind === 'days') return `last ${range.days} days`;
  return `${range.from} → ${range.to}`;
}

export async function getLearningInsights(
  userId: string,
  range: AnalyticsRange = { kind: 'days', days: 7 }
): Promise<string[]> {
  const summary = await getUsageSummary(userId, range);
  const balance = await getLearningBalance(userId, range);
  const out: string[] = [];
  const windowLabel = rangeLabel(range);

  const ai = summary.totals['ai_response_generated'] ?? 0;
  const practice = summary.totals['practice_question_submitted'] ?? 0;
  const sources = summary.totals['source_opened'] ?? 0;

  if (sources > 0) {
    out.push(`You opened ${sources} source excerpts in the ${windowLabel}.`);
  }
  if (practice > 0) {
    out.push(`You completed ${practice} practice questions in the ${windowLabel}.`);
  }
  if (ai > 0) {
    out.push(`You received ${ai} AI-assisted responses in the ${windowLabel}.`);
  }
  if (summary.totals['resource_uploaded']) {
    out.push(`${summary.totals['resource_uploaded']} new resources were added in the ${windowLabel}.`);
  }

  // Most-studied topic (by practice attempts).
  const w = rangeToWhere(range);
  const userOffset = w.params.length;
  // practice_attempts uses `attempted_at`; mirror the analytics_events filter.
  // The user_id placeholder is shifted past the range params to avoid
  // colliding with `$1` / `$2` used inside `w.sql` (see getUsageSummary).
  const topicRows = await query<{ topic: string | null; attempts: string }>(
    `SELECT q.topic, COUNT(*) AS attempts
     FROM practice_attempts a
     JOIN practice_questions q ON q.id = a.question_id
     WHERE a.user_id = $${userOffset + 1} AND ${w.sql.replace(/created_at/g, 'a.attempted_at')}
       AND q.topic IS NOT NULL
     GROUP BY q.topic
     ORDER BY attempts DESC
     LIMIT 1`,
    [...w.params, userId]
  );
  if (topicRows.length > 0 && topicRows[0].topic) {
    out.push(`Most recent practice activity focused on ${topicRows[0].topic}.`);
  }

  out.push(balance.interpretation);
  if (out.length === 0) {
    out.push('No insights yet. Ask a question, take a quiz, or upload a resource to start building learning data.');
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
