// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activateLlmProfile,
  createLlmProfile,
  deleteLlmProfile,
  fetchLlmModelsForProfile,
  fetchLlmProfiles,
  previewLlmModels,
  updateLlmProfile,
} from "./llmProfiles";

vi.mock("../config", () => ({ apiBase: "", apiKey: undefined }));
vi.mock("../auth/storage", () => ({ getAuthHeaders: () => ({}) }));

const profile = { id: "p1", name: "Local", model: "qwen", baseURL: "http://127.0.0.1:11434", apiKey: "***" };

afterEach(() => vi.unstubAllGlobals());

describe("llmProfiles api", () => {
  it("fetchLlmProfiles returns the masked list and the active id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ profiles: [profile], activeProfile: "p1" }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchLlmProfiles();
    expect(result).toEqual({ profiles: [profile], activeProfile: "p1" });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/llm/profiles");
  });

  it("fetchLlmProfiles throws the server error message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "nope" }, { status: 500 })));
    await expect(fetchLlmProfiles()).rejects.toThrow("nope");
  });

  it("createLlmProfile posts the payload and returns the created profile", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ profile, activeProfile: null }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createLlmProfile({ name: "Local", model: "qwen", apiKey: "sk-live" });
    expect(result.profile).toEqual(profile);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ name: "Local", model: "qwen", apiKey: "sk-live" });
  });

  it("updateLlmProfile patches by id and delete/activate send their verbs", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ profile: { ...profile, name: "Renamed" } }))
      .mockResolvedValueOnce(Response.json({ ok: true, activeProfile: null }))
      .mockResolvedValueOnce(Response.json({ ok: true, activeProfile: "p1" }));
    vi.stubGlobal("fetch", fetchMock);

    const updated = await updateLlmProfile("p1", { name: "Renamed", apiKey: "***" });
    expect(updated.name).toBe("Renamed");
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ id: "p1", name: "Renamed", apiKey: "***" });

    expect((await deleteLlmProfile("p1")).activeProfile).toBeNull();
    expect(fetchMock.mock.calls[1]![1]?.method).toBe("DELETE");

    expect((await activateLlmProfile("p1")).activeProfile).toBe("p1");
    expect(fetchMock.mock.calls[2]![0]).toBe("/api/llm/profiles/activate");
  });

  it("models by profile append ?profile=; preview posts baseURL/apiKey", async () => {
    const body = { models: ["alpha", "zeta"], current: "alpha" };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(body))
      .mockResolvedValueOnce(Response.json(body));
    vi.stubGlobal("fetch", fetchMock);

    const byProfile = await fetchLlmModelsForProfile("p 1");
    expect(byProfile).toEqual({ models: ["alpha", "zeta"], current: "alpha", error: undefined });
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/llm/models?profile=${encodeURIComponent("p 1")}`);

    const preview = await previewLlmModels("http://127.0.0.1:11434", "sk-typed", "m");
    expect(preview.models).toEqual(["alpha", "zeta"]);
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({
      baseURL: "http://127.0.0.1:11434",
      apiKey: "sk-typed",
      model: "m",
    });
  });

  it("model errors degrade into the response payload, not an exception", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "boom", models: [] }, { status: 502 })));
    const result = await previewLlmModels("http://127.0.0.1:1");
    expect(result.models).toEqual([]);
    expect(result.error).toBe("boom");
  });
});
