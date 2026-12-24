import React, { useEffect, useRef, useState } from 'react';
import type { Chat, UserPreferences } from '@shared/types';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';

interface Props {
  chat: Chat;
  prefs: UserPreferences;
  setPrefs: React.Dispatch<React.SetStateAction<UserPreferences | null>>;
  onRenamed: (chat: Chat) => void;
}

export function ChatHeader({ chat, prefs, setPrefs, onRenamed }: Props) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const cancelled = useRef(false);

  // The title can change under the header: the first question names the chat,
  // and another chat may be opened.
  useEffect(() => {
    setTitle(chat.title);
    setEditing(false);
  }, [chat.id, chat.title]);

  async function commit() {
    setEditing(false);
    const next = title.trim();
    if (!next || next === chat.title) {
      setTitle(chat.title);
      return;
    }
    try {
      onRenamed(await api.renameChat(chat.id, next));
      window.dispatchEvent(new Event('trustcal:chats-changed'));
    } catch (err) {
      setTitle(chat.title);
      console.error('rename failed', err);
    }
  }

  async function toggleAudiobook() {
    const next = !prefs.audiobook_enabled;
    // Optimistic UI flip; we also clear any persisted per-chat state when
    // turning the master switch OFF so a re-enable starts fresh.
    setPrefs((curr) => (curr ? { ...curr, audiobook_enabled: next } : curr));
    if (!next && typeof window !== 'undefined') {
      const helper = (window as unknown as { __trustcalClearAudiobook?: (chatId: string) => void })
        .__trustcalClearAudiobook;
      if (helper) helper(chat.id);
    }
    try {
      const updated = await api.updatePreferences({ audiobook_enabled: next });
      setPrefs((curr) => (curr ? { ...curr, ...updated } : curr));
      api.trackEvent('audiobook_toggled', { enabled: next });
    } catch (err) {
      // Roll back optimistic flip on failure.
      setPrefs((curr) => (curr ? { ...curr, audiobook_enabled: !next } : curr));
      console.error('toggleAudiobook failed', err);
    }
  }

  return (
    <header className="chat-header">
      <button
        type="button"
        className="chat-header__menu"
        aria-label="Open menu"
        onClick={() => window.dispatchEvent(new Event('trustcal:open-menu'))}
      >
        <Icons.Menu size={20} />
      </button>
      {editing ? (
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            if (cancelled.current) {
              cancelled.current = false;
              setTitle(chat.title);
              setEditing(false);
            } else void commit();
          }}
          onKeyDown={(e) => {
            // Leaving the field saves, so Enter only has to leave it.
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              cancelled.current = true;
              e.currentTarget.blur();
            }
          }}
          className="chat-header__title-input"
          aria-label="Rename chat"
        />
      ) : (
        <div className="chat-header__title-row">
          <span className="title">{chat.title}</span>
          <button
            type="button"
            className="chat-header__rename-btn"
            onClick={() => setEditing(true)}
            aria-label="Rename chat"
            title="Rename chat"
          >
            <Icons.Edit size={14} />
          </button>
        </div>
      )}
      <button
        type="button"
        className={`btn btn--sm chat-header__listen ${prefs.audiobook_enabled ? 'btn--primary' : 'btn--secondary'}`}
        aria-pressed={prefs.audiobook_enabled}
        aria-label="Listen to answers"
        title={prefs.audiobook_enabled ? 'Stop reading answers aloud' : 'Read answers aloud'}
        onClick={toggleAudiobook}
      >
        <Icons.Headphones size={15} />
        <span className="chat-header__listen-label">{prefs.audiobook_enabled ? 'Listening' : 'Listen'}</span>
      </button>
    </header>
  );
}
