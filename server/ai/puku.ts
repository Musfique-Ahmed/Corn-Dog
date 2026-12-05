import { config } from '../config';
import { log } from '../logger';
import {
  AiError,
  classifyFetchFailure,
  withDeadline,
  type Deadline,
} from './errors';
import type { ChatMessageInput, GenerateOptions, StreamChunk } from './ollama';

/**
 * Puku AI — the hosted backend.
 *
 * Puku exposes an **Anthropic-compatible** API at `/v1/messages`: the
 * request carries the key in an `x-api-key` header and an
 * `anthropic-version` header, the system prompt is a top-level `system`
 * field rather than a message, and the reply is a list of content
 * blocks. That is a different wire shape from Ollama's `/api/chat` and
 * from LM Studio's OpenAI-compatible `/v1/chat/completions`, which is
 * why this is a separate module rather than a flag inside another one.
 *
 * **This backend leaves the machine.** Ollama and LM Studio are local;
 * Puku is a hosted service, so a question, a chat turn, and the
 * excerpts of an uploaded resource are sent to a third party. The
 * operator has to have accepted that — the key and the endpoint are
 * configuration, not defaults.
 *
 * **Embeddings do not come from here.** A vector is only comparable
 * with vectors from the same model, and no Puku embeddings endpoint has
 * been confirmed, so the embedding path stays local. See
 * `config.embedBackend`.
 */

/**
 * The cap on the output of one call.
 *
 * Puku's endpoint refuses a larger `max_tokens`. The cap is applied to
 * the caller's request too, so a caller asking for more is given the
 * most the endpoint will produce rather than a refusal.
 */
const MAX_OUTPUT_TOKENS = 8192;

/**
 * The Anthropic-compatible event Puku sends over a streaming request.
 *
 * Only the events this client acts on are named. `ping`, `message_start`,
 * `content_block_start`, `content_block_stop` and `message_delta` are
 * all received and ignored — they carry no text.
 */
interface PukuStreamEvent {
  type?: string;
  delta?: { type?: string; text?: string };
  error?: { message?: string; type?: string };
}

/**
 * The shape of a non-streaming reply.
 */
interface PukuMessageResponse {
  content?: Array<{ type?: string; text?: string }>;
  stop_reason?: string | null;
}

export class PukuProvider {
  private baseUrl: string;
  private apiKey: string;
  private timeoutMs: number;

  constructor(
    baseUrl = config.puku.baseUrl,
    apiKey = config.puku.apiKey,
    timeoutMs = config.puku.requestTimeoutMs
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
    if (!this.apiKey) {
      throw new Error(
        'AI_BACKEND=puku requires PUKU_AI_API_KEY to be set. ' +
          'The key stays on the server — it is never sent to the browser.'
      );
    }
  }

