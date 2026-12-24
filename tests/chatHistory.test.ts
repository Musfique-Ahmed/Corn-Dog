import test from 'node:test';
import assert from 'node:assert/strict';
import { recentTurns, searchText } from '../server/chat/history';

const user = (content: string) => ({ role: 'user' as const, content });
const ai = (content: string) => ({ role: 'assistant' as const, content });

test('keeps answered questions, without the old citation marks', () => {
  assert.deepEqual(recentTurns([user('What is preload?'), ai('Volume [1].'), user('failed'), user('now')]), [
    user('What is preload?'),
    ai('Volume.'),
  ]);
});

test('keeps only the last four turns', () => {
  const long = Array.from({ length: 9 }, (_, i) => [user(`q${i}`), ai(`a${i}`)]).flat();
  const kept = recentTurns(long);
  assert.equal(kept.length, 8);
  assert.equal(kept[0].content, 'q5');
});

test('a short follow-up is searched for with the question before it', () => {
  const history = [user('What is preload?'), ai('Volume.')];
  assert.equal(searchText('And what raises it?', history), 'What is preload?\nAnd what raises it?');
  assert.equal(searchText('x'.repeat(81), history), 'x'.repeat(81));
  assert.equal(searchText('What is preload?', []), 'What is preload?');
});
