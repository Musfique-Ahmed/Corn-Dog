import React from 'react';
import { Icons } from '../common/Icon';

/**
 * The words the chat hero rotates through.
 */
const ROTATING_WORDS = ['Understand', 'Memorize', 'Reason', 'Diagnose'];

interface ChatHeroProps {
  onSuggestedAction: (text: string) => void;
  onPickDraft: (text: string) => void;
}

/**
 * The empty-chat hero.
 *
 * **Why it is its own module.**
 *
 * This is the largest contentful paint element on the chat route, and it
 * is pure static text — no data, no session, no chat. It used to live
 * inside `ChatMessageList`, which lives inside the lazy `ChatPage` chunk.
 *
 * That put it behind two hops it did not need: the chat chunk had to
 * download, and only then could the hero paint. Measured on a throttled
 * mobile connection, the chat chunk finished downloading at 1997ms and
 * the hero painted at 2698ms — seven hundred milliseconds of waiting for
 * markup that was already known.
 *
 * Hoisting it into its own module puts it in the entry chunk, which is
 * requested first and is on the critical path of every route anyway.
 * The route can then paint the hero while the chat chunk is still
 * downloading, and the chat chunk replaces it when it arrives.
 *
 * The markup is deliberately identical to the version it replaces, so
 * the swap is a like-for-like replacement and not a layout change.
 */
export function ChatHero({ onSuggestedAction, onPickDraft }: ChatHeroProps) {
  return (
    <div className="chat-hero__backdrop">
      <div className="chat-hero__dot-grid" aria-hidden="true" />
      <div className="chat-hero">
        <h1 className="chat-hero__title">
          What are you trying to{' '}
          <span className="chat-hero__rotating" aria-hidden="true">
            {ROTATING_WORDS.map((word) => (
              <span key={word} className="chat-hero__rotating-word">
                {word}
              </span>
            ))}
          </span>
          <span className="chat-hero__rotating-fallback">Understand</span> today?
        </h1>
        <p className="chat-hero__lede">
          Ask anything about your materials. TrustCal will pull from the resources you select
          and show you exactly where every claim comes from.
        </p>
        <div className="chat-hero__prompts">
          <button
            type="button"
            className="chat-hero__prompt-card"
            onClick={() => onPickDraft('Explain the concept of [topic] from my sources.')}
          >
            <span className="chat-hero__prompt-icon" aria-hidden="true">
              <Icons.BookOpen size={18} />
            </span>
            <span className="chat-hero__prompt-title">Explain a concept</span>
            <span className="chat-hero__prompt-body">
              Pull an explanation from your uploaded sources, with citations.
            </span>
          </button>
          <button
            type="button"
            className="chat-hero__prompt-card"
            onClick={() => onSuggestedAction('Quiz me on weak topics')}
          >
            <span className="chat-hero__prompt-icon" aria-hidden="true">
              <Icons.Target size={18} />
            </span>
            <span className="chat-hero__prompt-title">Quiz me on weak topics</span>
            <span className="chat-hero__prompt-body">
              Generate practice questions on the topics you're weakest in.
            </span>
          </button>
          <button
            type="button"
            className="chat-hero__prompt-card"
            onClick={() => onPickDraft('Summarize the most recent resource I uploaded.')}
          >
            <span className="chat-hero__prompt-icon" aria-hidden="true">
              <Icons.FileText size={18} />
            </span>
            <span className="chat-hero__prompt-title">Summarize a resource</span>
            <span className="chat-hero__prompt-body">
              Drop in a chapter or paper and get a structured summary.
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
