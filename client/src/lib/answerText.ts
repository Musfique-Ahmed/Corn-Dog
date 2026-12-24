import type { PracticeQuestion } from '@shared/types';

/** An answer in words. A chosen option reads as "A. Preload", not just "A". */
export function answerText(answer: unknown, question?: Pick<PracticeQuestion, 'options'>): string {
  if (answer === null || answer === undefined) return '–';
  if (typeof answer === 'boolean') return answer ? 'True' : 'False';
  if (Array.isArray(answer)) return answer.join(', ');
  if (typeof answer === 'object') return JSON.stringify(answer);
  const text = String(answer);
  const options = question?.options;
  if (/^[A-H]$/.test(text) && Array.isArray(options)) {
    const option = options[text.charCodeAt(0) - 65];
    if (option) return `${text}. ${String(option).replace(/^\s*[A-H][.):]\s*/, '')}`;
  }
  return text;
}
