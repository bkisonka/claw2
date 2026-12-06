// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import {
  activateLlmProfile,
  deleteLlmProfile,
  fetchLlmProfiles,
  type LlmProfile,
} from "../api/llmProfiles";
import { LlmProfileDialog, type LlmProfileDialogState } from "./LlmProfileDialog";

interface LlmProfileManagerProps {
  /** Connection indicator rendered next to the fold title. */
  connIndicator?: ReactNode;
  /** Notify the parent toast (type, text). */
  onToast: (type: "success" | "error", text: string) => void;
  /** After any mutation that changes the effective LLM (activate, delete). */
  onChanged: () => void;
  /** Name of the active profile (null when none) — the parent disables the
   * direct llm fields while a profile manages them. */
  onActiveNameChange?: (name: string | null) => void;
}

function hostOf(baseURL: string | undefined): string {
  if (!baseURL) return "";
  try {
    return new URL(baseURL.includes("://") ? baseURL : `http://${baseURL}`).host;
  } catch {
    return baseURL;
  }
}

/** Provider profiles block inside the LLM settings: list + activate/switch,
 * add/edit/delete via the dialog. Mutations apply at once (dedicated API),
 * not through the settings Save button. */
export function LlmProfileManager({ connIndicator, onToast, onChanged, onActiveNameChange }: LlmProfileManagerProps) {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<LlmProfile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<LlmProfileDialogState | null>(null);

  const notifyActive = useCallback(
    (list: LlmProfile[], active: string | null) => {
      onActiveNameChange?.(list.find((profile) => profile.id === active)?.name ?? null);
    },
    [onActiveNameChange]
  );

  const load = useCallback(async () => {
    try {
      const result = await fetchLlmProfiles();
      setProfiles(result.profiles);
      setActiveId(result.activeProfile);
      notifyActive(result.profiles, result.activeProfile);
    } catch (e) {
      onToast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [onToast, notifyActive]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activate = async (profile: LlmProfile) => {
    setBusyId(profile.id);
    try {
      const result = await activateLlmProfile(profile.id);
      setActiveId(result.activeProfile);
      notifyActive(profiles, result.activeProfile);
      onToast("success", t("settings.profiles.activated", { name: profile.name }));
      onChanged();
    } catch (e) {
      onToast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (profile: LlmProfile) => {
    if (!window.confirm(t("settings.profiles.deleteConfirm", { name: profile.name }))) return;
    setBusyId(profile.id);
    try {
      const result = await deleteLlmProfile(profile.id);
      const next = profiles.filter((item) => item.id !== profile.id);
      setProfiles(next);
      setActiveId(result.activeProfile);
      notifyActive(next, result.activeProfile);
      onToast("success", t("settings.profiles.deleted", { name: profile.name }));
      onChanged();
    } catch (e) {
      onToast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const activeName = profiles.find((p) => p.id === activeId)?.name;

  return (
    <details className="settings-fold settings-fold--profiles" open>
      <summary className="settings-fold-summary">
        <span className="settings-fold-summary-label">
          {t("settings.profiles.title")}
          <span className="settings-profile-count">{profiles.length}</span>
        </span>
        {connIndicator}
      </summary>
      <div className="settings-fold-body settings-profiles-body">
        <p className="settings-profile-hint">{t("settings.profiles.hint")}</p>
        {loading ? (
          <p className="settings-placeholder">{t("settings.loading")}</p>
        ) : profiles.length === 0 ? (
          <p className="settings-profile-empty">{t("settings.profiles.empty")}</p>
        ) : (
          <ul className="settings-profile-list">
            {profiles.map((profile) => {
              const isActive = profile.id === activeId;
              const host = hostOf(profile.baseURL);
              return (
                <li
                  key={profile.id}
                  className={`settings-profile-row${isActive ? " settings-profile-row--active" : ""}`}
                >
                  <div className="settings-profile-info">
                    <span className="settings-profile-name">
                      {profile.name}
                      {isActive ? <span className="settings-profile-badge">{t("settings.profiles.active")}</span> : null}
                    </span>
                    <span className="settings-profile-meta" title={profile.baseURL || undefined}>
                      {profile.model}
                      {host ? ` · ${host}` : ""}
                    </span>
                  </div>
                  <div className="settings-profile-controls">
                    {isActive ? (
                      <span className="settings-profile-active-mark" aria-hidden>
                        ✓
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="settings-btn-secondary"
                        disabled={busyId === profile.id}
                        onClick={() => void activate(profile)}
                      >
                        {t("settings.profiles.activate")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="settings-btn-secondary"
                      disabled={busyId === profile.id}
                      onClick={() => setDialog({ mode: "edit", profile })}
                    >
                      {t("settings.profiles.edit")}
                    </button>
                    <button
                      type="button"
                      className="settings-linkish settings-profile-delete"
                      disabled={busyId === profile.id}
                      onClick={() => void remove(profile)}
                    >
                      {t("settings.profiles.delete")}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="settings-profile-add-row">
          <button type="button" className="settings-btn-secondary" onClick={() => setDialog({ mode: "create" })}>
            {t("settings.profiles.add")}
          </button>
          {activeName ? <span className="settings-profile-active-note">{t("settings.profiles.activeNote", { name: activeName })}</span> : null}
        </div>
      </div>
      {dialog ? (
        <LlmProfileDialog
          state={dialog}
          onCancel={() => setDialog(null)}
          onSaved={(message) => {
            setDialog(null);
            onToast("success", message);
            void load();
            onChanged();
          }}
          onError={(message) => onToast("error", message)}
        />
      ) : null}
    </details>
  );
}