  /**
   * The headers every request carries.
   *
   * The `anthropic-version` header is required by the endpoint; without
   * it the request is refused even with a valid key.
   */
  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
    };
  }

  /**
   * The models Puku reports.
   *
   * **This endpoint does not validate the key.** A request carrying a
   * bogus key is answered `200` with the model list, so this method
   * cannot be used to decide whether the deployment is correctly
   * configured. `ping` probes the messages endpoint instead, which does
   * answer `401` for a bad key.
   */
  async listModels(): Promise<string[]> {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { data?: Array<{ id?: string }> };
      return (data.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
    } catch {
      return [];
    }
  }

  /**
   * Whether the backend is reachable **and** correctly configured.
   *
   * The probe is a real (tiny) completion rather than the model list,
   * because the model list does not check the key. A completion of a
   * handful of tokens is the only request that proves the key works.
   *
   * The cost is one request against the monthly quota per probe. The
   * status route calls this on demand, not on a timer, so it is not a
   * recurring charge.
   */
  async ping(): Promise<boolean> {
    const deadline = withDeadline(undefined, Math.min(this.timeoutMs, 10000));
    try {
      const res = await fetch(`${this.baseUrl}/messages`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: config.puku.chatModel,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'ping' }],
        }),
        signal: deadline.signal,
      });
      // The body is drained so the connection can be reused.
      await res.text().catch(() => undefined);
      return res.ok;
    } catch {
      return false;
    } finally {
      deadline.dispose();
    }
  }

  /**
   * Builds the request body.
   *
   * The system prompt is lifted out of the message list into the
   * top-level `system` field, because that is where the endpoint reads
   * it from.
   *
   * **The JSON instruction.** The endpoint has no confirmed JSON mode,
   * so `format` is honoured by *asking* for JSON rather than by
   * requesting a mode. The instruction is appended to the system prompt
   * rather than replacing it, because the system prompt carries the
   * grounding instructions the answer depends on.
   */
  private buildBody(
    messages: ChatMessageInput[],
    opts: GenerateOptions,
    stream: boolean
  ): Record<string, unknown> {
    let system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    if (opts.format) {
      system +=
        '\n\nReply with one valid JSON object only. No markdown, no commentary, ' +
        'no code fences.';
    }

    const requested = opts.max_tokens ?? 2048;

    return {
      model: opts.model ?? config.puku.chatModel,
      ...(system ? { system } : {}),
      messages: messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role, content: m.content })),
      max_tokens: Math.min(requested, MAX_OUTPUT_TOKENS),
      temperature: opts.temperature ?? 0.4,
      ...(opts.stop ? { stop_sequences: opts.stop } : {}),
      stream,
    };
  }

  /**
   * Posts a body and returns the response.
   *
   * A non-2xx answer is an `AiError` with the status attached, so the
   * caller can tell a refused key (401) from a rate limit (429) from a
   * bad request (400).
   *
   * The error body is truncated before it reaches the message: it is
   * the upstream service's own text, and it travels into a log line.
   */
  private async post(
    body: unknown,
    deadline: Deadline,
    operation: string
  ): Promise<Response> {
    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/messages`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: deadline.signal,
      });
    } catch (err) {
      throw classifyFetchFailure(
        err,
        deadline,
        operation,
        this.timeoutMs,
        Date.now() - started
      );
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new AiError(
        'http_error',
        `Puku ${operation} failed: ${res.status} ${text.slice(0, 300)}`,
        { status: res.status, operation }
      );
    }
    return res;
  }

  /**
   * A non-streaming completion.
   */
  private async complete(
    body: unknown,
    operation: string,
    signal?: AbortSignal
  ): Promise<string> {
    const deadline = withDeadline(signal, this.timeoutMs);
    try {
      const res = await this.post(body, deadline, operation);
      const data = (await res.json()) as PukuMessageResponse;
      return (data.content ?? [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('');
    } finally {
      deadline.dispose();
    }
  }

  /**
   * A completion, with the JSON fences removed when one was asked for.
   *
   * The fence is stripped here rather than left to each caller,
   * because there are three of them — question generation, flashcards
   * and the advice paraphraser — and each would otherwise have to know
   * that this backend answers with a fence sometimes.
   */
  async generate(
    messages: ChatMessageInput[],
    opts: GenerateOptions = {}
  ): Promise<string> {
    const text = await this.complete(
      this.buildBody(messages, opts, false),
      'generate',
      opts.signal
    );
    return opts.format ? stripFences(text) : text;
  }

  /**
   * A streaming completion.
   *
   * The endpoint answers with Server-Sent Events: each event is a
   * `data:` line carrying one JSON object. The text arrives in
   * `content_block_delta` events whose delta is a `text_delta`, and the
   * stream ends with `message_stop`.
   *
   * **A stream that ends without `message_stop` is a failure, not a
   * success.** The connection can drop mid-answer, and a truncated
   * answer that looks complete is worse than an error — the caller
   * would persist it as the assistant's reply. So the missing sentinel
   * raises.
   */
  async *generateStream(
    messages: ChatMessageInput[],
    opts: GenerateOptions = {}
  ): AsyncGenerator<StreamChunk> {
    const started = Date.now();
    const deadline = withDeadline(opts.signal, this.timeoutMs);
    try {
      const res = await this.post(
        this.buildBody(messages, opts, true),
        deadline,
        'generateStream'
      );
      if (!res.body) {
        throw new AiError('unreachable', 'Puku stream has no body', {
          operation: 'generateStream',
        });
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let sawStop = false;

      while (true) {
        let read: { done: boolean; value?: Uint8Array };
        try {
          read = await reader.read();
        } catch (err) {
          throw classifyFetchFailure(
            err,
            deadline,
            'generateStream',
            this.timeoutMs,
            Date.now() - started
          );
        }
        if (read.done) break;

        buf += decoder.decode(read.value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload) continue;

          let event: PukuStreamEvent;
          try {
            event = JSON.parse(payload) as PukuStreamEvent;
          } catch {
            // A malformed event is skipped rather than fatal: the
            // endpoint also sends `ping` events, and a future event
            // type must not break a working stream.
            continue;
          }

          if (
            event.type === 'content_block_delta' &&
            event.delta?.type === 'text_delta'
          ) {
            const text = event.delta.text ?? '';
            if (text) yield { text, done: false };
          } else if (event.type === 'message_stop') {
            sawStop = true;
          } else if (event.type === 'error') {
            throw new AiError(
              'http_error',
              `Puku stream error: ${event.error?.message ?? 'unknown error'}`,
              { operation: 'generateStream' }
            );
          }
        }
      }

      if (!sawStop) {
        throw new AiError(
          'unreachable',
          'Puku stream ended before message_stop — the answer was truncated',
          { operation: 'generateStream' }
        );
      }
      yield { text: '', done: true };
    } finally {
      deadline.dispose();
    }
  }

  /**
   * Reads an image.
   *
   * The image travels as a base64 content block, which the endpoint
   * accepts.
   *
   * **The fallback is applied by the caller, not here.** This class
   * reports a refusal; the vision service decides whether to retry
   * locally. Keeping the decision out of the provider means the
   * provider is a plain description of one service's wire format.
   */
  async analyzeImage(
    imageBase64: string,
    prompt: string,
    opts: { signal?: AbortSignal; mime?: string } = {}
  ): Promise<string> {
    const body = {
      model: config.puku.visionModel,
      max_tokens: 1024,
      temperature: 0.2,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: opts.mime || 'image/png',
                data: imageBase64,
              },
            },
            { type: 'text', text: prompt },
          ],
        },
      ],
    };
    return this.complete(body, 'analyzeImage', opts.signal);
  }
}

/**
 * Removes a markdown code fence from a reply.
 *
 * A fenced reply is not valid JSON, so a caller that asked for JSON and
 * receives a fence fails to parse it. The fence is stripped only at the
 * ends — a fence *inside* the text is left alone, because that is part
 * of the content.
 */
export function stripFences(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?[ \t]*\r?\n?/i, '')
    .replace(/\r?\n?```$/, '')
    .trim();
}

