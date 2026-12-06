// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * Config save merge: masked secrets survive a round-trip, and the zombie
 * memory.chroma section (defaults served by GET /api_CONFIG live in every UI
 * save payload) is dropped when the backend is not chroma.
 *
 * Run: npx tsx src/gateway/config-merge.test.ts
 */
import assert from "node:assert/strict";
import { mergeConfigKeepingSecrets } from "./server.js";

{
  // Zombie chroma: UI round-trips the default section into a sqlite config.
  const merged = mergeConfigKeepingSecrets(
    { memory: { enabled: true, backend: "sqlite", chroma: { url: "http://localhost:8000", collectionName: "claw2_memory" } } },
    { memory: { enabled: true, backend: "sqlite", maxChunks: 500, chroma: { url: "http://localhost:8000", collectionName: "claw2_memory" } } }
  );
  const mem = merged.memory as Record<string, unknown>;
  assert.equal(mem.backend, "sqlite");
  assert.equal("chroma" in mem, false, "chroma section must not persist for a non-chroma backend");

  // A real chroma backend keeps its section.
  const chromaKept = mergeConfigKeepingSecrets(
    {},
    { memory: { enabled: true, backend: "chroma", chroma: { url: "http://127.0.0.1:8000" } } }
  );
  assert.deepEqual((chromaKept.memory as Record<string, unknown>).chroma, { url: "http://127.0.0.1:8000" });

  // No memory section at all — untouched.
  const noMem = mergeConfigKeepingSecrets({}, { llm: { model: "x" } });
  assert.equal("memory" in noMem, false);

  // Masked secrets round-trip from the existing config (MASK = "***").
  const secrets = mergeConfigKeepingSecrets(
    { llm: { apiKey: "real-key" }, gateway: { auth: { apiKey: "gw-key", sessionSecret: "sess" } } },
    { llm: { apiKey: "***" }, gateway: { auth: { apiKey: "***", sessionSecret: "***" } } }
  );
  assert.equal((secrets.llm as Record<string, unknown>).apiKey, "real-key");
  assert.equal(((secrets.gateway as Record<string, unknown>).auth as Record<string, unknown>).apiKey, "gw-key");

  // vision.recognizeSecret round-trips like any other secret: GET masks it,
  // a UI save sends "***" back — the literal mask must never be persisted
  // (it would break signed claims and make them signable by anyone).
  const vision = mergeConfigKeepingSecrets(
    { vision: { enabled: true, recognizeSecret: "real-vision-secret", superuserIds: ["boss"] } },
    { vision: { enabled: true, recognizeSecret: "***", superuserIds: ["boss"] } }
  );
  assert.equal((vision.vision as Record<string, unknown>).recognizeSecret, "real-vision-secret");
}

{
  // Provider profiles are owned by /api/llm/profiles, not by the settings
  // form: a settings round-trip (masked llm section included) keeps the
  // stored profiles and activation, and never injects an undefined
  // activeProfile key into the persisted object.
  const existing = {
    llm: {
      provider: "openai",
      model: "gpt-x",
      apiKey: "real-key",
      profiles: [{ id: "p1", name: "Local", model: "qwen", apiKey: "profile-key" }],
      activeProfile: "p1",
    },
  };
  const merged = mergeConfigKeepingSecrets(existing, {
    llm: { provider: "openai", model: "gpt-x", apiKey: "***", profiles: [{ id: "evil", name: "Evil", model: "m" }], activeProfile: "evil" },
  });
  const llm = merged.llm as Record<string, unknown>;
  assert.deepEqual(llm.profiles, existing.llm.profiles, "stored profiles win over the incoming payload");
  assert.equal(llm.activeProfile, "p1", "stored activation wins");
  assert.equal(llm.apiKey, "real-key");

  // Stored profiles without an activation: a stale incoming activeProfile
  // must not survive (and no undefined-valued key may appear).
  const mergedNoActive = mergeConfigKeepingSecrets(
    { llm: { model: "m", profiles: [{ id: "p1", model: "q" }] } },
    { llm: { model: "m", activeProfile: "stale" } }
  );
  const llm2 = mergedNoActive.llm as Record<string, unknown>;
  assert.equal("activeProfile" in llm2, false, "no stale activation after the merge");
  assert.deepEqual(llm2.profiles, [{ id: "p1", model: "q" }]);

  // No stored profiles: incoming ones are dropped — the settings form can
  // neither create nor smuggle profile entries.
  const noProfiles = mergeConfigKeepingSecrets(
    { llm: { model: "m" } },
    { llm: { model: "m", profiles: [{ id: "x", model: "y" }], activeProfile: "x" } }
  );
  const llm3 = noProfiles.llm as Record<string, unknown>;
  assert.equal("profiles" in llm3, false);
  assert.equal("activeProfile" in llm3, false);
}
console.log("config-merge.test.ts: ok");
