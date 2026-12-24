import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { askInChat, takePendingAsk } from '@/lib/pendingAsk';
import { openPractice, takePracticeSeed } from '@/lib/practiceSeed';
import { answerText } from '@/lib/answerText';
import { byStudent } from '@/lib/atRisk';
import type { AtRiskAlert } from '@shared/types';

afterEach(() => {
  window.location.hash = '';
  vi.restoreAllMocks();
});

describe('handing something to a page that is not open yet', () => {
  it('asks a question from the home page once', () => {
    askInChat('What is preload?');
    expect(window.location.hash).toBe('#/chat');
    expect(takePendingAsk()).toBe('What is preload?');
    expect(takePendingAsk()).toBeNull();
  });

  it('keeps the practice topic until the page takes it', () => {
    openPractice({ topic: 'Preload', switchTab: 'general' });
    expect(takePracticeSeed()).toEqual({ topic: 'Preload', switchTab: 'general' });
    expect(takePracticeSeed()).toBeNull();
  });
});

it('shows a chosen option with its text', () => {
  expect(answerText('A', { options: ['A. Preload', 'B. Afterload'] })).toBe('A. Preload');
  expect(answerText(true)).toBe('True');
});

it('lists a student once, with every reason in words', () => {
  const alert = (reason: AtRiskAlert['reason'], metric_value: number) =>
    ({ student_id: 's', student_name: 'Nadia', reason, metric_value, threshold: null }) as AtRiskAlert;
  expect(byStudent([alert('low_accuracy', 0.42), alert('inactive', 14)])).toEqual([
    { id: 's', name: 'Nadia', reasons: ['42% correct in practice', 'No activity for 14 days or more'] },
  ]);
});

it('declares the extra character sets over the same weights as the main font', () => {
  // A face at exactly 700 outranks one at 400–800, and then ordinary letters
  // fall through to the stand-in font. The whole site was drawn in it.
  const css = fs.readFileSync(path.join(process.cwd(), 'client/public/fonts/fallback.css'), 'utf8');
  const upright = css.split('@font-face').filter((b) => /font-style:\s*normal/.test(b));
  expect(upright.length).toBeGreaterThan(0);
  for (const face of upright) expect(face).toMatch(/font-weight:\s*400 [78]00;/);
});
