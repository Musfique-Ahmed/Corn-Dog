import React, { useEffect, useRef, useState } from 'react';
import { Icons } from '@/components/common/Icon';
import { useNotifications } from '@/context/NotificationContext';
import { BellDropdown } from './BellDropdown';

/**
 * Phase 6 (bell) + Phase 8 (SSE) + F4-T10.
 *
 * Owns open/closed state. Click toggles the dropdown. Outside-click
 * and Escape close it.
 *
 * F4-T10 — the count and the event stream belong to
 * `NotificationContext`. The bell used to fetch the count on its own
 * 30-second timer and open its own SSE stream, while the sidebar
 * fetched the same count on its own 30-second timer. Two copies of
 * one number, two timers, and two requests for the same thing per
 * interval.
 */
export function Bell() {
  const [open, setOpen] = useState(false);
  const { count } = useNotifications();
  const wrapRef = useRef<HTMLDivElement | null>(null);

  // Close on outside click + Escape.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="bell" ref={wrapRef}>
      <button
        className="icon-btn bell-button"
        aria-label={`Announcements (${count} unread)`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icons.Bell size={20} />
        {count > 0 && (
          <span className="bell-badge" aria-hidden>
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>
      {open && <BellDropdown onClose={() => setOpen(false)} />}
    </div>
  );
}