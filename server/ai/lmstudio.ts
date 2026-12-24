import { config } from '../config';
import { log } from '../logger';
import {
  AiError,
  AiTimeoutError,
  classifyFetchFailure,
  withDeadline,
  type Deadline,
} from './errors';
import type {
  ChatMessageInput,
  EmbeddingResult,
  GenerateOptions,
  StreamChunk,
} from './ollama';

/**
 * LM Studio — the local model runtime behind LM Studio's "Start server"
 * button (or `lms server start`).
 *
 * LM Studio exposes an **OpenAI-compatible** API, so this client speaks
 * `/v1/chat/completions`, `/v1/models` and `/v1/embeddings` rather than
 * Ollama's `/api/chat`. That is the whole difference between the two
 * runtimes at the wire level, and it is why this is a separate module
 * rather than a flag inside the Ollama client: the request shapes, the
 * response shapes, the streaming framing and the error bodies are all
 * different, and a client that handled both would be a client whose
 * behaviour depended on a runtime check buried in every method.
 *
 * **The streaming framing.** LM Studio's OpenAI-compatible endpoint
 * answers a streaming request with Server-Sent Events: each event is a
 * `data: {json}` line, and the stream ends with a `data: [DONE]` line.
 * The `[DONE]` sentinel is *not* JSON, so it has to be recognised
 * before the parse — a parser that tried to `JSON.parse` it would
 * throw on every single stream.
 *
 * **Model identifiers.** LM Studio reports model identifiers that carry
 * their publisher and quantisation (`publisher/model-name`), and those
 * are what the API expects in the `model` field. A user reading the
 * model list in the LM Studio UI copies exactly that string, so it is
 * what goes in the configuration.
 */

