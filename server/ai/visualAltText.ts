import { log } from '../logger';

/**
 * Narrow chat-only interface used by `generateVisualAltText`. Defined as a
 * structural type (rather than depending on the full `AIProvider` class) so
 * tests can stub it with a one-line object literal.
 *
 * `AIProvider.generate(messages, opts)` matches this shape, so the
 * singleton instance can be passed directly.
 */
export interface AltTextChatModel {
  generate(
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    opts?: { temperature?: number; signal?: AbortSignal }
  ): Promise<string>;
}

const IMAGE_MD_RE = /!\[[^\]]*\]\([^)]+\)/g;

/**
 * If `content` contains any markdown image references, asks `chatModel` for
 * a short alt-text paragraph describing the visual content of the message.
 * Returns null when:
 *   - the message has no image references (no-op), or
 *   - the chat model throws (caller falls back to text-only narration).
 *
 * Truncates the result to 500 chars so a runaway chat model can't blow up
 * the narration length. The caller is responsible for prepending the
 * returned text to the audio narration before stripping image markdown.
 */
export async function generateVisualAltText(
  content: string,
  chatModel: AltTextChatModel,
  opts?: { signal?: AbortSignal }
): Promise<string | null> {
  if (!content || typeof content !== 'string') return null;
  if (!IMAGE_MD_RE.test(content)) return null;

  // Strip image markdown syntax so the model sees the surrounding prose
  // plus an "[image]" placeholder per visual.
  const rewritten = content.replace(IMAGE_MD_RE, '[image]');
  const system =
    'You are a concise alt-text generator. Summarize the visual content of the ' +
    'following assistant message as a single short paragraph suitable for audio ' +
    'narration. Preserve medical/technical meaning. Do not describe the formatting. ' +
    'Plain prose only, no markdown, no bullet points.';
  try {
    const out = await chatModel.generate(
      [
        { role: 'system', content: system },
        { role: 'user', content: rewritten },
      ],
      { temperature: 0.2, signal: opts?.signal }
    );
    const trimmed = (out || '').trim();
    if (!trimmed) return null;
    return trimmed.length > 500 ? trimmed.slice(0, 500) : trimmed;
  } catch (err) {
    log.warn('visualAltText: chat model failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
