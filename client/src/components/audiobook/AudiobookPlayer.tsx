import React, { useEffect, useRef, useState } from 'react';
import { useAudiobook, useAudiobookPosition } from './AudiobookContext';
import { QueueList } from './QueueList';
import { Button, Segmented } from '@/components/ui';
import { Icons } from '../common/Icon';

/**
 * Persistent fixed-bottom player. Mounted at App-level so it survives
 * route changes (chat ↔ practice ↔ settings).
 *
 * Hidden when:
 *   - The audiobook preference is disabled.
 *   - There is no active chat binding.
 *   - There is no narratable content in the queue.
 *
 * Renders a scrubber (input[type=range] with onMouseUp / onKeyUp commit),
 * prev/play/pause/next buttons via <Button> primitives, speed via
 * <Segmented>, and a queue drawer toggle.
 */
export interface AudiobookPlayerProps {
  /** Master switch from server-side preferences. */
  enabled: boolean;
}

const SPEED_VALUES = ['1', '1.25', '1.5', '2'] as const;
type SpeedValue = (typeof SPEED_VALUES)[number];
const SPEED_OPTIONS: Array<{ value: SpeedValue; label: string }> = [
  { value: '1', label: '1×' },
  { value: '1.25', label: '1.25×' },
  { value: '1.5', label: '1.5×' },
  { value: '2', label: '2×' },
];

function formatSpeedValue(v: number): SpeedValue {
  return (SPEED_VALUES as readonly string[]).includes(String(v))
    ? (String(v) as SpeedValue)
    : '1';
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function AudiobookPlayer({ enabled }: AudiobookPlayerProps) {
  const audiobook = useAudiobook();
  const { state } = audiobook;
  const { positionSeconds, durationSeconds } = useAudiobookPosition();
  const [queueOpen, setQueueOpen] = useState(false);
  const [scrubDraft, setScrubDraft] = useState<number | null>(null);
  const scrubCommitRef = useRef<number | null>(null);

  const hasActiveTrack =
    !!state.currentChatId && !!state.currentMessageId && state.queue.includes(state.currentMessageId);

  // Keep the local scrub draft in sync when the actual position changes
  // (e.g. after the audio element finishes a chunk and reports new time).
  useEffect(() => {
    if (scrubDraft === null) return;
    if (Math.abs(scrubDraft - positionSeconds) > 1) {
      setScrubDraft(null);
    }
  }, [scrubDraft, positionSeconds]);

  if (!enabled) return null;
  if (!state.currentChatId) return null;
  if (state.queue.length === 0) return null;

  const displayPos = scrubDraft ?? positionSeconds;
  const duration = durationSeconds || 0;

  const handleScrubChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setScrubDraft(Number(e.target.value));
  };
  const commitScrub = () => {
    if (scrubDraft === null) return;
    audiobook.seek(scrubDraft);
    setScrubDraft(null);
  };

  const speedKey = formatSpeedValue(state.playbackSpeed);

  return (
    <aside
      className={
        'audiobook-player' +
        (hasActiveTrack ? ' has-track' : '') +
        (state.isPlaying ? ' is-playing' : '') +
        (queueOpen ? ' is-queue-open' : '')
      }
      aria-label="Audiobook player"
    >
      {hasActiveTrack ? (
        <>
          <div className="audiobook-player__title" aria-live="polite">
            <span className="audiobook-player__title-label">Now playing</span>
            <span className="audiobook-player__title-track">Reply in this chat</span>
          </div>
          <div className="audiobook-player__scrubber">
            <span className="audiobook-player__time">{formatTime(displayPos)}</span>
            <input
              type="range"
              min={0}
              max={duration > 0 ? duration : 0}
              step={0.1}
              value={duration > 0 ? Math.min(displayPos, duration) : 0}
              onChange={handleScrubChange}
              onMouseUp={commitScrub}
              onTouchEnd={commitScrub}
              onKeyUp={commitScrub}
              disabled={duration <= 0}
              aria-label="Seek"
            />
            <span className="audiobook-player__time">{formatTime(duration)}</span>
          </div>
          <div className="audiobook-player__controls">
            <Button
              variant="ghost"
              size="sm"
              onClick={audiobook.prev}
              aria-label="Previous reply"
              title="Previous"
              disabled={state.queue.length < 2}
              className="audiobook-player__icon-btn"
            >
              <Icons.SkipBack size={16} />
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={audiobook.togglePlay}
              aria-label={state.isPlaying ? 'Pause' : 'Play'}
              title={state.isPlaying ? 'Pause' : 'Play'}
              className="audiobook-player__icon-btn audiobook-player__icon-btn--play"
            >
              {state.isPlaying ? <Icons.Pause size={16} /> : <Icons.Play size={16} />}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={audiobook.next}
              aria-label="Next reply"
              title="Next"
              disabled={state.queue.length < 2}
              className="audiobook-player__icon-btn"
            >
              <Icons.SkipForward size={16} />
            </Button>
          </div>
          <Segmented<SpeedValue>
            aria-label="Playback speed"
            value={speedKey}
            onChange={(v) => audiobook.setSpeed(Number(v))}
            options={SPEED_OPTIONS}
            className="audiobook-player__speed"
          />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setQueueOpen((v) => !v)}
            aria-expanded={queueOpen}
            aria-label={queueOpen ? 'Hide queue' : `Show queue (${state.queue.length})`}
            leftIcon={<Icons.ListMusic size={14} />}
            className="audiobook-player__queue-btn"
          >
            Queue ({state.queue.length})
          </Button>
          {queueOpen ? (
            <div className="audiobook-player__queue-panel">
              <QueueList onClose={() => setQueueOpen(false)} />
            </div>
          ) : null}
        </>
      ) : (
        <div className="audiobook-player__hint">
          <span>Click "Listen to this reply" on any assistant message to start the player.</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setQueueOpen((v) => !v)}
            aria-expanded={queueOpen}
            leftIcon={<Icons.ListMusic size={14} />}
            className="audiobook-player__queue-btn"
          >
            Queue ({state.queue.length})
          </Button>
          {queueOpen ? (
            <div className="audiobook-player__queue-panel">
              <QueueList onClose={() => setQueueOpen(false)} />
            </div>
          ) : null}
        </div>
      )}
    </aside>
  );
}