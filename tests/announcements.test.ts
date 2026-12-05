import test from 'node:test';
import assertStrict from 'node:assert/strict';

/**
 * Phase 6 — announcements contract pins.
 *
 * Mirrors the predicates in server/announcements/repository.ts:
 *  - inbox ordering: unread first, then by created_at DESC
 *  - unreadCount: counts announcements in user's cohorts minus their reads
 *  - markRead: idempotent (ON CONFLICT DO NOTHING)
 */

interface Announcement {
  id: string;
  cohort_id: string;
  title: string;
  created_at: string;
}

interface Read {
  announcement_id: string;
  user_id: string;
}

function listInbox(
  announcements: Announcement[],
  reads: Read[],
  memberCohortIds: string[],
  userId: string,
  limit = 20
): Array<Announcement & { read: boolean }> {
  const inScope = announcements.filter((a) => memberCohortIds.includes(a.cohort_id));
  return inScope
    .map((a) => ({
      ...a,
      read: reads.some((r) => r.announcement_id === a.id && r.user_id === userId),
    }))
    .sort((a, b) => {
      if (a.read !== b.read) return a.read ? 1 : -1; // unread first
      // Within the same read-status group, newest created_at first.
      return b.created_at.localeCompare(a.created_at);
    })
    .slice(0, limit);
}

function unreadCount(
  announcements: Announcement[],
  reads: Read[],
  memberCohortIds: string[],
  userId: string
): number {
  return listInbox(announcements, reads, memberCohortIds, userId, Number.MAX_SAFE_INTEGER).filter((i) => !i.read).length;
}

function markRead(reads: Read[], announcementId: string, userId: string): Read[] {
  if (reads.some((r) => r.announcement_id === announcementId && r.user_id === userId)) return reads;
  return [...reads, { announcement_id: announcementId, user_id: userId }];
}

const anns: Announcement[] = [
  { id: 'a1', cohort_id: 'A', title: 'Welcome', created_at: '2026-01-03T00:00:00Z' },
  { id: 'a2', cohort_id: 'A', title: 'Reminder', created_at: '2026-01-02T00:00:00Z' },
  { id: 'a3', cohort_id: 'B', title: 'Cohort B', created_at: '2026-01-01T00:00:00Z' },
];
const reads: Read[] = [{ announcement_id: 'a2', user_id: 'bob' }];

test('listInbox: only includes announcements in member cohorts', () => {
  const out = listInbox(anns, reads, ['A'], 'bob');
  assertStrict.equal(out.length, 2);
  assertStrict.deepEqual(out.map((a) => a.id), ['a1', 'a2']);
});

test('listInbox: unread first, then most-recent', () => {
  const out = listInbox(anns, reads, ['A'], 'bob');
  // a1 is unread → first. a2 is read but newer than… actually a2 < a1 in created_at.
  // Wait: a1 (unread, Jan 3) > a2 (read, Jan 2). a1 first because unread.
  assertStrict.equal(out[0].id, 'a1');
  assertStrict.equal(out[0].read, false);
  assertStrict.equal(out[1].id, 'a2');
  assertStrict.equal(out[1].read, true);
});

test('listInbox: limit clamps the result', () => {
  const many: Announcement[] = Array.from({ length: 5 }, (_, i) => ({
    id: `a${i}`,
    cohort_id: 'A',
    title: `n${i}`,
    created_at: `2026-01-0${i + 1}T00:00:00Z`,
  }));
  const out = listInbox(many, [], ['A'], 'bob', 3);
  assertStrict.equal(out.length, 3);
});

test('unreadCount: counts unread in member cohorts', () => {
  assertStrict.equal(unreadCount(anns, reads, ['A'], 'bob'), 1); // a1 unread, a2 read
});

test('unreadCount: no reads → all are unread', () => {
  assertStrict.equal(unreadCount(anns, [], ['A'], 'bob'), 2);
});

test('unreadCount: bob asks for cohort B — only a3 counts (a3 is unread)', () => {
  // Bob is a member of cohort A, not B. If we ask for cohort-B unread
  // for bob, the scope is "announcements in cohort B", of which there is
  // one (a3), and bob has not read it → 1. The "0" case is when a user
  // has read every announcement in the cohort.
  assertStrict.equal(unreadCount(anns, reads, ['B'], 'bob'), 1);
});

test('unreadCount: bob reads a3 → cohort B unread is 0', () => {
  const withBobOnA3: Read[] = [...reads, { announcement_id: 'a3', user_id: 'bob' }];
  assertStrict.equal(unreadCount(anns, withBobOnA3, ['B'], 'bob'), 0);
});

test('markRead: idempotent — second call adds nothing', () => {
  const after1 = markRead(reads, 'a1', 'bob');
  const after2 = markRead(after1, 'a1', 'bob');
  assertStrict.equal(after1.length, reads.length + 1);
  assertStrict.equal(after2.length, after1.length);
});
