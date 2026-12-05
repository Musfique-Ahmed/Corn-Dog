import React, { useCallback, useState } from 'react';
import type { GuidelineRegion, Message, SourceAttribution } from '@shared/types';
import { guidelineRegionLabel } from '@shared/types';
import { Icons } from '../common/Icon';
import { ListenButton } from '../audiobook/ListenButton';
import { useAudiobook } from '../audiobook/AudiobookContext';
import { useToast } from '../common/Toaster';
import { Chip } from '../ui/Chip';
import { MarkdownLite } from '../common/MarkdownLite';
import { labelForSourceKind } from './sourceKind';
import { sourceLocator } from './sourceLocator';

interface Props {
  message: Message;
  /** The chat this message belongs to. Used to gate the Listen button. */
  chatId?: string;
  onOpenSource?: (s: SourceAttribution) => void;
  /** Hide the Listen button (e.g. when the master audiobook switch is off). */
  hideListenButton?: boolean;
}

export function AssistantMessage({ message, chatId, onOpenSource, hideListenButton }: Props) {
  const meta = message.generation_meta as any;
  const sources: SourceAttribution[] = meta?.sources ?? [];
  const confidence = message.confidence_score ?? meta?.confidence?.score ?? null;
  // The reasons travel with the score in the generation metadata, so a
  // message read back from history explains its own confidence the
  // same way the live answer does.
  const confidenceReasons: string[] = meta?.confidence?.reasons ?? [];
  const regionUsed: GuidelineRegion | null = meta?.guideline_region_used ?? null;
  const regionApplied: boolean = Boolean(meta?.guideline_region_applied);
  const audiobook = useAudiobook();
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  // Only render the Listen button when the master audiobook switch is on
  // AND the message is in the current chat (so we don't enable narration
  // for messages persisted from a different chat the user is browsing).
  const showListen =
    !hideListenButton &&
    audiobook.state.currentChatId === chatId;

  const handleCopy = useCallback(async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(message.content);
      } else {
        // Fallback for browsers without async clipboard API.
        const ta = document.createElement('textarea');
        ta.value = message.content;
        ta.setAttribute('readonly', '');
        ta.style.position = 'absolute';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      toast.push('Copied answer to clipboard', 'info');
      window.setTimeout(() => setCopied(false), 1800);
    } catch (err) {
      console.error('copy failed', err);
      toast.push('Couldn’t copy — try selecting the text manually', 'error');
    }
  }, [message.content, toast]);

  return (
    <div className="message assistant">
      <div className="role">TrustCal AI · Answer</div>
      <div className="content assistant-message__content">
        {/*
          This used to split the content on newlines and emit one bare
          `<p>` per line. The *live* answer — the one streaming in from
          the model — is rendered by `MarkdownLite`, so the same answer
          looked formatted while it streamed and looked like raw text
          after a reload: the `**` of a bold run, the `##` of a heading,
          the `-` of a list item, all visible as characters.

          Both paths now go through the same renderer, so an answer
          looks the same before and after a reload — which is the whole
          point of the product claim that every answer is grounded.
        */}
        <MarkdownLite text={message.content} />
      </div>

      <div className="message-actions">
        <button
          type="button"
          className="message-action-btn"
          onClick={handleCopy}
          aria-label="Copy answer"
          title="Copy answer"
        >
          <Icons.Copy size={14} />
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
        {showListen ? <ListenButton messageId={message.id} variant="persistent" /> : null}
      </div>

      {confidence !== null && confidence !== undefined && (
        <div className={`confidence-card level-${confidence >= 0.7 ? 'high' : confidence >= 0.45 ? 'moderate' : 'low'}`}>
          <span className="label">AI Confidence</span>
          <div className="bar">
            <div className="fill" style={{ width: `${Math.round(confidence * 100)}%` }} />
          </div>
          <span className="pct">{Math.round(confidence * 100)}%</span>
          {confidenceReasons.length > 0 && (
            <ul className="confidence-reasons" data-testid="confidence-reasons">
              {confidenceReasons.map((reason, i) => (
                <li key={i}>{reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {regionApplied && regionUsed && (
        <div className="disclaimer" data-testid="guideline-region-disclosure">
          Guideline region used: <strong>{guidelineRegionLabel(regionUsed)}</strong>.
          Sources matching this region were preferred during retrieval.
        </div>
      )}

      <div className="disclaimer">
        Educational use only. Verify important information against your course materials and authoritative medical references.
      </div>

      {sources.length > 0 && (
        <div className="source-list">
          <div className="source-list__title">Sources used</div>
          {sources.map((s, i) => {
            const kind = labelForSourceKind(s);
            const locator = sourceLocator(s);
            return (
              <button key={i} className="source-row" onClick={() => onOpenSource?.(s)}>
                <Icons.BookOpen size={16} />
                <div className="source-row__body">
                  <div className="source-row__name">
                    <span>{s.resource_name}</span>
                    <Chip variant={kind.variant} size="sm">
                      {kind.label}
                    </Chip>
                    {/*
                      The locator is a chip in its own right, not a
                      fragment of the metadata line. "Every answer. Every
                      source. Every page." is a promise, and a page
                      number buried in 12px grey text — under an excerpt
                      that outranked it — was the least prominent thing on
                      the row. It now sits beside the evidence chip, so
                      the two facts the reader needs to check a claim
                      ("what kind of material is this?" and "where is
                      it?") are the two most prominent things on the row.
                    */}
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
    </div>
  );
}
