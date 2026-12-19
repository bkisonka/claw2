// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { afterEach, describe, expect, it } from "vitest";
import type { Claw2Config } from "./types.js";
import {
  applyTenantSecretGuards,
  deepMergeConfig,
  getEffectiveConfig,
  isRegistrationIntended,
  isRegistrationMode,
} from "./tenant-merge.js";

/** A fully configured hosted base: guards only fire when the mode is intended. */
function hostedConfig(extra?: Partial<Claw2Config>): Claw2Config {
  return {
    ...extra,
    gateway: {
      auth: { enabled: false, registrationEnabled: true, sessionSecret: "s".repeat(32) },
      databaseUrl: "postgres://db/hosted",
    },
  };
}

const envDesktop = process.env.CLAW2_DESKTOP;
afterEach(() => {
  if (envDesktop === undefined) delete process.env.CLAW2_DESKTOP;
  else process.env.CLAW2_DESKTOP = envDesktop;
});

describe("hosted mode predicates", () => {
  it("isRegistrationMode requires registration, databaseUrl and a 32+ char secret", () => {
    expect(isRegistrationMode(hostedConfig())).toBe(true);
    expect(
      isRegistrationMode({
        gateway: { auth: { registrationEnabled: true, sessionSecret: "s".repeat(32) } },
      } as Claw2Config)
    ).toBe(false);
    expect(
      isRegistrationMode({
        gateway: { auth: { registrationEnabled: true, sessionSecret: "short" }, databaseUrl: "pg://" },
      } as Claw2Config)
    ).toBe(false);
    process.env.CLAW2_DESKTOP = "1";
    expect(isRegistrationMode(hostedConfig())).toBe(false);
  });

  it("isRegistrationIntended fails closed on a half-configured setup", () => {
    expect(
      isRegistrationIntended({
        gateway: { auth: { registrationEnabled: true, sessionSecret: "short" }, databaseUrl: "pg://" },
      } as Claw2Config)
    ).toBe(true);
    expect(
      isRegistrationIntended({ gateway: { auth: { registrationEnabled: true } } } as Claw2Config)
    ).toBe(false);
    process.env.CLAW2_DESKTOP = "1";
    expect(isRegistrationIntended(hostedConfig())).toBe(false);
  });
});

describe("deepMergeConfig", () => {
  it("merges nested objects, replaces arrays, keeps base on undefined/null", () => {
    const merged = deepMergeConfig(
      { llm: { model: "a", apiKey: "op-key", tags: ["x"], note: null } },
      { llm: { model: "b", tags: ["y", "z"], note: null, extra: 1 } }
    );
    expect(merged).toEqual({ llm: { model: "b", apiKey: "op-key", tags: ["y", "z"], note: null, extra: 1 } });
  });

  it("returns the base untouched without overrides", () => {
    const base = { llm: { model: "a" } };
    expect(deepMergeConfig(base, null)).toBe(base);
    expect(deepMergeConfig(base, {})).toEqual(base);
  });
});