/** The shape of one chunk of a streaming chat completion. */
interface SseChunk {
  choices?: Array<{
    delta?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

/** The shape of a non-streaming chat completion. */
interface ChatCompletion {
  choices?: Array<{
    message?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

/**
 * What an OpenAI-compatible service needs besides its address and key. The
 * defaults are the `LMSTUDIO_*` settings.
 */
export interface CompatibleOptions {
  /** The service's name, for error messages. */
  label: string;
  chatModel: string;
  visionModel: string;
  embedModel: string;
  embedDimensions: number;
  reasoningEffort: string;
  /** Added to every token limit, for a model that thinks before it answers. */
  extraTokens: number;
}

function defaultOptions(): CompatibleOptions {
  return { label: 'LM Studio', extraTokens: 0, ...config.lmstudio };
}

/** The shape of `/v1/models`. */
interface ModelsResponse {
  data?: Array<{ id?: string }>;
}

/** The shape of `/v1/embeddings`. */
interface EmbeddingsResponse {
  data?: Array<{ embedding?: number[]; index?: number }>;
}

/**
 * The client for LM Studio's OpenAI-compatible server.
 *
 * It is shaped like the Ollama client on purpose — same method names,
 * same options, same return types — so the provider layer can switch
 * between them without the call sites knowing which one is in use.
 */
export class LMStudioProvider {
  private baseUrl: string;
  private apiKey: string;
  private timeoutMs: number;

  constructor(
    baseUrl = config.lmstudio.baseUrl,
    timeoutMs = config.lmstudio.requestTimeoutMs,
    apiKey = config.lmstudio.apiKey,
    private options: CompatibleOptions = defaultOptions()
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.apiKey = apiKey;
  }

  /**
   * The headers every request carries.
   *
   * The `Authorization` header is only sent when a key is configured.
   * LM Studio's server requires no authentication by default, and a
   * request carrying `Authorization: Bearer ` with an empty token is
   * rejected by some servers that would otherwise have accepted it.
   */
  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  /**
   * The model the chat calls use.
   *
   * `LMSTUDIO_CHAT_MODEL` is the source of truth. When it is unset the
   * provider falls back to the first model the server reports — which
   * is the model the user has loaded, and is therefore the one they
   * meant. An empty model name would otherwise be sent to the API,
   * which answers with a 400 that says nothing helpful.
   */
  async resolveChatModel(): Promise<string> {
    if (this.options.chatModel) return this.options.chatModel;
    const models = await this.listModels();
    return models[0] ?? '';
  }

  async listModels(): Promise<string[]> {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ModelsResponse;
      return (data.data || [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
    } catch (err) {
      log.warn('lmstudio listModels failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  async ping(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(3000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Builds the request body shared by the streaming and non-streaming
   * chat calls.
   *
   * The `format` option is Ollama-specific — it asks for a JSON
   * response. The OpenAI shape expresses the same thing with
   * `response_format`, so the option is translated rather than dropped.
   * A format that is not `'json'` is an arbitrary object, which the
   * OpenAI shape cannot express; that case falls back to the plain
   * request and the caller's JSON.parse does the validation.
   */
  private buildBody(
    messages: ChatMessageInput[],
    opts: GenerateOptions,
    model: string,
    stream: boolean
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model,
      messages,
      stream,
      temperature: opts.temperature ?? 0.4,
      top_p: opts.top_p ?? 0.9,
      max_tokens: (opts.max_tokens ?? 2048) + this.options.extraTokens,
    };
    if (opts.stop && opts.stop.length > 0) body.stop = opts.stop;
    if (this.options.reasoningEffort) {
      body.reasoning_effort = this.options.reasoningEffort;
    }
    if (opts.format === 'json') {
      body.response_format = { type: 'json_object' };
    }
    return body;
  }

  /**
   * Non-streaming generate. Returns the full response text.
   */
  async generate(
    messages: ChatMessageInput[],
    opts: GenerateOptions = {}
  ): Promise<string> {
    const model = opts.model ?? (await this.resolveChatModel());
    const body = this.buildBody(messages, opts, model, false);
    const started = Date.now();
    const deadline = withDeadline(opts.signal, this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: deadline.signal,
      });
    } catch (err) {
      throw classifyFetchFailure(
        err,
        deadline,
        'generate',
        this.timeoutMs,
        Date.now() - started
      );
    } finally {
      deadline.dispose();
    }
    if (!res.ok) {
      const t = await res.text();
      throw new AiError(
        'http_error',
        `${this.options.label} generate failed: ${res.status} ${t}`,
        { status: res.status, operation: 'generate' }
      );
    }
    const data = (await res.json()) as ChatCompletion;
    return data.choices?.[0]?.message?.content ?? '';
  }

  /**
   * Streaming generate. Yields text deltas until done.
   *
   * The body is read line by line rather than handed to `res.json()`:
   * the response is Server-Sent Events, and each event is a `data:`
   * line carrying one chunk of JSON.
   */
  async *generateStream(
    messages: ChatMessageInput[],
    opts: GenerateOptions = {}
  ): AsyncGenerator<StreamChunk> {
    const model = opts.model ?? (await this.resolveChatModel());
    const body = this.buildBody(messages, opts, model, true);
    const started = Date.now();
    const deadline = withDeadline(opts.signal, this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(body),
          signal: deadline.signal,
        });
      } catch (err) {
        throw classifyFetchFailure(
          err,
          deadline,
          'generateStream',
          this.timeoutMs,
          Date.now() - started
        );
      }
      if (!res.ok) {
        const t = await res.text();
        throw new AiError(
          'http_error',
          `${this.options.label} stream failed: ${res.status} ${t}`,
          { status: res.status, operation: 'generateStream' }
        );
      }
      if (!res.body) {
        throw new AiError('unreachable', 'LM Studio stream has no body', {
          operation: 'generateStream',
        });
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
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
          const chunk = this.parseSseLine(line);
          if (chunk === 'done') return;
          if (chunk === null) continue;
          yield chunk;
        }
      }
      // A stream that ends without the `[DONE]` sentinel is still a
      // stream that ended — the last line may have arrived without a
      // trailing newline, so it is parsed here rather than discarded.
      const tail = this.parseSseLine(buf);
      if (tail && tail !== 'done') yield tail;
    } finally {
      deadline.dispose();
    }
  }

  /**
   * Parses one line of a Server-Sent Events body.
   *
   * Returns `null` for a line that carries nothing (a blank line, a
   * comment, an `event:` line), the string `'done'` for the `[DONE]`
   * sentinel, and a `StreamChunk` otherwise.
   *
   * The `[DONE]` sentinel is recognised **before** the JSON parse. It
   * is not JSON, and a parser that tried to read it as JSON would
   * throw on every stream — including the ones that worked.
   */
  private parseSseLine(line: string): StreamChunk | 'done' | null {
    const trimmed = line.trim();
    if (!trimmed) return null;
    // Only the `data:` field carries the payload. An `event:` line
    // names the event type and carries no JSON.
    if (!trimmed.startsWith('data:')) return null;
    const payload = trimmed.slice('data:'.length).trim();
    if (!payload) return null;
    if (payload === '[DONE]') return 'done';
    try {
      const obj = JSON.parse(payload) as SseChunk;
      const text = obj.choices?.[0]?.delta?.content ?? '';
      const finish = obj.choices?.[0]?.finish_reason;
      return {
        text,
        done: Boolean(finish) || text === '',
        prompt_eval_count: obj.usage?.prompt_tokens,
        eval_count: obj.usage?.completion_tokens,
      };
    } catch {
      // A malformed chunk is skipped rather than failing the stream —
      // one bad line should not lose the answer that follows it.
      return null;
    }
  }

  /**
   * Image understanding using the configured vision model.
   *
   * The OpenAI-compatible shape carries an image as a `data:` URL in
   * the content array, so the base64 payload and its MIME type are
   * combined into one string.
   */
  async analyzeImage(
    imageBase64: string,
    prompt: string,
    opts: { signal?: AbortSignal; mime?: string } = {}
  ): Promise<string> {
    const model =
      this.options.visionModel || (await this.resolveChatModel());
    const mime = opts.mime || 'image/png';
    const body = {
      model,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            {
              type: 'image_url',
              image_url: { url: `data:${mime};base64,${imageBase64}` },
            },
          ],
        },
      ],
      stream: false,
      temperature: 0.2,
      max_tokens: 1024 + this.options.extraTokens,
    };
    const started = Date.now();
    const deadline = withDeadline(opts.signal, this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: deadline.signal,
      });
    } catch (err) {
      throw classifyFetchFailure(
        err,
        deadline,
        'analyzeImage',
        this.timeoutMs,
        Date.now() - started
      );
    } finally {
      deadline.dispose();
    }
    if (!res.ok) {
      const t = await res.text();
      throw new AiError(
        'http_error',
        `${this.options.label} vision failed: ${res.status} ${t}`,
        { status: res.status, operation: 'analyzeImage' }
      );
    }
    const data = (await res.json()) as ChatCompletion;
    return data.choices?.[0]?.message?.content ?? '';
  }
}

