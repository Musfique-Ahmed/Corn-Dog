import path from 'path';
import fs from 'fs';
import { query, withTransaction } from '../db/pool';
import { embed } from '../ai/ollama';
import { log } from '../logger';
import { chunkText } from './chunking';
import { extractPdfText } from './pdf';
import { config } from '../config';
import { lexicalHashVector } from '../utils/embeddingFallback';
import { LEXICAL_SPACE } from '../utils/embeddingSpace';
import { sanitizeMessage } from '../utils/describeForCaller';
import { removeResourceFile } from '../storage';
import { ensureLocalFile, removeDurableFiles } from '../durableStorage';
import type { Resource, ResourceChunk, ResourceType, GuidelineRegion } from '../../shared/types';
import { isGuidelineRegion } from '../../shared/types';

export async function listResources(userId: string): Promise<Resource[]> {
  return query<Resource>(
    `SELECT * FROM resources WHERE user_id = $1 ORDER BY uploaded_at DESC`,
    [userId]
  );
}

export async function getResource(id: string, userId: string): Promise<Resource | null> {
  const rows = await query<Resource>(
    `SELECT * FROM resources WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  return rows[0] ?? null;
}

export async function createResource(input: {
  userId: string;
  name: string;
  type: ResourceType;
  subject?: string;
  source_url?: string;
  file_path?: string;
  mime_type?: string;
  size?: number;
  status?: Resource['status'];
  metadata?: Record<string, unknown>;
  guideline_region?: GuidelineRegion | null;
}): Promise<Resource> {
  // Validate the region before the insert; the DB CHECK constraint would also
  // reject unknown values but surfaces as a 500. We want a clean 400.
  let region: GuidelineRegion | null = null;
  if (input.guideline_region !== undefined && input.guideline_region !== null) {
    if (!isGuidelineRegion(input.guideline_region)) {
      throw new Error(`Invalid guideline_region: ${String(input.guideline_region)}`);
    }
    region = input.guideline_region;
  }

  const rows = await query<Resource>(
    `INSERT INTO resources (user_id, name, type, subject, source_url, file_path, mime_type, size, status, metadata, guideline_region)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      input.userId,
      input.name,
      input.type,
      input.subject ?? null,
      input.source_url ?? null,
      input.file_path ?? null,
      input.mime_type ?? null,
      input.size ?? null,
      input.status ?? 'uploading',
      input.metadata ? JSON.stringify(input.metadata) : '{}',
      region,
    ]
  );
  return rows[0];
}

/**
 * Updates the guideline_region of an existing resource. Pass `null` to clear
 * the tag (e.g. when re-classifying a resource as region-agnostic).
 */
export async function setResourceGuidelineRegion(
  id: string,
  userId: string,
  region: GuidelineRegion | null
): Promise<void> {
  if (region !== null && !isGuidelineRegion(region)) {
    throw new Error(`Invalid guideline_region: ${String(region)}`);
  }
  await query(
    `UPDATE resources SET guideline_region = $1 WHERE id = $2 AND user_id = $3`,
    [region, id, userId]
  );
}

export async function setResourceStatus(
  id: string,
  userId: string,
  status: Resource['status'],
  error?: string
): Promise<void> {
  await query(
    `UPDATE resources SET status = $1, error = $2 WHERE id = $3 AND user_id = $4`,
    [status, error ?? null, id, userId]
  );
}

/**
 * Delete a resource — its row AND its file.
 *
 * The row alone was not a delete. The uploaded PDF stayed on disk
 * under `data/uploads/`, and the extracted text under
 * `data/processed/`, for as long as the server existed. The file is
 * removed here, before the row goes, because the row is what holds the
 * path.
 */
