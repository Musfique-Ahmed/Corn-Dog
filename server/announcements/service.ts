import {
  createAnnouncement,
  listAnnouncementsForUser,
  getAnnouncement,
  listInbox,
  unreadCount,
  markRead,
} from './repository';
import { HttpError } from '../utils/httpError';
import type { Announcement, AnnouncementInboxItem } from '../../shared/types';
import { log } from '../logger';
import { notificationBus } from '../notifications/bus';
import { listMembersForCohort } from '../cohorts/repository';

/**
 * Phase 6 — announcements service.
 *
 * Thin orchestration over the repository. `broadcast()` is the
 * notification-transport hook — Phase 6 only persists to the `announcements`
 * table (consumed by the bell dropdown). Future transports (email, push,
 * SSE) plug in here.
 */

export async function createForTeacher(input: {
  cohortId: string;
  teacherId: string;
  title: string;
  body: string;
}): Promise<Announcement> {
  if (!input.title || !input.body) {
    throw HttpError.badRequest('title and body are required');
  }
  const a = await createAnnouncement(input);
  await broadcast(a, input.cohortId);
  return a;
}

export async function listForUser(userId: string): Promise<Announcement[]> {
  return listAnnouncementsForUser(userId);
}

export async function inboxForUser(
  userId: string,
  limit?: number
): Promise<AnnouncementInboxItem[]> {
  return listInbox(userId, limit);
}

export async function unreadForUser(userId: string): Promise<number> {
  return unreadCount(userId);
}

export async function markAsRead(
  userId: string,
  announcementId: string
): Promise<void> {
  // Confirm the announcement exists; surface 404 so the bell can refresh.
  const a = await getAnnouncement(announcementId);
  if (!a) throw HttpError.notFound('announcement not found');
  await markRead(userId, announcementId);
}

/**
 * Notification-transport hook. Phase 8 wires the SSE bus so cohort members
 * receive events in real time. Email/push remain future work — the bus
 * isolates them so adding another transport is additive.
 */
async function broadcast(announcement: Announcement, cohortId: string): Promise<void> {
  log.info('announcement broadcast', {
    announcement_id: announcement.id,
    cohort_id: cohortId,
  });
  try {
    const members = await listMembersForCohort(cohortId);
    const memberIds = members.map((m) => m.user_id);
    notificationBus.publish(
      {
        id: announcement.id,
        type: 'announcement',
        cohort_id: cohortId,
        title: announcement.title,
        body: announcement.body,
        created_at: announcement.created_at,
      },
      memberIds
    );
  } catch (err) {
    // Notification failure must not block the announcement write.
    log.warn('announcement broadcast failed', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export type { Announcement, AnnouncementInboxItem };
