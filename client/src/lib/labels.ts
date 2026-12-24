import type { QuestionType } from '@shared/types';

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  mcq: 'Multiple choice',
  true_false: 'True / False',
  sba: 'Single best answer',
  short_answer: 'Short answer',
  clinical_reasoning: 'Clinical reasoning',
  viva: 'Viva voce',
  case_based: 'Case-based',
};

export function questionTypeLabel(type: string): string {
  return QUESTION_TYPE_LABELS[type as QuestionType] ?? type;
}
