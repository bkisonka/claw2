// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { describe, expect, it } from "vitest";
import type { Claw2Config } from "./types.js";
import {
  applyActiveLlmProfile,
  normalizeActiveProfile,
  normalizeLlmProfiles,
  stripInheritedLlmProfiles,
  tenantOwnsLlmViaProfiles,
} from "./llm-profiles.js";

describe("normalizeLlmProfiles", () => {
  it("keeps valid entries and rebuilds them field-by-field", () => {
    const profiles = normalizeLlmProfiles([
      {
        id: " p1 ",
        name: "  OpenRouter  ",
        model: " anthropic/claude-sonnet ",
        provider: "openrouter",
        baseURL: " https://openrouter.ai/api ",
        apiKey: "  sk-test  ",
        enableThinking: true,
        systemPromptMode: "compact",
        maxTokens: 4096.7,
        sneaky: "dropped",
      },
    ]);
    expect(profiles).toEqual([
      {
        id: "p1",
        name: "OpenRouter",
        model: "anthropic/claude-sonnet",
        provider: "openrouter",
        baseURL: "https://openrouter.ai/api",
        apiKey: "sk-test",
        enableThinking: true,
        systemPromptMode: "compact",
        maxTokens: 4096,
      },
    ]);
  });

  it("falls back to the id as name and drops unusable entries", () => {
    const profiles = normalizeLlmProfiles([
      { id: "a", model: "m1" },
      { id: "", model: "m2" },
      { id: "b" },
      "not-an-object",
      null,
      { id: "a", model: "duplicate", name: "dup" },
    ]);
    expect(profiles).toEqual([{ id: "a", name: "a", model: "m1" }]);
  });

  it("rejects non-arrays and empty arrays", () => {
    expect(normalizeLlmProfiles(undefined)).toBeUndefined();
    expect(normalizeLlmProfiles("nope")).toBeUndefined();
    expect(normalizeLlmProfiles([{ id: "x" }])).toBeUndefined();
  });
});

describe("normalizeActiveProfile", () => {
  const profiles = normalizeLlmProfiles([{ id: "a", model: "m" }, { id: "b", model: "m" }]);

  it("accepts only ids of existing profiles", () => {
    expect(normalizeActiveProfile(" a ", profiles)).toBe("a");
    expect(normalizeActiveProfile("missing", profiles)).toBeUndefined();
    expect(normalizeActiveProfile(42, profiles)).toBeUndefined();
    expect(normalizeActiveProfile("a", undefined)).toBeUndefined();
  });
});

describe("applyActiveLlmProfile", () => {
  const base = {
    llm: {
      model: "old-model",
      apiKey: "operator-key",
      baseURL: "https://old.example.com",
      enableThinking: true,
      systemPromptMode: "full" as const,
      maxTokens: 100,
      profiles: [
        { id: "p1", name: "Full", model: "gpt-x", baseURL: "https://p1.example.com", apiKey: "key-1", maxTokens: 8192 },
        { id: "p2", name: "Local", model: "qwen", enableThinking: false, systemPromptMode: "compact" as const },
      ],
      activeProfile: "p2",
    },
  } as unknown as Claw2Config;

  it("replaces managed fields wholesale and is pure", () => {
    const applied = applyActiveLlmProfile(base);
    expect(applied.llm).toEqual({
      model: "qwen",
      apiKey: "",
      enableThinking: false,
      systemPromptMode: "compact",
      profiles: base.llm!.profiles,
      activeProfile: "p2",
    });
    // The input config is untouched.
    expect(base.llm!.model).toBe("old-model");
    expect(base.llm!.apiKey).toBe("operator-key");
    expect(base.llm!.baseURL).toBe("https://old.example.com");
  });

  it("carries the profile key when present and keeps an informational provider", () => {
    const applied = applyActiveLlmProfile({
      llm: { model: "old", provider: "openai", apiKey: "old", profiles: base.llm!.profiles!, activeProfile: "p1" },
    } as Claw2Config);
    expect(applied.llm!.model).toBe("gpt-x");
    expect(applied.llm!.apiKey).toBe("key-1");
    expect(applied.llm!.baseURL).toBe("https://p1.example.com");
    expect(applied.llm!.provider).toBe("openai");
    expect(applied.llm!.maxTokens).toBe(8192);
    expect(applied.llm!.enableThinking).toBeUndefined();
  });

  it("ignores a dangling activeProfile", () => {
    const config = {
      llm: { model: "keep", apiKey: "keep", profiles: [{ id: "p1", model: "m" }], activeProfile: "gone" },
    } as unknown as Claw2Config;
    expect(applyActiveLlmProfile(config)).toEqual({
      llm: { model: "keep", apiKey: "keep", profiles: [{ id: "p1", model: "m" }], activeProfile: "gone" },
    });
  });

  it("no-ops without profiles or llm", () => {
    expect(applyActiveLlmProfile({ llm: { model: "m", activeProfile: "x" } } as Claw2Config)).toEqual({
      llm: { model: "m", activeProfile: "x" },
    });
    expect(applyActiveLlmProfile({} as Claw2Config)).toEqual({});
  });
});

describe("stripInheritedLlmProfiles", () => {
  const merged = () =>
    ({
      llm: {
        model: "m",
        apiKey: "operator-key",
        baseURL: "https://operator.example.com",
        profiles: [{ id: "op", name: "Operator", model: "op-model", apiKey: "operator-key" }],
        activeProfile: "op",
      },
    }) as unknown as Claw2Config;

  it("drops operator profiles when the tenant has none of their own", () => {
    const config = merged();
    stripInheritedLlmProfiles(config, { llm: { model: "m", apiKey: "tenant-key" } });
    expect(config.llm!.profiles).toBeUndefined();
    expect(config.llm!.activeProfile).toBeUndefined();
    expect(config.llm!.model).toBe("m"); // plain fields stay as deepMerge produced them
    expect(config.llm!.apiKey).toBe("operator-key"); // applyTenantSecretGuards decides that separately
  });

  it("keeps everything when the tenant owns profiles or activation", () => {
    const config = merged();
    const own = { llm: { profiles: [{ id: "t1", model: "tm" }], activeProfile: "t1" } };
    stripInheritedLlmProfiles(config, own);
    expect(config.llm!.profiles).toEqual(merged().llm!.profiles);
    expect(config.llm!.activeProfile).toBe("op");
  });

  it("strips when the tenant overrides carry no llm section at all", () => {
    const config = merged();
    stripInheritedLlmProfiles(config, null);
    expect(config.llm!.profiles).toBeUndefined();
    stripInheritedLlmProfiles(config, {});
    expect(config.llm!.activeProfile).toBeUndefined();
  });
});

describe("tenantOwnsLlmViaProfiles", () => {
  it("detects tenant-owned profiles or activation", () => {
    expect(tenantOwnsLlmViaProfiles({ llm: { profiles: [{ id: "t", model: "m" }] } })).toBe(true);
    expect(tenantOwnsLlmViaProfiles({ llm: { activeProfile: "t" } })).toBe(true);
    expect(tenantOwnsLlmViaProfiles({ llm: { baseURL: "https://x", apiKey: "k" } })).toBe(false);
    expect(tenantOwnsLlmViaProfiles({ llm: { profiles: [] } })).toBe(false);
    expect(tenantOwnsLlmViaProfiles(null)).toBe(false);
  });
});
