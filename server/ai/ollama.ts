import { config } from '../config';
import { withUserChat, withUserEmbed } from './userKey';
import { log } from '../logger';
import {
  AiError,
  AiTimeoutError,
  classifyFetchFailure,
  withDeadline,
  type Deadline,
} from './errors';

export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateOptions {
  model?: string;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stop?: string[];
  format?: 'json' | Record<string, unknown>;
  signal?: AbortSignal;
}

export interface StreamChunk {
  text: string;
  done: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
  total_duration?: number;
}

export interface EmbeddingResult {
  embedding: number[];
  dim: number;
  /**
   * The model that produced the vector.
   *
   * A vector is only comparable with vectors from the same model, so
   * the model travels with the vector. See
   * `server/utils/embeddingSpace.ts`.
   */
  model: string;
}

/**
 * Provider-agnostic abstraction over the local AI model.
 * Currently backed by Ollama; can be swapped for OpenAI/Anthropic/etc.
 */
export class AIProvider {
  private baseUrl: string;
  /**
   * F3-T2 — the deadline applied to every call to the runtime.
   *
   * `OLLAMA_TIMEOUT_MS` was configured but read by nothing, so a
   * stalled runtime held the request open indefinitely.
   */
  private timeoutMs: number;

  constructor(baseUrl = config.ollama.baseUrl, timeoutMs = config.ollama.requestTimeoutMs) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  /**
   * The deadline applied to calls, in milliseconds.
   *
   * Exposed so the tests can assert that the *configured* value is the
   * one applied without reaching into private state.
   */
  get requestTimeoutMs(): number {
    return this.timeoutMs;
  }

  async listModels(): Promise<string[]> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      return (data.models || []).map((m) => m.name);
    } catch (err) {
      log.warn('ollama listModels failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  async ping(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Non-streaming generate. Returns the full response text.
   *
   * F3-T2 — the call is bounded by the configured deadline, and a
   * failure is reported as a typed `AiError` (or `AiTimeoutError`).
   */
  async generate(
    messages: ChatMessageInput[],
    opts: GenerateOptions = {}
  ): Promise<string> {
    const model = opts.model ?? config.ollama.chatModel;
    const body = {
      model,
      messages,
      stream: false,
      options: {
        temperature: opts.temperature ?? 0.4,
        top_p: opts.top_p ?? 0.9,
        num_predict: opts.max_tokens ?? 2048,
        stop: opts.stop,
      },
      format: opts.format,
    };
    const started = Date.now();
    const deadline = withDeadline(opts.signal, this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
      throw new AiError('http_error', `Ollama generate failed: ${res.status} ${t}`, {
        status: res.status,
        operation: 'generate',
      });
    }
    const data = (await res.json()) as { message?: { content?: string } };
    return data.message?.content ?? '';
  }

  /**
   * Streaming generate. Yields text deltas until done.
   *
   * F3-T2 — the deadline covers the whole stream, not just the
   * initial request. A runtime that accepts the request and then
   * stops sending deltas is abandoned at the deadline, exactly like a
   * runtime that never answers at all.
   */
  async *generateStream(
    messages: ChatMessageInput[],
    opts: GenerateOptions = {}
  ): AsyncGenerator<StreamChunk> {
    const model = opts.model ?? config.ollama.chatModel;
    const body = {
      model,
      messages,
      stream: true,
      options: {
        temperature: opts.temperature ?? 0.4,
        top_p: opts.top_p ?? 0.9,
        num_predict: opts.max_tokens ?? 2048,
        stop: opts.stop,
      },
      format: opts.format,
    };
    const started = Date.now();
    const deadline = withDeadline(opts.signal, this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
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
          `Ollama stream failed: ${res.status} ${t}`,
          { status: res.status, operation: 'generateStream' }
        );
      }
      if (!res.body) {
        throw new AiError('unreachable', 'Ollama stream has no body', {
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
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const obj = JSON.parse(trimmed) as {
              message?: { content?: string };
              done?: boolean;
              prompt_eval_count?: number;
              eval_count?: number;
              total_duration?: number;
            };
            const text = obj.message?.content ?? '';
            yield {
              text,
              done: Boolean(obj.done),
              prompt_eval_count: obj.prompt_eval_count,
              eval_count: obj.eval_count,
              total_duration: obj.total_duration,
            };
          } catch {
            // ignore malformed lines
          }
        }
      }
    } finally {
      deadline.dispose();
    }
  }

  /**
   * Generate a structured (JSON) response. Validates by attempting JSON.parse.
   */
  async generateStructured<T>(
    messages: ChatMessageInput[],
    opts: GenerateOptions = {}
  ): Promise<T> {
    const text = await this.generate(messages, {
      ...opts,
      format: opts.format ?? 'json',
      temperature: opts.temperature ?? 0.2,
    });
    try {
      return JSON.parse(text) as T;
    } catch (err) {
      throw new Error(
        `Model returned invalid JSON: ${err instanceof Error ? err.message : String(err)} | Raw: ${text.slice(0, 200)}`
      );
    }
  }

  /**
   * Image understanding using the configured vision model.
   * Returns the model text description.
   *
   * F3-T2 — bounded by the same deadline as the chat calls.
   */
  async analyzeImage(
    imageBase64: string,
    prompt: string,
    opts: { signal?: AbortSignal; mime?: string } = {}
  ): Promise<string> {
    const model = config.ollama.visionModel;
    const started = Date.now();
    const deadline = withDeadline(opts.signal, this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt,
          images: [imageBase64],
          stream: false,
          options: { temperature: 0.2, num_predict: 1024 },
        }),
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
      throw new AiError('http_error', `Ollama vision failed: ${res.status} ${t}`, {
        status: res.status,
        operation: 'analyzeImage',
      });
    }
    const data = (await res.json()) as { response?: string };
    return data.response ?? '';
  }
}