/**
 * The embedding client for LM Studio.
 *
 * LM Studio serves embeddings from the same server, under
 * `/v1/embeddings`. It accepts a list of inputs, so a batch is one
 * request rather than one per text — which matters during ingestion,
 * where a resource can carry hundreds of chunks.
 */
export class LMStudioEmbeddingProvider {
  private baseUrl: string;
  private apiKey: string;
  private timeoutMs: number;

  constructor(
    baseUrl = config.lmstudio.baseUrl,
    timeoutMs = config.lmstudio.requestTimeoutMs,
    apiKey = config.lmstudio.apiKey,
    private options: CompatibleOptions = defaultOptions()
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.apiKey = apiKey;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  /**
   * Resolves the embedding model.
   *
   * `LMSTUDIO_EMBED_MODEL` wins. When it is unset, the chat model is
   * used — but only if it can embed, and there is no endpoint that
   * says so, so the resolution falls back to the configured chat model
   * and lets the server decide. A server that cannot embed answers
   * with an error, which is a clearer failure than a silent null.
   */
  async resolveModel(): Promise<string | null> {
    if (this.options.embedModel) return this.options.embedModel;
    if (this.options.chatModel) return this.options.chatModel;
    const models = await this.listModels();
    return models[0] ?? null;
  }

  async listModels(): Promise<string[]> {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ModelsResponse;
      return (data.data || [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
    } catch {
      return [];
    }
  }

  async embedText(text: string): Promise<EmbeddingResult> {
    const [result] = await this.embedBatch([text]);
    if (!result) {
      throw new Error('LM Studio returned no embedding for the text');
    }
    return result;
  }

  /**
   * Embeds a batch of texts in one request.
   *
   * The model travels with the vector, for the same reason it does on
   * the Ollama side: a vector is only comparable with vectors from the
   * same model. See `server/utils/embeddingSpace.ts`.
   */
  async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
    if (texts.length === 0) return [];
    const model = await this.resolveModel();
    if (!model) {
      throw new Error(
        'No embedding model available. Set LMSTUDIO_EMBED_MODEL, or load a model ' +
          'that supports embeddings in LM Studio.'
      );
    }
    const started = Date.now();
    const deadline = withDeadline(undefined, this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model,
          input: texts,
          ...(this.options.embedDimensions > 0 && {
            dimensions: this.options.embedDimensions,
          }),
        }),
        signal: deadline.signal,
      });
    } catch (err) {
      throw classifyFetchFailure(
        err,
        deadline,
        'embedBatch',
        this.timeoutMs,
        Date.now() - started
      );
    } finally {
      deadline.dispose();
    }
    if (!res.ok) {
      const t = await res.text();
      throw new AiError(
        'http_error',
        `${this.options.label} embeddings failed: ${res.status} ${t}`,
        { status: res.status, operation: 'embedBatch' }
      );
    }
    const data = (await res.json()) as EmbeddingsResponse;
    const rows = data.data ?? [];
    // The response carries an `index` per row. The rows are ordered by
    // it rather than by arrival, because a server is free to answer
    // out of order and an embedding attached to the wrong chunk would
    // be worse than a missing one.
    const ordered = [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return ordered.map((row) => {
      const embedding = row.embedding ?? [];
      return { embedding, dim: embedding.length, model };
    });
  }
}
