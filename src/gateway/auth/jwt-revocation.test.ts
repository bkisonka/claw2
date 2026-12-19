// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * JWT revocation through the account's token_version (0.4.0 phase A):
 * a password change bumps the record and every outstanding token dies.
 * Run: npx tsx src/gateway/auth/jwt-revocation.test.ts
 */
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import type { Claw2Config } from "../../config/types.js";
import { signToken } from "./jwt.js";
import { __setAuthPoolForTest } from "./pool.js";
import { invalidateUserAuthState, verifyAuthIdentity, __resetAuthRepoForTest } from "../server.js";

const SECRET = "s".repeat(40);

const config: Claw2Config = {
  gateway: {
    auth: { enabled: false, registrationEnabled: true, sessionSecret: SECRET },
    databaseUrl: "postgres://db.invalid/hosted",
  },
};

function makeFakePool(users: Map<string, { status: string; token_version: number }>): pg.Pool {
  return {
    query: async (sql: string, values?: unknown[]) => {
      if (/SELECT status, token_version FROM users/i.test(sql)) {
        const row = users.get(String(values?.[0]));
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as pg.Pool;
}

function bearerRequest(token: string): IncomingMessage {
  return { headers: { authorization: `Bearer ${token}` } } as unknown as IncomingMessage;
}

describe("JWT revocation (token_version)", () => {
  it("a valid active account verifies with the matching token version", async () => {
    const users = new Map([["user-1", { status: "active", token_version: 0 }]]);
    __setAuthPoolForTest(makeFakePool(users));
    try {
      const token = signToken({ userId: "user-1", login: "alice", ver: 0 }, SECRET);
      invalidateUserAuthState("user-1");
      const identity = await verifyAuthIdentity(config, bearerRequest(token));
      expect(identity).toEqual({ userId: "user-1", login: "alice" });
    } finally {
      __setAuthPoolForTest(null);
      __resetAuthRepoForTest();
    }
  });

  it("a password change bumps token_version and kills outstanding tokens", async () => {
    const users = new Map([["user-1", { status: "active", token_version: 0 }]]);
    __setAuthPoolForTest(makeFakePool(users));
    try {
      const token = signToken({ userId: "user-1", login: "alice", ver: 0 }, SECRET);
      invalidateUserAuthState("user-1");
      expect(await verifyAuthIdentity(config, bearerRequest(token))).not.toBeNull();
      // The password change commits: the record's version is now 1.
      users.set("user-1", { status: "active", token_version: 1 });
      invalidateUserAuthState("user-1");
      expect(await verifyAuthIdentity(config, bearerRequest(token))).toBeNull();
      // A token re-issued after the change verifies again.
      invalidateUserAuthState("user-1");
      const fresh = signToken({ userId: "user-1", login: "alice", ver: 1 }, SECRET);
      expect(await verifyAuthIdentity(config, bearerRequest(fresh))).toEqual({
        userId: "user-1",
        login: "alice",
      });
    } finally {
      __setAuthPoolForTest(null);
      __resetAuthRepoForTest();
    }
  });

  it("non-active accounts and broken tokens are refused", async () => {
    const users = new Map([["user-1", { status: "banned", token_version: 0 }]]);
    __setAuthPoolForTest(makeFakePool(users));
    try {
      const token = signToken({ userId: "user-1", login: "alice", ver: 0 }, SECRET);
      expect(await verifyAuthIdentity(config, bearerRequest(token))).toBeNull();
      expect(await verifyAuthIdentity(config, bearerRequest("garbage"))).toBeNull();
      expect(
        await verifyAuthIdentity(config, bearerRequest(signToken({ userId: "user-1", login: "alice", ver: 0 }, "x".repeat(40))))
      ).toBeNull();
      expect(await verifyAuthIdentity(config, bearerRequest(""))).toBeNull();
    } finally {
      __setAuthPoolForTest(null);
      __resetAuthRepoForTest();
    }
  });
});
