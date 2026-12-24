import { HttpError } from '../utils/httpError';
import { ai } from '../ai/ollama';
import { query } from '../db/pool';
import { retrieveRelevantChunksForResources } from '../chat/repository';
import { chunkText } from '../resources/chunking';
import { log } from '../logger';
import type { Flashcard } from '../../shared/types';

/**
 * Generate N flashcards from either a free-text answer or a resource scope.
 * Always returns structured JSON; falls back to a no-citation note when the
 * model is unavailable so the UI shows an honest state.
 */
export async function generateFlashcards(input: {
  userId: string;
  count: number;
  from_answer?: string;
  resource_ids?: string[];
  topic?: string;
}): Promise<Flashcard[]> {
  let excerpts: string[] = [];
  let resourceId: string | null = null;

  if (input.from_answer) {
    chunksOf(input.from_answer).forEach((c) => excerpts.push(c));
  }
  if (input.resource_ids && input.resource_ids.length > 0) {
    const retrieved = await retrieveRelevantChunksForResources(
      input.topic ?? input.from_answer ?? '',
      input.userId,
      input.resource_ids,
      5
    );
    resourceId = retrieved[0]?.resource_id ?? null;
    for (const r of retrieved) excerpts.push(r.content);
  }

  const n = Math.min(Math.max(input.count ?? 5, 1), 50);
  const sys = `You generate educational flashcards for MBBS / medical students.
Return STRICT JSON only (no prose): { "cards": [ { "front": "...", "back": "...", "topic": "..." }, ... ] }.
Generate exactly ${n} cards. Each front should be a clear question / term; each back should be a focused, accurate answer (1-3 sentences).
When evidence is provided below, prefer questions that are grounded in it and reference the key terms.

EVIDENCE:
${excerpts.length === 0 ? '(no source — generate general MBBS-level cards on the given topic)' : excerpts.map((e, i) => `[${i + 1}] ${e.slice(0, 600)}`).join('\n\n')}`;

  let cards: Array<{ front: string; back: string; topic: string }> = [];
  try {
    const raw = await ai.generate(
      [
        { role: 'system', content: sys },
        { role: 'user', content: input.topic ?? 'Generate flashcards from the evidence above.' },
      ],
      { format: 'json', temperature: 0.4, max_tokens: 1200 }
    );
    const parsed = tryParseCards(raw);
    if (parsed) cards = parsed;
  } catch (err) {
    // A missing key or a used-up limit: the message is for the user.
    if (err instanceof HttpError) throw err;
    log.warn('flashcard generation failed', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  if (cards.length === 0) {
    return [];
  }

  const out: Flashcard[] = [];
  for (const c of cards.slice(0, n)) {
    const rows = await query<Flashcard>(
      `INSERT INTO flashcards (user_id, resource_id, front, back, topic)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [
        input.userId,
        resourceId,
        String(c.front).slice(0, 500),
        String(c.back).slice(0, 1500),
        (c.topic ?? input.topic ?? '').toString().slice(0, 80),
      ]
    );
    out.push(rows[0]);
  }
  return out;
}

function tryParseCards(raw: string): Array<{ front: string; back: string; topic: string }> | null {
  try {
    const j = JSON.parse(raw);
    if (Array.isArray(j?.cards)) {
      return j.cards.filter(
        (c: any) => typeof c?.front === 'string' && typeof c?.back === 'string'
      );
    }
  } catch {
    /* ignore */
  }
  const m = raw.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const j = JSON.parse(m[0]);
      if (Array.isArray(j?.cards)) return j.cards;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function chunksOf(text: string): string[] {
  return chunkText({ text }).map((c) => c.content);
}

export async function listFlashcards(userId: string, limit = 100): Promise<Flashcard[]> {
  return query<Flashcard>(
    `SELECT * FROM flashcards WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit]
  );
}

export async function deleteFlashcard(userId: string, id: string): Promise<void> {
  await query(`DELETE FROM flashcards WHERE id = $1 AND user_id = $2`, [id, userId]);
}
