// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * Access to secrets via allowlist (step 4). Only identifiers from secrets.allowlist.
 * Environment variables are supported: id = variable name (for example OPENAI_API_KEY).
 */
import type { Claw2Config } from "../config/types.js";
import { auditLog } from "../audit/log.js";

export function toolReadSecret(
  config: Claw2Config,
  id: string,
  opts?: { confirmed?: boolean }
): { ok: boolean; value?: string; error?: string } {
  const trimmed = String(id ?? "").trim();
  if (!trimmed) return { ok: false, error: "id required" };
  const allowlist = config.secrets?.allowlist ?? [];
  if (allowlist.length === 0) return { ok: false, error: "secrets.allowlist not configured" };
  if (!allowlist.includes(trimmed)) {
    auditLog(config, { type: "secret_denied", details: { id: trimmed } });
    return { ok: false, error: "id not in secrets.allowlist" };
  }
  // secrets.requireConfirmation: an explicit user chat command is the only
  // way in. The model cannot satisfy it itself — the flag is set by the
  // gateway when the user sends /confirm-secret <id>.
  if (config.secrets?.requireConfirmation === true && opts?.confirmed !== true) {
    auditLog(config, { type: "secret_denied", details: { id: trimmed, reason: "confirmation_required" } });
    return {
      ok: false,
      error: "confirmation required: ask the user to send /confirm-secret with this id in the chat",
    };
  }
  const value = process.env[trimmed];
  if (value === undefined) return { ok: false, error: "env var not set" };
  auditLog(config, { type: "secret_access", details: { id: trimmed } });
  return { ok: true, value };
}
