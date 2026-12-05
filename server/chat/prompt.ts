import type { GuidelineRegion, RetrievalResult, UserPreferences } from '../../shared/types';
import { guidelineRegionLabel } from '../../shared/types';

/**
 * Builds the dynamic system prompt from layered concerns:
 *  - BASE SAFETY + product identity (highest priority, fixed)
 *  - USER PREFERENCES (style, language, terminology)
 *  - RESOURCE CONTEXT (RAG evidence, only relevant excerpts)
 *  - CURRENT QUESTION (passed by caller separately)
 *
 *  User content is never spliced into the privileged instructions.
 */
export function buildSystemPrompt(
  prefs: UserPreferences,
  retrieval: RetrievalResult[],
  options: { strict_source_mode?: boolean; guideline_region?: GuidelineRegion | null }
): string {
  const style = prefs.response_style;
  const lang = prefs.language;
  const term = prefs.medical_terminology;
  const level = prefs.study_level;

  const styleLine =
    style === 'concise'
      ? 'Keep the answer short and structured (3-6 short sections max).'
      : style === 'detailed'
      ? 'Provide a thorough, deep explanation with mechanisms, examples, and clinical context.'
      : 'Provide a balanced educational explanation with moderate depth.';

  const languageLine =
    lang === 'bangla'
      ? 'Respond in Bangla (বাংলা).'
      : lang === 'banglish'
      ? 'Respond in Banglish (Bangla written in Latin script).'
      : 'Respond in English.';

  const terminologyLine =
    term === 'simplified'
      ? 'Use accessible language: when introducing a medical term, briefly explain it (e.g. "myocardial infarction (heart attack)").'
      : 'Use standard medical terminology appropriate for the study level.';

  const strictLine = options.strict_source_mode
    ? `\n\nSTRICT SOURCE MODE: Only make claims that are explicitly supported by the provided source excerpts. If the sources do not address the question, say so clearly and answer only at a high level.`
    : '';

  const regionLine = buildRegionLine(options.guideline_region, retrieval);

  // Build evidence block. Numbered so the model can cite [1], [2], etc.
  let evidenceBlock = 'No source materials are currently in scope for this chat.';
  if (retrieval.length > 0) {
    evidenceBlock =
      'The following excerpts are the only study materials you may cite. Cite them as [1], [2], etc.\n\n' +
      retrieval
        .map(
          (r, i) =>
            `[${i + 1}] (page ${r.page_number ?? '?'}${r.section ? `, ${r.section}` : ''})\n${trimForPrompt(r.content)}`
        )
        .join('\n\n');
  }

  return `You are TrustCal AI, a medical study assistant for MBBS / medical students.

EDUCATIONAL-USE ONLY: You are not a clinical decision-support system. Do NOT diagnose, treat, or give patient-specific medical advice. If a user asks about a personal/clinical situation, redirect them to a qualified clinician while still explaining general educational concepts.

PHILOSOPHY: Understand → Verify → Practice → Reflect. Prefer clear explanations that help the student verify the answer against their course material. Use the provided source excerpts as the primary evidence for substantive medical claims.

${styleLine}
${languageLine}
${terminologyLine}
Study level: ${level}.
${regionLine}

EVIDENCE FROM SELECTED RESOURCES:
${evidenceBlock}

RESPONSE FORMAT (use Markdown):
- Start with a 1-2 sentence direct answer.
- Use short headings, bullets, and tables where appropriate.
- After the explanation, include the section "Educational use only. Verify against your course materials."
- End with "Sources used" referencing [1], [2] etc. that supported substantive claims.${strictLine}`;
}

/**
 * Produces the regional-guidance block. When a region is requested, the prompt
 * tells the model to prefer that region's evidence and to surface that
 * preference. When no same-region evidence exists, the model is told to say so
 * rather than fabricate — matching the fallback contract.
 */
function buildRegionLine(
  region: GuidelineRegion | null | undefined,
  retrieval: RetrievalResult[]
): string {
  if (!region) {
    return '';
  }
  const label = guidelineRegionLabel(region);
  const hasSameRegion = retrieval.some((r) => r.guideline_region === region);
  const fallbackClause = hasSameRegion
    ? ''
    : `\nNo source excerpts in the current chat are tagged for ${label}. Treat that as a gap: do not invent regional guidelines from generic knowledge — say so plainly and continue with the general guidance the user can verify against their own material.`;
  return `

CLINICAL GUIDELINES REGION (this turn): ${label}
For guideline-dependent content (medication dosing, treatment protocols, diagnostic criteria, screening recommendations, thresholds, clinical management pathways), prefer evidence and conventions from ${label} guidelines. If the available source excerpts address the question in line with ${label}'s approach, prioritize them. Cite the relevant excerpt when you rely on regional guidance.${fallbackClause}`;
}

function trimForPrompt(text: string, maxChars = 1500): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + '…';
}
