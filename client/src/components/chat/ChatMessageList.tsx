import React from 'react';
import type {
  ConfidenceResult,
  GenerationMeta,
  GuidelineRegion,
  Message,
  SourceAttribution,
  UserPreferences,
} from '@shared/types';
import { guidelineRegionLabel } from '@shared/types';
import { Icons } from '../common/Icon';
import { MarkdownLite } from '../common/MarkdownLite';
import { ListenButton } from '../audiobook/ListenButton';
import { UserMessage } from './UserMessage';
import { AssistantMessage } from './AssistantMessage';
import { Chip } from '../ui/Chip';
import { labelForSourceKind } from './sourceKind';
import { sourceLocator } from './sourceLocator';

const ROTATING_WORDS = ['Understand', 'Memorize', 'Reason', 'Diagnose'];

interface AssistantState {
  content: string;
  confidence: ConfidenceResult | null;
  sources: SourceAttribution[];
  generation: GenerationMeta['generation'] | null;
  retrieval: GenerationMeta['retrieval'] | null;
  plan: GenerationMeta['plan'] | null;
  guidelineRegionUsed: GuidelineRegion | null;
  guidelineRegionApplied: boolean;
  done: boolean;
  error?: string;
  stepIndex: number;
}

interface ListProps {
  messages: Message[];
  assistant: AssistantState | null;
  prefs: UserPreferences;
  chatId: string;
  ollamaOk: boolean;
  /**
   * The active model runtime.
   *
   * The warning has to say which runtime to start: telling a user with
   * LM Studio configured to run `ollama serve` sends them to fix a
   * service that was never the one answering.
   */
  runtime?: { backend?: 'ollama' | 'lmstudio' | 'puku'; label?: string };
  onOpenSource: (s: SourceAttribution) => void;
  onSuggestedAction: (action: string) => void;
  onPickDraft: (text: string) => void;
}

/**
 * Phase E.1 — extracted message list. Owns the empty-state and the
 * streaming live-message render (formerly `AssistantLive` inline in
 * ChatPage). Use inside <ChatThread>.
 */
export function ChatMessageList({
  messages,
  assistant,
  prefs,
  chatId,
  ollamaOk,
  runtime,
  onOpenSource,
  onSuggestedAction,
  onPickDraft,
}: ListProps) {
  const isLmStudio = runtime?.backend === 'lmstudio';
  const isPuku = runtime?.backend === 'puku';
  const runtimeLabel = runtime?.label || (isPuku ? 'Puku AI' : isLmStudio ? 'LM Studio' : 'Ollama');
  return (
    <>
      {!ollamaOk && (
        <div className="card" style={{ padding: 14, marginBottom: 14 }}>
          <strong>
            {isPuku
              ? "TrustCal couldn't reach Puku AI."
              : `TrustCal couldn't connect to your local ${runtimeLabel} server.`}
          </strong>
          <p className="subtle" style={{ marginTop: 6 }}>
            {isPuku ? (
              <>
                Check your internet connection, that <code>PUKU_AI_API_KEY</code> is
                set and valid, and that your Puku request quota has not been
                exhausted.
              </>
            ) : isLmStudio ? (
              <>
                Make sure LM Studio is running and its local server is started —
                open the <strong>Developer</strong> tab and press{' '}
                <strong>Start server</strong>, or run <code>lms server start</code>.
              </>
            ) : (
              <>
                Make sure Ollama is running at <code>localhost:11434</code>. Run{' '}
                <code>ollama serve</code> in another terminal.
              </>
            )}
          </p>
        </div>
      )}
      {messages.length === 0 && !assistant && (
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
              <span className="chat-hero__rotating-fallback">Understand</span>{' '}
              today?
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
      )}
      {messages.map((m) => {
        if (m.role === 'user') return <UserMessage key={m.id} message={m} />;
        return (
          <AssistantMessage
            key={m.id}
            message={m}
            chatId={chatId}
            hideListenButton={!prefs.audiobook_enabled}
            onOpenSource={onOpenSource}
          />
        );
      })}
      {assistant && (
        <AssistantLive
          assistant={assistant}
          prefs={prefs}
          chatId={chatId}
          onOpenSource={onOpenSource}
          onAction={onSuggestedAction}
        />
      )}
    </>
  );
}

interface LiveProps {
  assistant: AssistantState;
  prefs: UserPreferences;
  chatId: string;
  onOpenSource: (s: SourceAttribution) => void;
  onAction: (action: string) => void;
}