/**
 * Embedding provider abstraction.
 * Pluggable: today via Ollama; can later be replaced by OpenAI/HF/etc.
 */
export class EmbeddingProvider {
  private baseUrl: string;
  private timeoutMs: number;

  /**
   * F3-T2 — the resolved embedding model, cached for the process's
   * lifetime.
   *
   * Resolving the model costs an upstream round trip, and the batch
   * path called `resolveModel` once per chunk — so a 200-chunk
   * ingestion paid 200 round trips before it embedded anything.
   */
  private resolvedModel: string | null | undefined;

  constructor(
    baseUrl = config.ollama.baseUrl,
    timeoutMs = config.ollama.requestTimeoutMs
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  /**
   * Resolves which model to use for embeddings. Prefers OLLAMA_EMBED_MODEL
   * when configured; otherwise picks the chat model if it supports embeddings.
   *
   * F3-T2 — the answer is cached, so a batch of chunks pays one round
   * trip rather than one per chunk. `invalidateModelCache()` clears it
   * when the configured model changes.
   */
  async resolveModel(): Promise<string | null> {
    if (this.resolvedModel !== undefined) return this.resolvedModel;
    if (config.ollama.embedModel) {
      this.resolvedModel = config.ollama.embedModel;
      return this.resolvedModel;
    }
    try {
      const res = await fetch(`${this.baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: config.ollama.chatModel }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        this.resolvedModel = null;
        return this.resolvedModel;
      }
      const data = (await res.json()) as {
        capabilities?: string[];
        model_info?: Record<string, unknown>;
      };
      const hasEmbed = data.capabilities?.includes('embedding');
      this.resolvedModel = hasEmbed ? config.ollama.chatModel : null;
    } catch {
      this.resolvedModel = null;
    }
    return this.resolvedModel;
  }

  /**
   * F3-T2 — forgets the cached model name, so the next call resolves it
   * again. Used when the configured model changes at runtime.
   */
  invalidateModelCache(): void {
    this.resolvedModel = undefined;
  }

  async embedText(text: string): Promise<EmbeddingResult> {
    const model = await this.resolveModel();
    if (!model) {
      throw new Error(
        'No embedding model available. Set OLLAMA_EMBED_MODEL or install a model with embedding capability (e.g. `ollama pull nomic-embed-text`).'
      );
    }
    const started = Date.now();
    const deadline = withDeadline(undefined, this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: text }),
        signal: deadline.signal,
      });
    } catch (err) {
      throw classifyFetchFailure(
        err,
        deadline,
        'embedText',
        this.timeoutMs,
        Date.now() - started
      );
    } finally {
      deadline.dispose();
    }
    if (!res.ok) {
      const t = await res.text();
      throw new AiError('http_error', `Ollama embeddings failed: ${res.status} ${t}`, {
        status: res.status,
        operation: 'embedText',
      });
    }
    const data = (await res.json()) as { embedding?: number[] };
    const embedding = data.embedding ?? [];
    return { embedding, dim: embedding.length, model };
  }

  async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
    const out: EmbeddingResult[] = [];
    for (const t of texts) {
      out.push(await this.embedText(t));
    }
    return out;
  }
}

export const ollamaProvider = new AIProvider();
export const ollamaEmbed = new EmbeddingProvider();

/**
 * The model runtime that is actually in use.
 *
 * TrustCal talks to one of two local runtimes: Ollama (its own
 * `/api/chat` shape) or LM Studio (the OpenAI-compatible `/v1` shape).
 * Both expose the same four operations — generate, stream, vision and
 * embed — behind the same signatures, so the rest of the server asks
 * for "the chat model" and never learns which runtime answered.
 *
 * The choice is made once, here, from `AI_BACKEND`. It is a property
 * of the deployment rather than of a request: switching runtimes
 * mid-flight would mean the vectors in the database came from a
 * different space than the ones the new runtime produces, and the
 * embedding-space check would (correctly) refuse to compare them.
 *
 * The interfaces below are the *shape* both providers satisfy. They
 * are declared here rather than imported from either module so that
 * neither provider has to know about the other — the alternative, a
 * shared interface file that both import, would be the same thing
 * with an extra file.
 */
export interface ChatRuntime {
  listModels(): Promise<string[]>;
  ping(): Promise<boolean>;
  generate(
    messages: ChatMessageInput[],
    opts?: GenerateOptions
  ): Promise<string>;
  generateStream(
    messages: ChatMessageInput[],
    opts?: GenerateOptions
  ): AsyncGenerator<StreamChunk>;
  analyzeImage(
    imageBase64: string,
    prompt: string,
    opts?: { signal?: AbortSignal; mime?: string }
  ): Promise<string>;
}

export interface EmbeddingRuntime {
  resolveModel(): Promise<string | null>;
  embedText(text: string): Promise<EmbeddingResult>;
  embedBatch(texts: string[]): Promise<EmbeddingResult[]>;
}

/**
 * The runtime selected by `AI_BACKEND`.
 *
 * The import of the LM Studio client is **dynamic**, so a deployment
 * that only ever runs Ollama does not pay for loading the other
 * client's module — and, more importantly, so a broken LM Studio
 * configuration cannot stop an Ollama deployment from booting.
 */
function selectRuntime(): ChatRuntime {
  if (config.ai.backend === 'puku') {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { PukuProvider } = require('./puku') as typeof import('./puku');
    return new PukuProvider();
  }
  if (config.ai.backend === 'lmstudio') {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { LMStudioProvider } = require('./lmstudio') as typeof import('./lmstudio');
    return new LMStudioProvider();
  }
  return ollamaProvider;
}

function selectEmbedRuntime(): EmbeddingRuntime {
  // The embedding runtime follows `EMBED_BACKEND`, **not** the chat
  // backend. A Puku deployment embeds locally, because a vector is only
  // comparable with vectors from the same model and no Puku embeddings
  // endpoint has been confirmed.
  if (config.embedBackend === 'lmstudio') {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { LMStudioEmbeddingProvider } = require('./lmstudio') as typeof import('./lmstudio');
    return new LMStudioEmbeddingProvider();
  }
  return ollamaEmbed;
}

/**
 * The runtime that reads images.
 *
 * Separate from the chat runtime, because a Puku deployment may still
 * want to read a scanned page with a **local** vision model: the image
 * is then never sent to a third party, and the local model is the one
 * that is known to handle scanned documents.
 *
 * `config.visionBackend` says which. When it is `local`, the local
 * runtime's vision model is used whatever the chat backend is.
 */
export function selectVisionRuntime(): ChatRuntime {
  if (config.visionBackend === 'local') {
    // The local vision model is whatever the local runtime is configured
    // with — Ollama's or LM Studio's — regardless of which one the chat
    // uses. So the choice is between the two local providers.
    if (config.lmstudio.visionModel) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { LMStudioProvider } = require('./lmstudio') as typeof import('./lmstudio');
      return new LMStudioProvider();
    }
    return ollamaProvider;
  }
  return ai;
}

// Each call uses the signed-in user's own key when they have saved one.
export const ai: ChatRuntime = withUserChat(selectRuntime());
export const embed: EmbeddingRuntime = withUserEmbed(selectEmbedRuntime());
