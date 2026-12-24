import { Router } from 'express';
import { asyncRouter, wrap, ok, fail } from '../utils/asyncHandler';
import { requireUserId } from '../middleware/currentUser';
import {
  addMessage,
  createChat,
  openBlankChat,
  deleteChat,
  getChat,
  listChats,
  listMessages,
  renameChat,
  updateChatMode,
  setChatResources,
  listChatResources,
  addChatResource,
  removeChatResource,
} from '../chat/repository';
import { trackEvent } from '../analytics/service';
import { requireOwnedChat } from '../middleware/chatOwnership';
import { requireUuidParam } from '../utils/uuid';

const router = asyncRouter();

// GET /api/chats
router.get(
  '/',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const chats = await listChats(userId);
    return ok(res, chats);
  })
);

// POST /api/chats { title?, mode? }
router.post(
  '/',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { title, mode, folder_id } = req.body ?? {};
    // A chat with a name or a folder is asked for on purpose. Anything else is
    // "give me somewhere to write", and one blank chat is enough for that.
    if (!title && !folder_id) {
      const opened = await openBlankChat(userId, mode === 'practice' ? 'practice' : 'study');
      if (opened.created) {
        await trackEvent(userId, 'chat_started', { chat_id: opened.chat.id });
      }
      return ok(res, opened.chat);
    }
    const chat = await createChat(userId, { title, mode, folder_id });
    await trackEvent(userId, 'chat_started', { chat_id: chat.id });
    return ok(res, chat);
  })
);

// DELETE /api/chats/:id
router.delete(
  '/:id',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const id = requireUuidParam(req.params.id, 'chat');
    await deleteChat(id, userId);
    return ok(res, { deleted: true });
  })
);

// PATCH /api/chats/:id { title?, mode? }
router.patch(
  '/:id',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const id = requireUuidParam(req.params.id, 'chat');
    const { title, mode } = req.body ?? {};
    if (typeof title === 'string') await renameChat(id, userId, title);
    if (mode === 'study' || mode === 'practice') await updateChatMode(id, userId, mode);
    const chat = await getChat(id, userId);
    return ok(res, chat);
  })
);

// GET /api/chats/:id/messages
router.get(
  '/:id/messages',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const id = requireUuidParam(req.params.id, 'chat');
    await requireOwnedChat(userId, id);
    const messages = await listMessages(id);
    return ok(res, messages);
  })
);

// POST /api/chats/:id/messages { role, content }
router.post(
  '/:id/messages',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const id = requireUuidParam(req.params.id, 'chat');
    await requireOwnedChat(userId, id);
    const { role, content } = req.body ?? {};
    if (!role || !content) return fail(res, 'role and content are required');
    if (!['user', 'assistant', 'system'].includes(role))
      return fail(res, 'invalid role');
    const msg = await addMessage(id, role, content);
    return ok(res, msg);
  })
);

// GET /api/chats/:id/resources
router.get(
  '/:id/resources',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const id = requireUuidParam(req.params.id, 'chat');
    await requireOwnedChat(userId, id);
    const ids = await listChatResources(id);
    return ok(res, ids);
  })
);

// PUT /api/chats/:id/resources  { resource_ids: [...] }
router.put(
  '/:id/resources',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const id = requireUuidParam(req.params.id, 'chat');
    await requireOwnedChat(userId, id);
    const ids: string[] = req.body?.resource_ids ?? [];
    await setChatResources(id, ids);
    return ok(res, { resource_ids: ids });
  })
);

// POST /api/chats/:id/resources  { resource_id }
router.post(
  '/:id/resources',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const id = requireUuidParam(req.params.id, 'chat');
    await requireOwnedChat(userId, id);
    const rid = req.body?.resource_id;
    if (!rid) return fail(res, 'resource_id is required');
    await addChatResource(id, requireUuidParam(rid, 'resource'));
    return ok(res, { added: true });
  })
);

// DELETE /api/chats/:id/resources/:resource_id
router.delete(
  '/:id/resources/:resource_id',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const id = requireUuidParam(req.params.id, 'chat');
    await requireOwnedChat(userId, id);
    await removeChatResource(id, requireUuidParam(req.params.resource_id, 'resource'));
    return ok(res, { removed: true });
  })
);

export default router;
