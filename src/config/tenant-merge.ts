// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * Tenant merge (0.4.0): how the operator's file config and a hosted user's
 * personal config become the effective config for a request. Extracted from
 * the gateway handler so the security-relevant merge is unit-testable
 * (key inheritance, stripping on override, embeddings fallback).
 *
 * Layering: the user's config passes the policy filter first
 * (user-config-policy.ts, default-deny), then deep-merges over the file
 * config, then LLM profiles resolve (operator profiles stripped unless the
 * tenant carries their own; the active profile overlays llm.*), then the
 * tenant secret guards run deny-only.
 */
import type { Claw2Config } from "./types.js";
import { applyUserConfigPolicy } from "./user-config-policy.js";
import { applyActiveLlmProfile, stripInheritedLlmProfiles, tenantOwnsLlmViaProfiles } from "./llm-profiles.js";

/** True when hosted mode is fully configured (JWT auth operational). */
export function isRegistrationMode(config: Claw2Config): boolean {
  // Individual desktop client: without multi-user JWT (hosted mode is not touched).
  if (process.env.CLAW2_DESKTOP === "1") return false;
  return !!(
    config.gateway?.auth?.registrationEnabled &&
    config.gateway?.databaseUrl?.trim() &&
    config.gateway?.auth?.sessionSecret &&
    config.gateway.auth.sessionSecret.length >= 32
  );
}

/**
 * True when an operator INTENDS hosted mode (registrationEnabled + databaseUrl)
 * but the setup is incomplete (sessionSecret missing/short) — isRegistrationMode
 * returns false then and the JWT gate would silently disappear. The pipeline
 * fails closed on this half-configured state instead (registrationGateActive).
 */
export function isRegistrationIntended(config: Claw2Config): boolean {
  if (process.env.CLAW2_DESKTOP === "1") return false;
  return !!(
    config.gateway?.auth?.registrationEnabled &&
    config.gateway?.databaseUrl?.trim()
  );
}

/**
 * Deep merging: base + overrides. Values from overrides overwrite base.
 * Used to obtain an effective config (file as a base, user_config from the
 * database - overrides).
 */
export function deepMergeConfig(
  base: Record<string, unknown>,
  overrides: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!overrides || typeof overrides !== "object") return base;
  const result = { ...base };
  for (const key of Object.keys(overrides)) {
    const baseVal = result[key];
    const overrideVal = overrides[key];
    if (
      overrideVal !== undefined &&
      overrideVal !== null &&
      typeof overrideVal === "object" &&
      !Array.isArray(overrideVal) &&
      typeof baseVal === "object" &&
      baseVal !== null &&
      !Array.isArray(baseVal)
    ) {
      (result as Record<string, unknown>)[key] = deepMergeConfig(
        baseVal as Record<string, unknown>,
        overrideVal as Record<string, unknown>
      );
    } else if (overrideVal !== undefined) {
      (result as Record<string, unknown>)[key] = overrideVal;
    }
  }
  return result;
}

/** Effective config for a request: file (template) + user config from the database.
 * User config passes the security policy filter first (config/user-config-policy.ts):
 * a registered user must not be able to override sandbox/fs/auth/channels policy.
 * LLM profiles are per-tenant: the operator's ones are stripped unless the
 * tenant carries their own, then the active profile overlays llm.* before the
 * secret guards run. */
export function getEffectiveConfig(
  fileConfig: Claw2Config,
  userConfig: Record<string, unknown> | null | undefined
): Claw2Config {
  const allowed = applyUserConfigPolicy(userConfig);
  if (!allowed || Object.keys(allowed).length === 0) {
    // A tenant without own config rows uses the operator's defaults (existing
    // semantics); the profiles API only ever reads the user's own DB row, so
    // the operator's profile list itself never reaches them.
    return fileConfig;
  }
  const merged = deepMergeConfig(
    fileConfig as unknown as Record<string, unknown>,
    allowed
  ) as unknown as Claw2Config;
  stripInheritedLlmProfiles(merged, allowed);
  const materialized = applyActiveLlmProfile(merged);
  applyTenantSecretGuards(materialized, allowed as Partial<Claw2Config>);
  return materialized;
}

/**
 * Hosted-mode credential isolation: when a tenant points a server-side fetch
 * (LLM provider, STT/TTS) at their own endpoint, the operator's inherited/env
 * key must not ride along — otherwise every request exfiltrates it. The flags
 * set here are deny-only (a tenant can set them, but that only strips keys).
 */
export function applyTenantSecretGuards(merged: Claw2Config, overrides: Partial<Claw2Config>): void {
  if (!isRegistrationIntended(merged)) return;
  const llm = overrides.llm as Record<string, unknown> | undefined;
  const tenantLlmUrl = !!llm && typeof llm.baseURL === "string" && !!llm.baseURL.trim();
  if (tenantLlmUrl && !("apiKey" in (llm as Record<string, unknown>))) {
    (merged.llm as { noOperatorApiKeyFallback?: boolean }).noOperatorApiKeyFallback = true;
    // deepMerge carried the operator's key into the merged section — the flag
    // alone does nothing, resolveLlmApiKey would still return it as "the
    // tenant's key". Strip it: a tenant-pointed endpoint gets the tenant's
    // key or none, never the operator's.
    if (merged.llm && typeof merged.llm === "object") {
      (merged.llm as Record<string, unknown>).apiKey = "";
    }
  }
  // A tenant-managed profile points the provider at the tenant's own
  // endpoint: materialization has already placed the profile's values on
  // llm.*, so an empty effective key means the endpoint must run keyless
  // rather than with the operator's env key.
  if (
    tenantOwnsLlmViaProfiles(overrides as Record<string, unknown>) &&
    typeof merged.llm?.baseURL === "string" &&
    merged.llm.baseURL.trim() &&
    !merged.llm.apiKey?.trim()
  ) {
    (merged.llm as { noOperatorApiKeyFallback?: boolean }).noOperatorApiKeyFallback = true;
    (merged.llm as { apiKey?: string }).apiKey = "";
  }
  const voice = overrides.voice as Record<string, unknown> | undefined;
  if (voice && typeof voice === "object") {
    if (typeof voice.sttUrl === "string" && voice.sttUrl.trim() && !("sttApiKey" in voice)) {
      (merged.voice as { sttNoOperatorFallback?: boolean }).sttNoOperatorFallback = true;
      if (merged.voice && typeof merged.voice === "object") {
        (merged.voice as Record<string, unknown>).sttApiKey = "";
      }
    }
    if (typeof voice.ttsUrl === "string" && voice.ttsUrl.trim() && !("ttsApiKey" in voice)) {
      (merged.voice as { ttsNoOperatorFallback?: boolean }).ttsNoOperatorFallback = true;
      if (merged.voice && typeof merged.voice === "object") {
        (merged.voice as Record<string, unknown>).ttsApiKey = "";
      }
    }
  }
  // Embedding probes fall back to llm.baseURL: with a tenant-pointed LLM
  // endpoint the operator's embedding key must not ride along either.
  if (
    tenantLlmUrl &&
    merged.memory &&
    typeof merged.memory === "object" &&
    !(overrides.memory as Record<string, unknown> | undefined)?.embeddingApiKey
  ) {
    const mem = merged.memory as Record<string, unknown>;
    const explicitEmbUrl = typeof mem.embeddingBaseURL === "string" && !!mem.embeddingBaseURL.trim();
    if (!explicitEmbUrl) mem.embeddingApiKey = "";
  }
}