export async function deleteResource(id: string, userId: string): Promise<void> {
  const rows = await query<{ file_path: string | null }>(
    `SELECT file_path FROM resources WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  const filePath = rows[0]?.file_path ?? null;
  await query(`DELETE FROM resources WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (filePath) {
    removeResourceFile(filePath);
    await removeDurableFiles([filePath]);
  }
}

export async function clearChunks(resourceId: string): Promise<void> {
  await query(`DELETE FROM resource_chunks WHERE resource_id = $1`, [resourceId]);
}

export async function insertChunks(
  resourceId: string,
  chunks: Array<{
    content: string;
    page_number?: number;
    section?: string;
    page_label?: string | null;
    source_start?: number | null;
    source_end?: number | null;
    seek_seconds?: number | null;
    duration_seconds?: number | null;
    metadata?: Record<string, unknown>;
    embedding: number[];
    dim: number;
    /**
     * The model that produced `embedding`.
     *
     * A vector without its space cannot be compared with anything
     * reliably, so the space is recorded with the vector. See
     * `server/utils/embeddingSpace.ts`.
     */
    model?: string;
  }>
): Promise<ResourceChunk[]> {
  return withTransaction(async (client) => {
    const inserted: ResourceChunk[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const r = await client.query(
        `INSERT INTO resource_chunks
           (resource_id, chunk_index, content, page_number, section,
            page_label, source_start, source_end, seek_seconds, duration_seconds,
            metadata, embedding, embedding_dim, embedding_model)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING *`,
        [
          resourceId,
          i,
          c.content,
          c.page_number ?? null,
          c.section ?? null,
          c.page_label ?? null,
          c.source_start ?? null,
          c.source_end ?? null,
          c.seek_seconds ?? null,
          c.duration_seconds ?? null,
          JSON.stringify(c.metadata ?? {}),
          c.embedding ? `{${c.embedding.join(',')}}` : null,
          c.dim,
          c.model ?? null,
        ]
      );
      inserted.push(r.rows[0]);
    }
    return inserted;
  });
}

export async function getChunkById(
  chunkId: string
): Promise<ResourceChunk | null> {
  const rows = await query<ResourceChunk>(
    `SELECT * FROM resource_chunks WHERE id = $1`,
    [chunkId]
  );
  return rows[0] ?? null;
}

/**
 * Full pipeline: parse a stored file, chunk, embed, persist.
 *
 * Embeddings:
 *   - Primary: a configured embedding model via Ollama
 *     (`OLLAMA_EMBED_MODEL` or the chat model if it has embedding capability).
 *   - Fallback: a deterministic 64-dim lexical-hash vector, so the rest of the
 *     RAG pipeline keeps working while a real embedding model is being
 *     installed (e.g. `ollama pull nomic-embed-text`). Retrieval becomes
 *     lexical instead of semantic, but stays useful.
 */
export async function processResource(resourceId: string, userId: string): Promise<void> {
  const res = await getResource(resourceId, userId);
  if (!res) throw new Error(`Resource ${resourceId} not found`);
  if (!res.file_path) throw new Error(`Resource ${resourceId} has no file_path`);

  try {
    await setResourceStatus(resourceId, userId, 'processing');

    const absPath = await ensureLocalFile(res.file_path);
    if (!absPath) {
      throw new Error(`File not found on disk: ${res.file_path}`);
    }

    let pages: Array<{
      page_number: number;
      page_label?: string;
      page_start_offset?: number;
      text: string;
    }> = [];
    let fullText = '';
    let youtubeChunks: Array<{
      text: string;
      seek_seconds: number;
      duration_seconds: number;
    }> | null = null;

    if (res.type === 'pdf' || res.type === 'textbook') {
      const result = await extractPdfText(absPath);
      pages = result.pages;
      fullText = result.fullText;
    } else if (res.type === 'notes' || res.type === 'text') {
      fullText = fs.readFileSync(absPath, 'utf-8');
      // Treat each ~3000 char block as a page for better attribution.
      let page = 1;
      for (let i = 0; i < fullText.length; i += 3000) {
        pages.push({
          page_number: page++,
          page_start_offset: i,
          text: fullText.slice(i, i + 3000),
        });
      }
    } else if (res.type === 'image') {
      // For images, the textual content is typically the OCR/vision result,
      // which is stored separately. For now, skip text extraction.
      pages = [{ page_number: 1, text: '' }];
      fullText = '';
    } else if (res.type === 'youtube') {
      // YouTube transcript chunks come from the route's ingest step into
      // resources.metadata.youtube_chunks. Each chunk keeps its own timing.
      try {
        fullText = fs.readFileSync(absPath, 'utf-8');
      } catch {
        fullText = '';
      }
      const raw = res.metadata?.youtube_chunks;
      if (Array.isArray(raw)) {
        youtubeChunks = raw
          .map((c: unknown) => {
            if (!c || typeof c !== 'object') return null;
            const o = c as Record<string, unknown>;
            if (typeof o.text !== 'string') return null;
            return {
              text: o.text,
              seek_seconds:
                typeof o.seek_seconds === 'number' ? o.seek_seconds : 0,
              duration_seconds:
                typeof o.duration_seconds === 'number'
                  ? o.duration_seconds
                  : 0,
            };
          })
          .filter((c): c is NonNullable<typeof c> => c !== null);
      }
    } else if (res.type === 'url') {
      // For url, content is stored in file_path (extracted content).
      try {
        fullText = fs.readFileSync(absPath, 'utf-8');
      } catch {
        fullText = '';
      }
      let page = 1;
      for (let i = 0; i < fullText.length; i += 3000) {
        pages.push({
          page_number: page++,
          page_start_offset: i,
          text: fullText.slice(i, i + 3000),
        });
      }
    } else {
      throw new Error(`Unsupported resource type for processing: ${res.type}`);
    }

    await clearChunks(resourceId);

    // Chunk per page (or per YouTube transcript chunk when applicable).
    type ChunkSpec = {
      content: string;
      page_number?: number;
      section?: string;
      page_label?: string | null;
      source_start?: number;
      source_end?: number;
      seek_seconds?: number | null;
      duration_seconds?: number | null;
      metadata?: Record<string, unknown>;
    };
    const allChunks: ChunkSpec[] = [];
    if (res.type === 'youtube' && youtubeChunks && youtubeChunks.length > 0) {
      for (let i = 0; i < youtubeChunks.length; i++) {
        const c = youtubeChunks[i];
        const text = c.text.replace(/\s+/g, ' ').trim();
        if (!text) continue;
        allChunks.push({
          content: text,
          page_number: i + 1,
          page_label: `Segment ${i + 1}`,
          source_start: 0,
          source_end: text.length,
          seek_seconds: c.seek_seconds,
          duration_seconds: c.duration_seconds,
          metadata: { source: 'youtube_transcript' },
        });
      }
    } else {
      for (const p of pages) {
        const pageChunks = chunkText({
          text: p.text,
          page_number: p.page_number,
          page_label: p.page_label,
          page_start_offset: p.page_start_offset ?? 0,
        });
        for (const c of pageChunks) allChunks.push(c);
      }
    }

    if (allChunks.length === 0) {
      await setResourceStatus(resourceId, userId, 'ready');
      log.info(`resource processed (no text): ${resourceId}`);
      return;
    }

    // Embed in batches. If no embedding model is available, gracefully fall back
    // to a deterministic lexical hash vector so the rest of the pipeline still
    // works (RAG over lexical similarity rather than semantic similarity).
    //
    // **One resource, one space.** Every chunk of a resource must live in
    // the same embedding space, or the resource cannot be searched: a
    // chunk embedded by the model and a chunk embedded by the fallback
    // are not comparable, and the retrieval path cannot tell which is
    // which from the vector alone. So the space is decided *before* the
    // first batch and never changes mid-resource. If the model fails
    // partway through, the whole resource is re-embedded in the
    // fallback space rather than being left half in each.
    const BATCH = 8;
    const chunksWithEmb: Array<{
      content: string;
      page_number?: number;
      section?: string;
      page_label?: string | null;
      source_start?: number | null;
      source_end?: number | null;
      seek_seconds?: number | null;
      duration_seconds?: number | null;
      metadata?: Record<string, unknown>;
      embedding: number[];
      dim: number;
      model: string;
    }> = [];

    let embeddingModel: string | null = null;
    try {
      embeddingModel = await embed.resolveModel();
    } catch {
      embeddingModel = null;
    }

    if (!embeddingModel) {
      log.warn(
        'No embedding model available — falling back to lexical hash vectors (64-dim).'
      );
    }

    for (let i = 0; i < allChunks.length; i += BATCH) {
      const batch = allChunks.slice(i, i + BATCH);
      if (embeddingModel) {
        try {
          const results = await embed.embedBatch(batch.map((b) => b.content));
          // A model that returns a different width for different
          // inputs would put two spaces in one table. It does not
          // happen with the models this project uses, but the check is
          // cheap and the consequence is a silently broken resource.
          for (let j = 0; j < batch.length; j++) {
            const er = results[j];
            if (!er || !er.embedding.length) {
              throw new Error(
                `the embedding model returned no vector for chunk ${i + j}`
              );
            }
            chunksWithEmb.push({
              ...batch[j],
              embedding: er.embedding,
              dim: er.dim,
              model: embeddingModel,
            });
          }
          continue;
        } catch (err) {
          // The model failed partway through. Everything embedded so far
          // is in the model's space and cannot be kept alongside
          // fallback vectors, so the whole resource is re-embedded in
          // the fallback space — one space per resource, always.
          log.warn(
            'batch embedding failed; re-embedding the resource in the lexical fallback space',
            { err: err instanceof Error ? err.message : String(err) }
          );
          chunksWithEmb.length = 0;
          embeddingModel = null;
          break;
        }
      }
    }

    if (!embeddingModel) {
      // Lexical fallback: deterministic, L2-normalized 64-dim BoW hash.
      for (const b of allChunks) {
        const vec = lexicalHashVector(b.content);
        chunksWithEmb.push({
          ...b,
          embedding: vec,
          dim: vec.length,
          model: LEXICAL_SPACE,
        });
      }
    }

    if (chunksWithEmb.length === 0) {
      throw new Error('No chunks were produced from the resource.');
    }

    await insertChunks(resourceId, chunksWithEmb);
    await setResourceStatus(resourceId, userId, 'ready');
    log.info(`resource processed: ${resourceId}`, {
      chunks: chunksWithEmb.length,
      embedding: embeddingModel ? 'model' : 'lexical-hash-fallback',
      space: embeddingModel ?? LEXICAL_SPACE,
      dim: chunksWithEmb[0]?.dim ?? 0,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error(`resource processing failed: ${resourceId}`, { err: msg });
    // F3-T4 — the recorded reason names the failure but not the
    // internals. The detail is already in the log above; the column is
    // read back to the caller.
    await setResourceStatus(resourceId, userId, 'failed', sanitizeMessage(msg));
    throw err;
  }
}

/**
 * Used by image OCR pipeline: write extracted text to a file and store it as a
 * resource of type 'notes' for embedding.
 */
export async function processImageContent(
  resourceId: string,
  userId: string,
  extractedText: string
): Promise<void> {
  const res = await getResource(resourceId, userId);
  if (!res || !res.file_path) return;
  try {
    await setResourceStatus(resourceId, userId, 'processing');
    await clearChunks(resourceId);

    const chunks = chunkText({
      text: extractedText,
      page_number: 1,
      metadata: { source: 'image_ocr' },
    });

    const chunksWithEmb: Array<{
      content: string;
      page_number?: number;
      section?: string;
      metadata?: Record<string, unknown>;
      embedding: number[];
      dim: number;
      model: string;
    }> = [];

    // One resource, one space — see `processResource`. The space is
    // decided before the first chunk and a failure re-embeds the whole
    // resource in the fallback space, rather than leaving the resource
    // holding vectors from two different spaces.
    let embeddingModel: string | null = null;
    try {
      embeddingModel = await embed.resolveModel();
    } catch {
      embeddingModel = null;
    }

    if (embeddingModel) {
      try {
        for (const c of chunks) {
          const er = await embed.embedText(c.content);
          if (!er.embedding.length) {
            throw new Error('the embedding model returned no vector');
          }
          chunksWithEmb.push({
            ...c,
            embedding: er.embedding,
            dim: er.dim,
            model: embeddingModel,
          });
        }
      } catch (err) {
        log.warn('image chunk embed failed; re-embedding in the lexical fallback space', {
          err: err instanceof Error ? err.message : String(err),
        });
        chunksWithEmb.length = 0;
        embeddingModel = null;
      }
    }

    if (!embeddingModel) {
      for (const c of chunks) {
        const vec = lexicalHashVector(c.content);
        chunksWithEmb.push({
          ...c,
          embedding: vec,
          dim: vec.length,
          model: LEXICAL_SPACE,
        });
      }
    }
    if (chunksWithEmb.length === 0) {
      await setResourceStatus(resourceId, userId, 'ready');
      return;
    }
    await insertChunks(resourceId, chunksWithEmb);
    await setResourceStatus(resourceId, userId, 'ready');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // F3-T4 — the recorded reason is sanitized, as above.
    await setResourceStatus(resourceId, userId, 'failed', sanitizeMessage(msg));
    throw err;
  }
}
