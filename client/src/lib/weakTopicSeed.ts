/**
 * The "Quiz me on weak topics" action.
 *
 * The card in the chat hero promises: *"Generate practice questions on the
 * topics you're weakest in."* It used to do nothing at all — the card
 * dispatched the string `'Quiz me on weak topics'`, the handler matched
 * only `'Quiz me'`, the action fell through to a prompt ternary that
 * produced an empty string, and the handler returned.
 *
 * This module holds the part that can be tested without mounting the
 * whole chat page: which topic the generator should be seeded with, and
 * what event tells the practice page to switch to the general tab.
 */

/** The weakest topic, or null when there is nothing to quiz. */
export interface WeakTopicSeed {
  topic: string;
  switchTab: 'general';
}

/**
 * Picks the topic to quiz on from the weak-areas list.
 *
 * `GET /api/practice/weak-areas` returns the weak topics in ascending
 * accuracy order — the worst first — and appends a `'General'`
 * placeholder when there is not enough practice data to judge anything.
 * That placeholder is a legitimate thing to practise, but only once
 * there is no genuine weak topic, so a real weakness always wins.
 */
export function pickWeakTopic(
  weak: ReadonlyArray<{ topic: string; reason: string; pool_type?: 'exam' | 'ai' }>
): WeakTopicSeed | null {
  if (weak.length === 0) return null;

  const genuine = weak.find((w) => w.topic.trim().toLowerCase() !== 'general');
  const topic = (genuine ?? weak[0]).topic.trim();
  if (!topic) return null;

  return { topic, switchTab: 'general' };
}
