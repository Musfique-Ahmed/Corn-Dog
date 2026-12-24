import { query, withTransaction } from '../db/pool';
import { embed } from '../ai/ollama';
import { log } from '../logger';
import { lexicalHashVector } from '../utils/embeddingFallback';
import {
  LEXICAL_SPACE,
  cosineSimilarity,
} from '../utils/embeddingSpace';
import type {
  Chat,
  ChatMode,
  GuidelineRegion,
  Message,
  MessageRole,
  RetrievalResult,
  SourceAttribution,
  SourceUsed,
  UserPreferences,
} from '../../shared/types';

export async function listChats(userId: string): Promise<Chat[]> {
  return query<Chat>(
    `SELECT * FROM chats WHERE user_id = $1 ORDER BY updated_at DESC`,
    [userId]
  );
}

export async function getChat(chatId: string, userId: string): Promise<Chat | null> {
  const rows = await query<Chat>(
    `SELECT * FROM chats WHERE id = $1 AND user_id = $2`,
    [chatId, userId]
  );
  return rows[0] ?? null;
}

/**
 * The user's blank chat, if they have one: nothing written, nothing
 * attached, never renamed.
 */
const BLANK_CHAT = `
  SELECT c.id FROM chats c
   WHERE c.user_id = $1 AND c.title = 'New Chat'
     AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id)
     AND NOT EXISTS (SELECT 1 FROM chat_resources r WHERE r.chat_id = c.id)
   ORDER BY c.updated_at DESC
   LIMIT 1`;

/**
 * Opens a new chat, or the blank one the user already has.
 *
 * Opening the chat page or pressing "New chat" twice used to leave a trail
 * of empty chats. The lock makes two requests at the same moment agree on
 * one chat instead of each creating their own.
 */
export async function openBlankChat(
  userId: string,
  mode: ChatMode
): Promise<{ chat: Chat; created: boolean }> {
  return withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [userId]);
    const reused = await client.query<Chat>(
      `UPDATE chats SET mode = $2, updated_at = now() WHERE id = (${BLANK_CHAT}) RETURNING *`,
      [userId, mode]
    );
    if (reused.rows[0]) return { chat: reused.rows[0], created: false };
    const inserted = await client.query<Chat>(
      `INSERT INTO chats (user_id, title, mode) VALUES ($1, 'New Chat', $2) RETURNING *`,
      [userId, mode]
    );
    return { chat: inserted.rows[0], created: true };
  });
}

export async function createChat(
  userId: string,
  opts: { title?: string; mode?: ChatMode; folder_id?: string } = {}
): Promise<Chat> {
  const rows = await query<Chat>(
    `INSERT INTO chats (user_id, title, mode, folder_id)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [userId, opts.title ?? 'New Chat', opts.mode ?? 'study', opts.folder_id ?? null]
  );
  return rows[0];
}

export async function deleteChat(chatId: string, userId: string): Promise<boolean> {
  const result = await query(
    `DELETE FROM chats WHERE id = $1 AND user_id = $2`,
    [chatId, userId]
  );
  return result.length >= 0;
}

export async function renameChat(chatId: string, userId: string, title: string): Promise<Chat> {
  const rows = await query<Chat>(
    `UPDATE chats SET title = $1 WHERE id = $2 AND user_id = $3 RETURNING *`,
    [title.slice(0, 100), chatId, userId]
  );
  return rows[0];
}

export async function updateChatMode(chatId: string, userId: string, mode: ChatMode): Promise<Chat> {
  const rows = await query<Chat>(
    `UPDATE chats SET mode = $1 WHERE id = $2 AND user_id = $3 RETURNING *`,
    [mode, chatId, userId]
  );
  return rows[0];
}

export async function listMessages(chatId: string): Promise<Message[]> {
  return query<Message>(
    `SELECT * FROM messages WHERE chat_id = $1 ORDER BY created_at ASC`,
    [chatId]
  );
}

export async function addMessage(
  chatId: string,
  role: MessageRole,
  content: string,
  meta?: { confidence_score?: number; generation_meta?: unknown }
): Promise<Message> {
  const rows = await query<Message>(
    `INSERT INTO messages (chat_id, role, content, confidence_score, generation_meta)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [
      chatId,
      role,
      content,
      meta?.confidence_score ?? null,
      meta?.generation_meta ? JSON.stringify(meta.generation_meta) : null,
    ]
  );
  return rows[0];
}

