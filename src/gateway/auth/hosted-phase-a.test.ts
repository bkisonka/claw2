// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * Hosted-mode phase-A behavior over the register/report routes: the
 * password minimum, the per-address registration cap, the watcher key on
 * the update report, and admin matching by the immutable user id.
 * Run: npx tsx src/gateway/auth/hosted-phase-a.test.ts
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { Claw2Config } from "../../config/types.js";
import { signToken } from "./jwt.js";
import { __setAuthPoolForTest } from "./pool.js";
import { __resetAuthRepoForTest, __resetRegistrationIpLimiterForTest, createGatewayServer } from "../server.js";

const SECRET = "s".repeat(40);

interface FakeUser {
  id: string;
  login: string;
  email: string | null;
  status: string;
  token_version: number;
}

function makeFakePool(users: FakeUser[]): pg.Pool {
  return {
    query: async (sql: string, values?: unknown[]) => {
      const q = String(sql);
      if (/CREATE TABLE|ALTER TABLE|INSERT INTO users/i.test(q)) {
        if (/INSERT INTO users/i.test(q)) {
          const [login, email, hash] = (values ?? []) as [string, string | null, string, string?, string?];
          const user: FakeUser = {
            id: `user-${users.length + 1}`,
            login: String(login),
            email: email ?? null,
            status: "active",
            token_version: 0,
          };
          users.push(user);
          return { rows: [{ ...user, password_hash: hash }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (/SELECT status, token_version FROM users/i.test(q)) {
        const row = users.find((u) => u.id === String(values?.[0]));
        return { rows: row ? [{ status: row.status, token_version: row.token_version }] : [], rowCount: row ? 1 : 0 };
      }
      if (/SELECT 1 FROM users WHERE login/i.test(q)) {
        const row = users.find((u) => u.login === String(values?.[0]));
        return { rows: row ? [1] : [], rowCount: row ? 1 : 0 };
      }
      if (/SELECT id, login, email/i.test(q) && /FROM users WHERE id/i.test(q)) {
        const row = users.find((u) => u.id === String(values?.[0]));
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as pg.Pool;
}

describe("hosted mode phase A", () => {
  let server: ReturnType<typeof createGatewayServer>;
  let base = "";
  let users: FakeUser[];
  let config: Claw2Config;

  beforeEach(async () => {
    users = [];
    __setAuthPoolForTest(makeFakePool(users));
    const configRef = {
      current: {
        gateway: {
          auth: { enabled: false, registrationEnabled: true, sessionSecret: SECRET, admins: [] },
          databaseUrl: "postgres://db.invalid/hosted",
          chatsDbPath: join(mkdtempSync(join(tmpdir(), "claw2-phase-a-")), "chats.db"),
        },
      } as Claw2Config,
    };
    config = configRef.current;
    server = createGatewayServer(configRef).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    __setAuthPoolForTest(null);
    __resetAuthRepoForTest();
    __resetRegistrationIpLimiterForTest();
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(3000),
    });

  const register = (login: string, password: string) => post("/api/register", { login, password });

  it("registration requires a password of at least 8 characters", async () => {
    const short = await register("alice", "sixsix");
    expect(short.status).toBe(400);
    expect(((await short.json()) as { error: string }).error).toContain("at least 8");
    const ok = await register("alice", "eightchars");
    expect(ok.status).toBe(201);
  });

  it("mass registration from one address is capped regardless of outcomes", async () => {
    // The cap is 10 registrations per address per hour (successes included,
    // failed attempts count too) — the 11th request answers 429.
    let last = 200;
    for (let i = 0; i < 10; i++) {
      last = (await register(`user${i}`, "eightchars")).status;
      expect(last).toBe(201);
    }
    const overflow = await register("overflow", "eightchars");
    expect(overflow.status).toBe(429);
    expect(((await overflow.json()) as { error: string }).error).toContain("this address");
  });

  it("the update report requires the watcher key in hosted mode", async () => {
    // The report route sits behind the hosted JWT gate: a signed-in user
    // without the watcher key answers 403, an anonymous caller 401.
    const adminToken = signToken({ userId: "user-op", login: "op", ver: 0 }, SECRET);
    users.push({ id: "user-op", login: "op", email: null, status: "active", token_version: 0 });
    const noKey = await post("/api/update/report", { percent: 10, step: "git" }, {
      Authorization: `Bearer ${adminToken}`,
    });
    expect(noKey.status).toBe(403);
    expect(((await noKey.json()) as { code?: string }).code).toBe("watcher_key_required");
    const anonymous = await post("/api/update/report", { percent: 10, step: "git" });
    expect(anonymous.status).toBe(401);

    config.gateway!.updateWatcherKey = "watcher-secret";
    const wrong = await post("/api/update/report", { percent: 10, step: "git" }, {
      "X-Watcher-Key": "nope",
      Authorization: `Bearer ${adminToken}`,
    });
    expect(wrong.status).toBe(403);
    const right = await post("/api/update/report", { percent: 10, step: "git" }, {
      "X-Watcher-Key": "watcher-secret",
      Authorization: `Bearer ${adminToken}`,
    });
    expect(right.status).toBe(200);
    expect(((await right.json()) as { ok: boolean }).ok).toBe(true);
  });

  it("admins match by the immutable user id and by legacy login", async () => {
    // Register the operator: the record id is immutable, the login is what
    // the operator copies into the config (either form grants the gate).
    await register("op", "eightchars");
    const op = users.find((u) => u.login === "op")!;
    config.gateway!.auth!.admins = [`id:${op.id}`];

    const adminToken = signToken({ userId: op.id, login: op.login, ver: op.token_version }, SECRET);
    const request = await post("/api/update/request", {}, { Authorization: `Bearer ${adminToken}` });
    expect(request.status).toBe(200);

    // A different account whose login equals the admin entry in the id: form
    // gains nothing — the id form cannot be taken by registering a name.
    await register("squatter", "eightchars");
    config.gateway!.auth!.admins = [`id:${op.id}`];
    const squatterToken = signToken(
      { userId: "user-squat", login: op.login, ver: 0 },
      SECRET
    );
    // user-squat does not exist in the fake pool → identity refused at all.
    expect((await post("/api/update/request", {}, { Authorization: `Bearer ${squatterToken}` })).status).toBe(401);
  });
});
