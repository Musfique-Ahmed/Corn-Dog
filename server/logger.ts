import { config, type LogLevel } from './config';

/**
 * F3-T5 — the log is machine readable.
 *
 * The logger used to write a human format:
 *
 *   `[INFO] 2026-01-01T00:00:00.000Z server listening {"port":3000}`
 *
 * A log aggregator has to parse that: the level is wrapped in
 * brackets and a colour escape, the timestamp is glued to the message
 * with a space, and the fields are a JSON fragment whose boundary is
 * guessed from the last `}`. Every one of those is a guess, and a
 * guess that fails silently loses the field that mattered.
 *
 * The format now is one JSON object per line:
 *
 *   `{"ts":"2026-01-01T00:00:00.000Z","level":"info","event":"server listening","port":3000}`
 *
 * A line is parsed with `JSON.parse` and nothing else. The fields are
 * the caller's own, at the top level, so a query for `request_id` finds
 * it without knowing where in the object it lives.
 */

type Level = LogLevel;

/**
 * The levels, from most verbose to least.
 */
const severity: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * The keys the logger owns.
 *
 * A caller's field cannot shadow one of them: the logger's own values
 * win, so `event` always names the event and `level` always names the
 * level, whatever a call site passes.
 */
const RESERVED_KEYS = new Set(['ts', 'level', 'event']);

/**
 * The level below which nothing is written.
 *
 * Read from the configuration on every call rather than captured once,
 * so a test that changes the level sees the change. The default is the
 * development behaviour the logger had before: the `debug` level is
 * written in development and quiet elsewhere.
 */
function threshold(): Level {
  const configured = (config as { logLevel?: Level }).logLevel;
  if (configured && severity[configured] !== undefined) return configured;
  return config.env === 'development' ? 'debug' : 'info';
}

function enabled(level: Level): boolean {
  return severity[level] >= severity[threshold()];
}

/**
 * The console method each level writes to.
 *
 * The mapping is kept so that a deployment's log collector, which
 * usually separates the streams by the file descriptor they land on,
 * still sees the levels where it expects them.
 */
function sink(level: Level): (line: string) => void {
  switch (level) {
    case 'debug':
      return (line) => console.debug(line);
    case 'info':
      return (line) => console.info(line);
    case 'warn':
      return (line) => console.warn(line);
    case 'error':
      return (line) => console.error(line);
  }
}

/**
 * Makes a value safe to place in a JSON document.
 *
 * The logger is called from the error handler, so a field that cannot
 * be serialized must not throw — a throw inside the logger would
 * replace the fault with the fault's own failure, and the original
 * would be lost. Anything that cannot be serialized becomes its own
 * description.
 */
function safeValue(value: unknown): unknown {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return value;
  if (kind === 'number') return Number.isFinite(value as number) ? value : String(value);
  if (kind === 'bigint') return String(value);
  if (kind === 'undefined' || kind === 'function' || kind === 'symbol') return undefined;
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => {
      const safe = safeValue(item);
      return safe === undefined ? null : safe;
    });
  }
  if (kind === 'object') {
    try {
      // `JSON.stringify` throws on a circular structure and drops a
      // `BigInt`; both are handled here rather than at the call site.
      return JSON.parse(JSON.stringify(value));
    } catch {
      return '[unserializable]';
    }
  }
  return String(value);
}

/**
 * Builds the record for one event.
 *
 * Exported so that a test can assert on the *shape* of the record
 * rather than on the text that came out of the console.
 */
export function buildRecord(
  level: Level,
  event: string,
  fields?: Record<string, unknown>,
  now: Date = new Date()
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    ts: now.toISOString(),
    level,
    event,
  };
  if (fields) {
    for (const [key, value] of Object.entries(fields)) {
      if (RESERVED_KEYS.has(key)) continue;
      const safe = safeValue(value);
      if (safe !== undefined) record[key] = safe;
    }
  }
  return record;
}

/**
 * Writes one event.
 *
 * The line is a single JSON object and nothing else — no prefix, no
 * trailing text — so a reader can split the stream on newlines and
 * parse each line.
 */
function write(level: Level, event: string, fields?: Record<string, unknown>): void {
  if (!enabled(level)) return;
  let line: string;
  try {
    line = JSON.stringify(buildRecord(level, event, fields));
  } catch {
    // `buildRecord` makes every value serializable, so this is
    // unreachable in practice. The fallback keeps the logger from
    // throwing, because a throw here would be thrown from the error
    // handler.
    line = JSON.stringify({ ts: new Date().toISOString(), level, event });
  }
  sink(level)(line);
}

export const log = {
  debug(event: string, fields?: Record<string, unknown>) {
    write('debug', event, fields);
  },
  info(event: string, fields?: Record<string, unknown>) {
    write('info', event, fields);
  },
  warn(event: string, fields?: Record<string, unknown>) {
    write('warn', event, fields);
  },
  error(event: string, fields?: Record<string, unknown>) {
    write('error', event, fields);
  },
};