export async function touchChat(chatId: string): Promise<void> {
  await query(
    `UPDATE chats SET updated_at = now() WHERE id = $1`,
    [chatId]
  );
}

// ---------------------------------------------------------------------------
// Chat <-> Resource scoping
// ---------------------------------------------------------------------------

export async function listChatResources(chatId: string): Promise<string[]> {
  const rows = await query<{ resource_id: string }>(
    `SELECT resource_id FROM chat_resources WHERE chat_id = $1`,
    [chatId]
  );
  return rows.map((r) => r.resource_id);
}

export async function setChatResources(chatId: string, resourceIds: string[]): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(`DELETE FROM chat_resources WHERE chat_id = $1`, [chatId]);
    for (const id of resourceIds) {
      await client.query(
        `INSERT INTO chat_resources (chat_id, resource_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [chatId, id]
      );
    }
  });
}

export async function addChatResource(chatId: string, resourceId: string): Promise<void> {
  await query(
    `INSERT INTO chat_resources (chat_id, resource_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [chatId, resourceId]
  );
}

export async function removeChatResource(chatId: string, resourceId: string): Promise<void> {
  await query(`DELETE FROM chat_resources WHERE chat_id = $1 AND resource_id = $2`, [
    chatId,
    resourceId,
  ]);
}

// ---------------------------------------------------------------------------
// Retrieval (RAG)
// ---------------------------------------------------------------------------

/**
 * Retrieve top-K relevant chunks for a query, constrained to the resources
 * attached to a chat AND owned by the calling user. Uses cosine similarity
 * over embeddings stored as arrays.
 *
 * The owner predicate is not optional. A chat's attached-resource list is
 * the set of resources the owner chose; without `r.user_id = $2` a chunk
 * from a resource someone else owns would reach the answer as soon as the
 * two resources were attached to the same chat — which the chat-resource
 * routes previously permitted.
 *
 * When `region` is set, retrieval reorders so that chunks whose parent resource
 * matches the requested region come first (preserving their similarity score),
 * followed by un-regioned resources, then other-region resources. This is a
 * soft preference: we never drop cross-region evidence, we just demote it. The
 * downstream prompt also tells the model which region is preferred so it can
 * weight evidence accordingly.
 */
export async function retrieveRelevantChunks(
  queryText: string,
  chatId: string,
  userId: string,
  k = 6,
  region?: GuidelineRegion | null
): Promise<RetrievalResult[]> {
  const q = await embedQuery(queryText);

  // Pull candidate chunks from this chat's resources with embeddings present,
  // keeping only chunks whose parent resource belongs to the caller.
  const candidates = await query<{
    id: string;
    resource_id: string;
    content: string;
    page_number: number | null;
    section: string | null;
    page_label: string | null;
    source_start: number | null;
    source_end: number | null;
    seek_seconds: number | null;
    duration_seconds: number | null;
    embedding: number[] | null;
    embedding_dim: number | null;
    embedding_model: string | null;
    guideline_region: GuidelineRegion | null;
  }>(
    `SELECT c.id, c.resource_id, c.content, c.page_number, c.section,
            c.page_label, c.source_start, c.source_end,
            c.seek_seconds, c.duration_seconds, c.embedding,
            c.embedding_dim, c.embedding_model,
            r.guideline_region
     FROM resource_chunks c
     JOIN chat_resources cr ON cr.resource_id = c.resource_id
     JOIN resources r ON r.id = c.resource_id
     WHERE cr.chat_id = $1 AND r.user_id = $2 AND c.embedding IS NOT NULL`,
    [chatId, userId]
  );

  if (candidates.length === 0) return [];

  const score = scorerFor(queryText, q, candidates);
  const scored = candidates.map((c) => ({
      chunk_id: c.id,
      resource_id: c.resource_id,
      content: c.content,
      page_number: c.page_number,
      section: c.section,
      page_label: c.page_label,
      source_start: c.source_start,
      source_end: c.source_end,
      seek_seconds: c.seek_seconds,
      duration_seconds: c.duration_seconds,
      score: score(c),
      guideline_region: c.guideline_region ?? null,
    }));

  return reorderByRegion(scored, region, k);
}

/**
 * Retrieve without chat scoping — used when no chat context is available,
 * e.g. for fallback or first-run scenarios.
 */
export async function retrieveRelevantChunksForResources(
  queryText: string,
  userId: string,
  resourceIds: string[],
  k = 6,
  region?: GuidelineRegion | null
): Promise<RetrievalResult[]> {
  if (resourceIds.length === 0) return [];
  const q = await embedQuery(queryText);

  const placeholders = resourceIds.map((_, i) => `$${i + 2}`).join(',');
  const candidates = await query<{
    id: string;
    resource_id: string;
    content: string;
    page_number: number | null;
    section: string | null;
    page_label: string | null;
    source_start: number | null;
    source_end: number | null;
    seek_seconds: number | null;
    duration_seconds: number | null;
    embedding: number[] | null;
    embedding_dim: number | null;
    embedding_model: string | null;
    guideline_region: GuidelineRegion | null;
  }>(
    `SELECT c.id, c.resource_id, c.content, c.page_number, c.section,
            c.page_label, c.source_start, c.source_end,
            c.seek_seconds, c.duration_seconds, c.embedding,
            c.embedding_dim, c.embedding_model,
            r.guideline_region
     FROM resource_chunks c
     JOIN resources r ON r.id = c.resource_id
     WHERE r.user_id = $1 AND r.id IN (${placeholders}) AND c.embedding IS NOT NULL`,
    [userId, ...resourceIds]
  );

  if (candidates.length === 0) return [];

  const score = scorerFor(queryText, q, candidates);
  const scored = candidates.map((c) => ({
      chunk_id: c.id,
      resource_id: c.resource_id,
      content: c.content,
      page_number: c.page_number,
      section: c.section,
      page_label: c.page_label,
      source_start: c.source_start,
      source_end: c.source_end,
      seek_seconds: c.seek_seconds,
      duration_seconds: c.duration_seconds,
      score: score(c),
      guideline_region: c.guideline_region ?? null,
    }));
  return reorderByRegion(scored, region, k);
}

/**
 * Stable re-ranker: same-region chunks first, then un-regioned (NULL),
 * then other-region chunks — each band keeps its internal similarity ordering.
 * When no region is requested, behaves as a plain top-K by score.
 */
function reorderByRegion(
  scored: RetrievalResult[],
  region: GuidelineRegion | null | undefined,
  k: number
): RetrievalResult[] {
  if (!region) {
    return [...scored].sort((a, b) => b.score - a.score).slice(0, k);
  }
  const band: Record<'same' | 'none' | 'other', RetrievalResult[]> = {
    same: [],
    none: [],
    other: [],
  };
  for (const r of scored) {
    if (r.guideline_region == null) band.none.push(r);
    else if (r.guideline_region === region) band.same.push(r);
    else band.other.push(r);
  }
  const order = [...band.same, ...band.none, ...band.other];
  return order.slice(0, k);
}

/**
 * Embeds a query, and reports the space the vector is in.
 *
 * The space is not a detail: a query vector can only be compared with
 * chunks in its own space. The retrieval path uses this to exclude
 * chunks that were embedded by a different model, rather than scoring
 * them against a partial overlap of their dimensions.
 */
async function embedQuery(text: string): Promise<{
  vector: number[];
  model: string;
  dim: number;
}> {
  try {
    const r = await embed.embedText(text);
    if (!r.embedding.length) {
      throw new Error('the embedding model returned an empty vector');
    }
    return { vector: r.embedding, model: r.model ?? 'unknown', dim: r.dim };
  } catch (err) {
    log.warn('embedding failed, falling back to lexical matcher', {
      err: err instanceof Error ? err.message : String(err),
    });
    const vector = lexicalHashVector(text);
    return { vector, model: LEXICAL_SPACE, dim: vector.length };
  }
}

/**
 * How to score these chunks against the query.
 *
 * Vectors from different models cannot be compared, and a chunk's vector may
 * come from another model than the query's: it was processed before its owner
 * added an AI key, or after they removed it. Such chunks used to be dropped,
 * so the document silently stopped being found.
 *
 * When every chunk shares the query's space, the vectors are compared. When
 * any does not, all of them are scored on their words instead, so that the
 * scores being ranked are always of one kind.
 */
function scorerFor<
  C extends {
    content: string;
    embedding: number[] | null;
    embedding_model: string | null;
    embedding_dim: number | null;
  },
>(
  queryText: string,
  q: { vector: number[]; model: string; dim: number },
  candidates: C[]
): (chunk: C) => number {
  const sameSpace = candidates.every((c) =>
    chunkComparableTo(c.embedding, c.embedding_model, c.embedding_dim, q)
  );
  if (sameSpace) return (c) => cosineSimilarity(q.vector, c.embedding ?? []);
  const words = lexicalHashVector(queryText);
  return (c) => cosineSimilarity(words, lexicalHashVector(c.content));
}

/**
 * Whether a stored chunk can be compared with a query vector.
 *
 * A chunk is comparable when its recorded space is the query's space and
 * its width matches. The width check is what catches the rows written
 * before the space was recorded — their width is known but their model
 * is not, so they are only comparable with a query of the same width,
 * and only when the query is itself in the fallback space.
 */
function chunkComparableTo(
  chunkEmbedding: number[] | null,
  chunkModel: string | null,
  chunkDim: number | null,
  q: { model: string; dim: number }
): boolean {
  if (!chunkEmbedding || !chunkEmbedding.length) return false;
  if (chunkDim !== null && chunkDim !== q.dim) return false;
  if (chunkModel) return chunkModel === q.model;
  // No recorded model: comparable only when the query is in the
  // fallback space, which is the only space the unrecorded rows can
  // have come from.
  return q.model === LEXICAL_SPACE;
}

// ---------------------------------------------------------------------------
// Source persistence
// ---------------------------------------------------------------------------

export async function recordSourcesUsed(
  messageId: string,
  sources: SourceAttribution[]
): Promise<void> {
  if (sources.length === 0) return;
  for (const s of sources) {
    await query(
      `INSERT INTO sources_used
         (message_id, resource_id, chunk_id, relevance_score, excerpt,
          page_number, section, page_label, seek_seconds, duration_seconds,
          source_kind, used_in_answer)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE)`,
      [
        messageId,
        s.resource_id,
        s.chunk_id,
        s.relevance_score,
        s.excerpt.slice(0, 1000),
        s.page_number ?? null,
        s.section ?? null,
        s.page_label ?? null,
        s.seek_seconds ?? null,
        s.duration_seconds ?? null,
        // F4-T4 — the kind is recorded with the attribution. A record
        // written without one is a direct quote: that is what the
        // pipeline produced before the kind existed.
        s.source_kind ?? 'direct',
      ]
    );
  }
}

export async function listSourcesForMessage(messageId: string): Promise<SourceAttribution[]> {
  const rows = await query<
    SourceUsed & { name: string; type: string }
  >(
    `SELECT s.*, r.name, r.type
     FROM sources_used s
     JOIN resources r ON r.id = s.resource_id
     WHERE s.message_id = $1
     ORDER BY s.relevance_score DESC`,
    [messageId]
  );
  return rows.map((r) => ({
    resource_id: r.resource_id,
    resource_name: r.name,
    resource_type: r.type as SourceAttribution['resource_type'],
    chunk_id: r.chunk_id,
    page_number: r.page_number,
    section: r.section,
    page_label: r.page_label,
    seek_seconds: r.seek_seconds,
    duration_seconds: r.duration_seconds,
    excerpt: r.excerpt,
    relevance_score: r.relevance_score,
    // F4-T4 — the kind comes back with the attribution. A row
    // written before the column existed reads as `direct`, which is
    // what it was.
    source_kind: (r.source_kind ?? 'direct') as SourceAttribution['source_kind'],
  }));
}

/**
 * Increment usage_count on resources that contributed to an answer.
 */
export async function bumpResourceUsage(resourceIds: string[]): Promise<void> {
  if (resourceIds.length === 0) return;
  const placeholders = resourceIds.map((_, i) => `$${i + 1}`).join(',');
  await query(
    `UPDATE resources SET usage_count = usage_count + 1 WHERE id IN (${placeholders})`,
    resourceIds
  );
}

/**
 * Returns the chat's RAG-controlled preferences for system prompt building.
 */
export function buildSystemPromptArgs(prefs: UserPreferences): string {
  const lines: string[] = [];
  lines.push(`Study level: ${prefs.study_level}`);
  lines.push(`Response style: ${prefs.response_style}`);
  lines.push(`Language: ${prefs.language}`);
  lines.push(`Medical terminology: ${prefs.medical_terminology}`);
  return lines.join(' | ');
}