function AssistantLive({ assistant, prefs, chatId, onOpenSource, onAction }: LiveProps) {
  const stepLabels = [
    'Question understood',
    'Selected resources',
    'Retrieved evidence',
    'AI-generated explanation',
    'Confidence assessment',
  ];
  // The Listen button is disabled until the streaming response completes;
  // there's no persisted messageId to play until then.
  const liveDone = assistant.done && !assistant.error;
  const showLiveListen = prefs.audiobook_enabled && liveDone;

  return (
    <div className={`message assistant ${!assistant.done ? 'streaming' : ''}`}>
      <div className="role">TrustCal AI · {assistant.done ? 'Answer' : 'Thinking...'}</div>
      <div className={`content assistant-stream ${!assistant.done ? 'assistant-stream--active' : ''}`}>
        {assistant.content ? (
          <>
            <MarkdownLite text={assistant.content} />
            {!assistant.done && (
              <span className="assistant-stream__cursor" aria-hidden="true">
                ▍
              </span>
            )}
          </>
        ) : (
          <span className="subtle">Generating response...</span>
        )}
      </div>
      <div className="message-actions">
        {showLiveListen ? (
          // Suppress the click while streaming by passing `disabled` —
          // there's no persisted messageId to play until the stream ends.
          <ListenButton messageId={`live-${chatId}`} variant="live" disabled />
        ) : null}
      </div>
      {prefs.show_confidence && (assistant.confidence || assistant.stepIndex >= 3) && (
        <div className={`confidence-card level-${assistant.confidence?.level ?? 'low'}`}>
          <span className="label">AI Confidence</span>
          <div className="bar">
            <div className="fill" style={{ width: `${Math.round((assistant.confidence?.score ?? 0) * 100)}%` }} />
          </div>
          <span className="pct">{Math.round((assistant.confidence?.score ?? 0) * 100)}%</span>
          {/*
            The reasons are the point of the score. They say what the
            pipeline actually found — strong match, uncited excerpts,
            a citation to a source that does not exist — and a bare
            percentage asks the reader to take the number on trust.
            The score is a measurement; this is the measurement.
          */}
          {assistant.confidence?.reasons?.length ? (
            <ul className="confidence-reasons" data-testid="confidence-reasons">
              {assistant.confidence.reasons.map((reason, i) => (
                <li key={i}>{reason}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
      {assistant.done && assistant.guidelineRegionApplied && assistant.guidelineRegionUsed && (
        <div className="disclaimer" data-testid="guideline-region-disclosure">
          Guideline region used: <strong>{guidelineRegionLabel(assistant.guidelineRegionUsed)}</strong>.
          Sources matching this region were preferred during retrieval.
        </div>
      )}
      {assistant.error && (
        <div className="disclaimer" style={{ background: 'rgba(180,80,59,.1)', color: 'var(--danger)' }}>
          {assistant.error}
        </div>
      )}
      {!assistant.error && (
        <div className="disclaimer">
          Educational use only. Verify important information against your course materials and
          authoritative medical references.
        </div>
      )}
      {prefs.show_sources && assistant.sources.length > 0 && assistant.done && (
        <div className="source-list">
          <div className="source-list__title">Sources used</div>
          {assistant.sources.map((s, i) => {
            const sk = labelForSourceKind(s);
            const locator = sourceLocator(s);
            return (
              <button key={i} className="source-row" onClick={() => onOpenSource(s)}>
                <Icons.BookOpen size={16} />
                <div className="source-row__body">
                  <div className="source-row__name">
                    <span>{s.resource_name || 'Resource'}</span>
                    <Chip variant={sk.variant} size="sm">
                      {sk.label}
                    </Chip>
                    {/* The same locator chip the persisted source rows
                        use, so a live answer and a reloaded one show
                        the source the same way. */}
                    {locator ? (
                      <Chip
                        variant="locator"
                        size="sm"
                        leadingIcon={
                          locator.kind === 'time' ? (
                            <Icons.Play size={11} />
                          ) : locator.kind === 'section' ? (
                            <Icons.Layers size={11} />
                          ) : (
                            <Icons.FileText size={11} />
                          )
                        }
                        className="source-row__locator"
                      >
                        {locator.label}
                      </Chip>
                    ) : null}
                  </div>
                  <div className="meta">{s.resource_type}</div>
                  <div className="excerpt">"{s.excerpt}"</div>
                </div>
                <Icons.Eye size={16} />
              </button>
            );
          })}
        </div>
      )}
      <details className="generation-stepper" open={!assistant.done}>
        <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
          How this answer was generated
        </summary>
        <div style={{ marginTop: 8 }}>
          {stepLabels.map((label, i) => {
            const active = assistant.stepIndex === i && !assistant.done;
            const done = assistant.stepIndex > i || assistant.done;
            return (
              <div key={label} className={`step ${active ? 'active' : ''} ${done ? 'done' : ''}`}>
                <span className="dot" />
                <span>{label}</span>
              </div>
            );
          })}
          {assistant.retrieval && (
            <div className="subtle" style={{ marginTop: 6 }}>
              Considered {assistant.retrieval.chunks_considered} excerpts in{' '}
              {assistant.retrieval.retrieval_time_ms} ms.
            </div>
          )}
        </div>
      </details>
      {assistant.done && (
        <div className="suggested-actions">
          <button onClick={() => onAction('Explain simply')}>Explain simply</button>
          <button onClick={() => onAction('Summarize')}>Summarize</button>
          <button onClick={() => onAction('Give an example')}>Give an example</button>
          <button onClick={() => onAction('Quiz me')}>Quiz me</button>
          <button onClick={() => onAction('Create flashcards')}>Create flashcards</button>
        </div>
      )}
    </div>
  );
}

export type { AssistantState };