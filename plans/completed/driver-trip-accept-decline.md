# Driver accept / decline of an offered trip, with planner approval

**Branch:** `feat/driver-trip-accept` (worktree via `scripts/new-worktree.sh feat driver-trip-accept`; not created yet)
**Goal:** A driver can Accept or Decline an Offered trip in the mobile app. Both are
_provisional_: the trip's planner is notified and approves or rejects the response. The driver
is notified of the outcome. Only an approved Accept moves the trip to Accepted.

**Status:** APPROVED 2026-12-21 (D8, D9 = recommendations). Implemented on `feat/driver-trip-accept`; full suite green; PR opened. Deferred items below.

---

## Today (verified 2026-12-21)

- Mobile shows Offered trips (Trips list chip + count, dashboard tile, drawer badge;
  `TripsContext.offeredCount`, `tripService.isOfferedTrip`). No accept/decline action exists:
  `tripService.ts` writes only ETA and actual weight, and `app/trip/[id].tsx` has no action.
- Trip status ids (`MasterTripStatus`): 1 Pending, 2 Offered, 3 Accepted, 4 In-Progress, 5 Finalized.
- Only the dispatcher moves Offered → Accepted: `PATCH /onprem/longhaul/trips/:id/status`
  (`apps/api/src/handlers/longhaul-cloud/trips-write.ts`). On a confirm transition
  (`isTripConfirmTransition`: 1|2 → 3|4, `packages/domain/src/labor/index.ts`) it clears the
  driver's ready availability in the same SQL batch, then best-effort runs `assignMyCrews` →
  My Crew auto-assign + `trip.accepted` event.
- "Planner" of a trip = `TripMaster.created_by_id` → `v_longhaul_salesman.code`
  (`lib/longhaul-trip-fetch.ts` joins `pu` on it; `trips-list.ts` filters `planner_id`).
  The salesman row's `win_username` maps to `TenantUser.legacyWindowsUsername`
  (the reverse of `lib/longhaul-cloud-user.ts`).

## Decisions

- **D1. No tenant/durable workflows.** (Steve) The "workflow" is a plain approval step built
  into the platform: driver response → planner notified → planner approves/rejects → driver
  notified (+ trip moves to Accepted when an Accept is approved). No new SDK events or
  workflow surfaces. The existing `trip.accepted` still fires on approval through the existing
  status path.
- **D2. Only the trip's planner** approves or rejects, and only they are notified. (Steve)
- **D3. Planner rejects an Accept** → the trip stays Offered with the driver on it. The driver
  is notified with the planner's optional note and cannot Accept that trip again. The planner
  reassigns through the existing trip save. (Steve)
- **D4. Decline is provisional too.** (Steve) The driver declines with an optional reason, and
  the planner is notified.
  - **Approve the decline** → the decline stands; the driver is notified. See D8 for what
    happens to the trip.
  - **Reject the decline** → the trip stays Offered to the same driver (the planner may have
    added an incentive or changed the trip). The driver is notified with the planner's note
    and can respond again (Accept or Decline).
- **D5. Dispatcher acts while a response is pending** (status ≠ Offered, driver changed,
  cancelled) → the response becomes `superseded` the next time anything reads or acts on it.
  No edits to trip-save, status or cancel. (Steve)
- **D6. Gating:** opt-in tenant setting `operations.driverTripAccept`, default OFF, fail-closed,
  surfaced to the app via `/me/driver`. (Steve)
- **D7. Wording:** the driver "Accepts / Declines"; the planner "Approves / Rejects". Keep it
  clear of "rejected trips", the order Approvals tab (#1073) and "Confirmed". (Steve)
- **D8. DECIDED (rec): after the planner approves a decline, what happens to the trip?**
  _Rec:_ nothing is written to the trip. The planner then reassigns through the existing trip
  save, which already offers the rejected-trip snapshot, so the declining driver keeps a
  read-only record. Meanwhile the driver's app shows the trip as "Declined" (not as an open
  offer) until it leaves their list.
  _Alternative:_ approving the decline also unassigns the driver (driver_id → null, status →
  Pending) and takes the snapshot automatically. That is one less step for the planner, but
  it is a new MSSQL write path.
- **D9. DECIDED (rec): what if the trip's planner can't be resolved to an active Pegasus user**
  (no `created_by_id`, no `win_username`, or no matching TenantUser)?
  _Rec:_ the app hides Accept/Decline on that trip and shows "Contact dispatch to respond".
  The API refuses with 422 `PLANNER_NOT_MAPPED`, so a response never sits where nobody
  can act on it. Log which mapping step failed.

## Design

### Data (Postgres, apps/api/prisma)

