-- TrustCal AI — initial schema
-- Phase 1 / Foundation

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Users
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email           TEXT UNIQUE NOT NULL,
  name            TEXT NOT NULL,
  avatar          TEXT,
  university      TEXT,
  academic_year   TEXT,
  study_level     TEXT,
  subjects        TEXT[] DEFAULT ARRAY[]::TEXT[],
  learning_style  TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- User preferences
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id              UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme                TEXT NOT NULL DEFAULT 'light',
  response_style       TEXT NOT NULL DEFAULT 'balanced',
  study_level          TEXT NOT NULL DEFAULT 'pre_clinical',
  language             TEXT NOT NULL DEFAULT 'english',
  medical_terminology  TEXT NOT NULL DEFAULT 'standard',
  show_sources         BOOLEAN NOT NULL DEFAULT TRUE,
  show_confidence      BOOLEAN NOT NULL DEFAULT TRUE,
  show_insights        BOOLEAN NOT NULL DEFAULT TRUE,
  strict_source_mode   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Chats
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chats (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL DEFAULT 'New Chat',
  mode        TEXT NOT NULL DEFAULT 'study',
  folder_id   UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chats_user_id ON chats(user_id);
CREATE INDEX IF NOT EXISTS idx_chats_updated_at ON chats(updated_at DESC);

-- ---------------------------------------------------------------------------
-- Messages
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id           UUID NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role              TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content           TEXT NOT NULL,
  confidence_score  REAL,
  generation_meta   JSONB,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, created_at);

-- ---------------------------------------------------------------------------
-- Resources
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS resources (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  type            TEXT NOT NULL CHECK (type IN ('pdf','notes','image','url','youtube','textbook','text')),
  subject         TEXT,
  source_url      TEXT,
  file_path       TEXT,
  mime_type       TEXT,
  size            BIGINT,
  status          TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','processing','ready','failed')),
  error           TEXT,
  usage_count     INTEGER NOT NULL DEFAULT 0,
  metadata        JSONB DEFAULT '{}'::jsonb,
  uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_resources_user_id ON resources(user_id);
CREATE INDEX IF NOT EXISTS idx_resources_status ON resources(status);

-- ---------------------------------------------------------------------------
-- Resource chunks (embeddings)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS resource_chunks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id   UUID NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  chunk_index   INTEGER NOT NULL,
  content       TEXT NOT NULL,
  page_number   INTEGER,
  section       TEXT,
  metadata      JSONB DEFAULT '{}'::jsonb,
  embedding     DOUBLE PRECISION[],
  embedding_dim  INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chunks_resource ON resource_chunks(resource_id);

-- ---------------------------------------------------------------------------
-- Chat <-> Resources (many-to-many scoping)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_resources (
  chat_id      UUID NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  resource_id  UUID NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  added_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, resource_id)
);

-- ---------------------------------------------------------------------------
-- Sources used per assistant message
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sources_used (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id        UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  resource_id       UUID NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  chunk_id          UUID NOT NULL REFERENCES resource_chunks(id) ON DELETE CASCADE,
  relevance_score   REAL,
  excerpt           TEXT,
  page_number       INTEGER,
  section           TEXT,
  used_in_answer    BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS idx_sources_message ON sources_used(message_id);

-- ---------------------------------------------------------------------------
-- Practice questions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS practice_questions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_id       UUID REFERENCES resources(id) ON DELETE SET NULL,
  topic             TEXT,
  difficulty        TEXT CHECK (difficulty IN ('easy','medium','hard')),
  question_type     TEXT NOT NULL CHECK (question_type IN ('mcq','short_answer','clinical_reasoning','viva','case_based')),
  question          TEXT NOT NULL,
  options           JSONB,
  correct_answer    JSONB,
  explanation       TEXT,
  source_chunk_ids  UUID[] DEFAULT ARRAY[]::UUID[],
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_practice_user ON practice_questions(user_id);
CREATE INDEX IF NOT EXISTS idx_practice_topic ON practice_questions(topic);

-- ---------------------------------------------------------------------------
-- Practice attempts
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS practice_attempts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id   UUID NOT NULL REFERENCES practice_questions(id) ON DELETE CASCADE,
  answer        JSONB,
  correct       BOOLEAN,
  score         REAL,
  response_time INTEGER,
  attempted_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_attempts_user ON practice_attempts(user_id);
CREATE INDEX IF NOT EXISTS idx_attempts_question ON practice_attempts(question_id);

-- ---------------------------------------------------------------------------
-- Flashcards
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS flashcards (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_id   UUID REFERENCES resources(id) ON DELETE SET NULL,
  front         TEXT NOT NULL,
  back          TEXT NOT NULL,
  topic         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_flashcards_user ON flashcards(user_id);

-- ---------------------------------------------------------------------------
-- Analytics events
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS analytics_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID REFERENCES users(id) ON DELETE CASCADE,
  event_type  TEXT NOT NULL,
  metadata    JSONB DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_events_user ON analytics_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_type ON analytics_events(event_type, created_at DESC);

-- ---------------------------------------------------------------------------
-- Updated-at trigger
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_users_updated') THEN
    CREATE TRIGGER trg_users_updated BEFORE UPDATE ON users FOR EACH ROW EXECUTE PROCEDURE set_updated_at();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_user_prefs_updated') THEN
    CREATE TRIGGER trg_user_prefs_updated BEFORE UPDATE ON user_preferences FOR EACH ROW EXECUTE PROCEDURE set_updated_at();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_chats_updated') THEN
    CREATE TRIGGER trg_chats_updated BEFORE UPDATE ON chats FOR EACH ROW EXECUTE PROCEDURE set_updated_at();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_resources_updated') THEN
    CREATE TRIGGER trg_resources_updated BEFORE UPDATE ON resources FOR EACH ROW EXECUTE PROCEDURE set_updated_at();
  END IF;
END $$;
