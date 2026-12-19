// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import Database from "better-sqlite3";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChatRepository } from "./chat-repository.js";
import { SqliteChatRepository } from "./chat-repository.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = join(__dirname, "schema.sql");

let db: Database.Database | null = null;
let repo: ChatRepository | null = null;


/**
 * Hosted-mode key migration (0.4.0): legacy databases carry the global
 * `id` PRIMARY KEY on chats; the current schema partitions rows by owner —
 * PRIMARY KEY (user_id, id) with UNIQUE(id) (ids stay globally unique, see
 * schema.sql). Detection is PRAGMA-based (user_id must be part of the key),
 * the rebuild is data-preserving and fails closed: any error stops startup
 * rather than silently leaving a half-migrated database behind.
 */
function rebuildChatsPrimaryKeyIfNeeded(db: Database.Database): void {
  const cols = db.prepare("PRAGMA table_info(chats)").all() as Array<{ name: string; pk: number }>;
  if (cols.length === 0) return; // fresh database — schema.sql creates the new shape
  const idCol = cols.find((c) => c.name === "id");
  const userCol = cols.find((c) => c.name === "user_id");
  if (!idCol || !userCol) return; // not our table shape; schema.sql handles the rest
  if (userCol.pk > 0) return; // already owner-partitioned
  if (idCol.pk === 0) return; // no primary key at all — nothing to migrate here
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE chats_new (
          id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          project_id TEXT,
          title TEXT NOT NULL DEFAULT '',
          browser_page_key TEXT,
          model TEXT,
          pinned INTEGER NOT NULL DEFAULT 0,
          favorited INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          prompt_summary TEXT,
          prompt_covered_count INTEGER NOT NULL DEFAULT 0,
          forked_from_chat_id TEXT,
          title_manual INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (user_id, id),
          UNIQUE (id),
          FOREIGN KEY (user_id) REFERENCES users(id),
          FOREIGN KEY (project_id) REFERENCES projects(id)
        )
      `);
      db.exec(`
        INSERT INTO chats_new (id, user_id, project_id, title, browser_page_key, model, pinned, favorited, updated_at, created_at, prompt_summary, prompt_covered_count, forked_from_chat_id, title_manual)
        SELECT id, user_id, project_id, title, browser_page_key, model, pinned, favorited, updated_at, created_at, prompt_summary, prompt_covered_count, forked_from_chat_id, title_manual FROM chats
      `);
      db.exec("DROP TABLE chats");
      db.exec("ALTER TABLE chats_new RENAME TO chats");
      db.exec("CREATE INDEX IF NOT EXISTS idx_chats_user_updated ON chats(user_id, updated_at DESC)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_chats_project ON chats(project_id, updated_at DESC)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_chats_forked_from ON chats(forked_from_chat_id)");
    })();
  } catch (err) {
    console.error(
      "[gateway] chats primary-key migration failed:",
      err instanceof Error ? err.message : err
    );
    throw err;
  } finally {
    db.pragma("foreign_keys = ON");
  }
  const fkIssues = db.prepare("PRAGMA foreign_key_check").all();
  if (fkIssues.length > 0) {
    throw new Error(`chats primary-key migration left broken references: ${fkIssues.length} row(s)`);
  }
}

/**
 * Initializes the database along the path: creates a directory if necessary, applies schema.sql.
 * Returns the chat repository. Calling again with the same path returns the same instance.
 */
export function initDb(dbPath: string): ChatRepository {
  if (repo) {
    return repo;
  }
  const dir = dirname(dbPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  db = new Database(dbPath);
  // Migration to schema: in old chats databases there is no project_id; schema creates an index on it and crashes.
  try {
    db.exec("ALTER TABLE chats ADD COLUMN project_id TEXT");
  } catch {
    /* there is no table yet (new database) or the column already exists*/
  }
  try {
    db.exec("ALTER TABLE chats ADD COLUMN prompt_summary TEXT");
  } catch {
    /* there is no table or the column already exists*/
  }
  try {
    db.exec("ALTER TABLE chats ADD COLUMN prompt_covered_count INTEGER NOT NULL DEFAULT 0");
  } catch {
    /* there is no table or the column already exists*/
  }
  try {
    db.exec("ALTER TABLE chats ADD COLUMN browser_page_key TEXT");
  } catch {
    /* there is no table or the column already exists*/
  }
  try {
    db.exec("ALTER TABLE chats ADD COLUMN model TEXT");
  } catch {
    /* there is no table or the column already exists*/
  }
  try {
    db.exec("ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
  } catch {
    /* there is no table or the column already exists*/
  }
  try {
    db.exec("ALTER TABLE chats ADD COLUMN favorited INTEGER NOT NULL DEFAULT 0");
  } catch {
    /* there is no table or the column already exists*/
  }
  try {
    db.exec("ALTER TABLE chats ADD COLUMN forked_from_chat_id TEXT");
  } catch {
    /* there is no table or the column already exists*/
  }
  try {
    db.exec("ALTER TABLE chats ADD COLUMN title_manual INTEGER NOT NULL DEFAULT 0");
  } catch {
    /* there is no table or the column already exists*/
  }
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id))"
    );
  } catch {
    /* already there*/
  }
  try {
    db.exec("ALTER TABLE projects ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  } catch {
    /* the column already exists or the table does not exist yet*/
  }
  try {
    db.exec(
      `CREATE TABLE IF NOT EXISTS insight_events (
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
      )`
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_insight_events_user_past ON insight_events(user_id, past_chat_id, reason_code, insight_topic)"
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS idx_insight_events_chat_created ON insight_events(chat_id, created_at DESC)"
    );
  } catch {
    /* already there */
  }
  rebuildChatsPrimaryKeyIfNeeded(db);

  const schema = readFileSync(SCHEMA_PATH, "utf-8");
  db.exec(schema);
  try {
    db.exec(
      `INSERT INTO transcript_messages (chat_id, role, content, meta, created_at)
       SELECT m.chat_id, m.role, m.content, m.meta, m.created_at FROM messages m
       WHERE NOT EXISTS (
         SELECT 1 FROM transcript_messages t
         WHERE t.chat_id = m.chat_id AND t.created_at = m.created_at
           AND t.role = m.role AND t.content = m.content
       )`
    );
  } catch {
    /* transcript_messages not available yet or already moved*/
  }
  if (process.env.CLAW2_DESKTOP?.trim() === "1") {
    try {
      db.prepare("INSERT INTO users (id, created_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING").run(
        "default",
        Date.now()
      );
      const moved = db.prepare("UPDATE chats SET user_id = 'default' WHERE user_id != 'default'").run();
      if (moved.changes > 0) {
        console.error(`[gateway] desktop chat migrate: ${moved.changes} chat(s) → user_id=default`);
      }
      db.prepare("UPDATE projects SET user_id = 'default' WHERE user_id != 'default'").run();
    } catch (err) {
      console.error(
        "[gateway] desktop chat migrate skipped:",
        err instanceof Error ? err.message : err
      );
    }
  }
  repo = new SqliteChatRepository(db);
  return repo;
}

export function getChatRepository(): ChatRepository | null {
  return repo;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
    repo = null;
  }
}