/**
 * The provider's own log line for a vision refusal.
 *
 * Exported so the vision service logs the refusal the same way
 * whatever produced it.
 */
export function describeVisionRefusal(err: unknown): string {
  if (err instanceof AiError) {
    return err.status
      ? `Puku refused the image with HTTP ${err.status}`
      : `Puku vision call failed (${err.code})`;
  }
  return `Puku vision call failed: ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * Whether a failure is one the local runtime should be asked to
 * handle instead.
 *
 * **Any HTTP failure qualifies — 4xx and 5xx alike.**
 *
 * A 4xx is a refusal: Puku would not take the image (an unsupported
 * model, a content policy, a malformed payload). A 5xx is Puku's own
 * failure — and the image is perfectly readable, it is the *service*
 * that is unwell. Either way the local model may still answer, and
 * the alternative is a resource with no extracted text.
 *
 * A timeout or a connection failure does **not** qualify: the network
 * is down, so the local call would fail for the same reason, and
 * trying it would turn one failure into two.
 *
 * The distinction that matters is therefore "Puku answered and said no"
 * versus "Puku could not be reached" — not 4xx versus 5xx.
 */
export function isImageRefusal(err: unknown): boolean {
  return err instanceof AiError && err.code === 'http_error';
}

/**
 * The log the vision service writes when it falls back.
 */
export function logVisionFallback(reason: string, model: string): void {
  log.warn('Puku refused the image — falling back to the local vision model', {
    reason,
    local_model: model,
  });
}
