import { ai } from '../ai/ollama';
import { describeRuntime } from '../ai/userKey';
import { config } from '../config';
import { log } from '../logger';
import {
  addMessage,
  bumpResourceUsage,
  listMessages,
  recordSourcesUsed,
  retrieveRelevantChunks,
  buildSystemPromptArgs,
} from './repository';
import { getPreferences, getPracticingArea } from '../users/repository';
import { recentTurns, searchText } from './history';
import { buildSystemPrompt } from './prompt';
import { calculateAnswerConfidence, extractSupportedClaims, classifySourceKind } from './confidence';
import type {
  ChatRequest,
  ChatStreamEvent,
  GenerationMeta,
  GenerationPlan,
  GuidelineRegion,
  SourceAttribution,
} from '../../shared/types';
import { isGuidelineRegion } from '../../shared/types';

/**
 * Runs a chat turn with RAG + streaming. Yields structured stream events.
 */
export async function* runChatTurn(args: {
  userId: string;
  request: ChatRequest;
  signal?: AbortSignal;
}): AsyncGenerator<ChatStreamEvent> {
  const { userId, request, signal } = args;
  const startTs = Date.now();

  const prefs = await getPreferences(userId);
  const retrievalStart = Date.now();

  // Resolve the effective guideline region: session override (validated) wins,
  // otherwise fall back to the user's permanent practicing_area, otherwise
  // null (no region preference). When null we skip RAG reordering entirely.
  const requestedRegion = request.guideline_region;
  const sessionRegion: GuidelineRegion | null =
    requestedRegion && isGuidelineRegion(requestedRegion)
      ? requestedRegion
      : null;
  const effectiveRegion: GuidelineRegion | null =
    sessionRegion ?? (await getPracticingArea(userId));

  // Determine which resources this chat will use.
  let resourceIds = request.resource_ids ?? [];
  if (resourceIds.length === 0) {
    const { listChatResources } = await import('./repository');
    resourceIds = await listChatResources(request.chat_id);
  }

  const history = recentTurns(await listMessages(request.chat_id));
  const retrieval = await retrieveRelevantChunks(
    searchText(request.message, history),
    request.chat_id,
    userId,
    6,
    effectiveRegion
  );
  const retrievalTime = Date.now() - retrievalStart;

  // Surface the disclosure banner only when regional guidance was actually
  // applied — either by reordering retrieval or by injecting the region into
  // the system prompt below. We never claim a region was applied when it
  // wasn't (e.g. when both override and practicing_area are null).
  const guidelineRegionApplied = effectiveRegion != null;

  // Build plan for the front-end stepper.
  const plan: GenerationPlan = {
    understood: trimSummary(request.message),
    selected_resources: [], // populated later from retrieval
    retrieval_query: request.message.slice(0, 200),
  };
  yield { type: 'plan', data: plan };

  yield {
    type: 'retrieval',
    data: {
      chunks_considered: retrieval.length,
      chunks_used: Math.min(retrieval.length, 4),
      retrieval_time_ms: retrievalTime,
    },
  };

  // Build system prompt.
  const systemPrompt = buildSystemPrompt(prefs, retrieval, {
    strict_source_mode: request.options?.strict_source_mode ?? prefs.strict_source_mode,
    guideline_region: effectiveRegion,
  });

  // Stream from the model.
  const messages = [
    { role: 'system' as const, content: systemPrompt },
    ...history,
    { role: 'user' as const, content: request.message },
  ];

  const { chatModel } = await describeRuntime();
  yield { type: 'answer_start', data: { model: chatModel } };

  let full = '';
  let ttft = 0;
  let tokenCount = 0;
  const streamStart = Date.now();

  for await (const chunk of ai.generateStream(messages, {
    temperature: 0.4,
    max_tokens: 1800,
    signal,
  })) {
    if (ttft === 0 && chunk.text) ttft = Date.now() - streamStart;
    if (chunk.text) tokenCount++;
    full += chunk.text;
    yield { type: 'answer_delta', data: { text: chunk.text } };
  }

  // Confidence + sources based on the full answer.
  const confidence = calculateAnswerConfidence({
    answer: full,
    retrieval,
    selectedResourceCount: resourceIds.length,
    strict_source_mode: request.options?.strict_source_mode ?? prefs.strict_source_mode,
  });
  const supported = extractSupportedClaims(full, retrieval.length);

  // Sources: include retrieved chunks actually cited OR top-K when nothing cited.
  //
  // The citation numbers in the answer are 1-based positions in
  // `retrieval`, so the position is carried through the map rather
  // than recovered with a second `findIndex` over the same array.
  const citedSet = new Set(supported.cited);
  const sources: SourceAttribution[] = retrieval
    .map((r, idx) => ({
      chunk_id: r.chunk_id,
      resource_id: r.resource_id,
      resource_name: '', // resolved below
      resource_type: 'notes' as const, // resolved below
      page_number: r.page_number,
      section: r.section,
      page_label: r.page_label,
      seek_seconds: r.seek_seconds,
      duration_seconds: r.duration_seconds,
      excerpt: trimExcerpt(r.content),
      relevance_score: r.score,
      // F4-T4 — the kind is decided from the answer text: a long
      // enough run of the source's own words appearing in the answer
      // means it was quoted; otherwise it was paraphrased.
      source_kind: classifySourceKind({
        answer: full,
        excerpt: trimExcerpt(r.content),
        wasCited: citedSet.has(idx + 1),
      }),
    }))
    .filter((_s, idx) => citedSet.has(idx + 1));

  // If no citations, surface top-K chunks as sources but mark them tentatively.
  let tentativeSources: SourceAttribution[] = [];
  if (sources.length === 0 && retrieval.length > 0) {
    tentativeSources = retrieval.slice(0, Math.min(3, retrieval.length)).map((r) => ({
      chunk_id: r.chunk_id,
      resource_id: r.resource_id,
      resource_name: '',
      resource_type: 'notes',
      page_number: r.page_number,
      section: r.section,
      page_label: r.page_label,
      seek_seconds: r.seek_seconds,
      duration_seconds: r.duration_seconds,
      excerpt: trimExcerpt(r.content),
      relevance_score: r.score,
      // F4-T4 — a source surfaced without being cited is context,
      // not support for a claim.
      source_kind: 'secondary' as const,
    }));
  }

  // Resolve resource names.
  const allSources = sources.length > 0 ? sources : tentativeSources;
  const resourceIdsToFetch = Array.from(new Set(allSources.map((s) => s.resource_id)));
  if (resourceIdsToFetch.length > 0) {
    const { query } = await import('../db/pool');
    const placeholders = resourceIdsToFetch.map((_, i) => `$${i + 1}`).join(',');
    const rows = await query<{ id: string; name: string; type: string }>(
      `SELECT id, name, type FROM resources WHERE id IN (${placeholders})`,
      resourceIdsToFetch
    );
    const map = new Map(rows.map((r) => [r.id, r]));
    for (const s of allSources) {
      const meta = map.get(s.resource_id);
      if (meta) {
        s.resource_name = meta.name;
        s.resource_type = meta.type as SourceAttribution['resource_type'];
      }
    }
  }

  const generationTime = Date.now() - streamStart;

  const meta: GenerationMeta = {
    plan: { ...plan, selected_resources: allSources.map((s) => ({ id: s.resource_id, name: s.resource_name, type: s.resource_type })) },
    retrieval: {
      chunks_considered: retrieval.length,
      chunks_used: allSources.length,
      retrieval_time_ms: retrievalTime,
    },
    generation: {
      model: chatModel,
      tokens_streamed: tokenCount,
      time_to_first_token_ms: ttft,
      total_time_ms: generationTime,
    },
    // The whole confidence result travels, including the unsupported
    // and fabricated citation lists — the client reports them, and
    // dropping them here would make the finding invisible.
    confidence,
    sources: allSources,
    guideline_region_used: effectiveRegion,
    guideline_region_applied: guidelineRegionApplied,
  };

  yield {
    type: 'sources',
    data: meta.sources.map((s) => ({
      ...s,
      resource_type: s.resource_type as SourceAttribution['resource_type'],
    })),
  };

  yield {
    type: 'confidence',
    data: meta.confidence,
  };

  // Persist + bump usage counts.
  try {
    const assistant = await addMessage(request.chat_id, 'assistant', full, {
      confidence_score: meta.confidence.score,
      generation_meta: meta,
    });
    if (allSources.length > 0) {
      await recordSourcesUsed(
        assistant.id,
        allSources.map((s) => ({
          ...s,
          relevance_score: s.relevance_score,
        }))
      );
      await bumpResourceUsage(Array.from(new Set(allSources.map((s) => s.resource_id))));
    }
    await import('./repository').then((m) => m.touchChat(request.chat_id));
  } catch (err) {
    log.error('failed to persist assistant message', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  yield {
    type: 'done',
    data: {
      confidence: meta.confidence,
      sources: meta.sources,
      generation: meta.generation,
      total_ms: Date.now() - startTs,
    },
  };
}

function trimSummary(s: string): string {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length > 200 ? t.slice(0, 197) + '…' : t;
}

function trimExcerpt(s: string, max = 280): string {
  if (s.length <= max) return s;
  return s.slice(0, max).trimEnd() + '…';
}
