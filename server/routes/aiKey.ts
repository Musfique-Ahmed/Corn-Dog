import { asyncRouter, fail, ok, wrap } from '../utils/asyncHandler';
import { requireUserId } from '../middleware/currentUser';
import { deleteKey, getKeyStatus, saveKey } from '../ai/userKey';

/** The caller's own AI key. The key itself is never sent back. */
const router = asyncRouter();

router.get(
  '/',
  wrap(async (req, res) => ok(res, await getKeyStatus(requireUserId(req))))
);

router.put(
  '/',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    // Only the shape a header can carry. Google decides whether it is a key.
    if (!/^[\x21-\x7e]{20,400}$/.test(key)) {
      return fail(res, 'That does not look like a key. Paste the whole key, with no spaces.', 400);
    }
    return ok(res, await saveKey(userId, key));
  })
);

router.delete(
  '/',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    await deleteKey(userId);
    return ok(res, await getKeyStatus(userId));
  })
);

export default router;
