import type { ConfidenceResult, RetrievalResult, SourceKind } from '../../shared/types';

/**
 * Calculate answer confidence based on real signals — never asks the LLM.
 *
 *  Inputs:
 *   - retrieval: chunks used to ground the answer, with relevance scores
 *   - answer:    the model-generated answer text
 *   - context:   did we have selected resources? was retrieval empty?
 *
 * **The score is earned, not granted.** The formula used to add a flat
 * `+0.2` to every answer, which meant an answer with no retrieval, no
 * citations and no resources in scope still reported 20% confidence.
 * A confidence number that a student cannot influence — that is the
 * same regardless of what was actually found — is decoration. Every
 * term below is now a signal the pipeline can move.
 */
export function calculateAnswerConfidence(args: {
  answer: string;
  retrieval: RetrievalResult[];
  selectedResourceCount: number;
  strict_source_mode?: boolean;
}): ConfidenceResult {
  const { answer, retrieval, selectedResourceCount } = args;
  const reasons: string[] = [];

  // 1. No resources in scope at all → confidence is lower (general explanation only).
  let resourcePenalty = 0;
  if (selectedResourceCount === 0) {
    reasons.push('No study resources are currently in scope.');
    resourcePenalty = 0.35;
  }

  // 2. Retrieval findings.
  let retrievalScore = 0;
  if (retrieval.length === 0) {
    if (selectedResourceCount > 0) {
      reasons.push('Selected resources did not provide matching excerpts for this question.');
    }
    retrievalScore = 0;
  } else {
    const top = retrieval[0].score;
    const avg =
      retrieval.reduce((s, r) => s + r.score, 0) / retrieval.length;
    retrievalScore = Math.min(1, 0.4 * top + 0.6 * avg);
    if (top > 0.7) reasons.push('Strong semantic match between the question and the top source excerpt.');
    else if (top > 0.45) reasons.push('Moderate semantic match with the top source excerpt.');
    else reasons.push('Weak semantic match — the model relied on broader context.');
  }

  // 3. Support density — count the citations that actually resolve.
  //
  // The old formula counted `[n]` markers in the answer text. A model
  // that emitted `[1] [2] [3] [4] [5]` when only two sources were
  // retrieved got full credit for five citations. Worse, the citation
  // markers were counted but never *checked* — `extractSupportedClaims`
  // already knew which of them resolved to a real source, and the
  // score did not use that knowledge.
  //
  // So: only citations that resolve to a retrieved source count, and a
  // citation that resolves to nothing is a fabrication, which is
  // penalised below.
  const { cited, unsupported } = extractSupportedClaims(answer, retrieval.length);
  const outOfRange = countOutOfRangeCitations(answer, retrieval.length);
  const fabricated = outOfRangeCitations(answer, retrieval.length);

  let citationScore = Math.min(1, cited.length / 3); // saturates at 3 cites
  if (cited.length === 0 && retrieval.length > 0) {
    reasons.push('The answer did not explicitly cite the provided excerpts.');
  }

  // A citation to a source that was never retrieved is the answer
  // pointing at something that does not exist. It is not evidence, and
  // it is the exact failure the product claims to prevent.
  let fabricationPenalty = 0;
  if (outOfRange > 0) {
    fabricationPenalty = Math.min(0.4, outOfRange * 0.15);
    reasons.push(
      `The answer cited ${outOfRange} reference${outOfRange === 1 ? '' : 's'} that do not correspond to any retrieved source.`
    );
  }

  // Sources that were retrieved but never cited are not support for
  // anything. They are context. The count is reported so the reader
  // can tell a well-grounded answer from one that ignored its
  // evidence.
  if (unsupported.length > 0 && retrieval.length > 0) {
    reasons.push(
      `${unsupported.length} of the ${retrieval.length} retrieved excerpts were not cited.`
    );
  }

  // 4. Hedging language penalty.
  let hedgePenalty = 0;
  const hedges = [
    /i'?m not sure/i,
    /i don'?t know/i,
    /i cannot find/i,
    /not enough (information|evidence)/i,
    /i'?m unable to/i,
    /unclear/i,
  ];
  const hedgeCount = hedges.reduce((acc, re) => acc + (re.test(answer) ? 1 : 0), 0);
  if (hedgeCount > 0) {
    hedgePenalty = Math.min(0.3, hedgeCount * 0.1);
    reasons.push('Answer contains hedged or uncertain language.');
  }

  // Combine. The weights sum to 1: retrieval and citations are the
  // two signals that can be earned, and the penalties subtract from
  // them. There is no constant term — an answer that found nothing
  // and cited nothing scores nothing.
  const raw =
    0.55 * retrievalScore +
    0.25 * citationScore +
    0.2 * supportCoverage(cited.length, retrieval.length) -
    resourcePenalty -
    hedgePenalty -
    fabricationPenalty;

  const score = Math.max(0, Math.min(0.99, raw));
  const level: ConfidenceResult['level'] =
    score >= 0.7 ? 'high' : score >= 0.45 ? 'moderate' : 'low';

  if (reasons.length === 0) {
    reasons.push('Confidence based on retrieval and citation support.');
  }

  return {
    score: round2(score),
    level,
    reasons,
    unsupported_citations: unsupported,
    fabricated_citations: fabricated,
  };
}

/**
 * How much of the retrieved evidence the answer actually used.
 *
 * A third term rather than a flat constant: an answer that cites one
 * of six retrieved excerpts has drawn on a fraction of the evidence
 * available, and a confidence score that cannot distinguish that from
 * one that cites all six is not measuring support.
 */
