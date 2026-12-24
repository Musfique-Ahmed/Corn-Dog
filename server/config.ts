import 'dotenv/config';
import fs from 'fs';
import path from 'path';

/**
 * Find the project root by walking up until we find package.json.
 */
function findProjectRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

const projectRoot = findProjectRoot(__dirname);

function num(name: string, def: number): number {
  const raw = process.env[name];
  if (!raw) return def;
  const n = Number(raw);
  return Number.isFinite(n) ? n : def;
}

function str(name: string, def?: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (def === undefined) throw new Error(`Missing required env: ${name}`);
    return def;
  }
  return v;
}

/**
 * The log levels, from most verbose to least.
 */
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * F2-T8 — the log level, from the environment.
 *
 * An unrecognised value falls back to `info` rather than being
 * rejected: a typo in a deployment's environment should not stop the
 * server from starting, but it should not silently silence the logs
 * either.
 */
function logLevelFromEnv(): LogLevel {
  const raw = (process.env.LOG_LEVEL || '').toLowerCase();
  if ((LOG_LEVELS as readonly string[]).includes(raw)) return raw as LogLevel;
  return (process.env.NODE_ENV || 'development') === 'development'
    ? 'debug'
    : 'info';
}

/**
 * F2-T8 — whether the session cookie carries the `Secure` attribute.
 *
 * The default follows the environment: on in production, off in
 * development. The switch is `TRUSTCAL_COOKIE_SECURE`, and it is
 * honoured in both directions, so a deployment that terminates TLS
 * outside the application can turn it off deliberately.
 */
export function cookieSecureFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.TRUSTCAL_COOKIE_SECURE;
  if (raw !== undefined && raw !== '') {
    return raw.toLowerCase() === 'true';
  }
  return (env.NODE_ENV || 'development') === 'production';
}

/**
 * F2-T8 — the configuration a production deployment must supply.
 *
 * Each entry names the environment variable and says why it is needed.
 * The names are the same ones the configuration reads, so the message
 * a refused start prints can be copied into the deployment's
 * environment unchanged.
 */
export const REQUIRED_PRODUCTION_VARS: Array<{
  /** The environment variable the deployment must set. */
  name: string;
  /** Why the deployment needs it. */
  why: string;
}> = [
  {
    name: 'TRUSTCAL_COOKIE_SECRET',
    why:
      'the session cookie is signed with it; without it every restart ' +
      'invalidates every session, and a deployment with more than one ' +
      'instance would reject its own users',
  },
];

/**
 * The error thrown when a production configuration is incomplete.
 *
 * Carries the missing variables so the caller can report them all at
 * once, rather than making an operator fix one variable per restart.
 */
export class ProductionConfigError extends Error {
  /** The variables that are missing, in the order they are declared. */
  readonly missing: string[];

  constructor(missing: string[]) {
    super(
      `the production configuration is incomplete:\n` +
        missing.map((name) => `  - ${name} is not set`).join('\n') +
        `\nSet the variable(s) above and start again.`
    );
    this.name = 'ProductionConfigError';
    this.missing = missing;
  }
}

/**
 * F2-T8 — refuses to start a production deployment that is missing a
 * required variable.
 *
 * **Why this is a refusal and not a warning.** The session cookie is
 * signed with `TRUSTCAL_COOKIE_SECRET`. When it is unset, the server
 * generates one at startup and keeps it in memory. That is a
 * reasonable development convenience and a production defect:
 *
 *   - Every restart invalidates every session, so users are logged out
 *     whenever the process is replaced.
 *   - Two instances behind a load balancer sign with different secrets,
 *     so a cookie issued by one is rejected by the other, and the
 *     user appears to be logged out at random.
 *
 * A deployment that cannot start is a better outcome than one that
 * starts and silently breaks its sessions. The refusal names the
 * variable, because a message that says only "configuration error"
 * sends an operator looking in the wrong place.
 *
 * A development configuration is not checked: the whole point of the
 * in-memory fallback is that a developer can `npm run dev` with no
 * `.env` at all.
 *
 * @throws ProductionConfigError when a production configuration is
 *   missing a required variable.
 */
