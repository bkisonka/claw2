// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import pg from "pg";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

let pool: pg.Pool | null = null;

export function getAuthPool(databaseUrl: string): pg.Pool {
  if (pool) return pool;
  pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  return pool;
}

/**
 * Test seam: replace the process-wide pool without a real PostgreSQL server
 * (a fake implementing the query surface the auth flows use). Pass null to
 * reset so production code builds its own pool again.
 */
export function __setAuthPoolForTest(fake: pg.Pool | null): void {
  pool = fake;
}

export async function initAuthSchema(p: pg.Pool): Promise<void> {
  const schemaPath = join(__dirname, "schema.sql");
  if (!existsSync(schemaPath)) return;
  const sql = readFileSync(schemaPath, "utf-8");
  await p.query(sql);
  // Migration for pre-existing databases: token_version (JWT invalidation on
  // password change). No-op when the column is already there.
  try {
    await p.query("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0");
  } catch {
    /* column already exists */
  }
}

export async function closeAuthPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
