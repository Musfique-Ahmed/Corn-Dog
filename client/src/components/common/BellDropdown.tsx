import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useToast } from '@/components/common/Toaster';
import { Icons } from '@/components/common/Icon';
// Imported from the module directly rather than the `@/components/ui`
// barrel — a re-export makes the whole primitive set reachable from the
// importer, which put thirteen of them in the entry chunk. See `App.tsx`.
import { useFocusTrap } from '@/components/ui/useFocusTrap';
import type { AnnouncementInboxItem } from '@shared/types';

/**
 * Phase 6 — Bell dropdown panel.
 *
 * Fetches `GET /api/announcements/inbox` on open. Each row shows title +
 * cohort name + relative time + a read indicator. Clicking a row marks
 * the announcement read (idempotent) and dismisses it locally.
 */
export function BellDropdown({ onClose }: { onClose: () => void }) {
  const { push } = useToast();
  const [items, setItems] = useState<AnnouncementInboxItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, true, { onEscape: onClose });

  const refresh = useCallback(async () => {
    try {
      const list = await api.announcements.inbox(20);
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
    // Optimistic local mark so the badge clears even if the server's slow.
    setItems((curr) =>
      curr ? curr.map((it) => (it.id === a.id ? { ...it, read: true } : it)) : curr
    );
    try {
      await api.announcements.markRead(a.id);
    } catch (e: any) {
      push(e?.message ?? 'Failed to mark as read', 'error');
      // Rollback on failure.
      setItems((curr) =>
        curr ? curr.map((it) => (it.id === a.id ? { ...it, read: false } : it)) : curr
      );
    }
  };

  return (
    <div
      ref={dialogRef}
      className="bell-dropdown dropdown"
      role="dialog"
      aria-modal="true"
      aria-label="Announcements inbox"
      onClick={(e) => e.stopPropagation()}
    >
      <header className="bell-dropdown-header">
        <strong>Announcements</strong>
        <button
          className="icon-btn"
          aria-label="Close"
          onClick={onClose}
        >
          <Icons.X size={16} />
        </button>
      </header>
      <div className="bell-dropdown-body">
        {items === null && !err && (
          <div className="bell-dropdown-loading">
            <span className="spinner" /> Loading…
          </div>
        )}
        {err && <div className="bell-dropdown-empty muted">{err}</div>}
        {items && items.length === 0 && (
          <div className="bell-dropdown-empty muted">No announcements yet.</div>
        )}
        {items && items.length > 0 && (
          <ul className="bell-dropdown-list">
            {items.map((a) => (
              <li key={a.id} className={a.read ? 'is-read' : 'is-unread'}>
                <button
                  className="bell-dropdown-row"
                  onClick={() => onRead(a)}
                  aria-label={`Mark announcement ${a.title} as read`}
                >
                  <div className="bell-dropdown-row-title">
                    {!a.read && <span className="bell-dropdown-dot" aria-hidden />}
                    {a.title}
                  </div>
                  <div className="bell-dropdown-row-meta muted">
                    <span>{a.cohort_name}</span>
                    <span>·</span>
                    <span>{relativeTime(a.created_at)}</span>
                  </div>
                  <div className="bell-dropdown-row-body">{a.body}</div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {/* Phase 7 — Open inbox footer. Renders as a button per PUKU.md
          (hash navigation is a button, not an <a>). */}
      <footer className="bell-dropdown-footer">
        <button
          type="button"
          className="bell-dropdown-footer-btn"
          onClick={() => {
            onClose();
            window.location.hash = '#/inbox';
          }}
        >
          Open inbox
        </button>
      </footer>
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