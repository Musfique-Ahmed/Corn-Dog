import React from 'react';
import { useAudiobook } from './AudiobookContext';

/**
 * "Listen to this reply" button rendered next to an assistant message.
 *
 * `variant: 'persistent'`  → message has been persisted to the DB; clicking
 *                             always loads the track via the Audiobook API.
 * `variant: 'live'`        → message is still streaming (AssistantLive);
 *                             disabled until the stream ends.
 */
export interface ListenButtonProps {
  messageId: string;
  /** Optional disabled state for live-streaming button (used until done). */
  disabled?: boolean;
  /** Visual variant. Defaults to 'persistent'. */
  variant?: 'persistent' | 'live';
}

export function ListenButton({
  messageId,
  disabled = false,
  variant = 'persistent',
}: ListenButtonProps) {
  const audiobook = useAudiobook();
  const isActive = audiobook.state.currentMessageId === messageId;
  const isPlayingActive = isActive && audiobook.state.isPlaying;
  const failed = audiobook.hasFailed(messageId);

  const isDisabled = disabled || failed;

  const label = failed
    ? 'Audio unavailable'
    : isPlayingActive
    ? 'Pause'
    : isActive
    ? 'Resume'
    : 'Listen to this reply';

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (isDisabled) return;
    if (isActive) {
      audiobook.togglePlay();
    } else {
      void audiobook.play(messageId);
    }
  };

  return (
    <button
      type="button"
      className={
        `listen-button listen-button--${variant}` +
        (isPlayingActive ? ' is-playing' : '') +
        (isActive ? ' is-active' : '') +
        (failed ? ' is-failed' : '')
      }
      onClick={handleClick}
      disabled={isDisabled}
      aria-pressed={isPlayingActive}
      aria-label={label}
      title={failed ? 'Audio unavailable for this message.' : label}
    >
      <span className="listen-button__icon" aria-hidden="true">
        {isPlayingActive ? '⏸' : '▶'}
      </span>
      <span className="listen-button__label">{label}</span>
    </button>
  );
}
