import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { query } from '../db/pool';
import { log } from '../logger';
import { isServerless } from '../utils/background';
import { HttpError } from '../utils/httpError';
import { AiError } from './errors';
import type { ChatRuntime, EmbeddingRuntime } from './ollama';

/**
 * A user's own Gemini key.
 *
 * Whoever is signed in, their questions, practice sets and uploads are
 * answered with their own key when they have saved one. Without one, the
 * runtime the deployment configured is used, if it configured one.
 *
 * The rest of the server keeps calling `ai` and `embed`. Which key a call
 * uses is decided by the request it belongs to, carried in an
 * `AsyncLocalStorage`, so no call site can pass the wrong person's key.
 */

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
const GEMINI_EMBED_MODEL = 'gemini-embedding-2';

/**
 * The chat models to try, best first. Which ones a free key may use changes
 * over time, so the key is checked against them and the first that answers
 * is remembered.
 */
const PREFERRED_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];

// ---------------------------------------------------------------------------
// Encryption
// ---------------------------------------------------------------------------

function encryptionKey(): Buffer {
  // Derived from the server's secret, which production requires. The label
  // keeps it a different key from the one that signs cookies.
  if (!config.cookieSecret) {
    throw new HttpError(
      503,
      'Saving a key needs TRUSTCAL_COOKIE_SECRET to be set on the server.'
    );
  }
  return Buffer.from(
    crypto.hkdfSync('sha256', config.cookieSecret, '', 'trustcal user ai key', 32)
  );
}

