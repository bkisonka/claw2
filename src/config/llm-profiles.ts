// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * LLM provider profiles: named presets under `llm.profiles`, activation via
 * `llm.activeProfile`. The active profile's fields are overlaid onto the
 * plain `llm` section (full replace of the managed fields), so the rest of
 * the runtime — `createClient`, per-chat model override, connections status —
 * keeps reading `llm.*` unchanged.
 */
import type { Claw2Config, LlmProfile } from "./types.js";

/** Size caps for profile fields: the config file (and the hosted per-user DB
 * row) must not grow unbounded through profile entries. A profile storage is
 * also capped (normalizeLlmProfiles drops the excess). */
export const LLM_PROFILE_LIMITS = {
  /** Maximum profiles per llm section. */
  count: 64,
  /** name / model / provider / baseURL / apiKey, in characters. */
  name: 128,
  model: 256,
  provider: 64,
  baseURL: 2048,
  apiKey: 4096,
  /** maxTokens ceiling. */
  maxTokens: 10_000_000,
} as const;

function cleanString(value: unknown, cap: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > cap) return undefined;
  return trimmed;
}

function cleanApiKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // Keys are trimmed at the edges like every other string field, but an
  // all-whitespace or oversized value is dropped rather than kept as a
  // fake credential.
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > LLM_PROFILE_LIMITS.apiKey) return undefined;
  return trimmed;
}

/**
 * Normalize raw `llm.profiles` from untrusted config input: keep only valid
 * entries, rebuild each object field-by-field (unknown keys dropped), dedupe
 * by id. Hand-edited YAML with a missing name falls back to the id; an entry
 * without an id or a model is unusable and dropped.
 */
export function normalizeLlmProfiles(value: unknown): LlmProfile[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: LlmProfile[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (out.length >= LLM_PROFILE_LIMITS.count) break;
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const id = cleanString(raw.id, LLM_PROFILE_LIMITS.model);
    const model = cleanString(raw.model, LLM_PROFILE_LIMITS.model);
    if (!id || !model || seen.has(id)) continue;
    seen.add(id);
    const name = cleanString(raw.name, LLM_PROFILE_LIMITS.name) ?? id;
    const profile: LlmProfile = { id, name, model };
    const provider = cleanString(raw.provider, LLM_PROFILE_LIMITS.provider);
    if (provider) profile.provider = provider;
    const baseURL = cleanString(raw.baseURL, LLM_PROFILE_LIMITS.baseURL);
    if (baseURL) profile.baseURL = baseURL;
    const apiKey = cleanApiKey(raw.apiKey);
    if (apiKey) profile.apiKey = apiKey;
    if (typeof raw.enableThinking === "boolean") profile.enableThinking = raw.enableThinking;
    if (raw.systemPromptMode === "full" || raw.systemPromptMode === "compact") {
      profile.systemPromptMode = raw.systemPromptMode;
    }
    if (
      typeof raw.maxTokens === "number" &&
      Number.isFinite(raw.maxTokens) &&
      raw.maxTokens > 0 &&
      raw.maxTokens <= LLM_PROFILE_LIMITS.maxTokens
    ) {
      profile.maxTokens = Math.floor(raw.maxTokens);
    }
    out.push(profile);
  }
  return out.length ? out : undefined;
}

/** The active profile id: a non-empty string referring to an existing profile. */
export function normalizeActiveProfile(value: unknown, profiles: LlmProfile[] | undefined): string | undefined {
  const id = cleanString(value, LLM_PROFILE_LIMITS.model);
  if (!id || !profiles?.length) return undefined;
  return profiles.some((p) => p.id === id) ? id : undefined;
}

/**
 * Overlay the active profile's managed fields onto `llm.*`, replacing them
 * wholesale: a field the profile does not define is cleared on `llm`, never
 * inherited from the previous values (the operator's key must not ride along
 * under a keyless profile). Pure: returns a new config object.
 */
export function applyActiveLlmProfile(config: Claw2Config): Claw2Config {
  const llm = config.llm;
  if (!llm) return config;
  const activeId = normalizeActiveProfile(llm.activeProfile, llm.profiles);
  if (!activeId) return config;
  const profile = llm.profiles!.find((p) => p.id === activeId)!;
  const merged: Claw2Config["llm"] = { ...llm };
  merged.model = profile.model;
  if (profile.provider) merged.provider = profile.provider;
  if (profile.baseURL) merged.baseURL = profile.baseURL;
  else delete merged.baseURL;
  merged.apiKey = profile.apiKey ?? "";
  if (typeof profile.enableThinking === "boolean") merged.enableThinking = profile.enableThinking;
  else delete merged.enableThinking;
  if (profile.systemPromptMode) merged.systemPromptMode = profile.systemPromptMode;
  else delete merged.systemPromptMode;
  if (typeof profile.maxTokens === "number") merged.maxTokens = profile.maxTokens;
  else delete merged.maxTokens;
  return { ...config, llm: merged };
}

/**
 * Hosted-mode isolation: profiles are per-tenant. When the tenant's own
 * config carries no profiles (and no activeProfile), the operator's file
 * config must not hand theirs down — the merged view drops them, so neither
 * the operator's endpoints nor their keys leak into a tenant request.
 * Mutates `merged` in place (same style as applyTenantSecretGuards).
 */
export function stripInheritedLlmProfiles(
  merged: Claw2Config,
  ownOverrides: Record<string, unknown> | null | undefined
): void {
  if (!merged.llm) return;
  const own = (ownOverrides as { llm?: Record<string, unknown> } | null | undefined)?.llm;
  const ownProfiles = Array.isArray(own?.profiles) && own.profiles.length > 0;
  const ownActive = typeof own?.activeProfile === "string" && !!own.activeProfile.trim();
  if (ownProfiles || ownActive) return;
  const llm = merged.llm as unknown as Record<string, unknown>;
  delete llm.profiles;
  delete llm.activeProfile;
}

/**
 * True when the tenant manages the LLM through their own profiles: their
 * overrides carry a profiles array or an activeProfile. Used by the tenant
 * secret guards — a profile-pointed endpoint gets the profile's key or none,
 * never the operator's env key.
 */
export function tenantOwnsLlmViaProfiles(ownOverrides: Record<string, unknown> | null | undefined): boolean {
  const own = (ownOverrides as { llm?: Record<string, unknown> } | null | undefined)?.llm;
  if (!own || typeof own !== "object") return false;
  const ownProfiles = Array.isArray(own.profiles) && own.profiles.length > 0;
  const ownActive = typeof own.activeProfile === "string" && !!own.activeProfile.trim();
  return ownProfiles || ownActive;
}
