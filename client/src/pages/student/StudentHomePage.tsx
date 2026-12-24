import { FormEvent, ReactNode, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { assignmentsApi } from '@/lib/apiGroups';
import { askInChat } from '@/lib/pendingAsk';
import { openPractice } from '@/lib/practiceSeed';
import { useSession } from '@/context/SessionContext';
import { Icons } from '@/components/common/Icon';
import { JoinClass } from '@/components/home/JoinClass';
import { WeekTrace, type TraceDay } from '@/components/home/WeekTrace';
import { Button, Card, PageBody, Skeleton } from '@/components/ui';
import type {
  AnnouncementInboxItem,
  Assignment,
  AssignmentBadgeKey,
  Chat,
  PracticeAttempt,
  Resource,
} from '@shared/types';
import './home.css';

/**
 * The student's home page.
 *
 * It opens with the thing they came to do — ask something — over a trace of
 * their week. Below are the three places work happens, what their teacher
 * wants from them, and, until it is done, how to finish setting up.
 */

/** What counts as studying on the week's trace. */
const STUDY_EVENTS = new Set(['message_sent', 'practice_question_submitted', 'resource_uploaded']);

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Up late';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function lastSevenDays(daily: Array<{ day: string; event_type: string; count: number }>): TraceDay[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - (6 - i));
    const key = date.toISOString().slice(0, 10);
    return {
      label: date.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' }),
      count: daily
        .filter((d) => String(d.day).slice(0, 10) === key && STUDY_EVENTS.has(d.event_type))
        .reduce((sum, d) => sum + Number(d.count), 0),
    };
  });
}

export function StudentHomePage() {
  const { user, cohorts } = useSession();
  const [question, setQuestion] = useState('');
  const [assignments, setAssignments] = useState<Assignment[] | null>(null);
  const [inbox, setInbox] = useState<AnnouncementInboxItem[] | null>(null);
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [resources, setResources] = useState<Resource[] | null>(null);
  const [hasAi, setHasAi] = useState<boolean | null>(null);
  const [daily, setDaily] = useState<TraceDay[]>(() => lastSevenDays([]));
  const [practice, setPractice] = useState<{
    practice_streak: number;
    recent_attempts: PracticeAttempt[];
  } | null>(null);

  useEffect(() => {
    let live = true;
    const load = <T,>(request: Promise<T>, set: (value: T) => void, fallback: T) => {
      request.then((v) => live && set(v)).catch(() => live && set(fallback));
    };
    load(assignmentsApi.list(), setAssignments, []);
    load(api.announcements.inbox(3), setInbox, []);
    load(api.listChats(), setChats, []);
    load(api.listResources(), setResources, []);
    load(api.practiceStats(), setPractice, { practice_streak: 0, recent_attempts: [] });
    load(api.usage({ days: 7 }).then((u) => lastSevenDays(u.daily)), setDaily, lastSevenDays([]));
    load(api.aiKeyStatus().then((s) => s.configured || s.site_ai), setHasAi, true);
    return () => {
      live = false;
    };
    // Joining a class brings its assignments and announcements with it.
  }, [cohorts.length]);

  // A chat with nothing in it is not something to go back to.
  const lastChat = useMemo(
    () =>
      chats
        ?.filter((c) => c.title !== 'New Chat')
        .sort((a, b) => +new Date(b.updated_at) - +new Date(a.updated_at))[0] ?? null,
    [chats]
  );
  const lastAttempt = practice?.recent_attempts?.[0] ?? null;
  const ready = resources?.filter((r) => r.status === 'ready').length ?? 0;
  const open = assignments?.filter((a) => !['completed', 'closed'].includes(computeBadge(a))) ?? [];
  const activity = daily.reduce((sum, d) => sum + d.count, 0);
  const streak = practice?.practice_streak ?? 0;

  const setup = [
    {
      done: hasAi === true,
      title: 'Turn on the AI',
      body: 'Add your own free Google AI key. The guide shows every step.',
      href: '#/settings/ai-key',
      action: 'Add my key',
    },
    {
      done: (resources?.length ?? 0) > 0,
      title: 'Add your first document',
      body: 'Lecture slides, a chapter or your own notes. Answers point back to the page.',
      href: '#/resources',
      action: 'Add a document',
    },
    {
      done: cohorts.length > 0,
      title: 'Join your class',
      body: 'Enter the code from your teacher to get assignments and announcements.',
      form: <JoinClass />,
    },
  ];
  const loaded = hasAi !== null && resources !== null;
  const settingUp = loaded && setup.some((s) => !s.done);

  function ask(e: FormEvent) {
    e.preventDefault();
    if (question.trim()) askInChat(question.trim());
  }

  return (
    <div className="page scrollarea home" style={{ height: '100%' }}>
      <PageBody>
        <section className="home-hero">
          <h1>
            {greeting()}, {firstName(user?.name)}
          </h1>
          <form className="home-ask" onSubmit={ask}>
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask a study question"
              aria-label="Ask a question"
              data-testid="home-ask"
            />
            <button type="submit" disabled={!question.trim()}>
              Ask <Icons.Send size={16} />
            </button>
          </form>
          <WeekTrace days={daily} />
          <p className="home-hero__summary">
            {activity === 0
              ? 'Your week starts here. Every question you ask or answer adds a beat.'
              : `${plural(activity, 'thing')} studied this week${
                  streak > 1 ? `, and a ${streak}-day practice streak` : ''
                }.`}
          </p>
        </section>

        <nav className="home-areas" aria-label="Study areas">
          <Area
            hue="practice"
            icon={<Icons.Target size={20} />}
            href="#/practice"
            title="Practice"
            line={
              open.length > 0
                ? `${plural(open.length, 'assignment')} waiting`
                : lastAttempt
                  ? `Last topic: ${lastAttempt.question_topic || 'mixed'}`
                  : 'Test yourself on any topic'
            }
          />
          <Area
            hue="library"
            icon={<Icons.BookOpen size={20} />}
            href="#/resources"
            title="Resources"
            line={ready > 0 ? `${plural(ready, 'document')} ready to use` : 'Add your notes and books'}
          />
          <Area
            hue="chat"
            icon={<Icons.MessageSquare size={20} />}
            href={lastChat ? `#/chat/${lastChat.id}` : '#/chat'}
            title={lastChat ? 'Continue chat' : 'Chat'}
            line={lastChat ? lastChat.title : 'Ask about your documents'}
          />
        </nav>

        {settingUp && (
          <Card as="section" padded="lg">
            <h2 className="home-title">Finish setting up</h2>
            <ol className="home-setup">
              {setup.map((s) => (
                <li key={s.title} data-done={s.done || undefined}>
                  <span className="home-setup__mark" aria-hidden="true">
                    {s.done && <Icons.Check size={14} />}
                  </span>
                  <div className="home-setup__text">
                    <strong>
                      {s.title}
                      {s.done && <span className="visually-hidden"> (done)</span>}
                    </strong>
                    {!s.done && <p>{s.body}</p>}
                    {!s.done && s.form}
                  </div>
                  {!s.done && s.href && (
                    <a className="btn btn--secondary btn--md" href={s.href}>
                      {s.action}
                    </a>
                  )}
                </li>
              ))}
            </ol>
          </Card>
        )}

        <div className="home-columns">
          <Card as="section" padded="lg">
            <h2 className="home-title">Assignments</h2>
            {assignments === null ? (
              <Rows />
            ) : assignments.length === 0 ? (
              <p className="home-empty">
                {cohorts.length > 0
                  ? 'Nothing due. New assignments appear here.'
                  : 'Assignments appear here once you join a class.'}
              </p>
            ) : (
              <ul className="home-list">
                {assignments.map((a) => (
                  <AssignmentRow key={a.id} assignment={a} />
                ))}
              </ul>
            )}
          </Card>

          <Card as="section" padded="lg">
            <h2 className="home-title">From your teachers</h2>
            {inbox === null ? (
              <Rows />
            ) : inbox.length === 0 ? (
              <p className="home-empty">
                {cohorts.length > 0
                  ? 'No announcements yet.'
                  : 'Announcements appear here once you join a class.'}
              </p>
            ) : (
              <>
                <ul className="home-list">
                  {inbox.map((a) => (
                    <li key={a.id}>
                      <a className="home-row" href="#/inbox">
                        <span className="home-row__main">
                          <strong>{a.title}</strong>
                          <span>
                            {a.cohort_name}, {shortDate(a.created_at)}
                          </span>
                        </span>
                        {!a.read && <span className="home-row__new">New</span>}
                      </a>
                    </li>
                  ))}
                </ul>
                <a className="home-more" href="#/inbox">
                  Open inbox
                </a>
              </>
            )}
          </Card>
        </div>
      </PageBody>
    </div>
  );
}

