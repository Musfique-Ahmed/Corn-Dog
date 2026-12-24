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
import { ChatHero } from './ChatHero';
import { MarkdownLite } from '../common/MarkdownLite';
import { ListenButton } from '../audiobook/ListenButton';
import { UserMessage } from './UserMessage';
import { AssistantMessage } from './AssistantMessage';
import { Chip } from '../ui/Chip';
import { labelForSourceKind } from './sourceKind';
import { sourceLocator } from './sourceLocator';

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
  runtime?: {
    backend?: 'ollama' | 'lmstudio' | 'puku' | 'gemini';
    label?: string;
    /** The user's own key is answering. */
    ownKey?: boolean;
  };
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
  // The set-up steps below are for someone running TrustCal on their own
  // computer. A visitor to a hosted copy cannot act on them.
  const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  return (
    <>
      {!ollamaOk && (!isLocal || runtime?.ownKey) && (
        <div className="card" style={{ padding: 14, marginBottom: 14 }}>
          <strong>
            {runtime?.ownKey
              ? 'Google isn’t answering with your AI key right now.'
              : 'Add your AI key to get answers.'}
          </strong>
          <p className="subtle" style={{ margin: '6px 0 12px' }}>
            {runtime?.ownKey
              ? 'Try again in a moment. If it keeps happening, check the key or add a new one.'
              : 'TrustCal answers with Google’s Gemini, using your own free key. Settings shows you how to get one.'}
          </p>
          <a className="btn btn--primary btn--sm" href="#/settings/ai-key" style={{ textDecoration: 'none' }}>
            {runtime?.ownKey ? 'Check my key' : 'Add my AI key'}
          </a>
        </div>
      )}
      {!ollamaOk && isLocal && !runtime?.ownKey && (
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
          <p className="subtle" style={{ marginTop: 6 }}>
            Or <a href="#/settings/ai-key">use your own free Gemini key</a> instead.
          </p>
        </div>
      )}
      {messages.length === 0 && !assistant && (
        <ChatHero onSuggestedAction={onSuggestedAction} onPickDraft={onPickDraft} />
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
      {/* Under the finished answer. They used to belong to the live one, which
          is replaced the moment it is done, so nobody could press them. */}
      {!assistant && messages.at(-1)?.role === 'assistant' && (
        <div className="suggested-actions" aria-label="Follow up on this answer" role="group">
          {['Explain simply', 'Summarize', 'Give an example', 'Quiz me', 'Create flashcards'].map(
            (action) => (
              <button key={action} type="button" onClick={() => onSuggestedAction(action)}>
                {action}
              </button>
            )
          )}
        </div>
      )}
      {assistant && (
        <AssistantLive
          assistant={assistant}
          prefs={prefs}
          chatId={chatId}
          onOpenSource={onOpenSource}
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
}

function AssistantLive({ assistant, prefs, chatId, onOpenSource }: LiveProps) {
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
      <div className="role">TrustCal AI · {assistant.error ? 'No answer' : assistant.done ? 'Answer' : 'Thinking...'}</div>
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
        ) : assistant.done ? null : (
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
      {prefs.show_confidence && !assistant.error && assistant.confidence && (
        <div className={`confidence-card level-${assistant.confidence.level}`}>
          <span className="label">AI Confidence</span>
          <div className="bar">
            <div className="fill" style={{ width: `${Math.round(assistant.confidence.score * 100)}%` }} />
          </div>
          <span className="pct">{Math.round(assistant.confidence.score * 100)}%</span>
          {/*
            The reasons are the point of the score. They say what the
            pipeline actually found — strong match, uncited excerpts,
            a citation to a source that does not exist — and a bare
            percentage asks the reader to take the number on trust.
            The score is a measurement; this is the measurement.
          */}
          {assistant.confidence.reasons?.length ? (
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
      {/* A failed answer has no steps to explain and nothing to follow up on. */}
      {!assistant.error && (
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
      )}
    </div>
  );
}

export type { AssistantState };