/** The user id is authenticated too, so a row copied to another user is useless. */
export function encryptKey(userId: string, key: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(userId));
  const body = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function decryptKey(userId: string, stored: string): string {
  const raw = Buffer.from(stored, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// The request's user
// ---------------------------------------------------------------------------

interface UserAi {
  key: string;
  chatModel: string;
}

interface Scope {
  userId: string;
  /** Looked up on the first AI call, once per request. */
  own?: Promise<UserAi | null>;
}

const scope = new AsyncLocalStorage<Scope>();

/**
 * Ties the rest of the request, and any work it leaves running, to its user.
 *
 * Mounted once for the whole app, and again after a multipart parser: the
 * parser continues from stream events, which lose the context.
 */
export function userAiScope(req: Request, _res: Response, next: NextFunction): void {
  const user = (req as Request & { user?: { id: string } }).user;
  if (!user) return next();
  scope.run({ userId: user.id }, next);
}

async function loadOwn(userId: string): Promise<UserAi | null> {
  const rows = await query<{ key_encrypted: string; chat_model: string }>(
    `SELECT key_encrypted, chat_model FROM user_ai_keys WHERE user_id = $1`,
    [userId]
  );
  const row = rows[0];
  if (!row) return null;
  try {
    return { key: decryptKey(userId, row.key_encrypted), chatModel: row.chat_model };
  } catch {
    // The server's secret changed since the key was saved.
    log.warn('a saved AI key could not be decrypted', { user_id: userId });
    return null;
  }
}

function currentOwn(): Promise<UserAi | null> {
  const s = scope.getStore();
  if (!s) return Promise.resolve(null);
  s.own ??= loadOwn(s.userId);
  return s.own;
}

/** Whether the deployment itself has an AI runtime to fall back on. */
export function siteHasAi(): boolean {
  // Off a serverless host the runtime is a local server, which needs no key
  // and may be started at any time.
  if (!isServerless()) return true;
  if (config.ai.backend === 'puku') return Boolean(config.puku.apiKey);
  return config.ai.backend === 'lmstudio' && Boolean(config.lmstudio.apiKey);
}

/** What is answering for the current user. For status displays and records. */
export async function describeRuntime(): Promise<{
  backend: 'ollama' | 'lmstudio' | 'puku' | 'gemini';
  label: string;
  chatModel: string;
  visionModel: string;
  embedModel: string;
  ownKey: boolean;
}> {
  const own = await currentOwn();
  if (own) {
    return {
      backend: 'gemini',
      label: 'Gemini',
      chatModel: own.chatModel,
      visionModel: own.chatModel,
      embedModel: GEMINI_EMBED_MODEL,
      ownKey: true,
    };
  }
  return {
    backend: config.ai.backend,
    label: config.runtimeLabel,
    chatModel: config.chatModel,
    visionModel: config.visionModel,
    embedModel: config.embedModel,
    ownKey: false,
  };
}

// ---------------------------------------------------------------------------
// The runtimes
// ---------------------------------------------------------------------------

function geminiOptions(chatModel: string) {
  return {
    label: 'Gemini',
    chatModel,
    visionModel: chatModel,
    embedModel: GEMINI_EMBED_MODEL,
    embedDimensions: 768,
    reasoningEffort: 'low',
    // Thinking counts against the limit, and the callers' limits are sized
    // for the answer alone.
    extraTokens: 2000,
  };
}

function geminiChat(key: string, chatModel: string): ChatRuntime {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { LMStudioProvider } = require('./lmstudio') as typeof import('./lmstudio');
  return new LMStudioProvider(GEMINI_URL, 60_000, key, geminiOptions(chatModel));
}

function geminiEmbed(own: UserAi): EmbeddingRuntime {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { LMStudioEmbeddingProvider } = require('./lmstudio') as typeof import('./lmstudio');
  return new LMStudioEmbeddingProvider(GEMINI_URL, 60_000, own.key, geminiOptions(own.chatModel));
}

const NEEDS_KEY = 'Add your AI key in Settings to use this. It is free and takes a few minutes.';

/** Google answers a bad key with 400, not 401, so the text has to be read. */
function isKeyRejected(err: AiError): boolean {
  if (err.status === 401 || err.status === 403) return true;
  return err.status === 400 && /api[ _]key/i.test(err.message);
}

/**
 * Turns a failure on the user's own key into something they can act on.
 * Anything else is passed through unchanged.
 */
function explain(err: unknown): unknown {
  if (!(err instanceof AiError)) return err;
  if (isKeyRejected(err)) {
    return HttpError.badRequest(
      'Google did not accept your AI key. Check it in Settings, or add a new one.'
    );
  }
  if (err.status === 429) {
    return new HttpError(
      429,
      'Your AI key has reached its free limit for now. Wait a minute and try again. If it keeps happening, the daily limit is used up until tomorrow.'
    );
  }
  if (err.status === 503) {
    return new HttpError(503, 'Google’s AI is busy right now. Try again in a moment.');
  }
  return err;
}

/** `ai`, answering with the current user's key when they have one. */
export function withUserChat(site: ChatRuntime): ChatRuntime {
  const run = async <T>(call: (runtime: ChatRuntime) => Promise<T>): Promise<T> => {
    const own = await currentOwn();
    if (own) {
      try {
        return await call(geminiChat(own.key, own.chatModel));
      } catch (err) {
        throw explain(err);
      }
    }
    if (!siteHasAi()) throw HttpError.badRequest(NEEDS_KEY);
    return call(site);
  };
  return {
    listModels: () => run((r) => r.listModels()).catch(() => []),
    ping: () => run((r) => r.ping()).catch(() => false),
    generate: (messages, opts) => run((r) => r.generate(messages, opts)),
    analyzeImage: (image, prompt, opts) => run((r) => r.analyzeImage(image, prompt, opts)),
    async *generateStream(messages, opts) {
      const own = await currentOwn();
      if (!own) {
        if (!siteHasAi()) throw HttpError.badRequest(NEEDS_KEY);
        yield* site.generateStream(messages, opts);
        return;
      }
      try {
        yield* geminiChat(own.key, own.chatModel).generateStream(messages, opts);
      } catch (err) {
        throw explain(err);
      }
    },
  };
}

/** `embed`, for the current user. Callers fall back to word matching. */
export function withUserEmbed(site: EmbeddingRuntime): EmbeddingRuntime {
  const pick = async (): Promise<EmbeddingRuntime> => {
    const own = await currentOwn();
    if (own) return geminiEmbed(own);
    if (!siteHasAi()) throw HttpError.badRequest(NEEDS_KEY);
    return site;
  };
  return {
    resolveModel: async () => (await pick()).resolveModel(),
    embedText: async (text) => (await pick()).embedText(text),
    embedBatch: async (texts) => (await pick()).embedBatch(texts),
  };
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

/**
 * Checks a key by using it, and returns the model that answered.
 *
 * The request has the same shape as the ones practice questions make, so a
 * key that passes here works in the app.
 */
export async function findWorkingModel(key: string): Promise<string> {
  let available: string[];
  try {
    const res = await fetch(`${GEMINI_URL}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new AiError('http_error', await res.text(), { status: res.status });
    }
    const body = (await res.json()) as { data?: Array<{ id?: string }> };
    available = (body.data ?? []).map((m) => (m.id ?? '').replace(/^models\//, ''));
  } catch (err) {
    if (err instanceof AiError && isKeyRejected(err)) {
      throw HttpError.badRequest(
        'Google did not accept this key. Copy it again from Google AI Studio and paste the whole key.'
      );
    }
    throw explainCheck(err);
  }

  const others = available
    .filter((id) => /^gemini-[\d.]+-flash(-lite)?$/.test(id) && !PREFERRED_MODELS.includes(id))
    .sort()
    .reverse();
  const candidates = [...PREFERRED_MODELS.filter((id) => available.includes(id)), ...others].slice(0, 4);

  let last: unknown = null;
  for (const model of candidates) {
    try {
      await geminiChat(key, model).generate(
        [{ role: 'user', content: 'Reply with this JSON and nothing else: {"ok": true}' }],
        { format: 'json', max_tokens: 50, signal: AbortSignal.timeout(20_000) }
      );
      return model;
    } catch (err) {
      last = err;
      log.warn('a model did not answer while checking a key', {
        model,
        status: err instanceof AiError ? err.status : undefined,
      });
    }
  }
  throw explainCheck(last);
}

function explainCheck(err: unknown): HttpError {
  const status = err instanceof AiError ? err.status : undefined;
  if (status === 429) {
    return new HttpError(
      429,
      'Google knows this key, but its free limit is used up right now. Try again in a few minutes.'
    );
  }
  if (status === 401 || status === 403) {
    return HttpError.badRequest(
      'Google knows this key but will not let it use the AI. Create a new key in Google AI Studio and try that one.'
    );
  }
  return new HttpError(502, 'Could not check the key with Google. Try again in a moment.');
}

export interface KeyStatus {
  configured: boolean;
  /** The last four characters. */
  hint: string | null;
  model: string | null;
  /** Whether the AI works without a key of one's own. */
  site_ai: boolean;
}

export async function getKeyStatus(userId: string): Promise<KeyStatus> {
  const rows = await query<{ key_hint: string; chat_model: string }>(
    `SELECT key_hint, chat_model FROM user_ai_keys WHERE user_id = $1`,
    [userId]
  );
  return {
    configured: rows.length > 0,
    hint: rows[0]?.key_hint ?? null,
    model: rows[0]?.chat_model ?? null,
    site_ai: siteHasAi(),
  };
}

export async function saveKey(userId: string, key: string): Promise<KeyStatus> {
  // Encrypted first, so a server that cannot store a key says so before the
  // key is used.
  const encrypted = encryptKey(userId, key);
  const model = await findWorkingModel(key);
  await query(
    `INSERT INTO user_ai_keys (user_id, key_encrypted, key_hint, chat_model)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE
       SET key_encrypted = EXCLUDED.key_encrypted,
           key_hint = EXCLUDED.key_hint,
           chat_model = EXCLUDED.chat_model,
           created_at = now()`,
    [userId, encrypted, key.slice(-4), model]
  );
  return { configured: true, hint: key.slice(-4), model, site_ai: siteHasAi() };
}

export async function deleteKey(userId: string): Promise<void> {
  await query(`DELETE FROM user_ai_keys WHERE user_id = $1`, [userId]);
}
