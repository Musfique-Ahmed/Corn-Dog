import React, { useEffect, useState } from 'react';
import type { Resource, Difficulty, PracticeAttempt, QuestionType } from '@shared/types';
import { api } from '../lib/api';
import { Icons } from '../components/common/Icon';
import { PageHeader, PageBody, Tabs } from '../components/ui';
import { GeneralTab } from './practice/GeneralTab';
import { AssignedTab } from './practice/AssignedTab';
import { RecommendedTab } from './practice/RecommendedTab';
import { LibraryTab } from './practice/LibraryTab';
import { FocusedQuestionTab } from './practice/FocusedQuestionTab';

interface Props {
  resources: Resource[];
  /**
   * Whether the resource list has been fetched.
   *
   * The list is empty until the request returns, and "empty" is not the
   * same as "there are none". The tab that offers the resource chips
   * needs to tell those apart, so that it does not claim the user has no
   * resources before it has looked.
   */
  resourcesLoaded: boolean;
  /**
   * `#/practice/<questionId>` — a deep link into one assigned
   * question. When it is present the page shows that question alone,
   * instead of the tabbed shell.
   */
  questionId?: string;
}

/**
 * Phase F — practice surface shell.
 *
 * Holds the persisted tab selection + the General-tab generator state
 * (topic / difficulty / questionType / resourceIds / recent attempts) so
 * a user can switch tabs and come back without losing their draft. The
 * three "list-shaped" tabs are thin wrappers around the existing
 * section components; only the General tab is rewritten to use the
 * primitives.
 *
 * The practice `trustcal:practice-seed` event continues to seed the
 * general tab via local state (matching the pre-Phase-F behavior).
 */
type Tab = 'assigned' | 'recommended' | 'general' | 'library';

const TAB_KEY = 'trustcal.practice.tab.v2';
const VALID_TABS: ReadonlyArray<Tab> = ['assigned', 'recommended', 'general', 'library'];

function readPersistedTab(): Tab {
  try {
    const raw = window.localStorage.getItem(TAB_KEY);
    if (raw && (VALID_TABS as readonly string[]).includes(raw)) {
      return raw as Tab;
    }
  } catch {
    /* ignore */
  }
  return 'general';
}

function persistTab(tab: Tab) {
  try {
    window.localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* ignore */
  }
}

export function PracticePage({ resources, resourcesLoaded, questionId }: Props) {
  const [tab, setTab] = useState<Tab>(readPersistedTab);
  // Generator state (General tab). Lifted up so tab-switches preserve the form.
  const [topic, setTopic] = useState<string>('');
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [questionType, setQuestionType] = useState<QuestionType>('mcq');
  const [resourceIds, setResourceIds] = useState<string[]>([]);
  const [recent, setRecent] = useState<PracticeAttempt[]>([]);

  useEffect(() => {
    persistTab(tab);
  }, [tab]);

  // Recent attempts — refresh whenever the user returns to the General tab
  // (cheap, single call; stats endpoint is small).
  useEffect(() => {
    if (tab !== 'general') return;
    let cancelled = false;
    api.practiceStats()
      .then((s) => {
        if (!cancelled) setRecent(s.recent_attempts.slice(0, 5));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [tab]);

  // Listen for "Quiz me" from ChatPage + "open row" from RecommendedSection.
  useEffect(() => {
    function onSeed(e: Event) {
      const detail = (e as CustomEvent).detail as
        | {
            topic?: string;
            difficulty?: Difficulty;
            question_type?: QuestionType;
            switchTab?: Tab;
          }
        | undefined;
      const t = detail?.topic ?? '';
      if (t) setTopic(t.replace(/\?$/, '').slice(0, 80));
      if (detail?.difficulty) setDifficulty(detail.difficulty);
      if (detail?.question_type) setQuestionType(detail.question_type);
      if (detail?.switchTab && (VALID_TABS as readonly string[]).includes(detail.switchTab)) {
        setTab(detail.switchTab as Tab);
      }
    }
    window.addEventListener('trustcal:practice-seed', onSeed);
    return () => window.removeEventListener('trustcal:practice-seed', onSeed);
  }, []);

  const tabItems: { value: Tab; label: React.ReactNode }[] = [
    {
      value: 'assigned',
      label: (
        <>
          <Icons.ClipboardList size={14} /> Assigned
        </>
      ),
    },
    {
      value: 'recommended',
      label: (
        <>
          <Icons.Sparkles size={14} /> Recommended
        </>
      ),
    },
    {
      value: 'general',
      label: (
        <>
          <Icons.BookOpen size={14} /> General practice
        </>
      ),
    },
    {
      value: 'library',
      label: (
        <>
          <Icons.BookMarked size={14} /> Library
        </>
      ),
    },
  ];

  return (
    <div className="page scrollarea" style={{ height: '100%' }}>
      <PageBody width="normal">
        <PageHeader
          title="Practice"
          eyebrow="Answer questions from your own resources"
          actions={
            <div className="mode-toggle" role="group" aria-label="Study or Practice mode">
              <button
                type="button"
                onClick={() => (window.location.hash = '#/chat')}
                title="Open Study Mode (AI chat grounded in your resources)"
              >
                <Icons.BookOpen size={14} /> Study Mode
              </button>
              <button
                type="button"
                className="active"
                aria-pressed="true"
                title="Practice Mode"
              >
                <Icons.Brain size={14} /> Practice Mode
              </button>
            </div>
          }
        />

        {/*
          A deep link to one question takes over the whole page. The
          tabs would offer the user a way to wander off the question
          they clicked, and the tab strip carries no information about
          which question this is.
        */}
        {questionId ? (
          <FocusedQuestionTab questionId={questionId} />
        ) : (
          <>
            <Tabs<Tab>
              value={tab}
              onChange={setTab}
              items={tabItems}
              aria-label="Practice mode"
            />

            {tab === 'assigned' && <AssignedTab />}
            {tab === 'recommended' && <RecommendedTab />}
            {tab === 'library' && <LibraryTab resourceIds={resourceIds} />}
            {tab === 'general' && (
              <GeneralTab
                resources={resources}
                resourcesLoaded={resourcesLoaded}
                resourceIds={resourceIds}
                setResourceIds={setResourceIds}
                topic={topic}
                setTopic={setTopic}
                difficulty={difficulty}
                setDifficulty={setDifficulty}
                questionType={questionType}
                setQuestionType={setQuestionType}
                recent={recent}
              />
            )}
          </>
        )}
      </PageBody>
    </div>
  );
}