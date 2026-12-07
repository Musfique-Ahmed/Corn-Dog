import { getChat } from '../chat/repository';
import { HttpError } from '../utils/httpError';
import { requireUuidParam } from '../utils/uuid';
import type { Chat } from '../../shared/types';

/**
 * Conversation ownership.
 *
 * A route that receives a conversation identifier the caller controls must
 * resolve that conversation through the caller before it reads or writes
 * anything. The repository already carries owner-scoped lookups —
 * `getChat(chatId, userId)` filters on `user_id` — so the check is a
 * lookup, not a new query shape.
 *
 * A conversation the caller does not own is answered as not found, the
 * same answer as a conversation that does not exist. A distinct status
 * would confirm the conversation is there, which is a disclosure the
 * chats router already avoids.
 */
export async function requireOwnedChat(userId: string, chatId: string): Promise<Chat> {
  // A malformed chat id cannot name a row, and Postgres would answer
  // that with a *query* error — which the error handler turns into a
  // 500. A chat that does not exist is a 404, like a chat the caller
  // does not own.
  const chat = await getChat(requireUuidParam(chatId, 'chat'), userId);
  if (!chat) throw HttpError.notFound('Chat not found');
  return chat;
}
