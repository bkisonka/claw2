-- Portable chat schema (SQLite).
-- For PostgreSQL: replace INTEGER PRIMARY KEY AUTOINCREMENT with SERIAL/BIGSERIAL,
-- unix epoch ms leave or go to TIMESTAMPTZ.

-- Users (for the future of multi-user)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- Projects: a group of chats with a common goal (description)
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);

-- Chats: id = sessionId from API; project_id - optional binding to the project
-- prompt_summary / prompt_covered_count - compression cache for LLM (UI messages tape is not overwritten)
-- Hosted-mode key (0.4.0): the row identity is (user_id, id) — the per-user
-- partition lives in the storage layer itself. UNIQUE(id) keeps chat ids
-- globally unique on purpose: child tables (messages, transcript_messages,
-- tool_calls) reference chat_id alone, and per-user id reuse would make those
-- references ambiguous. Ids are client-generated random values, so global
-- uniqueness costs nothing, and the hosted pre-check ("a colliding id from
-- another account must fail fast") keeps its exact semantics.
CREATE TABLE IF NOT EXISTS chats (
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  project_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  browser_page_key TEXT,
  /** Per-chat LLM model override; NULL = use settings default. */
  model TEXT,
  /** 1 = pinned to top of sidebar. */
  pinned INTEGER NOT NULL DEFAULT 0,
  /** 1 = favorited (star). */
  favorited INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  prompt_summary TEXT,
  prompt_covered_count INTEGER NOT NULL DEFAULT 0,
  /** Fork lineage: id of the chat this one was duplicated/branched from; NULL = original. */
  forked_from_chat_id TEXT,
  /** 1 = title set manually (rename): automatic titling must not overwrite it. */
  title_manual INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, id),
  UNIQUE (id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (project_id) REFERENCES projects(id)
);

CREATE INDEX IF NOT EXISTS idx_chats_user_updated ON chats(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chats_project ON chats(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chats_forked_from ON chats(forked_from_chat_id);

-- Messages (role, content, meta = JSON for cells, etc.)
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  meta TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (chat_id) REFERENCES chats(id)
);

CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, id);

-- Append-only transcript: not deleted when context_summarize (UI messages feed is not overwritten either).
CREATE TABLE IF NOT EXISTS transcript_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  meta TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (chat_id) REFERENCES chats(id)
);

CREATE INDEX IF NOT EXISTS idx_transcript_chat_id ON transcript_messages(chat_id, id);

-- Tool calls the orchestrator made during a chat turn (one row per call; args
-- and result are clipped, secret values are never stored). A turn is tied to
-- its user message by turn_index: the 0-based position of that message among
-- the chat's messages. Message ids are not stable (replaceMessages re-creates
-- rows); the position is.
CREATE TABLE IF NOT EXISTS tool_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  turn_index INTEGER NOT NULL,
  step INTEGER NOT NULL,
  iteration INTEGER NOT NULL,
  name TEXT NOT NULL,
  args TEXT NOT NULL DEFAULT '',
  result TEXT,
  ok INTEGER,
  untrusted INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (chat_id) REFERENCES chats(id)
);

CREATE INDEX IF NOT EXISTS idx_tool_calls_chat ON tool_calls(chat_id, turn_index, step);

-- Dialogue Insights: accept/dismiss meta (no full insight text)
CREATE TABLE IF NOT EXISTS insight_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  past_chat_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('accepted', 'dismissed', 'offered')),
  insight_topic TEXT NOT NULL DEFAULT '',
  reason_code TEXT NOT NULL,
  score REAL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_insight_events_user_past
  ON insight_events(user_id, past_chat_id, reason_code, insight_topic);

CREATE INDEX IF NOT EXISTS idx_insight_events_chat_created
  ON insight_events(chat_id, created_at DESC);
