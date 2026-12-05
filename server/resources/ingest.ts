import { log } from '../logger';
import { fetchPublic, UnsafeUrlError } from './urlSafety';
import { isYouTubeVideoId } from '../../shared/types';

/**
 * Extracts the video id from a YouTube URL, or returns null when the URL
 * does not name a YouTube video or carries a malformed id.
 *
 * F4-T14 — the id used to be accepted as whatever the URL's `v` parameter
 * held. That value is interpolated into the watch-page URL this module
 * fetches and into the embed path the client builds, so `v=../../evil`
 * put an attacker-chosen path segment into both. The id is now held to
 * YouTube's own shape — eleven characters from `[A-Za-z0-9_-]` — so
 * every real video still works and nothing else does.
 *
 * The host is checked too: a URL on another site that happens to carry a
 * `v` parameter is not a YouTube video.
 */
export function parseYouTubeVideoId(videoUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(videoUrl);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  let id: string | null = null;
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    id = u.searchParams.get('v');
  } else if (host === 'youtu.be') {
    id = u.pathname.slice(1).split('/')[0] || null;
  }
  if (!id) return null;
  return isYouTubeVideoId(id) ? id : null;
}

/**
 * Decode a small set of HTML entities that YouTube's timedtext responses
 * emit in their UTF-8 payload.
 */
function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/**
 * One chunk of transcript text with timing metadata. Phase 3 produces these
 * (instead of one merged string) so each persisted chunk can carry its
 * own `seek_seconds` / `duration_seconds` — the Resource Viewer uses those
 * to jump the video to the right position.
 */
export interface TranscriptChunk {
  text: string;
  seek_seconds: number;
  duration_seconds: number;
}

/**
 * Fetch a YouTube video's transcript via the public timedtext endpoint.
 * Returns null when no transcript is available. Phase 3 returns an array of
 * timed chunks (paragraph-aligned), not a single merged string.
 */
export async function ingestYouTube(videoUrl: string): Promise<{
  title: string;
  chunks: TranscriptChunk[];
  url: string;
  videoId: string;
} | null> {
  const id = parseYouTubeVideoId(videoUrl);
  if (!id) return null;

  // Step 1: get video title from the watch page.
  let title = `YouTube ${id}`;
  try {
    const watchRes = await fetch(`https://www.youtube.com/watch?v=${id}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TrustCal/1.0)' },
      signal: AbortSignal.timeout(15000),
    });
    if (watchRes.ok) {
      const html = await watchRes.text();
      const m = html.match(/<title[^>]*>([^<]+)<\/title>/);
      if (m) title = decodeEntities(m[1].replace(/ - YouTube$/, '').trim());
    }
  } catch (err) {
    log.warn('yt watch page fetch failed', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // Step 2: try the timedtext endpoint with English captions.
  const chunks = await fetchTimedText(id, ['en', 'en-US', 'a.en']);
  return {
    title,
    chunks: chunks ?? [],
    url: videoUrl,
    videoId: id,
  };
}

interface TimedEvent {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Array<{ utf8?: string }>;
}

/**
 * Fetch timedtext for the first available language and group events into
 * paragraph-aligned chunks. Returns null if no language produced text.
 *
 * Grouping rules (intentionally simple — keeps the implementation obvious):
 *   * Skip events with empty/whitespace-only text.
 *   * Flush a chunk whenever a piece of text ends with `.`, `?`, `!`, or `…`
 *     OR we accumulate >= ~6 cues, whichever comes first.
 *   * Each chunk's `seek_seconds` is the first event's `tStartMs / 1000`.
 *   * Each chunk's `duration_seconds` is the last event's
 *     `(tStartMs + dDurationMs) / 1000`.
 */
async function fetchTimedText(
  videoId: string,
  langs: string[]
): Promise<TranscriptChunk[] | null> {
  for (const lang of langs) {
    try {
      const url = `https://www.youtube.com/api/timedtext?lang=${encodeURIComponent(lang)}&v=${videoId}&fmt=json3`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) continue;
      const data = (await res.json()) as { events?: TimedEvent[] };
      if (!data.events || data.events.length === 0) continue;
      const chunks = groupEventsIntoParagraphs(data.events);
      if (chunks.length > 0) return chunks;
    } catch {
      continue;
    }
  }
  return null;
}

const MAX_CUES_PER_CHUNK = 6;

/**
 * Internal grouping helper exposed for unit tests. Takes the JSON3 timedtext
 * events and returns paragraph-aligned transcript chunks with timing metadata.
 * Not part of the public API of the resource subsystem.
 */
export function groupEventsIntoParagraphs(events: TimedEvent[]): TranscriptChunk[] {
  const out: TranscriptChunk[] = [];
  let bufText = '';
  let bufStart: number | null = null;
  let bufEnd: number | null = null;
  let cuesInChunk = 0;

  const flush = () => {
    const text = bufText.replace(/\s+/g, ' ').trim();
    if (!text || bufStart === null || bufEnd === null) return;
    out.push({
      text,
      seek_seconds: bufStart / 1000,
      duration_seconds: bufEnd / 1000,
    });
  };

  for (const ev of events) {
    const cueText = (ev.segs ?? []).map((s) => s.utf8 ?? '').join('');
    const cleaned = decodeEntities(cueText).replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const start = ev.tStartMs ?? 0;
    const end = start + (ev.dDurationMs ?? 0);
    if (bufStart === null) bufStart = start;
    bufEnd = end;
    bufText += (bufText ? ' ' : '') + cleaned;
    cuesInChunk += 1;
    const endsSentence = /[.?!…]$/.test(cleaned);
    if (endsSentence || cuesInChunk >= MAX_CUES_PER_CHUNK) {
      flush();
      bufText = '';
      bufStart = null;
      bufEnd = null;
      cuesInChunk = 0;
    }
  }
  flush();
  return out;
}

/**
 * HTML-stripping fetch for plain URL resources.
 *
 * The fetch goes through the safety guard, which resolves the host,
 * refuses any address in a private range, follows redirects one hop at a
 * time with each hop checked, and caps the body while it streams. The
 * URL is never followed blind.
 */
export async function ingestUrl(url: string): Promise<{
  title: string;
  text: string;
  url: string;
} | null> {
  try {
    const res = await fetchPublic(url);
    const html = res.body;
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch
      ? decodeEntities(titleMatch[1].trim())
      : res.url;
    const text = stripHtml(html);
    if (!text.trim()) return null;
    return { title, text, url: res.url };
  } catch (err) {
    // A refused address is a security refusal, not a fetch failure. It
    // is logged with the address and the reason, so the refusal is
    // visible to the operator even though the caller sees the same
    // answer it sees for any unreachable site.
    if (err instanceof UnsafeUrlError) {
      log.warn('url ingest refused', {
        url,
        address: err.address,
        reason: err.reason,
      });
      return null;
    }
    log.warn('url ingest failed', {
      url,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Lightweight HTML stripper: drop scripts/styles, drop tags, collapse
 * whitespace. Sufficient for body-text extraction from arbitrary URLs.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--([\s\S]*?)-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
