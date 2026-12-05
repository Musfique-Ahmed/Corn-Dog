import React from 'react';
import type { Chat } from '@shared/types';

export type ChatListItemDensity = 'comfortable' | 'compact';

export interface ChatListItemProps {
  chat: Chat;
  active: boolean;
  onSelect: (chat: Chat) => void;
  onDelete: (chat: Chat, e: React.MouseEvent) => void;
  /**
   * Row density. `comfortable` (default) is today's padding + font size;
   * `compact` tightens the row by ~30% so the sidebar can fit more
   * recent chats. Mirrors `<NavRow density>` so a single preference
   * (`prefs.sidebar_density`) drives both lists.
   */
  density?: ChatListItemDensity;
}

/**
 * Phase M.G.1 — memoized chat list row.
 *
 * Memoized so typing in the search box (which re-renders the sidebar
 * list on every keystroke) doesn't force every chat row to re-render.
 * The parent memoizes `onSelect` per-id so this component receives a
 * stable reference; row props are also stable until the chat itself
 * changes.
 *
 * M.D banlist fix: replaces `style={{ float: 'right' }}` with
 * `margin-left: auto` on the dismiss button inside a flex row.
 *
 * Phase 6 — added `density` prop so the same preference that drives
 * `<NavRow density>` also tightens the chat list. The `data-density`
 * attribute is mirrored for test parity with NavRow.
 */
function ChatListItemImpl({
  chat,
  active,
  onSelect,
  onDelete,
  density = 'comfortable',
}: ChatListItemProps) {
  const ts = new Date(chat.updated_at);
  const dateLabel = ts.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });

  const classes = [
    'chat-list-item',
    active ? 'active' : '',
    density === 'compact' ? 'chat-list-item--compact' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={classes}
      onClick={() => onSelect(chat)}
      data-density={density}
    >
      <div className="title">
        <span>{chat.title || 'New Chat'}</span>
        <button
          className="x ghost"
          onClick={(e) => onDelete(chat, e)}
          aria-label="Delete chat"
        >
          ×
        </button>
      </div>
      <div className="meta">
        {chat.mode === 'practice' ? 'Practice' : 'Study'} · {dateLabel}
      </div>
    </div>
  );
}

/**
 * Equality is shallow on each individual prop:
 *  - `chat` is the only thing that actually changes per row
 *  - `active` is a primitive boolean
 *  - `density` is a primitive string
 *  - `onSelect`/`onDelete` are stable callbacks from the parent
 */
export const ChatListItem = React.memo(ChatListItemImpl, (prev, next) => {
  return (
    prev.chat === next.chat &&
    prev.active === next.active &&
    prev.density === next.density &&
    prev.onSelect === next.onSelect &&
    prev.onDelete === next.onDelete
  );
});