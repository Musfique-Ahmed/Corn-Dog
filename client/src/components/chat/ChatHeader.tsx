import React, { useState } from 'react';
import type { Chat, UserPreferences } from '@shared/types';
import { api } from '../../lib/api';
import { Icons } from '../common/Icon';

interface Props {
  chat: Chat;
  mode: 'study' | 'practice';
  prefs: UserPreferences;
  setPrefs: React.Dispatch<React.SetStateAction<UserPreferences | null>>;
  onChangeMode: (mode: 'study' | 'practice') => void;
}

export function ChatHeader({ chat, mode, prefs, setPrefs, onChangeMode }: Props) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(chat.title);

  async function commit() {
    if (title && title !== chat.title) await api.renameChat(chat.id, title);
    setEditing(false);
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
      {editing ? (
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') {
              setTitle(chat.title);
              setEditing(false);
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
      <div className="audiobook-toggle-row">
        <Icons.Headphones size={14} />
        <span>Audiobook</span>
        <button
          type="button"
          className={`audiobook-toggle-btn ${prefs.audiobook_enabled ? 'is-on' : ''}`}
          aria-pressed={prefs.audiobook_enabled}
          aria-label={
            prefs.audiobook_enabled
              ? 'Disable audiobook'
              : 'Enable audiobook'
          }
          onClick={toggleAudiobook}
        >
          {prefs.audiobook_enabled ? 'Disable audiobook' : 'Enable audiobook'}
        </button>
      </div>
      <div className="mode-toggle">
        <button
          type="button"
          className={mode === 'study' ? 'active' : ''}
          onClick={() => onChangeMode('study')}
        >
          <Icons.BookOpen size={14} /> Study Mode
        </button>
        <button
          type="button"
          className={mode === 'practice' ? 'active' : ''}
          onClick={() => onChangeMode('practice')}
        >
          <Icons.Brain size={14} /> Practice Mode
        </button>
      </div>
    </header>
  );
}
