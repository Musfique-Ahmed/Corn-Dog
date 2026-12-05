import { Router } from 'express';
import { asyncRouter, ok, wrap, fail } from '../utils/asyncHandler';
import { requireUserId } from '../middleware/currentUser';
import {
  AnalyticsRange,
  EventType,
  getLearningBalance,
  getLearningInsights,
  getUsageSummary,
  trackEvent,
} from '../analytics/service';

const router = asyncRouter();

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseRange(req: { query: Record<string, unknown> }): AnalyticsRange {
  const from = typeof req.query.from === 'string' ? req.query.from : '';
  const to = typeof req.query.to === 'string' ? req.query.to : '';
  if (ISO_DATE_RE.test(from) && ISO_DATE_RE.test(to)) {
    if (from <= to) return { kind: 'range', from, to };
  }
  // Fallback: rolling window in days (default 7). Clamp to a sane max.
  const raw = Number(req.query.days ?? 7);
  const days = Number.isFinite(raw) ? Math.min(Math.max(1, Math.floor(raw)), 365) : 7;
  return { kind: 'days', days };
}

router.get(
  '/usage',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const data = await getUsageSummary(userId, parseRange(req));
    return ok(res, data);
  })
);

router.get(
  '/learning-balance',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const data = await getLearningBalance(userId, parseRange(req));
    return ok(res, data);
  })
);

router.get(
  '/insights',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const items = await getLearningInsights(userId, parseRange(req));
    return ok(res, items);
  })
);

/**
 * POST /api/analytics/event  { type, metadata? }
 *
 * Client-side entry point for analytics events that originate in the browser
 * (the Resource Viewer in particular). Server-side flows (upload, RAG, etc.)
 * call trackEvent directly. The body type is validated at runtime against
 * the server EventType union so a typo doesn't silently land in the table.
 */
const EVENT_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  'chat_started',
  'message_sent',
  'ai_response_generated',
  'source_opened',
  'source_previewed',
  'source_location_opened',
  'resource_viewed',
  'video_seek_to_source',
  'practice_question_started',
  'practice_question_submitted',
  'answer_correct',
  'answer_incorrect',
  'resource_uploaded',
  'resource_used',
  'flashcards_created',
  'flashcards_reviewed',
  'exam_bank_ingested',
  'practice_question_filtered',
  'practice_question_detail_opened',
  'study_advice_viewed',
]);

router.post(
  '/event',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const body = (req.body ?? {}) as { type?: unknown; metadata?: unknown };
    const type = typeof body.type === 'string' ? body.type : '';
    if (!EVENT_TYPES.has(type as EventType)) {
      return fail(res, `Unknown event type: ${type}`, 400);
    }
    const metadata =
      body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
        ? (body.metadata as Record<string, unknown>)
        : {};
    await trackEvent(userId, type as EventType, metadata);
    return ok(res, { tracked: true });
  })
);

export default router;
