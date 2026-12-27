import { query } from '../db/pool';
import type {
  Announcement,
  AnnouncementInboxItem,
} from '../../shared/types';

/**
 * Phase 6 — announcements + inbox + read receipts.
 *
 * `listInbox` returns the joined shape the bell dropdown needs:
 *   announcement + cohort_name + whether the current user has read it.
 */

export async function createAnnouncement(input: {
  cohortId: string;
  teacherId: string;
  title: string;
  body: string;
}): Promise<Announcement> {
  const rows = await query<Announcement>(
    `INSERT INTO announcements (cohort_id, teacher_id, title, body)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [input.cohortId, input.teacherId, input.title, input.body]
  );
  return rows[0];
}

export async function listAnnouncementsForUser(userId: string): Promise<Announcement[]> {
  return query<Announcement>(
    `SELECT a.*
       FROM announcements a
       JOIN cohort_members m ON m.cohort_id = a.cohort_id AND m.user_id = $1
      ORDER BY a.created_at DESC`,
    [userId]
  );
}

export async function getAnnouncement(id: string): Promise<Announcement | null> {
  const rows = await query<Announcement>(`SELECT * FROM announcements WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listInbox(userId: string, limit = 20): Promise<AnnouncementInboxItem[]> {
  // Unread first, then most-recent. The bell dropdown consumes the top of
  // this list; the dedicated /inbox endpoint can pageinate later.
  return query<AnnouncementInboxItem>(
    `SELECT a.id, a.cohort_id, a.teacher_id, a.title, a.body, a.created_at,
            c.name AS cohort_name,
            (r.read_at IS NOT NULL) AS read
       FROM announcements a
       JOIN cohort_members m ON m.cohort_id = a.cohort_id AND m.user_id = $1
       JOIN cohorts c ON c.id = a.cohort_id
       LEFT JOIN announcement_reads r
         ON r.announcement_id = a.id AND r.user_id = $1
      ORDER BY (r.read_at IS NULL) DESC, a.created_at DESC
      LIMIT $2`,
    [userId, limit]
  );
}

export async function unreadCount(userId: string): Promise<number> {
  const rows = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n
       FROM announcements a
       JOIN cohort_members m ON m.cohort_id = a.cohort_id AND m.user_id = $1
       LEFT JOIN announcement_reads r
         ON r.announcement_id = a.id AND r.user_id = $1
      WHERE r.read_at IS NULL`,
    [userId]
  );
  return Number(rows[0]?.n ?? 0);
}

export async function markRead(userId: string, announcementId: string): Promise<void> {
  await query(
    `INSERT INTO announcement_reads (announcement_id, user_id)
     VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [announcementId, userId]
  );
}