New `TripResponse` (tenant-scoped, `public` schema):
`id, tenantId, tripId Int, driverId Int (longhaul), requestedByUserId, kind (accept|decline),
status (pending|approved|rejected|superseded), reason? (driver), plannerUserId (resolved at
create), decidedAt?, decisionNote? (planner), clientKey (unique per tenant+user), createdAt`.
Partial unique index: one `pending` response per (tenant, trip). The trip stays Offered in MSSQL
until an Accept is approved, so there are no new trip statuses and no trigger exposure.

Driver may respond when the trip is Offered, they are its driver, there is no pending response,
and no Accept by them on this trip was rejected (D3). A rejected Decline does not block (D4).

### API (apps/api)

Driver routes (narrow surface, modeled on `driver-activity-eta.ts`):

- `GET  /onprem/longhaul/driver/trips/:id/response` returns the latest response for this
  driver + trip, plus `canRespond` and the blocking reason.
- `POST /onprem/longhaul/driver/trips/:id/response` with `{ action: 'accept'|'decline', reason?, clientKey }`.
  Identity comes from `TenantUser.longhaulDriverId`. Guards: setting on; trip `driver_id` = caller
  (`realDriverId`); status = Offered (2); `tripResponseBlocker` passes; planner resolves (D9).
  `clientKey` makes a retried tap return the same row. Inside the transaction: insert the row and
  `notify()` the planner (`trip.response_pending`).

Planner routes:

- `GET  /onprem/longhaul/trip-responses?status=pending` lists the caller's pending responses
  (board indicator/badge). The trip-detail read gets the latest response.
- `POST /onprem/longhaul/trip-responses/:id/approve` and `/reject` with `{ note? }`.
  Caller must be the response's `plannerUserId` (D2), otherwise 403.
  Both re-read the trip first. If it is no longer Offered with the same driver, the response
  becomes `superseded` and the route returns 409.
  - First, flip `pending → approved|rejected` with a conditional update, so a double click
    can't act twice.
  - **Approve Accept:** run the **extracted** status-change core to 3 Accepted. Ready-clear,
    My Crew and `trip.accepted` fire exactly as for a dispatcher accept. `modified_by` = the
    planner's salesman code.
  - **Approve Decline / Reject either:** no trip write (pending D8).
  - Notify the driver (`trip.response_decided`, deep link `/trip/:id`), including the note.
- Refactor: move the body of `patchTripStatusHandler` (read guards, `STATUS_WRITE_SQL`,
  `assignMyCrews`) into `lib/longhaul-trip-status.ts` `changeTripStatus(...)`. The existing
  handler calls it unchanged.
- Routes mount in `app.ts` ahead of the `/onprem` wildcard proxy (as rejected-trips does).

### Domain (packages/domain)

- `NOTIFICATION_TYPES` + `NOTIFICATION_TYPE_INFO`: `trip.response_pending` (push; planner
  — "A driver accepted or declined your trip") and `trip.response_decided` (push; driver —
  "Your planner answered your trip response").
- Pure helper `tripResponseBlocker(trip, driverId, priorResponses)` with unit tests
  (the D3/D4 re-respond rules live here).

### Tenant web (apps/tenant-web, features/driver-planning)

- Trip detail: banner "Driver X accepted / declined (reason), waiting for your approval" with
  Approve / Reject + optional note. Shown to the planner. Others see it read-only.
- Trips list: "Driver responded" indicator/filter. Activity bell deep link
  (`features/activity/link.ts`) to the trip.
- Settings: `operations.driverTripAccept` card in `settings.app.operations`.

### Mobile (apps/mobile)

- `/me/driver` carries `driverTripAcceptEnabled`. `tripService` gets `getTripResponse` / `respondToTrip`.
- `app/trip/[id].tsx` on an Offered trip:
  - Accept / Decline buttons. Decline asks for an optional reason and shows a confirm dialog.
  - Pending: "Accepted, waiting for planner approval" / "Declined, waiting for planner".
  - Decided: Accept approved (trip now reads Accepted); Accept rejected + note (no buttons);
    Decline approved ("Declined"); Decline rejected + note (buttons return).
  - Planner not mapped: "Contact dispatch to respond" (D9).
- Trips list card: "Awaiting planner" sub-badge.
- `services/pushNotifications.ts`: handle `trip.response_decided` → refresh trips and open `/trip/:id`.

### Discovery surfaces

None: per D1 this is not an integrations/workflows feature, and `lib/openapi-spec.ts` lists no
`/onprem/longhaul/*` routes (checked).

## Checklist

- [x] Steve answers D1–D7 (2026-12-21)
- [x] Steve answers D8, D9 (recs, 2026-12-21)
- [x] Worktree + this plan into `plans/in-progress/driver-trip-accept-decline.md`
- [x] Domain: `trip-response` module (`tripResponseBlocker`, `isTripResponseStale`,
      `latestResponse`) + notification types `trip.response_pending` / `trip.response_decided`
