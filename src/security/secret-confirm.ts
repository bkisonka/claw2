// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * Per-session confirmation state for read_secret when
 * secrets.requireConfirmation is enabled. The model cannot confirm on its
 * own: the confirmation arrives only as a `/confirm-secret <id>` chat message
 * (handled in the gateway, like /allow). In-memory, process lifetime; wiped
 * when the session is released.
 */
const confirmed = new Map<string, Set<string>>();

export function confirmSecret(sessionId: string, id: string): boolean {
  const session = sessionId.trim();
  const secretId = id.trim();
  if (!session || !secretId) return false;
  let set = confirmed.get(session);
  if (!set) {
    set = new Set();
    confirmed.set(session, set);
  }
  set.add(secretId);
  return true;
}

export function isSecretConfirmed(sessionId: string, id: string): boolean {
  return confirmed.get(sessionId.trim())?.has(id.trim()) ?? false;
}

export function releaseSecretConfirmations(sessionId: string): void {
  confirmed.delete(sessionId.trim());
}
