-- 021 — joining a class with a code, and no more piles of empty chats.

-- A teacher shares this code and students enter it to join the class.
ALTER TABLE cohorts ADD COLUMN IF NOT EXISTS join_code TEXT;
UPDATE cohorts
   SET join_code = translate(upper(substr(md5(random()::text || id::text), 1, 6)), '01', 'XY')
 WHERE join_code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_cohorts_join_code ON cohorts (join_code);

-- Opening the chat page used to create a chat every time, so accounts filled
-- up with chats nobody had written in. The page now reuses an empty chat.
-- These hold nothing: no messages, no name of their own, no resources.
DELETE FROM chats c
 WHERE c.title = 'New Chat'
   AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM chat_resources r WHERE r.chat_id = c.id);