- [x] Prisma `TripResponse` + migration `20261221210914_driver_trip_responses` (with a partial
      unique index: one `pending` per trip); registered in TENANT_SCOPED_MODELS
- [x] Extract `changeTripStatus` → `lib/longhaul-trip-status.ts` (25 trips-write tests unchanged, pass)
- [x] Planner resolution `lib/trip-planner-user.ts` (created_by_id → salesman → TenantUser).
      GOTCHA: Prisma `mode: 'insensitive'` compiles to ILIKE, and the `\` in DOMAIN\user is
      an escape there, so it never matches; compared in JS instead.
- [x] Driver GET/POST `/onprem/longhaul/driver/trips/:id/response`
- [x] Planner `GET /onprem/longhaul/trip-responses[?tripId=]`, `POST .../:id/approve|reject`
      (path is NOT under /trips/:id so `GET /trips/:id` can't shadow it)
- [x] 19 integration tests (`trip-responses.test.ts`)
- [x] `operations.driverTripAccept` + `/me/driver.driverTripAcceptEnabled` + preference listing
- [x] Tenant-web: settings card, route table, `TripResponseBanner` on the trip screen, Activity link
- [x] Mobile: `tripResponseService`, `TripResponseCard` on Details, push route, mapping flag
- [x] Fix (review): a reassigned trip supersedes the previous driver's pending response on the
      new driver's read/post (it held the one-pending slot and blocked them)
- [x] Fix (review): the planner banner hides a pending response once the trip isn't Offered
- [ ] DEFERRED: tenant-web Trips list "Driver responded" indicator/filter (the caller-scoped
      `GET /trip-responses` with no tripId exists but nothing calls it yet)
- [ ] DEFERRED: mobile Trips list shows an approved-Decline trip as "Declined" (D8); it still
      counts as an open offer until the planner reassigns it
- [ ] NOT RUN: e2e API spec / Playwright (completion gate Step 2); needs this worktree's
      `apps/e2e/.env.test` fixed back to port 5446 first
- [ ] DEFERRED: "Awaiting planner" badge on the mobile Trips list (needs a driver-scoped list
      route; one call per card would hit MSSQL per trip)
- [x] Full typecheck/lint/test across domain, api, tenant-web, mobile (2026-12-21: domain 759,
      api 6338, tenant-web 1937, mobile 810 tests pass; mobile lint fixed after)
- [x] Commit, archive plan → `plans/completed/`, PR via merge queue
- [ ] After deploy: enable `operations.driverTripAccept` for a tenant, link planners'
      Windows usernames, phone check, EAS build

## Resume here

All code is written and uncommitted in `~/repos/pegasus-driver-trip-accept`. Next: Steve's
review, then commit + PR. Local trap: `apps/e2e/.env.test` was accidentally restored to the
committed port 5473; this worktree's DB is on 5446 (fix by hand before running e2e here).
Do not commit `apps/e2e/.env.test` or the coverage-floor bump in `packages/domain/vitest.config.ts`.

## Files

**New:** `apps/api/src/handlers/longhaul-cloud/driver-trip-response.ts` (+test),
`apps/api/src/handlers/longhaul-cloud/trip-responses.ts` (+test),
`apps/api/src/lib/longhaul-trip-status.ts` (+test), `apps/api/src/lib/trip-planner-user.ts` (+test),
Prisma migration, tenant-web `features/driver-planning/.../TripResponseBanner.tsx` (+test),
`features/settings/app/DriverTripAccept` card.
**Modified:** `trips-write.ts` (call the extracted core), `app.ts`, `prisma/schema.prisma`,
`lib/app-settings.ts`, `handlers/me.ts`, `lib/openapi-spec.ts` (if applicable),
`packages/domain/src/notifications/index.ts` (+ domain index export), tenant-web driver-planning
trip detail/list, `features/activity/link.ts`, `routes/settings.app.operations.tsx`, mobile
`app/trip/[id].tsx`, `services/tripService.ts`, `types/longhaul.ts`,
`components/TripStatusBadge.tsx`, `services/pushNotifications.ts`.

## Risks

- **Extracting the status core** is the only edit to an existing write path. It must behave
  identically: keep the existing handler tests as the regression net.
- **Planner-only (D2) means an absent planner blocks the driver.** There is no fallback by
  design. D9 turns that into a clear "contact dispatch" instead of a silent dead end. A planner
  on leave is a known gap; the dispatcher can still accept directly, which supersedes the
  response (D5).
- **MSSQL commit then Postgres failure on approve.** The row is flipped to `approved` _before_
  the MSSQL write. If the MSSQL write fails, revert the row to `pending` and return 500. If the
  post-commit notify fails, log it; the trip reads Accepted on the driver's next refresh.
- **Old app builds** never send responses. No impact.
- Mobile reaches drivers only with the next EAS build. API/tenant-web ship via CI.