function supportCoverage(citedCount: number, retrievalCount: number): number {
  if (retrievalCount === 0 || citedCount === 0) return 0;
  return Math.min(1, citedCount / retrievalCount);
}

/**
 * Counts the `[n]` markers in the answer that point outside the
 * retrieved set.
 *
 * `extractSupportedClaims` reports which retrieval entries were *not*
 * cited; this reports the opposite and different thing: citations the
 * answer made that name no retrieved source at all. `[99]` against three
 * retrieved sources is a reference to something that does not exist.
 */
function countOutOfRangeCitations(answer: string, retrievalCount: number): number {
  return outOfRangeCitations(answer, retrievalCount).length;
}

/**
 * The `[n]` markers in the answer that name no retrieved source.
 *
 * The list is deduplicated: an answer that repeats `[99]` three times
 * has one fabricated reference, not three.
 */
function outOfRangeCitations(answer: string, retrievalCount: number): number[] {
  const matches = answer.match(/\[(\d+)\]/g) ?? [];
  const out = new Set<number>();
  for (const m of matches) {
    const n = Number(m.slice(1, -1));
    if (n < 1 || n > retrievalCount) out.add(n);
  }
  return Array.from(out).sort((a, b) => a - b);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Verifies that the cited [n] references in the answer are present in
 * the provided retrieval set; returns the subset of citations that look
 * grounded. Used to keep confidence honest.
 */
export function extractSupportedClaims(
  answer: string,
  retrievalCount: number
): { cited: number[]; unsupported: number[] } {
  if (retrievalCount === 0) return { cited: [], unsupported: [] };
  const re = /\[(\d+)\]/g;
  const matches = answer.match(re) ?? [];
  const cited = Array.from(
    new Set(matches.map((m: string) => Number(m.slice(1, -1))))
  ).filter((n: number) => n >= 1 && n <= retrievalCount);
  const unsupported: number[] = [];
  for (let i = 1; i <= retrievalCount; i++) {
    if (!cited.includes(i)) unsupported.push(i);
  }
  return { cited, unsupported };
}

/**
 * F4-T4 — classify how a source reached the answer.
 *
 * The evidence chip has always been able to say "Direct quote",
 * "Paraphrase", "Synthesis" or "Secondary"
 * (`client/src/components/chat/sourceKind.ts`), but there was nothing
 * behind it: every attribution read as a direct quote. A paraphrase
 * labelled as a quote is a misattribution the reader cannot detect.
 *
 * The classification is made from the answer text, not from a model.
 * Asking the model "did you quote or paraphrase?" produces a second,
 * less reliable answer to a question the answer text already answers.
 *
 * The rule:
 *
 *   - The source's own words appear in the answer → `direct`.
 *   - The source is cited but its words do not appear → `paraphrase`.
 *   - The source is surfaced without being cited (context rather
 *     than support) → `secondary`.
 *
 * "The source's own words appear" is decided on a **significant run**
 * of the source's text, not on the whole excerpt: a source may be
 * quoted in part, and a one-word coincidence is not a quotation.
 * The run must be at least {@link MIN_QUOTED_RUN} non-whitespace
 * characters, and the comparison ignores case and collapses
 * whitespace, because a quotation that spans a line break or
 * changes case is still a quotation.
 *
 * The comparison is over the **excerpt** — the snippet shown in the
 * chip — not the whole chunk. The chunk is what was retrieved; the
 * excerpt is what the reader is shown and is bounded in length, so
 * the comparison stays cheap.
 */
const MIN_QUOTED_RUN = 24;

/**
 * Collapses whitespace and lowercases, so that a quotation which
 * spans a line break, or which the model changed the case of, still
 * compares equal.
 */
function normalizeForQuotation(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * The longest run of the source's normalized text that appears in
 * the normalized answer.
 *
 * A longest-common-substring over two strings is O(n·m) in time and
 * O(m) in space. The excerpt is bounded at 1000 characters and the
 * answer at a few thousand, so this is comfortably cheap — and it
 * is called once per cited source.
 */
function longestCommonRun(source: string, answer: string): number {
  if (source.length === 0 || answer.length === 0) return 0;
  // One row of the dynamic-programming table: the previous row is
  // folded into the current one as it is computed.
  let previous = new Array<number>(answer.length + 1).fill(0);
  let best = 0;
  for (let i = 1; i <= source.length; i += 1) {
    const current = new Array<number>(answer.length + 1).fill(0);
    for (let j = 1; j <= answer.length; j += 1) {
      if (source[i - 1] === answer[j - 1]) {
        current[j] = previous[j - 1] + 1;
        if (current[j] > best) best = current[j];
      }
    }
    previous = current;
  }
  return best;
}

/**
 * The kind for one source.
 *
 * @param answer        the generated answer text
 * @param excerpt       the snippet of the source that is shown to the reader
 * @param wasCited      whether the answer cited this source
 */
export function classifySourceKind(args: {
  answer: string;
  excerpt: string;
  wasCited: boolean;
}): SourceKind {
  const { answer, excerpt, wasCited } = args;

  // Not cited: the source is context, not support for a claim.
  if (!wasCited) return 'secondary';

  const normalizedAnswer = normalizeForQuotation(answer);
  const normalizedExcerpt = normalizeForQuotation(excerpt);
  if (normalizedExcerpt.length === 0) return 'paraphrase';

  // A long enough run of the source's words appears in the answer:
  // the source was quoted.
  if (longestCommonRun(normalizedExcerpt, normalizedAnswer) >= MIN_QUOTED_RUN) {
    return 'direct';
  }

  // Cited, but in the model's own words.
  return 'paraphrase';
}
