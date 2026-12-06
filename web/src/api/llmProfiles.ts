// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { apiBase, apiKey } from "../config";
import { getAuthHeaders } from "../auth/storage";

function headers(): Record<string, string> {
  const h: Record<string, string> = { ...getAuthHeaders() };
  if (apiKey) {
    h["X-API-Key"] = apiKey;
    if (!h["Authorization"]) h["Authorization"] = `Bearer ${apiKey}`;
  }
  return h;
}

/** Stored provider profile as the gateway returns it: the API key is the
 * "***" sentinel when set and absent when not. */
export interface LlmProfile {
  id: string;
  name: string;
  provider?: string;
  model: string;
  baseURL?: string;
  apiKey?: string;
  enableThinking?: boolean;
  systemPromptMode?: "full" | "compact";
  maxTokens?: number;
}

export interface LlmProfilesResponse {
  profiles: LlmProfile[];
  activeProfile: string | null;
}

export interface LlmProfileInput {
  name: string;
  model: string;
  provider?: string;
  baseURL?: string;
  /** Real key on create/update, "***" to keep the stored one, "" to clear. */
  apiKey?: string;
  enableThinking?: boolean;
  systemPromptMode?: "full" | "compact";
  maxTokens?: number;
}

type ApiError = { error?: string };

export async function fetchLlmProfiles(): Promise<LlmProfilesResponse> {
  const res = await fetch(`${apiBase}/api/llm/profiles`, { headers: headers() });
  const data = (await res.json().catch(() => ({}))) as Partial<LlmProfilesResponse> & ApiError;
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return {
    profiles: Array.isArray(data.profiles) ? data.profiles : [],
    activeProfile: typeof data.activeProfile === "string" ? data.activeProfile : null,
  };
}

export interface LlmProfileMutationResponse {
  profile: LlmProfile;
  activeProfile: string | null;
}

export async function createLlmProfile(input: LlmProfileInput): Promise<LlmProfileMutationResponse> {
  const res = await fetch(`${apiBase}/api/llm/profiles`, {
    method: "POST",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<LlmProfileMutationResponse> & { error?: string };
  if (!res.ok || !data.profile) throw new Error(data.error || `HTTP ${res.status}`);
  return { profile: data.profile, activeProfile: typeof data.activeProfile === "string" ? data.activeProfile : null };
}

export async function updateLlmProfile(id: string, input: Partial<LlmProfileInput>): Promise<LlmProfile> {
  const res = await fetch(`${apiBase}/api/llm/profiles`, {
    method: "PATCH",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...input }),
  });
  const data = (await res.json().catch(() => ({}))) as { profile?: LlmProfile; error?: string };
  if (!res.ok || !data.profile) throw new Error(data.error || `HTTP ${res.status}`);
  return data.profile;
}

export async function deleteLlmProfile(id: string): Promise<{ activeProfile: string | null }> {
  const res = await fetch(`${apiBase}/api/llm/profiles`, {
    method: "DELETE",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const data = (await res.json().catch(() => ({}))) as { activeProfile?: string | null; error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return { activeProfile: typeof data.activeProfile === "string" ? data.activeProfile : null };
}

export async function activateLlmProfile(id: string): Promise<{ activeProfile: string | null }> {
  const res = await fetch(`${apiBase}/api/llm/profiles/activate`, {
    method: "POST",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const data = (await res.json().catch(() => ({}))) as { activeProfile?: string | null; error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return { activeProfile: typeof data.activeProfile === "string" ? data.activeProfile : null };
}

export interface LlmModelsResponse {
  models: string[];
  current: string;
  error?: string;
}

/** Models of one stored profile (the dialog's dropdown). */
export async function fetchLlmModelsForProfile(profileId: string): Promise<LlmModelsResponse> {
  const res = await fetch(`${apiBase}/api/llm/models?profile=${encodeURIComponent(profileId)}`, { headers: headers() });
  const data = (await res.json().catch(() => ({}))) as Partial<LlmModelsResponse>;
  return {
    models: Array.isArray(data.models) ? data.models : [],
    current: typeof data.current === "string" ? data.current : "",
    error: res.ok ? data.error : data.error || `HTTP ${res.status}`,
  };
}

/** Models for a not-yet-saved profile: the endpoint and key typed in the dialog. */
export async function previewLlmModels(baseURL: string, apiKeyValue?: string, model?: string): Promise<LlmModelsResponse> {
  const res = await fetch(`${apiBase}/api/llm/models`, {
    method: "POST",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify({ baseURL, apiKey: apiKeyValue ?? "", model: model ?? "" }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<LlmModelsResponse>;
  return {
    models: Array.isArray(data.models) ? data.models : [],
    current: typeof data.current === "string" ? data.current : "",
    error: res.ok ? data.error : data.error || `HTTP ${res.status}`,
  };
}