export function assertProductionConfig(
  env: NodeJS.ProcessEnv = process.env
): void {
  const environment = env.NODE_ENV || 'development';
  if (environment !== 'production') return;

  const missing = REQUIRED_PRODUCTION_VARS.filter(
    (entry) => !env[entry.name] || env[entry.name] === ''
  ).map((entry) => entry.name);

  if (missing.length > 0) {
    const error = new ProductionConfigError(missing);
    // The reasons are appended so the operator learns *why* each
    // variable is needed, not only that it is absent.
    error.message +=
      '\n' +
      REQUIRED_PRODUCTION_VARS.filter((entry) => missing.includes(entry.name))
        .map((entry) => `  ${entry.name}: ${entry.why}`)
        .join('\n');
    throw error;
  }
}

/**
 * The default shutdown grace period, in milliseconds.
 */
export const DEFAULT_SHUTDOWN_GRACE_PERIOD_MS = 10_000;

/**
 * The largest grace period the server will accept.
 *
 * A bound longer than this is an orchestrator's `SIGKILL` timer rather
 * than a grace period: the process would be killed long before it could
 * exit on its own.
 */
export const MAX_SHUTDOWN_GRACE_PERIOD_MS = 300_000;

/**
 * F3-T3 — clamps the configured shutdown grace period.
 *
 * The value is clamped to at least 1 ms — a bound of zero would exit
 * before the drain could start — and to at most five minutes. A value
 * that is not a number at all falls back to the default rather than
 * being rejected: a typo in a deployment's environment should not stop
 * the server from starting.
 *
 * Exported so a test can assert against the same rule the server
 * applies rather than a copy of it.
 *
 * @param raw the configured value, as a string or a number.
 * @returns the clamped grace period in milliseconds.
 */
export function clampShutdownGracePeriodMs(raw: string | number | undefined): number {
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  if (raw === undefined || !Number.isFinite(parsed)) {
    return DEFAULT_SHUTDOWN_GRACE_PERIOD_MS;
  }
  return Math.min(
    MAX_SHUTDOWN_GRACE_PERIOD_MS,
    Math.max(1, Math.floor(parsed))
  );
}

/**
 * F3-T12 — the kinds of value `TRUST_PROXY` may take.
 *
 * Express's `trust proxy` setting decides which value of
 * `X-Forwarded-For` the server believes. It is one of the few
 * settings where a wrong value is a security defect rather than a
 * misconfiguration:
 *
 *   - `false` — trust nothing. `req.ip` is the socket's address, so
 *     behind a proxy every caller shares the proxy's address. The
 *     rate limiter's address-keyed fallback then puts all of them in
 *     one bucket, and one client's burst refuses everyone.
 *   - `1` (a number) — trust exactly one hop: the right answer when
 *     exactly one reverse proxy sits in front of the server.
 *   - `true` — trust every hop. **Wrong whenever the server is
 *     reachable directly**, because a client can then send its own
 *     `X-Forwarded-For` and choose the address the server records and
 *     the rate limiter counts against.
 *   - a subnet, a list of subnets, or `loopback` — trust only the
 *     proxies that live there.
 *
 * The setting therefore accepts only the values whose meaning is
 * unambiguous, and falls back to the single-hop answer for anything
 * else rather than to `true`.
 *
 * **`true` is in the type even though the rule refuses to produce
 * it.** The type describes what the *setting* can hold; the rule
 * describes what the *server* will accept. Keeping `true` in the type
 * means the rule's own refusal is a decision rather than a
 * consequence of the type — and it means the refusal can be tested
 * directly, which a type that made it unrepresentable could not
 * allow.
 */
