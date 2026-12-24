import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { ApiError } from '../../lib/apiCore';
import type { Resource } from '@shared/types';
import { Icons } from '../common/Icon';
import { ResourceSelector } from './ResourceSelector';
import { UsagePerformance } from './UsagePerformance';
import { LearningBalance } from './LearningBalance';
import { LearningInsights } from './LearningInsights';
import { DateRangeFilter } from '../common/DateRangeFilter';
import { useAnalyticsRange } from '../../lib/analyticsRange';
/*
 * The primitives are imported from their own modules, not from the
 * `@/components/ui` barrel.
 *
 * The barrel re-exports every primitive, and a re-export makes the whole
 * set reachable from the importer. Rollup could not tree-shake them away,
 * so thirteen of the eighteen primitives were ending up in the entry chunk
 * — the chunk every route waits on — even though this panel uses three of
 * them and is never rendered below 760px.
 *
 * See the same note in `App.tsx`.
 */
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Modal';

interface Props {
  chatId?: string;
  /**
   * F4-T18 — the resources already attached to this chat.
   *
   * The chat page loads the chat's attached resources when it resolves
   * the chat, and the panel used to load them **again** for itself.
   * Two requests for one piece of state, from two components that were
   * never told about each other.
   *
   * That duplication had a cost beyond the extra request: the two
   * copies could disagree, because each was fetched at a different
   * moment. And it was the source of the unhandled rejection — the
   * panel's copy was fetched against the chat id **from the URL**, so
   * it asked the server about a chat that the session might not be
   * able to read, and the 404 it got back had nowhere to go.
   *
   * The panel now takes the selection it is given. It still knows how
   * to change it, and it announces every change — the chat page and the
   * panel remain two views of ONE selection.
   */
  selectedResourceIds?: string[];
}

/**
 * F4-T18 — reads the resources attached to a chat, if there are any.
 *
 * The panel's job is to show and change the chat's attached resources,
 * so it asks for them when it needs to. The request can fail — the
 * chat may have been deleted, or it may belong to another account.
 *
 * A 404 is not an error here: it is the server's answer to "this chat
 * is not yours", and the panel's response is to show no resources,
 * which is the truth it can act on. Every other failure is a real
 * failure and is reported.
 */
async function readChatResources(chatId: string): Promise<string[]> {
  try {
    return await api.getChatResources(chatId);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      // The chat is not readable by this session. The panel shows no
      // resources, which is the truth it can act on.
      return [];
    }
    throw err;
  }
}

