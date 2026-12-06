// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Claw2Config } from "../config/types.js";
import { createGatewayServer } from "./server.js";

const JSON_HEADERS = { "Content-Type": "application/json" };

/** Provider-profile routes over a temp YAML config, with a local
 * OpenAI-compatible upstream inside the test (no external network). */
describe("LLM provider profiles API", () => {
  let server: ReturnType<typeof createGatewayServer>;
  let base = "";
  let workDir = "";
  let configPath = "";
  let upstream: Server;
  let upstreamBase = "";

  beforeEach(async () => {
    workDir = mkdtempSync(join(tmpdir(), "claw2-profiles-"));
    configPath = join(workDir, "claw2.yaml");
    process.env.CLAW2_CONFIG_PATH = configPath;
    const configRef = {
      current: { llm: { provider: "openai", model: "base-model", baseURL: "http://127.0.0.1:1" } } as Claw2Config,
    };
    server = createGatewayServer(configRef).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP test listener");
    base = `http://127.0.0.1:${address.port}`;
    upstream = createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ id: "zeta" }, { id: "alpha" }, { id: "whisper-1" }, { id: "text-embedding-3-small" }],
        }),
      );
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const upstreamAddress = upstream.address();
    if (!upstreamAddress || typeof upstreamAddress === "string") throw new Error("Expected a TCP upstream listener");
    upstreamBase = `http://127.0.0.1:${upstreamAddress.port}`;
  });

  afterEach(async () => {
    delete process.env.CLAW2_CONFIG_PATH;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    const upstreamClosed = once(upstream, "close");
    upstream.close();
    upstream.closeAllConnections();
    await upstreamClosed;
    rmSync(workDir, { recursive: true, force: true });
  });

  async function createProfile(body: Record<string, unknown>): Promise<{ id: string; [k: string]: unknown }> {
    const response = await fetch(`${base}/api/llm/profiles`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { profile: { id: string; [k: string]: unknown } };
    return payload.profile;
  }

  it("creates, lists masked, activates, and materializes the active profile", async () => {
    const profile = await createProfile({ name: "Local", model: "qwen-local", baseURL: upstreamBase, apiKey: "secret-key" });
    expect(profile.apiKey).toBe("***");

    const list = (await (await fetch(`${base}/api/llm/profiles`)).json()) as {
      profiles: Array<{ apiKey?: string }>;
      activeProfile: string | null;
    };
    expect(list.profiles).toHaveLength(1);
    expect(list.profiles[0]!.apiKey).toBe("***");
    expect(list.activeProfile).toBeNull();

    const activated = await fetch(`${base}/api/llm/profiles/activate`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ id: profile.id }),
    });
    expect(activated.status).toBe(200);
    expect(((await activated.json()) as { activeProfile: string }).activeProfile).toBe(profile.id);

    // The YAML stores the real key and the activation; the runtime config
    // materializes the profile onto llm.* (model visible as "current").
    const yaml = readFileSync(configPath, "utf-8");
    expect(yaml).toContain("activeProfile");
    expect(yaml).toContain("secret-key");

    const models = (await (await fetch(`${base}/api/llm/models`)).json()) as { models: string[]; current: string };
    expect(models.current).toBe("qwen-local");
    expect(models.models).toContain("alpha");
    expect(models.models).toContain("zeta");
    // Non-chat models are filtered out; the chat model tops the list.
    expect(models.models).not.toContain("whisper-1");
    expect(models.models).not.toContain("text-embedding-3-small");
    expect(models.models[0]).toBe("qwen-local");
  });

  it("patching with the *** sentinel keeps the stored key, an empty value clears it", async () => {
    const profile = await createProfile({ name: "P1", model: "m1", baseURL: upstreamBase, apiKey: "stored-key" });

    const patched = await fetch(`${base}/api/llm/profiles`, {
      method: "PATCH",
      headers: JSON_HEADERS,
      body: JSON.stringify({ id: profile.id, name: "P1 renamed", model: "m2", apiKey: "***" }),
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { profile: { model: string; apiKey?: string } }).profile).toEqual({
      id: profile.id,
      name: "P1 renamed",
      model: "m2",
      baseURL: upstreamBase,
      apiKey: "***",
    });
    expect(readFileSync(configPath, "utf-8")).toContain("stored-key");

    const cleared = await fetch(`${base}/api/llm/profiles`, {
      method: "PATCH",
      headers: JSON_HEADERS,
      body: JSON.stringify({ id: profile.id, name: "P1 renamed", model: "m2", apiKey: "" }),
    });
    expect(cleared.status).toBe(200);
    const yaml = readFileSync(configPath, "utf-8");
    expect(yaml).not.toContain("stored-key");
    expect(yaml).toContain("P1 renamed");
  });

  it("lists models for a stored profile by id and previews them for an unsaved one", async () => {
    const profile = await createProfile({ name: "Up", model: "cur-model", baseURL: upstreamBase, apiKey: "k" });

    const byProfile = (await (await fetch(`${base}/api/llm/models?profile=${profile.id}`)).json()) as {
      models: string[];
      current: string;
    };
    expect(byProfile.current).toBe("cur-model");
    expect(byProfile.models[0]).toBe("cur-model");
    expect(byProfile.models).toContain("alpha");
    expect(byProfile.models).not.toContain("whisper-1");

    const missing = await fetch(`${base}/api/llm/models?profile=no-such-id`);
    expect(missing.status).toBe(404);

    const preview = (await (
      await fetch(`${base}/api/llm/models`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ baseURL: upstreamBase, apiKey: "typed-key", model: "cur-model" }),
      })
    ).json()) as { models: string[]; current: string };
    expect(preview.current).toBe("cur-model");
    expect(preview.models).toContain("zeta");

    const noBase = await fetch(`${base}/api/llm/models`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({}) });
    expect(noBase.status).toBe(400);
  });

  it("deletes a profile and clears the dangling activation", async () => {
    const profile = await createProfile({ name: "Gone", model: "m", baseURL: upstreamBase });
    await fetch(`${base}/api/llm/profiles/activate`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ id: profile.id }) });

    const deleted = await fetch(`${base}/api/llm/profiles`, {
      method: "DELETE",
      headers: JSON_HEADERS,
      body: JSON.stringify({ id: profile.id }),
    });
    expect(deleted.status).toBe(200);
    const payload = (await deleted.json()) as { activeProfile: string | null };

    const list = (await (await fetch(`${base}/api/llm/profiles`)).json()) as {
      profiles: unknown[];
      activeProfile: string | null;
    };
    expect(list.profiles).toHaveLength(0);
    expect(list.activeProfile).toBeNull();
    expect(payload.activeProfile).toBeNull();

    const repeat = await fetch(`${base}/api/llm/profiles`, {
      method: "DELETE",
      headers: JSON_HEADERS,
      body: JSON.stringify({ id: profile.id }),
    });
    expect(repeat.status).toBe(404);
  });

  it("rejects a profile without a model and an unknown activation id", async () => {
    const noModel = await fetch(`${base}/api/llm/profiles`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: "NoModel" }),
    });
    expect(noModel.status).toBe(400);

    const activate = await fetch(`${base}/api/llm/profiles/activate`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ id: "missing" }),
    });
    expect(activate.status).toBe(404);
  });

  it("enforces field size caps and the baseURL format", async () => {
    const tooLong = "x".repeat(200);
    const longName = await fetch(`${base}/api/llm/profiles`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: tooLong, model: "m" }),
    });
    expect(longName.status).toBe(400);
    expect(((await longName.json()) as { error: string }).error).toContain("name is too long");

    const badUrl = await fetch(`${base}/api/llm/profiles`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: "Bad", model: "m", baseURL: "ftp://127.0.0.1:1" }),
    });
    expect(badUrl.status).toBe(400);
    expect(((await badUrl.json()) as { error: string }).error).toContain("http(s)");

    const notUrl = await fetch(`${base}/api/llm/profiles`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: "Bad", model: "m", baseURL: "not a url" }),
    });
    expect(notUrl.status).toBe(400);
  });
});
