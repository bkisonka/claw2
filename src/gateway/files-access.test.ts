// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type pg from "pg";
import type { Claw2Config } from "../config/types.js";
import { signToken } from "./auth/jwt.js";
import { __setAuthPoolForTest } from "./auth/pool.js";
import { initDb } from "./db/index.js";
import { createGatewayServer } from "./server.js";

it("serves personal file reads with a path grant or gateway key, and preserves fail-closed auth", async () => {
  const agentsDir = mkdtempSync(join(tmpdir(), "claw2-file-access-"));
  const auth = { enabled: true, apiKey: "local-test-gateway-key" };
  const config: Claw2Config = { agentsDir, gateway: { auth } };
  mkdirSync(join(agentsDir, "output"));
  writeFileSync(join(agentsDir, "output", "test file.png"), "first");
  writeFileSync(join(agentsDir, "output", "second.png"), "second");
  const server = createGatewayServer({ current: config }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const base = `http://127.0.0.1:${address.port}`;
    const get = (path: string, init?: RequestInit) => fetch(`${base}${path}`, { signal: AbortSignal.timeout(3000), ...init });
    const first = "/files/output/test%20file.png";
    const headers = { "X-API-Key": auth.apiKey };
    const issueUrl = `/api/files-token?${new URLSearchParams({ path: first })}`;
    expect((await get(first)).status).toBe(401);
    expect((await get(issueUrl)).status).toBe(401);
    const issue = await get(issueUrl, { headers });
    expect(issue.status).toBe(200);
    const { k } = await issue.json() as { k: string };
    const q = new URLSearchParams({ k });
    expect(await (await get(`${first}?${q}`)).text()).toBe("first");
    expect(await (await get(first, { headers })).text()).toBe("first");
    expect((await get(`/files/output/second.png?${q}`)).status).toBe(401);
    expect((await get(`${first}?${q}`, { method: "DELETE" })).status).toBe(401);
    auth.apiKey = "";
    expect((await get(`${first}?${q}`)).status).toBe(401);
    auth.apiKey = headers["X-API-Key"];
    config.gateway!.auth!.registrationEnabled = true;
    expect((await get(`${first}?${q}`)).status).toBe(401);
    config.gateway!.auth!.registrationEnabled = false;
    auth.enabled = false;
    expect(await (await get(first)).text()).toBe("first");
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    rmSync(agentsDir, { recursive: true, force: true });
  }
});

it("hosted mode: a file token is only issued for files the caller owns", async () => {
  const agentsDir = mkdtempSync(join(tmpdir(), "claw2-file-owner-"));
  const dbPath = join(mkdtempSync(join(tmpdir(), "claw2-file-owner-db-")), "chats.db");
  const sessionSecret = "s".repeat(40);
  const config: Claw2Config = {
    agentsDir,
    gateway: {
      auth: { enabled: false, registrationEnabled: true, sessionSecret },
      databaseUrl: "postgres://db.invalid/hosted",
      chatsDbPath: dbPath,
    },
  };
  // Two accounts (the fake auth pool answers the identity lookup without a
  // live PostgreSQL): each user has their own chat and session-prefixed file.
  const authRows = new Map<string, { status: string; token_version: number }>([
    ["user-op", { status: "active", token_version: 0 }],
    ["user-alice", { status: "active", token_version: 0 }],
  ]);
  const fakePool = {
    query: async (sql: string, values?: unknown[]) => {
      if (/SELECT status, token_version FROM users/i.test(sql)) {
        const row = authRows.get(String(values?.[0]));
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as pg.Pool;
  __setAuthPoolForTest(fakePool);
  const repo = initDb(dbPath);
  repo.ensureChat("sess-op-1", "user-op", "Operator chat");
  repo.ensureChat("sess-alice-1", "user-alice", "Alice chat");
  mkdirSync(join(agentsDir, "uploads"));
  writeFileSync(join(agentsDir, "uploads", "sess-op-1-operator-cat.png"), "operator");
  writeFileSync(join(agentsDir, "uploads", "sess-alice-1-alice-cat.png"), "alice");

  const server = createGatewayServer({ current: config }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const base = `http://127.0.0.1:${address.port}`;
    const issue = (path: string, userId: string) =>
      fetch(`${base}/api/files-token?${new URLSearchParams({ path })}`, {
        signal: AbortSignal.timeout(3000),
        headers: {
          Authorization: `Bearer ${signToken({ userId, login: userId, ver: 0 }, sessionSecret)}`,
        },
      });

    // The operator's own file: token issued, download works.
    const own = await issue("/files/uploads/sess-op-1-operator-cat.png", "user-op");
    expect(own.status).toBe(200);
    const { k } = (await own.json()) as { k: string };
    // In hosted mode the k-grant travels together with the JWT: the download
    // verifies that the grant's user matches the authenticated caller.
    const read = await fetch(
      `${base}/files/uploads/sess-op-1-operator-cat.png?${new URLSearchParams({ k })}`,
      { signal: AbortSignal.timeout(3000), headers: { Authorization: `Bearer ${signToken({ userId: "user-op", login: "user-op", ver: 0 }, sessionSecret)}` } },
    );
    expect(await read.text()).toBe("operator");

    // Alice's file is invisible to the operator, and vice versa.
    const foreign = await issue("/files/uploads/sess-alice-1-alice-cat.png", "user-op");
    expect(foreign.status).toBe(404);
    expect(((await foreign.json()) as { code?: string }).code).toBe("file_not_found");
    const aliceOwn = await issue("/files/uploads/sess-alice-1-alice-cat.png", "user-alice");
    expect(aliceOwn.status).toBe(200);
    const opFileForAlice = await issue("/files/uploads/sess-op-1-operator-cat.png", "user-alice");
    expect(opFileForAlice.status).toBe(404);
    // Unknown names fail for everyone.
    const bogus = await issue("/files/uploads/unknown-name.png", "user-op");
    expect(bogus.status).toBe(404);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    __setAuthPoolForTest(null);
    rmSync(agentsDir, { recursive: true, force: true });
    rmSync(dbPath, { recursive: true, force: true });
  }
});
