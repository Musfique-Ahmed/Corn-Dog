import { Router } from 'express';
import { asyncRouter, ok, fail, wrap } from '../utils/asyncHandler';
import { requireUser, requireUserId } from '../middleware/currentUser';
import { getPreferences, updatePreferences, updateProfile } from '../users/repository';
import { ai } from '../ai/ollama';
import { deleteKey, describeRuntime } from '../ai/userKey';
import { removeResourceFile } from '../storage';
import { removeDurableFiles } from '../durableStorage';

const router = asyncRouter();

router.get(
  '/profile',
  wrap(async (req, res) => {
    const user = requireUser(req);
    return ok(res, user);
  })
);

router.patch(
  '/profile',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const patch = req.body ?? {};
    try {
      const u = await updateProfile(userId, patch);
      return ok(res, u);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('Invalid practicing_area')) {
        return fail(res, msg, 400);
      }
      throw err;
    }
  })
);

router.get(
  '/preferences',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const p = await getPreferences(userId);
    return ok(res, p);
  })
);

router.patch(
  '/preferences',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const patch = req.body ?? {};
    const p = await updatePreferences(userId, patch);
    return ok(res, p);
  })
);

router.get(
  '/system-status',
  wrap(async (req, res) => {
    // The status report names the runtime's reachability and the models it
    // has. It is operational information, so it takes a session like every
    // other route in this router.
    requireUser(req);
    const [ping, runtime] = await Promise.all([ai.ping(), describeRuntime()]);
    let models: string[] = [];
    if (ping) models = await ai.listModels();
    return ok(res, {
      // The field names are unchanged — the project's tooling reads them —
      // and the two `ai_*` fields say which runtime the answers above came
      // from. A deployment on LM Studio would otherwise report the Ollama
      // model names and the Ollama reachability.
      ollama_reachable: ping,
      chat_model: runtime.chatModel,
      vision_model: runtime.visionModel,
      embed_model: runtime.embedModel || '(auto)',
      available_models: models,
      ai_backend: runtime.backend,
      ai_runtime: runtime.label,
      own_key: runtime.ownKey,
    });
  })
);

router.get(
  '/export',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { query } = await import('../db/pool');
    const [chats, msgs, res2, attempts, qs, prefs, prof] = await Promise.all([
      query(`SELECT * FROM chats WHERE user_id=$1 ORDER BY created_at`, [userId]),
      query(
        `SELECT m.* FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.user_id=$1 ORDER BY m.created_at`,
        [userId]
      ),
      query(`SELECT * FROM resources WHERE user_id=$1 ORDER BY uploaded_at`, [userId]),
      query(`SELECT * FROM practice_attempts WHERE user_id=$1 ORDER BY attempted_at`, [userId]),
      query(`SELECT * FROM practice_questions WHERE user_id=$1 ORDER BY created_at`, [userId]),
      query(`SELECT * FROM user_preferences WHERE user_id=$1`, [userId]),
      query(`SELECT id, email, name, university, academic_year, study_level, subjects, learning_style FROM users WHERE id=$1`, [userId]),
    ]);
    res.setHeader('Content-Disposition', `attachment; filename="trustcal-export-${new Date().toISOString().slice(0,10)}.json"`);
    res.setHeader('Content-Type', 'application/json');
    res.send(
      JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          profile: prof[0],
          preferences: prefs[0],
          chats: chats,
          messages: msgs,
          resources: res2,
          practice_questions: qs,
          practice_attempts: attempts,
        },
        null,
        2
      )
    );
  })
);

router.post(
  '/delete-data',
  wrap(async (req, res) => {
    const userId = requireUserId(req);
    const { query } = await import('../db/pool');
    if (req.body?.confirm !== 'DELETE_ALL_MY_DATA')
      return fail(res, 'Confirmation required: { confirm: "DELETE_ALL_MY_DATA" }');
    await query(`DELETE FROM analytics_events WHERE user_id=$1`, [userId]);
    await query(`DELETE FROM flashcards WHERE user_id=$1`, [userId]);
    await query(`DELETE FROM practice_attempts WHERE user_id=$1`, [userId]);
    await query(`DELETE FROM practice_questions WHERE user_id=$1`, [userId]);
    await query(`DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE user_id=$1)`, [userId]);
    await query(`DELETE FROM chats WHERE user_id=$1`, [userId]);

    // The files have to go too. The rows were deleted and the uploads
    // stayed on disk — so "delete all my data" left every PDF and
    // every extracted text file exactly where it was, on the server,
    // with nothing referring to them. The path is read BEFORE the rows
    // are deleted, because the rows are what hold it.
    const fileRows = await query<{ file_path: string | null }>(
      `SELECT file_path FROM resources WHERE user_id=$1`,
      [userId]
    );
    await query(`DELETE FROM resources WHERE user_id=$1`, [userId]);
    for (const row of fileRows) {
      removeResourceFile(row.file_path);
    }
    await removeDurableFiles(fileRows.map((row) => row.file_path));

    await deleteKey(userId);

    return ok(res, { deleted: true, files_removed: fileRows.length });
  })
);

export default router;