export function IntelligencePanel({ chatId, selectedResourceIds }: Props) {
  const [resources, setResources] = useState<Resource[]>([]);
  /**
   * F4-T18 — the panel's copy of the chat's attached resources.
   *
   * It is seeded from the chat page's copy when one is given, and it is
   * kept in step by the `trustcal:chat-resources-changed` event. The
   * two are two views of ONE selection, so they cannot be allowed to
   * disagree.
   */
  const [selected, setSelected] = useState<string[]>(selectedResourceIds ?? []);
  const [showSelector, setShowSelector] = useState(false);
  const [stats, setStats] = useState<{
    total_attempts: number;
    accuracy: number;
    by_topic: Array<{ topic: string; attempts: number; accuracy: number; mastery: number }>;
  } | null>(null);
  const [usage, setUsage] = useState<{ totals: Record<string, number>; daily: Array<{ day: string; event_type: string; count: number }> } | null>(null);
  const [balance, setBalance] = useState<{ ai_share: number | null; ai_messages: number; practice_attempts: number; source_verifications: number; interpretation: string } | null>(null);
  const [insights, setInsights] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const analytics = useAnalyticsRange('7d');

  async function refreshAnalytics() {
    try {
      const r =
        analytics.range.kind === 'days'
          ? { days: analytics.range.days }
          : { from: analytics.range.from, to: analytics.range.to };
      const [u, b, ins] = await Promise.all([
        api.usage(r),
        api.learningBalance(r),
        api.insights(r),
      ]);
      setUsage(u);
      setBalance(b);
      setInsights(ins);
    } catch (err) {
      console.error(err);
    }
  }

  async function refresh() {
    try {
      const [r, s] = await Promise.all([api.listResources(), api.practiceStats()]);
      setResources(r);
      setStats(s);
      // F4-T18 — the chat's resources are fetched only when the panel
      // was not given them. When the chat page resolved the chat it
      // already loaded them, and asking again is a second request for
      // a fact that is already on the screen.
      if (chatId && selectedResourceIds === undefined) {
        const sel = await readChatResources(chatId);
        setSelected(sel);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function refreshAll() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([refresh(), refreshAnalytics()]);
    } finally {
      setRefreshing(false);
    }
  }

  // Phase M.G.4 — abort on unmount. Each effect creates its own
  // AbortController; when the effect re-runs or the panel unmounts, we
  // flag `aborted = true` so any in-flight fetch's `setState` calls
  // short-circuit. The underlying network request is allowed to
  // complete (the API surface does not accept signals); this protects
  // React state, not bandwidth.
  useEffect(() => {
    const ctrl = new AbortController();
    let aborted = false;
    (async () => {
      try {
        const [r, s] = await Promise.all([api.listResources(), api.practiceStats()]);
        if (aborted) return;
        setResources(r);
        setStats(s);
        if (chatId && selectedResourceIds === undefined) {
          const sel = await readChatResources(chatId);
          if (aborted) return;
          setSelected(sel);
        }
      } catch (err) {
        if (aborted) return;
        console.error(err);
      }
    })();
    return () => {
      aborted = true;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, selectedResourceIds]);

  useEffect(() => {
    const ctrl = new AbortController();
    let aborted = false;
    (async () => {
      try {
        const r =
          analytics.range.kind === 'days'
            ? { days: analytics.range.days }
            : { from: analytics.range.from, to: analytics.range.to };
        const [u, b, ins] = await Promise.all([
          api.usage(r),
          api.learningBalance(r),
          api.insights(r),
        ]);
        if (aborted) return;
        setUsage(u);
        setBalance(b);
        setInsights(ins);
      } catch (err) {
        if (aborted) return;
        console.error(err);
      }
    })();
    return () => {
      aborted = true;
      ctrl.abort();
    };
  }, [analytics.range]);

  // An answer or a practice result changes the figures here. The server counts
  // an answer just after it ends, hence the short wait.
  const refreshRef = useRef(refreshAll);
  refreshRef.current = refreshAll;
  useEffect(() => {
    let timer = 0;
    const onChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refreshRef.current(), 600);
    };
    window.addEventListener('trustcal:refresh-intelligence', onChange);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('trustcal:refresh-intelligence', onChange);
    };
  }, []);

  // The chat's resource strip has its own "Add Resource" button, which
  // lives in the chat column — far from this panel on a wide screen. It
  // cannot reach `setShowSelector` directly, so it dispatches this event
  // on the document instead.
  //
  // The listener was missing: the event fired and was received by the
  // document, and nothing opened the chooser. The button looked alive
  // and did nothing.
  useEffect(() => {
    const onOpen = () => setShowSelector(true);
    document.addEventListener('trustcal:open-selector', onOpen);
    return () => document.removeEventListener('trustcal:open-selector', onOpen);
  }, []);

  // The panel and the chat's resource strip are two views of ONE
  // selection — the chat's attached resources — but they each held
  // their own copy of it. Attaching a resource from the panel updated
  // the panel's list and left the strip reading "No resources" until
  // the page was reloaded; the two disagreed on screen, and the strip
  // is the one next to the composer the answer is about.
  //
  // The server already holds the truth, so both sides now announce
  // their change and both sides listen.
  useEffect(() => {
    const onSelection = (e: Event) => {
      const detail = (e as CustomEvent).detail as { resourceIds?: string[] } | undefined;
      if (!detail || !Array.isArray(detail.resourceIds)) return;
      setSelected(detail.resourceIds);
    };
    window.addEventListener('trustcal:chat-resources-changed', onSelection);
    return () => window.removeEventListener('trustcal:chat-resources-changed', onSelection);
  }, []);

  // F4-T18 — the panel follows the chat page's selection.
  //
  // The chat page resolves the chat and knows what is attached to it.
  // When it hands that down, the panel takes it as the truth — rather
  // than keeping a copy fetched at a different moment, which could
  // disagree with what is on screen.
  //
  // The array identity changes on every chat page render, so the
  // comparison is by content. Comparing by identity would re-sync on
  // every render and defeat the point.
  useEffect(() => {
    if (!selectedResourceIds) return;
    setSelected((curr) =>
      curr.length === selectedResourceIds.length &&
      curr.every((id, i) => id === selectedResourceIds[i])
        ? curr
        : selectedResourceIds
    );
  }, [selectedResourceIds]);

  function announceSelection(ids: string[]) {
    window.dispatchEvent(
      new CustomEvent('trustcal:chat-resources-changed', { detail: { resourceIds: ids } })
    );
  }

  async function toggle(id: string) {
    let next: string[];
    if (selected.includes(id)) {
      next = selected.filter((s) => s !== id);
      if (chatId) await api.removeChatResource(chatId, id);
    } else {
      next = [...selected, id];
      if (chatId) await api.addChatResource(chatId, id);
    }
    setSelected(next);
    announceSelection(next);
  }

  async function saveSelection(next: string[]) {
    setSelected(next);
    if (chatId) await api.setChatResources(chatId, next);
    announceSelection(next);
  }

  async function openUpload() {
    setShowSelector(false);
    window.location.hash = '#/resources';
  }

  const selectedResources = resources.filter((r) => selected.includes(r.id));

  return (
    <aside
      className="intelligence-panel"
      aria-label="Intelligence panel"
      tabIndex={-1}
    >
      <div className="intel-section intel-section--header">
        <h3>Intelligence</h3>
        <button
          className="ghost icon-btn"
          onClick={refreshAll}
          disabled={refreshing}
          aria-label="Refresh insights"
          title="Refresh insights"
        >
          <Icons.Refresh size={16} className={refreshing ? 'spin' : ''} />
        </button>
      </div>

      <Card padded="md" className="intel-card">
        <div className="intel-section__title">Using Resources</div>
        {selectedResources.length === 0 ? (
          <div className="intel-empty">No resources selected — add the materials you want TrustCal to draw from.</div>
        ) : (
          <div className="intel-chip-cluster">
            {selectedResources.map((r) => (
              <span key={r.id} className="chip removable">
                {r.name}
                <button
                  className="x"
                  onClick={() => toggle(r.id)}
                  aria-label={`Remove ${r.name}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <Button
          variant="primary"
          fullWidth
          onClick={() => setShowSelector(true)}
          leftIcon={<Icons.Plus size={14} />}
          className="intel-card-cta"
        >
          Add Resources
        </Button>
      </Card>

      <Card padded="md" className="intel-card">
        <div className="intel-section__title">Your AI Usage Performance</div>
        <DateRangeFilter
          preset={analytics.preset}
          custom={analytics.custom}
          onChangePreset={analytics.applyPreset}
          onChangeCustom={analytics.setCustom}
          range={analytics.range}
        />
        <UsagePerformance usage={usage} />
        <div className="intel-caption">
          {analytics.range.label} trend of AI-assisted sessions, practice attempts, and source verifications.
        </div>
      </Card>

      <Card padded="md" className="intel-card">
        <div className="intel-section__title">Learning Balance</div>
        <LearningBalance balance={balance} stats={stats} />
      </Card>

      <Card padded="md" className="intel-card">
        <div className="intel-section__title">Your Learning Insights</div>
        <LearningInsights insights={insights} />
      </Card>

      <Modal
        open={showSelector}
        onClose={() => setShowSelector(false)}
        title="Choose resources for this chat"
        footer={
          <>
            <Button variant="ghost" onClick={openUpload}>
              Upload new resource
            </Button>
            <Button variant="primary" onClick={() => setShowSelector(false)}>
              Done
            </Button>
          </>
        }
      >
        <ResourceSelector
          resources={resources}
          selected={selected}
          onChange={saveSelection}
        />
      </Modal>
    </aside>
  );
}