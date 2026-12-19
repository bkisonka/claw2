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

export interface DueReminder {
  id: number;
  taskId: number;
  text: string;
  type: string;
  runAt: string;
}

/** Due reminders of the signed-in owner (in-chat delivery — no operator relay). */
export async function fetchDueReminders(): Promise<DueReminder[]> {
  const res = await fetch(`${apiBase}/api/reminders/due`, { headers: headers() });
  const data = (await res.json().catch(() => ({}))) as { reminders?: DueReminder[] } & { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return Array.isArray(data.reminders) ? data.reminders : [];
}

/** Acknowledge one occurrence: recurring reminders advance, one-time are removed. */
export async function ackReminder(id: number): Promise<void> {
  const res = await fetch(`${apiBase}/api/reminders/ack`, {
    method: "POST",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${res.status}`);
  }
}
