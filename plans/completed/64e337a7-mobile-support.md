# Mobile support (Help) — bring the tenant-web support channel to the driver app

> Status 2026-12-15: APPROVED by Steve and IMPLEMENTED on `feat/mobile-support` (one PR).
> **Decision D-prod:** flip `supportEnabled` to staging + prod in this same PR (web + mobile Help
> go live on prod; AI triage stays staging-only because `assistantEnabled` is staging-only).
>
> **Owed after merge:** (1) confirm the prod api Lambda has `SUPPORT_ENABLED=true` and that
> `/me/permissions` reports `capabilities.support: true` on prod; (2) Steve clicks the
> one-time SNS confirmation email for the prod `pegasus-support-alerts` topic; (3) a
> `mobile-release.yml` dispatch (EAS build + store submit). There are no OTA updates, so
> drivers see Help only after they install that build.

## Goal

A signed-in driver can open **Help** from the mobile drawer, see their own support threads,
start a new one, read a thread and reply. This is the same thing tenant-web `/support`
does. Same API (`/api/v1/support`, Cognito-only, Cedar `support:read`/`support:post`
granted to everyone). No API changes.

## Findings

- `apps/mobile` has no support code today. The web feature is about 550 lines: `routes/support.tsx`,
  `features/support/{ThreadList,ThreadPane,NewThreadForm,SupportUnreadBadge,context,format}`.
- **The API is OFF in prod:** `packages/infra/bin/app.ts` sets `supportEnabled = envName === 'staging'`.
  On prod `/api/v1/support` returns 404 and `GET /me` reports `capabilities.support = false`.
- The web gates Help on `capabilities.support`, not on Cedar. Mobile does the same, so the
  screen stays hidden wherever support is off.
- Worktree `pegasus-mobile-drawer-dashboard` has uncommitted edits to
  `apps/mobile/src/components/DrawerContent.tsx`. This plan adds one entry to that file, so
  expect a small rebase conflict. Whichever branch lands second resolves it.

## Steps (TDD, one PR)

1. `src/services/supportService.ts`: list threads, get thread, open thread, post reply.
   The customer API has no resolve/reopen; writing to a resolved thread reopens it.
   Context is `{ userAgent, appVersion }`. The API keeps only pageUrl/userAgent/appVersion,
   so platform and model are folded into `userAgent` (`src/support/format.ts`).
2. Gate: mobile has no capabilities read, because `/me/permissions` is outside the `{ data }`
   envelope. Instead, `SupportProvider` (`src/support/SupportContext.tsx`) treats the
   thread-list call as the gate: 200 → Help on, 404 → off, an error that never succeeded →
   hidden. It sits beside `ChatProvider` above the root stack, keyed by tenant:sub. It polls
   every 30 s in the foreground and is off outside a provider.
3. Screens follow the Labor layout: the list is `app/(drawer)/support.tsx` (drawer title
   "Help"), and `app/support/new.tsx` + `app/support/[id].tsx` are flat on the root stack,
   so iOS draws the back chevron. `useSupportThread` loads on focus and polls every 10 s
   only while focused and active, because GET marks the thread read. Each draft keeps one
   clientMessageId.
4. Drawer: a **Help** entry with an unread dot, matching the web `SupportUnreadBadge`.
5. Push: a `support.reply` activity already reaches the activity feed. Tapping it should
   deep-link to `support/[id]`. Check this in `pushNotifications.ts`.
6. Infra: `supportEnabled = envName === 'staging' || envName === 'prod'`, and update the
   comment and the infra tests/snapshots (SNS topic + `SUPPORT_ENABLED` on the prod api Lambda).
   Then a deploy-time check: confirm the env var landed and the SNS email confirmation click
   happened. Ask Steve to click it.
7. Tests: service and hook unit tests, plus screen render tests. Run mobile typecheck, lint
   and test.

## Going live on production

- **Code:** merge through the queue. The mobile JS reaches drivers only with the next
  EAS build/release. CI Deploy does not ship mobile.
- **Prod API:** stays dark until `supportEnabled` covers prod. That is a one-line infra
  change that also turns on web Help for every prod tenant user, plus the support-alerts
  SNS topic and its one-time email confirmation click.
  AI triage stays off in prod because `assistantEnabled` is staging-only.

## Out of scope

Support Phase 2b/3 (GitHub App, agents). API changes.
