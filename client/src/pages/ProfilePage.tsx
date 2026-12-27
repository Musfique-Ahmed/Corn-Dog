import React, { useEffect, useMemo, useState } from 'react';
import type { PerformanceSnapshot, User } from '@shared/types';
import { api } from '../lib/api';
import { Icons } from '../components/common/Icon';
import { useToast } from '../components/common/Toaster';
import { DateRangeFilter } from '../components/common/DateRangeFilter';
import { useAnalyticsRange } from '../lib/analyticsRange';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  Field,
  Input,
  PageBody,
  PageHeader,
  Select,
  Skeleton,
} from '@/components/ui';

interface Props {
  user: User;
  setUser: (u: User) => void;
}

const TYPE_LABELS: Record<string, string> = {
  mcq: 'MCQ',
  true_false: 'True/False',
  sba: 'SBA',
  short_answer: 'Short answer',
  case_based: 'Case-based',
  clinical_reasoning: 'Clinical reasoning',
  viva: 'Viva',
};

const STUDY_LEVEL_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'pre_clinical', label: 'Pre-clinical' },
  { value: 'clinical', label: 'Clinical' },
  { value: 'internship', label: 'Internship' },
];

export function ProfilePage({ user, setUser }: Props) {
  const [draft, setDraft] = useState<User>(user);
  const [stats, setStats] = useState<{
    answered: number;
    total_attempts: number;
    accuracy: number;
    practice_streak: number;
    by_topic: any[];
  } | null>(null);

  /**
   * `by_topic` is optional in every payload the API can hand back — a
   * partial response, an older server, a pool-filtered answer that
   * carries no topic breakdown. Reading `stats.by_topic.length` on such
   * a payload threw `Cannot read properties of undefined (reading
   * 'length')`, which took the whole page down to a blank screen.
   *
   * The list is read through this accessor instead, so a missing
   * breakdown reads as "no topics yet" rather than crashing the route.
   */
  const byTopic: any[] = stats?.by_topic ?? [];
  const [resources, setResources] = useState<number>(0);
  const [sessions, setSessions] = useState<number>(0);
  const [snapshot, setSnapshot] = useState<PerformanceSnapshot | null>(null);
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const analytics = useAnalyticsRange('7d');

  useEffect(() => {
    api.practiceStats().then(setStats).catch(() => undefined);
    api.listResources().then((r) => setResources(r.length)).catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .usage(
        analytics.range.kind === 'days'
          ? { days: analytics.range.days }
          : { from: analytics.range.from, to: analytics.range.to },
      )
      .then((u) => {
        if (!cancelled) setSessions(u.totals['ai_response_generated'] ?? 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [analytics.range]);

  // Performance snapshot — re-fetched on range change. One network call.
  useEffect(() => {
    let cancelled = false;
    const r =
      analytics.range.kind === 'days'
        ? { days: analytics.range.days }
        : { from: analytics.range.from, to: analytics.range.to };
    api
      .performanceSnapshot(r)
      .then((snap) => {
        if (!cancelled) {
          setSnapshot(snap);
          if (snap.advice.length > 0) {
            api.trackEvent('study_advice_viewed', { count: snap.advice.length });
          }
        }
      })
      .catch(() => {
        if (!cancelled) setSnapshot(null);
      });
    return () => {
      cancelled = true;
    };
  }, [analytics.range]);

  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      const u = await api.updateProfile({
        name: draft.name,
        university: draft.university,
        academic_year: draft.academic_year,
        study_level: draft.study_level,
        subjects: draft.subjects,
        learning_style: draft.learning_style,
      });
      setUser(u);
      toast.push('Profile saved.', 'success');
    } catch (err: any) {
      toast.push(err?.message ?? 'Could not save profile.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const subjectsValue = (draft.subjects || []).join(', ');

  return (
    <div className="page scrollarea">
      <PageBody width="normal">
        <PageHeader title="Profile" eyebrow="Edit your details and review progress" />

        {/* Profile edit card */}
        <Card padded="lg" style={{ marginBottom: 'var(--sp-5)' }}>
          <div className="profile-edit">
            <div
              className="avatar profile-edit__avatar"
              aria-hidden="true"
            >
              {(draft.name || '?').slice(0, 1).toUpperCase()}
            </div>
            <div className="profile-edit__fields">
              <Field label="Name">
                <Input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="Name"
                />
              </Field>
              <Field label="University">
                <Input
                  value={draft.university || ''}
                  onChange={(e) => setDraft({ ...draft, university: e.target.value })}
                  placeholder="University"
                />
              </Field>
              <Field label="Academic year">
                <Input
                  value={draft.academic_year || ''}
                  onChange={(e) => setDraft({ ...draft, academic_year: e.target.value })}
                  placeholder="e.g. 2nd year MBBS"
                />
              </Field>
              <Field label="Study level">
                <Select
                  value={draft.study_level || 'pre_clinical'}
                  onChange={(e) => setDraft({ ...draft, study_level: e.target.value })}
                >
                  {STUDY_LEVEL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Subjects">
                <Input
                  value={subjectsValue}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      subjects: e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder="Anatomy, Physiology, Biochemistry"
                />
              </Field>
              <Field label="Learning style">
                <Input
                  value={draft.learning_style || ''}
                  onChange={(e) =>
                    setDraft({ ...draft, learning_style: e.target.value })
                  }
                  placeholder="e.g. Visual, Mixed"
                />
              </Field>
              <div className="profile-edit__actions">
                <Button variant="primary" onClick={save} disabled={saving} loading={saving}>
                  Save profile
                </Button>
              </div>
            </div>
          </div>
        </Card>

        {/* Phase M.G.6 — h2 phantoms → proper section landmarks.
            One section per top-level region, with `aria-labelledby` wiring
            the h2 to its content. Sub-headings inside each region become
            h3 so the document outline is honest: Profile (h1) > Dashboard
            (h2) > Topic mastery (h3) > Performance insights (h2) > ... (h3). */}
        <section aria-labelledby="profile-dashboard-heading">
          <h2 id="profile-dashboard-heading" style={{ marginTop: 0 }}>Dashboard</h2>
          <DateRangeFilter
            preset={analytics.preset}
            custom={analytics.custom}
            onChangePreset={analytics.applyPreset}
            onChangeCustom={analytics.setCustom}
            range={analytics.range}
          />

          {/* Stat tiles — keep the .stat-grid + .stat CSS so legacy styles still apply.
              These cards deliberately avoid the Card primitive because the dashboard
              tiles need the 1-up stat-grid layout; the content is a label + value, not
              a panel. */}
          <div className="stat-grid">
            <StatTile
              label="Practice streak"
              value={
                stats
                  ? `${stats.practice_streak} ${stats.practice_streak === 1 ? 'day' : 'days'}`
                  : '—'
              }
            />
            <StatTile label="Questions answered" value={String(stats?.answered ?? 0)} />
            <StatTile
              label="Accuracy"
              value={`${Math.round((stats?.accuracy ?? 0) * 100)}%`}
            />
            <StatTile label="Resources uploaded" value={String(resources)} />
            <StatTile
              label={`AI-assisted sessions (${analytics.range.label})`}
              value={`${sessions} ${sessions === 1 ? 'session' : 'sessions'}`}
              sub={sessionsLabel(sessions, analytics.range.label)}
            />
            <StatTile
              label="Topics studied"
              value={String(byTopic.length)}
            />
          </div>

          <h3>Topic mastery</h3>
          {byTopic.length === 0 ? (
            <Card padded="lg">
              <EmptyState
                icon={<Icons.Brain size={22} />}
                title="No practice data yet"
                body="Answer some questions to see topic-level mastery."
              />
            </Card>
          ) : (
            <Card padded="md">
              {byTopic.map((t: any) => (
                <MasteryRow
                  key={t.topic}
                  topic={t.topic}
                  mastery={t.mastery}
                  attempts={t.attempts}
                  accuracy={t.accuracy}
                />
              ))}
            </Card>
          )}
        </section>

        <section aria-labelledby="profile-performance-heading" className="performance-section">
          <h2 id="profile-performance-heading">Performance insights</h2>

          <h3>Accuracy by question type</h3>
          <div className="subtle">
            Graded attempts only — short answer, clinical reasoning and viva are shown for context but are not auto-graded.
          </div>
          <AccuracyByTypeTable snapshot={snapshot} />

          <h3>Exam vs AI-Generated accuracy</h3>
          <div className="subtle">
            Two distinct pools — both are part of your overall practice history.
          </div>
          <PoolAccuracyGrid snapshot={snapshot} />

          <h3>Weak topics</h3>
          <div className="subtle">
            A topic needs ≥3 attempts and &lt;60% accuracy to be flagged as weak. Showing top{' '}
            {snapshot?.weak_topics.length ?? 0}.
          </div>
          <WeakTopicsList snapshot={snapshot} />

          <h3>6-week accuracy trend</h3>
          <div className="subtle">
            Each bar is one ISO week (Monday–Sunday). Empty weeks show 0 attempts, not 0%.
          </div>
          <TrendChart snapshot={snapshot} />

          <h3>Study advice</h3>
          <div className="subtle">
            Deterministic rules — numbers and topic names are exact, even when rephrased by the AI.
          </div>
          <AdviceList snapshot={snapshot} />
        </section>
      </PageBody>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stat tile — preserved from the prior `.stat` class so the 6-up grid layout
// in global.css keeps working. Renders label + big value + optional subtitle.
// ---------------------------------------------------------------------------
function StatTile({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

// Phase V.E — weak-topic thresholds. Matches the at-risk engine's
// `low_accuracy` predicate (server/atRisk/) so client + server stay in sync.
const WEAK_ACCURACY_THRESHOLD = 0.6;
const WEAK_MIN_ATTEMPTS = 3;

// ---------------------------------------------------------------------------
// Mastery row — uses the tokenized progressbar pattern. Single `.track` div
// with `role="progressbar"`, `aria-valuenow` for SR + width as an inline custom
// property (drives the inner fill via the `--p` CSS variable).
// ---------------------------------------------------------------------------
function MasteryRow({
  topic,
  mastery,
  attempts,
  accuracy,
}: {
  topic: string;
  mastery: number;
  attempts: number;
  accuracy: number;
}) {
  // Written answers are never graded, so a topic can have no graded attempts.
  const pct = attempts === 0 ? 0 : Math.round(mastery * 100);
  const isWeak = attempts >= WEAK_MIN_ATTEMPTS && accuracy < WEAK_ACCURACY_THRESHOLD;
  return (
    <div style={{ marginBottom: 12 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          gap: 12,
          fontSize: 13,
          flexWrap: 'wrap',
        }}
      >
        <strong style={{ wordBreak: 'break-word' }}>{topic}</strong>
        <span className="subtle" style={{ whiteSpace: 'nowrap' }}>
          {attempts === 0
            ? 'Not graded yet'
            : `${pct}% mastery · ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'} · ${Math.round(accuracy * 100)}% accuracy`}
        </span>
      </div>
      <div
        className="progressbar"
        role="progressbar"
        aria-label={`${topic} mastery`}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        style={{ ['--p' as string]: `${pct}%` } as React.CSSProperties}
      >
        <div className="progressbar__fill" />
      </div>
      {isWeak && (
        <div style={{ marginTop: 6 }}>
          <Chip
            variant="accent-ai-subtle"
            size="sm"
            leadingIcon={<Icons.AlertTriangle size={12} />}
          >
            Weak topic
          </Chip>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Phase 5 sub-components (unchanged behavior; a11y + visuals kept)
// ---------------------------------------------------------------------------

function AccuracyByTypeTable({ snapshot }: { snapshot: PerformanceSnapshot | null }) {
  if (!snapshot) {
    return (
      <EmptyState compact>
        <Skeleton w={120} h={14} /> <Skeleton w="100%" h={20} />
      </EmptyState>
    );
  }
  const rows = snapshot.accuracy_by_type;
  if (rows.every((r) => r.attempts === 0)) {
    return (
      <EmptyState
        compact
        body="No practice attempts in this range yet — answer a few questions to see your type-by-type accuracy."
      />
    );
  }
  return (
    <table className="accuracy-by-type-table">
      <thead>
        <tr>
          <th>Type</th>
          <th>Attempts</th>
          <th>Accuracy</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.question_type}>
            <td>{TYPE_LABELS[row.question_type] ?? row.question_type}</td>
            <td className="num">{row.attempts}</td>
            <td className="num">
              {row.auto_graded ? (
                row.accuracy == null ? (
                  <span className="subtle">—</span>
                ) : (
                  `${Math.round(row.accuracy * 100)}%`
                )
              ) : (
                <span className="na-badge" title="This type is not auto-graded.">
                  N/A — not auto-graded
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PoolAccuracyGrid({ snapshot }: { snapshot: PerformanceSnapshot | null }) {
  if (!snapshot) {
    return <EmptyState compact title="Loading exam vs AI accuracy…" />;
  }
  const rows = snapshot.pool_accuracy;
  if (rows.every((r) => r.attempts === 0)) {
    return (
      <EmptyState
        compact
        body="No attempts yet in either pool. Answer at least one exam and one AI question to compare."
      />
    );
  }
  return (
    <div className="pool-accuracy-grid">
      {rows.map((row) => (
        <div key={row.pool} className="pool-card">
          <div className="label">{row.pool === 'exam' ? 'Exam Questions' : 'AI-Generated Questions'}</div>
          <div className="value">
            {row.accuracy == null ? <span className="subtle">—</span> : `${Math.round(row.accuracy * 100)}%`}
          </div>
          <div className="meta">
            {row.attempts === 0 ? 'No attempts yet' : `${row.attempts} graded attempt${row.attempts === 1 ? '' : 's'}`}
          </div>
        </div>
      ))}
    </div>
  );
}

function WeakTopicsList({ snapshot }: { snapshot: PerformanceSnapshot | null }) {
  if (!snapshot) {
    return <EmptyState compact title="Loading weak topics…" />;
  }
  if (snapshot.weak_topics.length === 0) {
    return (
      <EmptyState
        compact
        body="No weak topics detected — keep practicing to maintain accuracy."
      />
    );
  }
  return (
    <div className="weak-topics-list">
      {snapshot.weak_topics.map((t) => {
        const pct = Math.round(t.accuracy * 100);
        return (
          <div key={t.topic} className="weak-topic-row">
            <div className="head">
              <span className="topic">{t.topic}</span>
              <span className="subtle">
                {pct}% · {t.attempts} attempts
              </span>
            </div>
            <div
              className="track"
              role="progressbar"
              aria-label={`${t.topic} accuracy`}
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              style={{ ['--p' as string]: `${pct}%`, ['--c' as string]: 'var(--danger)' } as React.CSSProperties}
            >
              <div className="fill" />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TrendChart({ snapshot }: { snapshot: PerformanceSnapshot | null }) {
  const totals = useMemo(() => {
    if (!snapshot) return 0;
    return snapshot.trend_weeks.reduce((s, w) => s + w.attempts, 0);
  }, [snapshot]);

  if (!snapshot) {
    return <EmptyState compact title="Loading 6-week trend…" />;
  }
  if (totals === 0) {
    return (
      <EmptyState
        compact
        body="Not enough practice history yet — answer a few more questions to see your weekly trend."
      />
    );
  }
  return (
    <div>
      <div className="trend-chart">
        {snapshot.trend_weeks.map((w) => {
          const height = w.accuracy == null ? 0 : Math.max(2, Math.round(w.accuracy * 100));
          const empty = w.accuracy == null;
          return (
            <div
              key={w.week_start}
              className={`trend-bar${empty ? ' empty' : ''}`}
              title={`${w.week_start} — ${w.attempts} attempt${w.attempts === 1 ? '' : 's'}${w.accuracy == null ? '' : ` · ${Math.round(w.accuracy * 100)}%`}`}
            >
              <div className="bar" style={{ height: `${height}%` }} />
            </div>
          );
        })}
      </div>
      <div className="trend-labels">
        {snapshot.trend_weeks.map((w) => (
          <span key={w.week_start}>{w.week_start.slice(5)}</span>
        ))}
      </div>
      <div className="trend-legend">
        Based on {snapshot.total_graded_attempts} graded attempt{snapshot.total_graded_attempts === 1 ? '' : 's'} in the last 6 weeks.
      </div>
    </div>
  );
}

function AdviceList({ snapshot }: { snapshot: PerformanceSnapshot | null }) {
  if (!snapshot) {
    return <EmptyState compact title="Loading study advice…" />;
  }
  if (snapshot.advice.length === 0) {
    return <EmptyState compact body="Practicing more unlocks personalised advice." />;
  }
  return (
    <ul className="advice-list">
      {snapshot.advice.map((a, i) => (
        <li key={`${a.key}-${i}`}>{truncate(a.text, 200)}</li>
      ))}
    </ul>
  );
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Phase 8 — translate a session count into a human-window caption so the
 * profile tile reads as "5 chats in the last 7 days" rather than a bare "5".
 * No fabricated denominator; the framing is the same window the data was
 * fetched over.
 */
export function sessionsLabel(n: number, rangeLabel: string): string {
  if (n === 0) return `no AI chat in the ${rangeLabel}`;
  if (n === 1) return `1 chat in the ${rangeLabel}`;
  return `${n} chats in the ${rangeLabel}`;
}
