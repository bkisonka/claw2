// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import {
  createLlmProfile,
  fetchLlmModelsForProfile,
  previewLlmModels,
  updateLlmProfile,
  type LlmProfile,
} from "../api/llmProfiles";

export type LlmProfileDialogState = { mode: "create" } | { mode: "edit"; profile: LlmProfile };

interface LlmProfileDialogProps {
  state: LlmProfileDialogState;
  onCancel: () => void;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}

/** Create/edit dialog for one provider profile. The model field stays
 * free-text; "Load models" fills a dropdown from the provider's /v1/models
 * (by stored profile id when editing, by the typed endpoint when creating). */
export function LlmProfileDialog({ state, onCancel, onSaved, onError }: LlmProfileDialogProps) {
  const { t } = useI18n();
  const editing = state.mode === "edit" ? state.profile : null;
  const titleId = useId();

  const [name, setName] = useState(editing?.name ?? "");
  const [provider, setProvider] = useState(editing?.provider ?? "");
  const [baseURL, setBaseURL] = useState(editing?.baseURL ?? "");
  const [apiKey, setApiKey] = useState("");
  const [apiKeyCleared, setApiKeyCleared] = useState(false);
  const [model, setModel] = useState(editing?.model ?? "");
  const [enableThinking, setEnableThinking] = useState(!!editing?.enableThinking);
  const [systemPromptMode, setSystemPromptMode] = useState<"full" | "compact">(editing?.systemPromptMode ?? "full");
  const [maxTokens, setMaxTokens] = useState(editing?.maxTokens != null ? String(editing.maxTokens) : "");
  const [models, setModels] = useState<string[]>([]);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [onCancel]);

  const canSave = !!name.trim() && !!model.trim() && !saving;

  const loadModels = async () => {
    setModelsBusy(true);
    setModelsError(null);
    try {
      const result = editing
        ? await fetchLlmModelsForProfile(editing.id)
        : await previewLlmModels(baseURL.trim(), apiKey.trim() || undefined, model.trim());
      setModels(result.models);
      setModelsError(result.error || (result.models.length ? null : t("settings.profiles.modelsEmpty")));
    } catch (e) {
      setModels([]);
      setModelsError(e instanceof Error ? e.message : String(e));
    } finally {
      setModelsBusy(false);
    }
  };

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    const trimmedTokens = maxTokens.trim();
    const payload = {
      name: name.trim(),
      model: model.trim(),
      provider: provider.trim() || undefined,
      baseURL: baseURL.trim() || undefined,
      apiKey: editing ? (apiKeyCleared ? "" : apiKey.trim() || undefined) : apiKey.trim() || undefined,
      enableThinking,
      systemPromptMode,
      maxTokens: trimmedTokens ? Number(trimmedTokens) : undefined,
    };
    try {
      if (editing) {
        const updated = await updateLlmProfile(editing.id, payload);
        onSaved(t("settings.profiles.saved", { name: updated.name }));
      } else {
        const created = await createLlmProfile(payload);
        onSaved(t("settings.profiles.created", { name: created.profile.name }));
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="settings-profile-dialog-backdrop" onClick={onCancel} role="presentation">
      <div
        className="settings-profile-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id={titleId} className="settings-profile-dialog-title">
          {editing ? t("settings.profiles.dialogEdit") : t("settings.profiles.dialogCreate")}
        </h3>

        <label className="settings-profile-dialog-field">
          <span className="settings-profile-dialog-label">{t("settings.profiles.fieldName")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="OpenRouter" />
          <span className="settings-profile-dialog-hint">{t("settings.profiles.fieldNameHint")}</span>
        </label>

        <label className="settings-profile-dialog-field">
          <span className="settings-profile-dialog-label">{t("settings.provider")}</span>
          <input
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            placeholder="openai, openrouter, ollama, …"
          />
          <span className="settings-profile-dialog-hint">{t("settings.providerHint")}</span>
        </label>

        <label className="settings-profile-dialog-field">
          <span className="settings-profile-dialog-label">{t("settings.baseUrl")}</span>
          <input
            value={baseURL}
            onChange={(e) => setBaseURL(e.target.value)}
            placeholder="http://localhost:11434/v1"
          />
          <span className="settings-profile-dialog-hint">{t("settings.baseUrlHint")}</span>
        </label>

        <div className="settings-profile-dialog-field">
          <span className="settings-profile-dialog-label">{t("settings.apiKey")}</span>
          {editing && apiKeyCleared ? (
            <div className="settings-profile-key-cleared">
              <span>{t("settings.profiles.keyCleared")}</span>
              <button type="button" className="settings-linkish" onClick={() => setApiKeyCleared(false)}>
                {t("settings.profiles.keyRestore")}
              </button>
            </div>
          ) : (
            <div className="settings-profile-key-row">
              <input
                type="password"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setApiKeyCleared(false);
                }}
                placeholder={editing ? t("settings.profiles.keyKeep") : ""}
              />
              {editing ? (
                <button type="button" className="settings-linkish" onClick={() => setApiKeyCleared(true)}>
                  {t("settings.profiles.keyClear")}
                </button>
              ) : null}
            </div>
          )}
          <span className="settings-profile-dialog-hint">{t("settings.profiles.keyHint")}</span>
        </div>

        <div className="settings-profile-dialog-field">
          <span className="settings-profile-dialog-label">{t("settings.model")}</span>
          <div className="settings-profile-model-row">
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gpt-4o-mini"
              list={models.length ? "llm-profile-models" : undefined}
            />
            <button
              type="button"
              className="settings-btn-secondary"
              disabled={modelsBusy || (editing ? false : !baseURL.trim())}
              onClick={() => void loadModels()}
            >
              {modelsBusy ? t("settings.profiles.loadingModels") : t("settings.profiles.loadModels")}
            </button>
          </div>
          {models.length ? (
            <select
              className="settings-profile-model-select"
              value={models.includes(model) ? model : ""}
              onChange={(e) => e.target.value && setModel(e.target.value)}
              aria-label={t("settings.model")}
            >
              {!models.includes(model) && model ? <option value="">{model}</option> : null}
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : null}
          {modelsError ? <span className="settings-profile-dialog-error">{modelsError}</span> : null}
          <span className="settings-profile-dialog-hint">{t("settings.modelHint")}</span>
        </div>

        <label className="settings-toggle">
          <input type="checkbox" checked={enableThinking} onChange={(e) => setEnableThinking(e.target.checked)} />
          <span className="settings-profile-dialog-label">{t("settings.enableThinking")}</span>
        </label>

        <label className="settings-profile-dialog-field">
          <span className="settings-profile-dialog-label">{t("settings.systemPromptMode")}</span>
          <select value={systemPromptMode} onChange={(e) => setSystemPromptMode(e.target.value === "compact" ? "compact" : "full")}>
            <option value="full">full</option>
            <option value="compact">compact</option>
          </select>
        </label>

        <label className="settings-profile-dialog-field">
          <span className="settings-profile-dialog-label">{t("settings.maxTokens")}</span>
          <input
            value={maxTokens}
            onChange={(e) => {
              const trimmed = e.target.value.trim();
              if (!trimmed || /^\d+$/.test(trimmed)) setMaxTokens(trimmed);
            }}
            placeholder="2048"
            inputMode="numeric"
          />
        </label>

        <div className="settings-profile-dialog-actions">
          <button type="button" className="settings-btn-secondary" onClick={onCancel}>
            {t("settings.profiles.cancel")}
          </button>
          <button
            type="button"
            className="settings-profile-dialog-btn-primary"
            disabled={!canSave}
            onClick={() => void submit()}
          >
            {saving ? t("settings.profiles.saving") : t("settings.profiles.save")}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
