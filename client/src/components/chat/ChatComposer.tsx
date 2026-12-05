import React, { useRef } from 'react';
import { Icons } from '../common/Icon';
import { Button } from '../ui/Button';

interface Props {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
}

/**
 * Phase E.1 — chat composer. Replaces Composer.tsx's bespoke markup with
 * the tokenized ui-btn variants. The mobile safe-area from `client/src/styles/global.css`
 * (composer padding-bottom at `≤ 759px`) is preserved by the existing global rule.
 */
export function ChatComposer({ value, onChange, onSend, onStop, streaming }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!streaming && value.trim()) onSend();
    }
  }

  return (
    <div className="composer">
      <div className="composer-inner">
        <textarea
          ref={ref}
          rows={2}
          placeholder={streaming ? 'Generating...' : 'Ask a study question...'}
          aria-label="Ask a study question"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={streaming}
        />
        <div className="composer-actions">
          <div className="composer-actions__left">
            <button
              className="btn btn--ghost btn--sm"
              title="Attach coming soon"
              disabled
              aria-label="Attach (coming soon)"
            >
              <Icons.Upload size={16} />
            </button>
          </div>
          {streaming ? (
            <Button variant="secondary" size="md" onClick={onStop} leftIcon={<Icons.Stop size={14} />}>
              Stop
            </Button>
          ) : (
            <Button
              variant="primary"
              size="md"
              onClick={onSend}
              disabled={!value.trim()}
              leftIcon={<Icons.Send size={14} />}
              data-testid="chat-send"
            >
              Send
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}