import React from 'react';
import { Button } from '@/components/ui';
import { useAudiobook } from './AudiobookContext';

/**
 * Drawer showing the full queue of narratable assistant messages in the
 * current chat, oldest → newest, with the active track highlighted.
 *
 * On click of an entry we jump the player to that track. We display a
 * short ordinal ("#3") and a truncated preview of the message content so
 * the user can locate the right reply without expanding every message.
 */
export interface QueueListProps {
  /** Optional map from messageId → preview snippet (first 80 chars). */
  previews?: Record<string, string>;
  onClose?: () => void;
}

export function QueueList({ previews = {}, onClose }: QueueListProps) {
  const audiobook = useAudiobook();
  const { state, play, hasFailed } = audiobook;

  if (!state.currentChatId) {
    return (
      <div className="audiobook-queue audiobook-queue--empty" role="list">
        <p>Open a chat to see its narration queue.</p>
        {onClose ? (
          <Button variant="secondary" size="sm" onClick={onClose}>Close</Button>
        ) : null}
      </div>
    );
  }

  if (state.queue.length === 0) {
    return (
      <div className="audiobook-queue audiobook-queue--empty" role="list">
        <p>No narratable replies yet. Ask a question to populate the queue.</p>
        {onClose ? (
          <Button variant="secondary" size="sm" onClick={onClose}>Close</Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="audiobook-queue" role="list" aria-label="Audiobook queue">
      <header className="audiobook-queue__header">
        <h3>Queue · {state.queue.length} {state.queue.length === 1 ? 'reply' : 'replies'}</h3>
        {onClose ? (
          <Button variant="secondary" size="sm" onClick={onClose} aria-label="Close queue">
            Close
          </Button>
        ) : null}
      </header>
      <ol className="audiobook-queue__list">
        {state.queue.map((messageId, idx) => {
          const isActive = state.currentMessageId === messageId;
          const failed = hasFailed(messageId);
          const preview = previews[messageId];
          return (
            <li
              key={messageId}
              className={
                'audiobook-queue__item' +
                (isActive ? ' is-active' : '') +
                (failed ? ' is-failed' : '')
              }
            >
              <button
                type="button"
                className="audiobook-queue__btn"
                onClick={() => void play(messageId)}
                aria-current={isActive ? 'true' : 'false'}
              >
                <span className="audiobook-queue__index">#{idx + 1}</span>
                <span className="audiobook-queue__text">
                  {preview
                    ? preview
                    : `Reply ${idx + 1}`}
                </span>
                {isActive ? (
                  <span className="audiobook-queue__state">
                    {state.isPlaying ? 'Playing' : 'Loaded'}
                  </span>
                ) : null}
                {failed ? (
                  <span className="audiobook-queue__state audiobook-queue__state--failed">
                    Unavailable
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
