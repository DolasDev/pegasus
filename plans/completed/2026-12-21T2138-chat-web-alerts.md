# Chat alerts in the web app

**Branch:** `feat/chat-web-alerts`
**Goal:** tell tenant-web users about new chat messages while Pegasus is open: pop-up, sound, tab-title count, desktop notification.
**Approved:** Steve, 2026-12-21 ("go ahead with your recommendations; alert for every message in a followed conversation").

## Decisions

- Alert on every new message in a followed conversation. A muted one alerts only on a mention.
- Looking at Pegasus (tab visible and focused): in-app pop-up. Otherwise: desktop notification, if the user turned it on.
- Never alert for the conversation being viewed. One alert per message across tabs.
- Desktop notifications never contain message text (same rule as phone push, D5). The in-app pop-up shows the preview.
- Tab title counts unread in unmuted conversations, plus mentions in muted ones.
- Sound and desktop notifications are per-browser settings (localStorage), on Notifications settings. Sound starts on; desktop needs a click, because browsers require one for permission.
- No API, schema or infra change: `GET /chat/inbox` already has what is needed. The alert host polls it every 15 s, hidden tabs included (browsers slow that to about once a minute).
- Out of scope: Web Push (Pegasus closed), email digest.

## Files

- New, `apps/tenant-web/src/features/chat/alerts/`: detection, cross-tab de-duplication, settings, sound, host component, settings card, tests.
- Changed: `components/AppShell.tsx` (mount the host), `routes/notifications.settings.tsx` (card), `routes/messages.tsx` (one-time prompt to turn on desktop notifications), `api/queries/chat.ts` (polling comment), `apps/e2e/tests/browser/move-chat.spec.ts`.
- Docs: `dolas/agents/project/DECISIONS.md` (hidden-tab polling).

## Risks

- Load: hidden tabs now poll the inbox. One Postgres-only query for employees, about once a minute per hidden tab.
- `AppShell.tsx` is a hot file; the change is one import and one element.

## Checklist

- [x] Detection + tests
- [x] Cross-tab de-duplication + tests
- [x] Settings, sound, host, settings card + tests
- [x] Typecheck, lint, tenant-web tests
- [~] Browser check: spec extended in `apps/e2e/tests/browser/move-chat.spec.ts`, left to PR CI

## Still owed

- The browser spec was not run locally; PR CI runs it.
- By hand: two real Pegasus tabs, one new message in a followed conversation, exactly one alert.
