import type { Difficulty, QuestionType } from '@shared/types';

/** What to open the practice page with. */
export interface PracticeSeed {
  topic?: string;
  difficulty?: Difficulty;
  question_type?: QuestionType;
  switchTab?: string;
}

let pending: PracticeSeed | null = null;

/**
 * Opens the practice page with a topic or a tab chosen.
 *
 * The seed is kept until the page takes it, because the page usually does
 * not exist yet: sent as an event alone, it arrived before anyone listened.
 */
export function openPractice(seed: PracticeSeed): void {
  pending = seed;
  window.dispatchEvent(new CustomEvent('trustcal:practice-seed', { detail: seed }));
  window.location.hash = '#/practice';
}

export function takePracticeSeed(): PracticeSeed | null {
  const seed = pending;
  pending = null;
  return seed;
}
