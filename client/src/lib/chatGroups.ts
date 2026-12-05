import type { Chat } from '@shared/types';

/**
 * Phase V.C — group recent chats by recency bucket so the sidebar reads
 * like a modern AI-assistant history: Today / Yesterday / This Week /
 * Earlier. Buckets are derived from the chat's `updated_at` (most recent
 * activity), falling back to `created_at`.
 *
 * Chats with no recognizable timestamp are pushed into 'Earlier' so they
 * never disappear from the list.
 */

export type RecencyBucket = 'today' | 'yesterday' | 'thisWeek' | 'earlier';

export interface ChatGroup {
  id: RecencyBucket;
  label: string;
  chats: Chat[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function bucketFor(updatedAt: string, now: Date): RecencyBucket {
  const updated = new Date(updatedAt);
  if (Number.isNaN(updated.getTime())) return 'earlier';
  const today0 = startOfDay(now);
  const updated0 = startOfDay(updated);
  const deltaDays = Math.floor((today0.getTime() - updated0.getTime()) / DAY_MS);
  if (deltaDays <= 0) return 'today';
  if (deltaDays === 1) return 'yesterday';
  if (deltaDays < 7) return 'thisWeek';
  return 'earlier';
}

const BUCKET_ORDER: RecencyBucket[] = ['today', 'yesterday', 'thisWeek', 'earlier'];
const BUCKET_LABELS: Record<RecencyBucket, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  thisWeek: 'This Week',
  earlier: 'Earlier',
};

export function groupChatsByRecency(
  chats: Chat[],
  now: Date = new Date()
): ChatGroup[] {
  const buckets: Record<RecencyBucket, Chat[]> = {
    today: [],
    yesterday: [],
    thisWeek: [],
    earlier: [],
  };
  for (const c of chats) {
    const ts = c.updated_at || c.created_at;
    const bucket = bucketFor(ts, now);
    buckets[bucket].push(c);
  }
  return BUCKET_ORDER.filter((id) => buckets[id].length > 0).map((id) => ({
    id,
    label: BUCKET_LABELS[id],
    chats: buckets[id],
  }));
}