export type TrustProxySetting = false | true | number | string;

/**
 * The proxy-trust setting the server applies when none is configured.
 *
 * One hop. A deployment that terminates TLS at a single reverse proxy
 * — which is the deployment this project has — needs exactly this.
 */
export const DEFAULT_TRUST_PROXY: TrustProxySetting = 1;

/**
 * F3-T12 — reads the proxy-trust setting from the environment.
 *
 * The rules, in order:
 *
 *   - absent or empty → the single-hop default.
 *   - `false`, `off`, `no`, `0` → trust nothing.
 *   - a non-negative integer → trust that many hops.
 *   - `true`, `on`, `yes` → **refused**. Trusting every hop is only
 *     safe when the server cannot be reached directly, and the server
 *     cannot know that. The refusal falls back to the single-hop
 *     answer, which is the safe reading in both deployments.
 *   - anything else → taken as an Express trust expression (a
 *     subnet, a list, `loopback`), because Express itself defines
 *     what those mean and this function does not need to.
 *
 * Exported so a test can assert against the same rule the server
 * applies rather than a copy of it.
 *
 * @param raw the configured value.
 * @returns the setting to apply.
 */
export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  if (raw === undefined) return DEFAULT_TRUST_PROXY;
  const value = raw.trim();
  if (value === '') return DEFAULT_TRUST_PROXY;

  const lower = value.toLowerCase();
  if (lower === 'false' || lower === 'off' || lower === 'no') return false;
  if (lower === '0') return false;

  if (lower === 'true' || lower === 'on' || lower === 'yes') {
    // Refused. See the note above.
    return DEFAULT_TRUST_PROXY;
  }

  if (/^\d+$/.test(value)) return Number(value);

  return value;
}

/**
 * The model runtimes TrustCal can talk to.
 *
 * `ollama` and `lmstudio` are local; `puku` is a hosted API.
 */
export type AiBackend = 'ollama' | 'lmstudio' | 'puku';

/**
 * The runtimes that can produce embeddings.
 *
 * Puku is deliberately absent: no Puku embeddings endpoint has been
 * confirmed, so a vector produced by Puku cannot be compared with the
 * vectors already in the database. Embeddings therefore stay local, and
 * the chat backend no longer decides the embedding backend.
 */
export type EmbedBackend = 'ollama' | 'lmstudio';

/**
 * Which runtime reads images.
 *
 * `puku` sends the image to the Puku API. `local` reads it with the
 * local runtime's vision model (`moondream` under Ollama).
 *
 * The default follows the chat backend: a Puku deployment reads images
 * with Puku. The fallback to the local runtime is applied by the
 * provider when Puku rejects the image — see `server/ai/puku.ts`.
 */
export type VisionBackend = 'puku' | 'local';

/**
 * Parses `EMBED_BACKEND`.
 *
 * An unset value inherits the chat backend **only when that backend is
 * `lmstudio`** — because an LM Studio deployment was, before this
 * setting existed, embedding with LM Studio. Everything else defaults
 * to `ollama`.
 *
 * The asymmetry matters for compatibility: a deployment that was
 * running LM Studio for chat keeps embedding with LM Studio when
 * `EMBED_BACKEND` is unset, so its existing vectors stay comparable. A
 * deployment that was running Ollama is unaffected too, since Ollama is
 * the default either way.
 */
export function parseEmbedBackend(
  raw: string | undefined,
  chat: AiBackend
): EmbedBackend {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '') return chat === 'lmstudio' ? 'lmstudio' : 'ollama';
  if (value === 'ollama' || value === 'lmstudio') return value;
  throw new Error(
    `Unknown EMBED_BACKEND "${raw}". Supported values are "ollama" and "lmstudio".`
  );
}

/**
 * Parses `VISION_BACKEND`.
 *
 * An unset value follows the chat backend: a Puku deployment reads
 * images with Puku, and a local deployment reads them locally.
 */
