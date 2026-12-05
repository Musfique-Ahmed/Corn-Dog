import type { SourceAttribution, SourceKind } from '@shared/types';
import type { ChipVariant } from '../ui/Chip';

/**
 * Phase V.D — source-kind classification helper. Maps a SourceAttribution
 * (with the optional `source_kind` discriminator) to a chip variant + label.
 *
 * F4-T4 — the server now records the kind, and the shared type declares
 * it, so the field is read directly rather than through a cast. The
 * fallback remains for two reasons: a record written before the column
 * existed has no kind, and a kind the client does not recognise must
 * not render as a blank chip. Both fall back to "Direct quote", which
 * is what those records were.
 */
const FALLBACK: { variant: ChipVariant; label: string } = {
  variant: 'evidence-direct',
  label: 'Direct quote',
};

const KIND_MAP: Record<SourceKind, { variant: ChipVariant; label: string }> = {
  direct: { variant: 'evidence-direct', label: 'Direct quote' },
  paraphrase: { variant: 'evidence-paraphrase', label: 'Paraphrase' },
  synthesis: { variant: 'evidence-synthesis', label: 'Synthesis' },
  secondary: { variant: 'evidence-secondary', label: 'Secondary' },
};

export function labelForSourceKind(s: SourceAttribution): {
  variant: ChipVariant;
  label: string;
} {
  const kind = s.source_kind;
  if (kind && kind in KIND_MAP) return KIND_MAP[kind];
  return FALLBACK;
}
