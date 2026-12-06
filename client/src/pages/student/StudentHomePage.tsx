import React, { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/context/SessionContext';
import { Icons } from '@/components/common/Icon';
import {
  Button,
  Card,
  EmptyState,
  PageBody,
  PageHeader,
  Skeleton,
  Stack,
} from '@/components/ui';
import type {
  AnnouncementInboxItem,
  Assignment,
  AssignmentBadgeKey,
  Chat,
  PracticeAttempt,
} from '@shared/types';
import { assignmentsApi } from '@/lib/apiGroups';

/**
 * Phase 6 + Phase D + Phase 4 (PR 10) — Student home (landing page).
 *
 * Sections (top → bottom):
 *   1. Welcome header + "New chat" CTA.
 *   2. Continue where you left off — last chat + last practice attempt
 *      + streak. Hidden if nothing to continue.
 *   3. Your assignments — cards with status badges.
 *   4. Recent announcements — inbox preview.
 *   5. Soft "Ask anything" CTA pair.
 *
 * Uses the PageShell primitives (PageHeader / PageBody) so the visual
 * hierarchy is shared with every other page in the app.
 */
export function StudentHomePage() {
  const { user } = useSession();
  const [assignments, setAssignments] = useState<Assignment[] | null>(null);
  const [inbox, setInbox] = useState<AnnouncementInboxItem[] | null>(null);
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [practiceStats, setPracticeStats] = useState<{
    practice_streak: number;
    recent_attempts: PracticeAttempt[];
  } | null>(null);

  useEffect(() => {
    assignmentsApi
      .list()
      .then(setAssignments)
      .catch(() => setAssignments([]));
    api.announcements
      .inbox(5)
      .then(setInbox)
      .catch(() => setInbox([]));
    api.listChats()
      .then((list) => setChats(list))
      .catch(() => setChats([]));
    api.practiceStats()
      .then(setPracticeStats)
      .catch(() =>
          setPracticeStats({ practice_streak: 0, recent_attempts: [] })
        );
  }, []);

  // "Continue" needs the most-recent chat (by updated_at desc) and the
  // most-recent practice attempt (already last in `recent_attempts`).
  const lastChat = chats
    ? [...chats].sort((a, b) => +new Date(b.updated_at) - +new Date(a.updated_at))[0]
    : null;
  const lastAttempt = practiceStats?.recent_attempts?.[0] ?? null;
  const showContinue = !!lastChat || !!lastAttempt;

  return (
    <div className="page scrollarea" style={{ height: '100%' }}>
      <PageBody>
        <PageHeader
          eyebrow="Today"
          title={`Hi ${user?.name ?? 'there'} 👋`}
          actions={
            <Button
              variant="primary"
              leftIcon={<Icons.MessageSquare size={14} />}
              onClick={() => (window.location.hash = '#/chat')}
              data-testid="student-home-new-chat"
            >
              New chat
            </Button>
          }
        />

        {showContinue && (
          <Card as="section" padded="lg" className="first-card-flush">
            <h3 className="student-home-section__title">Continue where you left off</h3>
            <div className="student-home-continue">
              {lastChat && (
                <button
                  className="student-home-continue__card"
                  onClick={() =>
                    (window.location.hash = `#/chat/${lastChat.id}`)
                  }
                  data-testid="student-home-continue-chat"
                >
                  <Icons.MessageSquare size={18} />
                  <div className="student-home-continue__body">
                    <span className="student-home-continue__kind">Recent chat</span>
                    <span className="student-home-continue__title">
                      {lastChat.title || 'Untitled chat'}
                    </span>
                    <span className="student-home-continue__meta">
                      {lastChat.mode === 'practice' ? 'Practice' : 'Study'} ·{' '}
                      {new Date(lastChat.updated_at).toLocaleDateString()}
                    </span>
                  </div>
                  <Icons.ChevronRight size={16} />
                </button>
              )}
              {lastAttempt && (
                <button
                  className="student-home-continue__card"
                  onClick={() => (window.location.hash = '#/practice')}
                  data-testid="student-home-continue-practice"
                >
                  <Icons.Activity size={18} />
                  <div className="student-home-continue__body">
                    <span className="student-home-continue__kind">Last attempt</span>
                    <span className="student-home-continue__title">
                      {lastAttempt.question_topic || lastAttempt.question_question_type || 'Practice question'}
                    </span>
                    <span className="student-home-continue__meta">
                      {lastAttempt.correct ? 'Correct' : 'Needs another look'} ·{' '}
                      {new Date(lastAttempt.attempted_at).toLocaleDateString()}
                      {practiceStats && practiceStats.practice_streak > 0
                        ? ` · 🔥 ${practiceStats.practice_streak}-day streak`
                        : ''}
                    </span>
                  </div>
                  <Icons.ChevronRight size={16} />
                </button>
              )}
            </div>
          </Card>
        )}

        <Card as="section" padded="lg" className={showContinue ? '' : 'first-card-flush'}>
          <h3 className="student-home-section__title">Your assignments</h3>
          {assignments === null ? (
            <SkeletonRows count={2} />
          ) : assignments.length === 0 ? (
            <EmptyState
              icon={<Icons.ClipboardList size={20} />}
              title="No assignments yet"
              body="Your teacher hasn't posted anything. Check back later."
            />
          ) : (
            <ul className="assignment-list">
              {assignments.map((a) => {
                const badge = computeBadge(a);
                return (
                  <li key={a.id} className="assignment-card">
                    <header className="assignment-card-header">
                      <div className="assignment-card-main">
                        <h4 className="assignment-card-title">{a.title}</h4>
                        <div className="assignment-card-meta">
                          {a.topic} · {a.difficulty}
                          {a.due_at
                            ? ` · due ${new Date(a.due_at).toLocaleDateString()}`
                            : ''}
                        </div>
                      </div>
                      <span className={`assignment-badge assignment-badge--${badge}`}>
                        {badge === 'due-today'
                          ? 'Due today'
                          : badge === 'due-soon'
                            ? 'Due soon'
                            : badge === 'overdue'
                              ? 'Overdue'
                              : badge === 'completed'
                                ? 'Completed'
                                : badge === 'closed'
                                  ? 'Closed'
                                  : 'Assigned'}
                      </span>
                    </header>
                    {a.description && <p className="assignment-card-body">{a.description}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card as="section" padded="lg">
          <h3 className="student-home-section__title">Recent announcements</h3>
          {inbox === null ? (
            <SkeletonRows count={2} />
          ) : inbox.length === 0 ? (
            <EmptyState
              icon={<Icons.Inbox size={20} />}
              title="Nothing in your inbox"
              body="When your teacher sends an announcement it'll show up here."
            />
          ) : (
            <ul className="announcement-list">
              {inbox.map((a) => (
                <li key={a.id} className="announcement-card">
                  <div className="announcement-card-head">
                    <strong className="announcement-card-title">{a.title}</strong>
                    <span className="announcement-card-date">
                      {new Date(a.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="announcement-card-cohort">{a.cohort_name}</div>
                  <p className="announcement-card-body">{a.body}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="student-home-cta">
          <Button
            variant="primary"
            leftIcon={<Icons.Activity size={14} />}
            onClick={() => (window.location.hash = '#/practice')}
            data-testid="student-home-cta-practice"
          >
            Start practicing
          </Button>
          <Button
            variant="secondary"
            leftIcon={<Icons.MessageSquare size={14} />}
            onClick={() => (window.location.hash = '#/chat')}
            data-testid="student-home-cta-chat"
          >
            Open chat
          </Button>
        </div>
      </PageBody>
    </div>
  );
}

/**
 * Three Skeleton rows for async placeholders. Tokenized — no inline widths.
 */
function SkeletonRows({ count }: { count: number }) {
  return (
    <Stack gap="sm">
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} radius="md" style={{ height: 64 }} />
      ))}
    </Stack>
  );
}

/**
 * Phase 6 — assignment badge computation (mirrors server logic).
 *
 * If the student has any practice_attempts for the assignment's
 * practice_question_id, the badge is "completed". Otherwise fall back
 * to a due-date-derived key. Closed status wins outright.
 */
function computeBadge(a: Assignment): AssignmentBadgeKey {
  if (a.status === 'closed') return 'closed';
  if (!a.due_at) return 'assigned';
  const due = new Date(a.due_at).getTime();
  const now = Date.now();
  if (due < now) return 'overdue';
  const ms = due - now;
  const days = ms / (1000 * 60 * 60 * 24);
  if (days <= 1) return 'due-today';
  if (days <= 3) return 'due-soon';
  return 'assigned';
}
