-- 020 — a user's own AI key.
--
-- Each person can bring their own Gemini key, so a hosted copy does not need
-- one shared key that everybody's questions are charged to.
--
-- `key_encrypted` is AES-256-GCM output, never the key itself; see
-- `server/ai/userKey.ts`. `key_hint` is the last four characters, which is
-- all the settings page ever shows. `chat_model` is the model that answered
-- when the key was checked.
CREATE TABLE IF NOT EXISTS user_ai_keys (
  user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  key_encrypted TEXT NOT NULL,
  key_hint      TEXT NOT NULL,
  chat_model    TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
