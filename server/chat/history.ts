import type { ChatMessageInput } from '../ai/ollama';
import type { Message } from '../../shared/types';

/** How much of the conversation the model is given again. */
const TURNS = 4;
const MAX_CHARS = 1500;

/**
 * The recent questions and answers, for the model to follow on from.
 *
 * Only questions that got an answer are kept, so the roles always alternate.
 * Citation marks are dropped: they number the excerpts of an earlier turn, and
 * the same numbers mean something else in this one.
 */
export function recentTurns(messages: Pick<Message, 'role' | 'content'>[]): ChatMessageInput[] {
  const turns: ChatMessageInput[][] = [];
  messages.forEach((m, i) => {
    const reply = messages[i + 1];
    if (m.role !== 'user' || reply?.role !== 'assistant' || !reply.content.trim()) return;
    turns.push([
      { role: 'user', content: m.content.slice(0, MAX_CHARS) },
      { role: 'assistant', content: reply.content.replace(/\s*\[\d+\]/g, '').slice(0, MAX_CHARS) },
    ]);
  });
  return turns.slice(-TURNS).flat();
}

/**
 * What to search the documents for. A short follow-up ("and what causes it?")
 * says nothing on its own, so it is searched for together with the question
 * before it.
 */
export function searchText(message: string, history: ChatMessageInput[]): string {
  const previous = [...history].reverse().find((m) => m.role === 'user');
  return previous && message.length <= 80 ? `${previous.content.slice(0, 300)}\n${message}` : message;
}