export function parseVisionBackend(
  raw: string | undefined,
  chat: AiBackend
): VisionBackend {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '') return chat === 'puku' ? 'puku' : 'local';
  if (value === 'puku' || value === 'local') return value;
  throw new Error(
    `Unknown VISION_BACKEND "${raw}". Supported values are "puku" and "local".`
  );
}

/**
 * Parses `AI_BACKEND`.
 *
 * An unrecognised value is a startup failure, not a silent fallback.
 * The fallback would be the worse behaviour: a user who typed
 * `AI_BACKEND=lm-studio` would get Ollama instead, and would find out
 * only from the model they selected not being used — with nothing in
 * the output to explain why.
 *
 * An unset value means Ollama, which is the runtime the project shipped
 * with and the one the Docker Compose stack runs.
 */
export function parseAiBackend(raw: string | undefined): AiBackend {
  if (raw === undefined || raw.trim() === '') return 'ollama';
  const value = raw.trim().toLowerCase();
  if (value === 'ollama' || value === 'lmstudio' || value === 'puku') return value;
  throw new Error(
    `Unknown AI_BACKEND "${raw}". Supported values are "ollama", "lmstudio" and "puku".`
  );
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  projectRoot,
  server: {
    host: str('SERVER_HOST', '127.0.0.1'),
    port: num('SERVER_PORT', 4000),
    /**
     * F3-T3 — the grace period within which the process must exit after
     * a termination signal.
     *
     * A drain that is not bounded is a drain that never finishes: a
     * long-lived notification stream would keep the process alive
     * indefinitely, and the orchestrator would kill it anyway — so the
     * bound is what makes the shutdown deterministic rather than merely
     * attempted.
     *
     * Set `SHUTDOWN_GRACE_PERIOD_MS` to change it. The value is
     * clamped to at least 1 ms — a bound of zero would exit before the
     * drain could start — and to at most 5 minutes, because a bound
     * longer than that is an orchestrator's `SIGKILL` timer rather than
     * a grace period.
     */
    shutdownGracePeriodMs: clampShutdownGracePeriodMs(
      process.env.SHUTDOWN_GRACE_PERIOD_MS
    ),
    /**
     * F3-T12 — how many proxy hops the server believes.
     *
     * This decides what `req.ip` is, and `req.ip` is what the rate
     * limiter's address-keyed fallback counts against. Behind a proxy
     * with the wrong value, either every caller shares one bucket (so
     * one client's burst refuses everyone) or a client can forge its
     * own address (so the limiter can be evaded).
     *
     * `TRUST_PROXY` selects the value; see `parseTrustProxy` for the
     * rules and for why "trust everything" is refused.
     */
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  },
  database: {
    url: str(
      'DATABASE_URL',
      'postgresql://postgres:postgres@localhost:5433/trustcal'
    ),
    host: str('DATABASE_HOST', 'localhost'),
    port: num('DATABASE_PORT', 5433),
    user: str('DATABASE_USER', 'postgres'),
    password: str('DATABASE_PASSWORD', 'postgres'),
    name: str('DATABASE_NAME', 'trustcal'),
  },
  /**
   * The local model runtimes TrustCal can talk to.
   *
   * `backend` names the one that is active. The two runtimes are not
   * interchangeable at the wire level — Ollama speaks `/api/chat` with
   * its own request and response shapes, LM Studio speaks the
   * OpenAI-compatible `/v1/chat/completions` — so the choice is made
   * once, here, and the rest of the server asks for "the chat model"
   * rather than for a runtime by name.
   */
  ai: {
    /**
     * Which runtime serves the model calls.
     *
     * Set `AI_BACKEND` to `ollama` (the default) or `lmstudio`. An
     * unrecognised value is refused at startup rather than silently
     * falling back to Ollama — a typo that silently changed the
     * backend would be discovered by the user noticing that their
     * carefully chosen LM Studio model was not being used.
     */
    backend: parseAiBackend(process.env.AI_BACKEND),
    requestTimeoutMs: num('AI_TIMEOUT_MS', num('OLLAMA_TIMEOUT_MS', 60000)),
  },
  /**
   * Puku AI — the hosted backend.
   *
   * Puku speaks an Anthropic-compatible API at `/v1/messages`, with the
   * key in an `x-api-key` header and an `anthropic-version` header.
   *
   * **The key is a server-side secret.** It is read from the
   * environment only; it is never sent to the browser and never given a
   * `VITE_` prefix, because Vite inlines every `VITE_`-prefixed
   * variable into the client bundle.
   */
  puku: {
    baseUrl: str('PUKU_BASE_URL', 'https://api-cli.puku.sh/v1').replace(/\/+$/, ''),
    apiKey: process.env.PUKU_AI_API_KEY || '',
    chatModel: str('PUKU_CHAT_MODEL', 'puku-ai-2.8'),
    visionModel: str('PUKU_VISION_MODEL', 'puku-ai-2.8'),
    requestTimeoutMs: num('PUKU_TIMEOUT_MS', 60000),
  },
  /**
   * Which runtime produces the embeddings.
   *
   * Separate from the chat backend because a vector is only comparable
   * with vectors from the same model, and no Puku embeddings endpoint
   * has been confirmed. A Puku deployment therefore embeds locally.
   */
  get embedBackend(): EmbedBackend {
    return parseEmbedBackend(process.env.EMBED_BACKEND, this.ai.backend);
  },
  /**
   * Which runtime reads images.
   *
   * Separate from the chat backend so a deployment can read images
   * locally while chatting with Puku — the fallback path in
   * `server/ai/puku.ts` relies on the local vision model being
   * configured even when Puku is the chat backend.
   */
  get visionBackend(): VisionBackend {
    return parseVisionBackend(process.env.VISION_BACKEND, this.ai.backend);
  },
  ollama: {
    baseUrl: str('OLLAMA_BASE_URL', 'http://localhost:11434').replace(/\/+$/, ''),
    chatModel: str('OLLAMA_CHAT_MODEL', 'qwen3:8b'),
    visionModel: str('OLLAMA_VISION_MODEL', 'moondream:latest'),
    embedModel: process.env.OLLAMA_EMBED_MODEL || '',
    requestTimeoutMs: num('OLLAMA_TIMEOUT_MS', 60000),
  },
  /**
   * LM Studio — the local server started from LM Studio's Developer tab
   * (`lms server start`).
   *
   * LM Studio exposes an OpenAI-compatible API, so these are the
   * OpenAI-shaped settings: a base URL that ends in `/v1`, and model
   * identifiers as LM Studio reports them.
   */
  lmstudio: {
    baseUrl: str('LMSTUDIO_BASE_URL', 'http://localhost:1234/v1').replace(/\/+$/, ''),
    chatModel: str('LMSTUDIO_CHAT_MODEL', ''),
    visionModel: str('LMSTUDIO_VISION_MODEL', ''),
    embedModel: process.env.LMSTUDIO_EMBED_MODEL || '',
    /**
     * Two optional settings for a hosted OpenAI-compatible service. Neither
     * is sent when unset, because a local server may refuse them.
     *
     * `embedDimensions` asks for shorter vectors, which take less space in
     * the database. `reasoningEffort` limits how much of the answer's token
     * allowance a reasoning model may spend on thinking.
     */
    embedDimensions: num('LMSTUDIO_EMBED_DIMENSIONS', 0),
    reasoningEffort: process.env.LMSTUDIO_REASONING_EFFORT || '',
    /**
     * LM Studio's server requires no authentication by default, but it
     * can be configured to. When a key is set it is sent as a bearer
     * token; when it is empty no `Authorization` header is sent at all,
     * because sending `Bearer ` with an empty token is rejected by some
     * servers that would otherwise accept an unauthenticated request.
     */
    apiKey: process.env.LMSTUDIO_API_KEY || '',
    requestTimeoutMs: num('LMSTUDIO_TIMEOUT_MS', 60000),
  },
  /**
   * The chat model the **active** runtime uses.
   *
   * Every part of the server that has to name the chat model — the
   * generation metadata attached to an answer, the health report, the
   * admin console — reads it from here rather than from
   * `config.ollama.chatModel`. A hardcoded Ollama model name in a
   * message that is supposed to describe the running system would name
   * a model that is not answering.
   */
  get chatModel(): string {
    if (this.ai.backend === 'puku') return this.puku.chatModel;
    return this.ai.backend === 'lmstudio'
      ? this.lmstudio.chatModel
      : this.ollama.chatModel;
  },
  /** The vision model the active runtime uses. */
  get visionModel(): string {
    if (this.ai.backend === 'puku') return this.puku.visionModel;
    return this.ai.backend === 'lmstudio'
      ? this.lmstudio.visionModel
      : this.ollama.visionModel;
  },
  /**
   * The embedding model the active **embedding** runtime uses.
   *
   * It follows `embedBackend`, not the chat backend: a Puku deployment
   * embeds with the local runtime, so the model reported here is the
   * local one — the model that actually produced the stored vectors.
   */
  get embedModel(): string {
    return this.embedBackend === 'lmstudio'
      ? this.lmstudio.embedModel
      : this.ollama.embedModel;
  },
  /** The base URL of the active runtime. */
  get runtimeBaseUrl(): string {
    if (this.ai.backend === 'puku') return this.puku.baseUrl;
    return this.ai.backend === 'lmstudio'
      ? this.lmstudio.baseUrl
      : this.ollama.baseUrl;
  },
  /**
   * The active runtime's name, for display.
   *
   * "LM Studio" rather than "lmstudio" — this string is shown to a
   * person, not parsed by a program.
   */
  get runtimeLabel(): string {
    if (this.ai.backend === 'puku') return 'Puku AI';
    return this.ai.backend === 'lmstudio' ? 'LM Studio' : 'Ollama';
  },
  storage: {
    root: path.resolve(projectRoot, str('STORAGE_PATH', './data')),
    maxUploadMb: num('MAX_UPLOAD_SIZE_MB', 50),
    /**
     * The cap on a pasted-text resource.
     *
     * The pasted-text endpoint carries its body as JSON, so it is
     * governed by `bodyLimitMb` — which is 2 MiB by default, because
     * that limit exists to refuse oversized *control* bodies. A paste
     * of notes is not a control body: refusing it at 2 MiB is
     * arbitrary, and the user gets "request body too large" with no
     * way to tell how much they pasted.
     *
     * This cap is separate, explicit, and reported back with the
     * number the user can compare against.
     *
     * Set `MAX_TEXT_SIZE_MB` to raise or lower it. It is clamped to at
     * least 1 MiB — a cap that small would refuse every legitimate
     * paste.
     */
    maxTextBytes: Math.max(1, num('MAX_TEXT_SIZE_MB', 25)) * 1024 * 1024,
  },
  /**
   * F2-T3 — the request body cap.
   *
   * A request body above this size is refused at the parser, before it
   * is buffered. The default is well below the upload allowance
   * (`storage.maxUploadMb`), because the upload path uses multipart and
   * is governed by multer's own `fileSize` limit; the JSON and
   * urlencoded parsers only ever carry small control bodies.
   *
   * Set `REQUEST_BODY_LIMIT_MB` to raise or lower it. The value is
   * clamped to at least 1 MiB — a cap that small would refuse every
   * legitimate request, which is a worse failure than a large one.
   */
  bodyLimitMb: Math.max(1, num('REQUEST_BODY_LIMIT_MB', 2)),
  client: {
    port: num('CLIENT_PORT', 5173),
    apiBase: process.env.VITE_API_BASE || '/api',
  },
  trustcal: {
    defaultUserEmail: str('TRUSTCAL_DEFAULT_USER_EMAIL', 'student@trustcal.local'),
    defaultUserName: str('TRUSTCAL_DEFAULT_USER_NAME', 'Medical Student'),
    defaultPracticingArea: str('TRUSTCAL_DEFAULT_REGION', 'bangladesh'),
  },
  tts: {
    enabled: (process.env.TTS_ENABLED ?? 'true').toLowerCase() !== 'false',
    baseUrl: (process.env.TTS_BASE_URL || 'http://localhost:8000').replace(/\/+$/, ''),
    model: process.env.TTS_MODEL || 'tts-1',
    voice: process.env.TTS_VOICE || 'alloy',
    timeoutMs: num('TTS_TIMEOUT_MS', 30_000),
    maxCacheMb: num('TTS_MAX_CACHE_MB', 256),
  },
  /**
   * Phase 6 — HMAC secret for the `tc_uid` session cookie. Optional;
   * server/auth/cookie.ts generates a process-lifetime fallback when
   * unset. Set this in any environment that should remember sessions
   * across restarts.
   *
   * F2-T8 — it is no longer optional in production. A production
   * configuration with no secret refuses to start, and the refusal
   * names the variable. See `assertProductionConfig`.
   */
  cookieSecret: process.env.TRUSTCAL_COOKIE_SECRET || '',
  /** Codes that make a new account a teacher or an admin. Empty turns it off. */
  teacherCode: (process.env.TRUSTCAL_TEACHER_CODE || '').trim(),
  adminCode: (process.env.TRUSTCAL_ADMIN_CODE || '').trim(),
  /**
   * F2-T8 — the `Secure` attribute on the session cookie.
   *
   * On by default in production: a production deployment terminates TLS,
   * and a cookie that can travel over plain HTTP can be stolen on a
   * network that is not the application's own.
   *
   * In development the default is off, because the local server speaks
   * `http://` and a `Secure` cookie is dropped by the browser — a
   * development install would silently lose its session on every
   * restart. Set `TRUSTCAL_COOKIE_SECURE=false` to turn it off in
   * production deliberately (a deployment that terminates TLS on the
   * application's behalf and re-originates over HTTP inside the trust
   * boundary), and `true` to turn it on in development.
   */
  cookieSecure: cookieSecureFromEnv(),
  /**
   * F2-T4 — the permitted origins.
   *
   * A comma-separated list of origins that may receive a credentialed
   * cross-origin response, and against which a state-changing request
   * is judged. An origin is scheme + host + port; the list is compared
   * exactly.
   *
   * The default is the two addresses a local development setup uses:
   * the Vite dev server and the application itself. A deployment sets
   * this to its own address. An empty list means "no cross-origin
   * access at all", which is the safe default when nothing is
   * configured.
   */
  allowedOrigins: (process.env.TRUSTCAL_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0),
  /**
   * F2-T8 — the log level.
   *
   * The lowest level that is written. `debug` is for development only;
   * in production it is the default that stays quiet, because a debug
   * log in production carries the request bodies the request log
   * intentionally omits.
   *
   * The order is `debug` < `info` < `warn` < `error`. Setting the
   * level to `warn` writes only warnings and errors; `error` writes
   * only errors.
   */
  logLevel: logLevelFromEnv(),
  /**
   * Phase 9 — when true, the dev-only persona picker routes stay reachable
   * (`GET /api/auth/personas`, `POST /api/auth/sign-in` by email only). In
   * production-style runs leave this off; real auth via /login + /sign-up
   * is the only path. Single-user fallback in currentUserMiddleware is
   * also gated on this flag.
   */
  enableDevAuth: (process.env.TRUSTCAL_ENABLE_DEV_AUTH ?? 'false').toLowerCase() === 'true',
};

export type Config = typeof config;
