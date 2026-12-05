import React, { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Icons } from '@/components/common/Icon';
import { useToast } from '@/components/common/Toaster';
import { MarkdownLite } from '@/components/common/MarkdownLite';
import { EmptyState } from '@/components/ui';
import type { AnnouncementInboxItem } from '@shared/types';

/**
 * Phase 7 — Student-facing inbox. Full-page view of every announcement
 * the current user is eligible to see, with read/unread state, mark-read
 * on click, and an empty state when the inbox is empty.
 *
 * `Route.name: 'inbox'` is mounted in `App.tsx`. The bell dropdown also
 * links here via `Open inbox`; teachers are redirected to the existing
 * announcements authoring page from their sidebar (see App.tsx).
 */
export function InboxPage() {
  const toast = useToast();
  const [items, setItems] = useState<AnnouncementInboxItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await api.announcements.inbox(50);
      setItems(list);
    } catch (e: any) {
      setErr(e?.message ?? 'Failed to load inbox');
      setItems([]);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const onRead = async (a: AnnouncementInboxItem) => {
    if (a.read) return;
    // Optimistic update — server marks idempotently.
    setItems((curr) =>
      curr ? curr.map((it) => (it.id === a.id ? { ...it, read: true } : it)) : curr
    );
    try {
      await api.announcements.markRead(a.id);
      // Tell the global bell badge to refresh.
      window.dispatchEvent(new CustomEvent('trustcal:refresh-unread'));
    } catch (e: any) {
      toast.push(e?.message ?? 'Failed to mark as read', 'error');
      setItems((curr) =>
        curr ? curr.map((it) => (it.id === a.id ? { ...it, read: false } : it)) : curr
      );
    }
  };

  return (
    <div className="page scrollarea inbox-page" style={{ height: '100%' }}>
      <h1>
        <Icons.Inbox size={20} /> Inbox
      </h1>
      <p className="muted" style={{ marginTop: -4 }}>
        Announcements from your cohort teachers.
      </p>

      {err && (
        <div className="card" style={{ padding: 16 }}>
          <p className="muted">{err}</p>
        </div>
      )}

      {items === null && !err && (
        <div className="card" style={{ padding: 16 }}>
          <p className="muted">Loading…</p>
        </div>
      )}

      {items && items.length === 0 && (
        <EmptyState
          variant="dot-grid"
          className="card"
          icon={<Icons.Inbox size={28} />}
          title="Your inbox is empty"
          body="Announcements from your cohort teachers will appear here."
        />
      )}

      {items && items.length > 0 && (
        <ul className="inbox-list">
          {items.map((a) => (
            <li
              key={a.id}
              className={`inbox-row card ${a.read ? '' : 'inbox-row--unread'}`}
            >
              <button
                className="inbox-row-button"
                onClick={() => onRead(a)}
                aria-label={`Mark announcement ${a.title} as read`}
              >
                <header className="inbox-row-header">
                  <strong>{a.title}</strong>
                  <span className="muted inbox-row-meta">
                    {a.cohort_name} · {relativeTime(a.created_at)}
                  </span>
                </header>
                <div className="inbox-row-body">
                  <MarkdownLite text={a.body} />
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function relativeTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return iso;
  const diff = Date.now() - t;
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}