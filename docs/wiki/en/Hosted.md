---
title: Hosted mode
---

# Hosted mode (multiple users)

Hosted mode is an optional scenario on top of the personal agent: the
same gateway, but with user registration and per-user data. The primary
claw2 scenario stays single-user (desktop); hosted is for when a
trusted circle — a family or a small team — shares one agent.

> **⚠️ Trusted users only.** Isolation between users was hardened in
> 0.4.0 (see below), but full tenant isolation (per-user skill
> directories, end-to-end two-account tests for every route) is still in
> progress — public hosting with strangers is not supported.

## Enabling

In the server configuration file (`.claw2/claw2.yaml`):

```yaml
gateway:
  auth:
    enabled: true
    registrationEnabled: true
    sessionSecret: env:CLAW2_SESSION_SECRET   # at least 32 characters
  databaseUrl: postgres://...                  # PostgreSQL for accounts
  updateWatcherKey: env:CLAW2_WATCHER_KEY      # host-updater shared secret
  admins:
    - id: 2f1c...                             # the immutable user id (recommended)
    - your-login                              # legacy form: by login (weaker)
```

Requirements:

- **PostgreSQL** — accounts, per-user settings and dialog state live
  there; chats (the message feed) stay in SQLite
  (`gateway.chatsDbPath`), every row carries its owner.
- **sessionSecret ≥ 32 characters** — JWTs are signed with it. A
  password change bumps the record's `token_version`: every previously
  issued token stops working.
- **`admins`** — who may use operator routes (skills, restart,
  notifications). The `id:<user_id>` form is recommended: the id is
  assigned at registration and cannot be taken afterwards, unlike a
  login (your own id is returned by `GET /api/me`). The legacy
  bare-login form is kept for older configurations. An empty list means
  nobody has operator routes.
- **Passwords and registration** — a minimum of 8 characters; at most 10
  registrations per address per hour (successful and failed attempts
  combined).
- **Host updates** — updater reports (`POST /api/update/report`) are
  accepted only with `gateway.updateWatcherKey`; without the key the
  route refuses every caller (a tenant cannot spoof updater progress).

## What is isolated per user

| Area | Isolation |
|---|---|
| LLM/persona/voice settings | Personal row in Postgres; the operator's keys are never inherited (tenant guards), provider endpoints pass the public-address check |
| Provider profiles | Personal (0.3.3) |
| Chats and messages | Owner filtering; the row key is `(user_id, id)` (0.4.0) |
| Tasks and reminders | `user_id` in the store; operations see and touch only their own rows (0.4.0) |
| Reminder delivery | A pop-up notice in the cabinet polling your own reminders; a tenant's task text never reaches the operator's Telegram (0.4.0) |
| Contextual sidebar | Keyed by (owner, sessionId) (0.4.0) |
| Files (uploads/output) | Files are named with a session prefix; file tokens are issued only for files of your own chats (0.4.0) |
| Per-chat model | The chat model picker overlays the owner's active profile or base values |

## Limitations and responsibility

- Skills (`agents/`) are shared; list editing is limited to
  administrators.
- Telegram, SIP and other channels belong to the operator: user
  reminders are delivered into their cabinet, not into the operator's
  personal channels.
- The operator is responsible for the server and access to it; before a
  public deployment wait for the 0.4.0 program to complete (see the
  internal plan) and close the audit findings.