describe("applyTenantSecretGuards", () => {
  const operator = hostedConfig({
    llm: { model: "op-model", apiKey: "op-key", baseURL: "https://op.example.com" },
    memory: { enabled: true, embeddingApiKey: "op-emb-key" },
  } as Partial<Claw2Config>);

  /** The real pipeline order: deepMerge produces the merged view, then the guards run. */
  function applyGuards(overrides: Partial<Claw2Config>): Claw2Config {
    const merged = deepMergeConfig(
      structuredClone(operator) as unknown as Record<string, unknown>,
      overrides as Record<string, unknown>
    ) as Claw2Config;
    applyTenantSecretGuards(merged, overrides);
    return merged;
  }

  it("keeps the operator key when the tenant only picks a model", () => {
    const merged = applyGuards({ llm: { model: "tenant-model" } });
    expect(merged.llm!.apiKey).toBe("op-key");
    expect(merged.llm!.noOperatorApiKeyFallback).toBeUndefined();
  });

  it("strips the operator key when the tenant points at their own endpoint without one", () => {
    const merged = applyGuards({ llm: { baseURL: "https://tenant.example.com" } });
    expect(merged.llm!.apiKey).toBe("");
    expect(merged.llm!.noOperatorApiKeyFallback).toBe(true);
  });

  it("uses the tenant key when the tenant endpoint carries one", () => {
    const merged = applyGuards({ llm: { baseURL: "https://tenant.example.com", apiKey: "tenant-key" } });
    expect(merged.llm!.apiKey).toBe("tenant-key");
    expect(merged.llm!.noOperatorApiKeyFallback).toBeUndefined();
  });

  it("guards voice endpoints the same way", () => {
    const merged = applyGuards({
      voice: { sttUrl: "https://tenant.example.com/stt", ttsUrl: "https://tenant.example.com/tts", ttsApiKey: "tts-key" },
    } as Partial<Claw2Config>);
    expect(merged.voice!.sttApiKey).toBe("");
    expect(merged.voice!.sttNoOperatorFallback).toBe(true);
    expect(merged.voice!.ttsApiKey).toBe("tts-key");
  });

  it("strips the operator embedding key when the tenant points the LLM (embeddings follow it)", () => {
    const merged = applyGuards({ llm: { baseURL: "https://tenant.example.com" } });
    expect(merged.memory!.embeddingApiKey).toBe("");
  });

  it("keeps the operator embedding key when the tenant sets an explicit embedding URL", () => {
    const merged = applyGuards({
      llm: { baseURL: "https://tenant.example.com" },
      memory: { embeddingBaseURL: "https://emb.example.com" },
    } as Partial<Claw2Config>);
    expect(merged.memory!.embeddingApiKey).toBe("op-emb-key");
  });

  it("is a no-op outside hosted mode", () => {
    const merged = {
      gateway: { auth: { enabled: false } },
      llm: { model: "m", apiKey: "op-key" },
    } as unknown as Claw2Config;
    applyTenantSecretGuards(merged, { llm: { baseURL: "https://tenant.example.com" } });
    expect(merged.llm!.apiKey).toBe("op-key");
  });
});

describe("getEffectiveConfig", () => {
  it("returns the file config untouched for a user without own rows", () => {
    const file = hostedConfig({ llm: { model: "op-model", apiKey: "op-key" } });
    expect(getEffectiveConfig(file, null)).toBe(file);
    expect(getEffectiveConfig(file, {})).toBe(file);
  });

  it("the policy filter strips admin-owned keys from a stale DB row", () => {
    const file = hostedConfig();
    const effective = getEffectiveConfig(file, {
      llm: { model: "tenant-model" },
      gateway: { auth: { apiKey: "smuggled" } },
      agentsDir: "/etc",
    } as unknown as Record<string, unknown>);
    expect(effective.llm!.model).toBe("tenant-model");
    expect(effective.gateway!.auth!.apiKey).toBeUndefined();
    expect(effective.agentsDir).toBeUndefined();
  });

  it("operator profiles never reach a tenant; tenant profiles materialize", () => {
    const file = hostedConfig({
      llm: {
        model: "op-model",
        apiKey: "op-key",
        profiles: [{ id: "op1", name: "Operator", model: "op-m", apiKey: "op-profile-key" }],
        activeProfile: "op1",
      },
    } as Partial<Claw2Config>);
    const effective = getEffectiveConfig(file, {
      llm: {
        profiles: [{ id: "t1", name: "Tenant", model: "tenant-m", apiKey: "tenant-key", baseURL: "https://tenant.example.com" }],
        activeProfile: "t1",
      },
    } as unknown as Record<string, unknown>);
    expect(effective.llm!.model).toBe("tenant-m");
    expect(effective.llm!.apiKey).toBe("tenant-key");
    expect(effective.llm!.baseURL).toBe("https://tenant.example.com");
    expect(effective.llm!.profiles).toEqual([
      { id: "t1", name: "Tenant", model: "tenant-m", apiKey: "tenant-key", baseURL: "https://tenant.example.com" },
    ]);
  });

  it("a tenant without profiles does not inherit the operator's profile list", () => {
    const file = hostedConfig({
      llm: {
        model: "op-model",
        apiKey: "op-key",
        profiles: [{ id: "op1", name: "Operator", model: "op-m", apiKey: "op-profile-key" }],
        activeProfile: "op1",
      },
    } as Partial<Claw2Config>);
    const effective = getEffectiveConfig(file, { llm: { model: "tenant-model" } } as unknown as Record<string, unknown>);
    expect(effective.llm!.profiles).toBeUndefined();
    expect(effective.llm!.activeProfile).toBeUndefined();
    expect(effective.llm!.model).toBe("tenant-model");
  });
});
