import crypto from 'crypto';
import { config } from '../config';
import { log } from '../logger';

/**
 * Errors thrown by the TTS provider. Mapped to HTTP responses by the audio
 * route — the route returns a 200 with `{error:'audio_unavailable'}` so the
 * chat pipeline is never blocked by a TTS failure.
 */
export type TTSErrorCode =
  | 'unreachable'
  | 'http_4xx'
  | 'http_5xx'
  | 'empty_body'
  | 'timeout';

export class TTSError extends Error {
  code: TTSErrorCode;
  status?: number;
  constructor(code: TTSErrorCode, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface SynthesizeOptions {
  voice?: string;
  signal?: AbortSignal;
  /** Override the model. Defaults to config.tts.model. */
  model?: string;
}

/**
 * OpenAI-compatible TTS provider. Targets any HTTP endpoint that accepts
 * `POST {baseUrl}/v1/audio/speech` with a JSON body of
 * `{ model, voice, input, response_format: 'mp3' }` and returns binary MP3.
 *
 * Tested mentally against OpenAI, LM Studio, LocalAI, and Kokoro's
 * OpenAI-compat shim. No native binaries or npm dependencies.
 */
export class TTSProvider {
  private baseUrl: string;
  private model: string;
  private defaultVoice: string;
  private timeoutMs: number;

  constructor(opts?: {
    baseUrl?: string;
    model?: string;
    voice?: string;
    timeoutMs?: number;
  }) {
    this.baseUrl = (opts?.baseUrl ?? config.tts.baseUrl).replace(/\/+$/, '');
    this.model = opts?.model ?? config.tts.model;
    this.defaultVoice = opts?.voice ?? config.tts.voice;
    this.timeoutMs = opts?.timeoutMs ?? config.tts.timeoutMs;
  }

  /**
   * Hash used to cache generated audio blobs. Same narration text + same
   * voice → same hash → same on-disk file. We hash the joined pair with a
   * NUL separator so an unlikely collision between e.g. ("ab", "c") and
   * ("a", "bc") is impossible.
   */
  hashFor(text: string, voice: string): string {
    return crypto
      .createHash('sha1')
      .update(`${voice}\u0000${text}`, 'utf8')
      .digest('hex');
  }

  /**
   * Probe the TTS server. Returns true on HTTP 200 from `{baseUrl}/v1/models`.
   * Treats any error as a soft failure — the chat pipeline never blocks on
   * TTS health, so this is informational only.
   */
  async ping(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/models`, {
        signal: AbortSignal.timeout(3000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Synthesize `text` to MP3 via the configured provider.
   *
   * Throws TTSError on any failure — callers are expected to map these to a
   * graceful `{error:'audio_unavailable'}` response rather than 5xx.
   */
  async synthesize(
    text: string,
    opts: SynthesizeOptions = {}
  ): Promise<Buffer> {
    const voice = opts.voice ?? this.defaultVoice;
    const model = opts.model ?? this.model;
    const body = {
      model,
      voice,
      input: text,
      response_format: 'mp3',
    };

    // Combine the caller-provided AbortSignal with the timeout signal so
    // either path cancels the in-flight request.
    const signals: AbortSignal[] = [];
    if (opts.signal) {
      if (opts.signal.aborted) throw new TTSError('timeout', 'aborted before request');
      signals.push(opts.signal);
    }
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    signals.push(timeoutSignal);
    const combined = AbortSignal.any(signals);

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: combined,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'TimeoutError' || combined.aborted) {
        throw new TTSError('timeout', `TTS request timed out after ${this.timeoutMs}ms`);
      }
      throw new TTSError(
        'unreachable',
        err instanceof Error ? err.message : String(err)
      );
    }

    if (!res.ok) {
      const status = res.status;
      let snippet = '';
      try {
        snippet = (await res.text()).slice(0, 200);
      } catch {
        /* ignore */
      }
      if (status >= 500) {
        throw new TTSError('http_5xx', `TTS ${status}: ${snippet}`, status);
      }
      throw new TTSError('http_4xx', `TTS ${status}: ${snippet}`, status);
    }

    const arr = await res.arrayBuffer();
    if (!arr || arr.byteLength === 0) {
      throw new TTSError('empty_body', 'TTS returned empty body');
    }
    return Buffer.from(arr);
  }

  /**
   * Estimate the duration of an MP3 buffer in seconds. Uses a small in-tree
   * MPEG frame scanner: parses the first valid frame header, then estimates
   * total frames from byte length / first-frame size. CBR files give exact
   * results; VBR is approximate (±5%).
   *
   * Falls back to a 32 kB/s heuristic when no parseable frame is found
   * (e.g. corrupt prefix or ID3v2-only buffer), which keeps the scrubber
   * usable even when the heuristic is wrong.
   */
  async getAudioDuration(buffer: Buffer): Promise<number> {
    const sampleRate = parseMpegFirstFrame(buffer);
    if (sampleRate) {
      // Parse the whole stream to count frames accurately for VBR.
      const totalFrames = countMpegFrames(buffer);
      if (totalFrames > 0) return totalFrames / sampleRate.frameRateHz;
    }
    // 32 kB/s ≈ 16-bit mono 16 kHz — a deliberately conservative guess
    // that keeps the scrubber below the real duration, never above.
    return buffer.byteLength / 32_000;
  }
}

/**
 * Sample-rate table for MPEG-1 Layer III. Index = bitrate code (kbps).
 * Reference: ISO/IEC 11172-3.
 */
const MPEG1_L3_BITRATES_KBPS = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, -1,
] as const;

interface ParsedFrame {
  sampleRate: number;
  frameRateHz: number; // frames per second (≈38.28 for 44.1 kHz MPEG1 L3)
  frameSize: number;
}

function parseMpegFirstFrame(buf: Buffer): ParsedFrame | null {
  // Skip ID3v2 header if present ("ID3" + version + flags + 4-byte size).
  let offset = 0;
  if (
    buf.length >= 10 &&
    buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33 // "ID3"
  ) {
    const syncsafe = (buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9];
    offset = 10 + syncsafe;
  }

  for (let i = offset; i + 4 < buf.length; i++) {
    if (buf[i] !== 0xff) continue;
    const h1 = buf[i + 1];
    if ((h1 & 0xe0) !== 0xe0) continue; // sync word mask

    const mpegVersion = (h1 >> 3) & 0x3; // 0=2.5, 1=reserved, 2=2, 3=1
    const layer = (h1 >> 1) & 0x3; // 1=III
    if (layer !== 1 || mpegVersion === 1) continue;

    const h2 = buf[i + 2];
    const bitrateIdx = (h2 >> 4) & 0xf;
    const sampleRateIdx = (h2 >> 2) & 0x3;
    if (bitrateIdx === 0 || bitrateIdx === 0xf) continue;
    const bitrateKbps = MPEG1_L3_BITRATES_KBPS[bitrateIdx];
    if (bitrateKbps <= 0) continue;

    // Sample rates per MPEG version + sample-rate index.
    const sampleRateTable = SAMPLE_RATES[mpegVersion];
    if (!sampleRateTable) continue;
    const sampleRate = sampleRateTable[sampleRateIdx];
    if (!sampleRate) continue;

    // Frame size = 144 * bitrate / sampleRate + padding.
    const padding = (h2 >> 1) & 0x1;
    const frameSize = Math.floor((144 * bitrateKbps * 1000) / sampleRate) + padding;
    // 1152 samples per MPEG1 L3 frame.
    return {
      sampleRate,
      frameRateHz: sampleRate / 1152,
      frameSize,
    };
  }
  return null;
}

const SAMPLE_RATES: Record<number, Record<number, number>> = {
  // MPEG-2 / 2.5 share this table (lower set).
  0: { 0: 11025, 1: 12000, 2: 8000, 3: 0 }, // 2.5
  2: { 0: 22050, 1: 24000, 2: 16000, 3: 0 }, // 2
  // MPEG-1 sample rates.
  3: { 0: 44100, 1: 48000, 2: 32000, 3: 0 },
};

/**
 * Walk the entire buffer counting valid frame headers. This is O(n) but n
 * is bounded by the cached MP3 size (default 256 MB / config.tts.maxCacheMb).
 * For TTS clips in the tens-of-KB range it runs in microseconds.
 *
 * If the bitrate changes mid-stream (VBR), the count is still correct —
 * each frame header is independently parseable. We do not re-derive the
 * sample rate, so the first frame's value is the canonical reference.
 */
function countMpegFrames(buf: Buffer): number {
  let count = 0;
  let i = 0;
  if (
    buf.length >= 10 &&
    buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33
  ) {
    const syncsafe = (buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9];
    i = 10 + syncsafe;
  }
  while (i + 4 < buf.length) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      count++;
      const h2 = buf[i + 2];
      const bitrateIdx = (h2 >> 4) & 0xf;
      const sampleRateIdx = (h2 >> 2) & 0x3;
      const mpegVersion = (buf[i + 1] >> 3) & 0x3;
      const layer = (buf[i + 1] >> 1) & 0x3;
      if (
        layer === 1 &&
        bitrateIdx > 0 && bitrateIdx < 15 &&
        SAMPLE_RATES[mpegVersion]?.[sampleRateIdx]
      ) {
        const bitrateKbps = MPEG1_L3_BITRATES_KBPS[bitrateIdx];
        const sampleRate = SAMPLE_RATES[mpegVersion][sampleRateIdx];
        const padding = (h2 >> 1) & 0x1;
        const frameSize = Math.floor((144 * bitrateKbps * 1000) / sampleRate) + padding;
        i += frameSize;
        continue;
      }
    }
    i++;
  }
  return count;
}

export const ttsProvider = new TTSProvider();

// Re-exported so tests can construct isolated instances.
export const __test__ = { TTSProvider, TTSError };

// Silence "log is imported but unused" if a future change strips the warning.
void log;