function firstName(name: string | null | undefined): string {
  return name?.trim().split(/\s+/)[0] || 'there';
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function Area({
  hue,
  icon,
  href,
  title,
  line,
}: {
  hue: 'chat' | 'practice' | 'library';
  icon: ReactNode;
  href: string;
  title: string;
  line: string;
}) {
  return (
    <a className={`home-area hue-${hue}`} href={href}>
      <span className="home-area__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="home-area__text">
        <strong>{title}</strong>
        <span>{line}</span>
      </span>
      <Icons.ChevronRight size={18} aria-hidden="true" />
    </a>
  );
}

const BADGE_LABEL: Record<AssignmentBadgeKey, string> = {
  assigned: 'Assigned',
  'due-soon': 'Due soon',
  'due-today': 'Due today',
  overdue: 'Overdue',
  completed: 'Done',
  closed: 'Closed',
};

function AssignmentRow({ assignment: a }: { assignment: Assignment }) {
  const badge = computeBadge(a);
  return (
    <li>
      <a
        className="home-row"
        href="#/practice"
        onClick={(e) => {
          e.preventDefault();
          openPractice({ switchTab: 'assigned' });
        }}
      >
        <span className="home-row__main">
          <strong>{a.title}</strong>
          <span>
            {a.topic}
            {a.due_at ? `, due ${shortDate(a.due_at)}` : ''}
          </span>
        </span>
        <span className={`assignment-badge assignment-badge--${badge}`}>{BADGE_LABEL[badge]}</span>
      </a>
    </li>
  );
}

function Rows() {
  return (
    <div className="home-list">
      <Skeleton radius="md" style={{ height: 52 }} />
      <Skeleton radius="md" style={{ height: 52 }} />
    </div>
  );
}

/** The badge, from the assignment's status and its due date. */
function computeBadge(a: Assignment): AssignmentBadgeKey {
  if (a.status === 'closed') return 'closed';
  if (!a.due_at) return 'assigned';
  const days = (new Date(a.due_at).getTime() - Date.now()) / 86_400_000;
  if (days < 0) return 'overdue';
  if (days <= 1) return 'due-today';
  if (days <= 3) return 'due-soon';
  return 'assigned';
}
