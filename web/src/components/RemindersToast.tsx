// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { useCallback, useEffect, useState } from "react";
import { ackReminder, fetchDueReminders, type DueReminder } from "../api/reminders";
import { useT } from "../i18n";

const POLL_MS = 60_000;

/**
 * In-chat reminder delivery (0.4.0): polls the signed-in owner's due
 * reminders and surfaces them as a toast; "done" acknowledges the
 * occurrence server-side. Replaces the operator's Telegram relay for
 * hosted tenants' reminders (their task text never reaches the
 * operator's chat).
 */
export function RemindersToast() {
  const t = useT();
  const [due, setDue] = useState<DueReminder[]>([]);
  const [hidden, setHidden] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const list = await fetchDueReminders();
      setDue(list);
      setHidden(list.length === 0);
    } catch {
      // The reminders channel is best-effort: route/auth failures stay silent.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const done = async (id: number) => {
    try {
      await ackReminder(id);
      setDue((prev) => prev.filter((r) => r.id !== id));
    } catch {
      // keep the toast; the next poll re-syncs the list
    }
  };

  if (hidden || due.length === 0) return null;
  return (
    <div className="update-toast reminders-toast" role="status">
      <div className="reminders-toast-list">
        {due.map((r) => (
          <div key={r.id} className="reminders-toast-row">
            <span className="reminders-toast-text" title={r.runAt}>
              {t("reminders.dueItem", { text: r.text })}
            </span>
            <button type="button" onClick={() => void done(r.id)}>
              {t("reminders.done")}
            </button>
          </div>
        ))}
      </div>
      <div className="update-toast-actions">
        <button type="button" onClick={() => setHidden(true)}>
          {t("reminders.later")}
        </button>
      </div>
    </div>
  );
}
