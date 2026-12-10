# Driver "Arrived" on itinerary acts

**Status:** IMPLEMENTED, uncommitted (approved 2026-12-09); awaiting Steve's go to ship. **Branch:** `feat/driver-arrived` (worktree via `workstream-start`).

**Goal:** a driver taps "I've arrived" on an act in the mobile app's My Itinerary. Dispatch sees the
arrival time on the Driver Planning itinerary, the Services board and the Local Dispatch board, and
workflows can trigger on a new `itinerary.act_arrived` event.

## Decisions (Steve, 2026-12-09)

- Placement: **Itinerary screen only**, not the Trip screen.
- Capture: **tap + timestamp**, no GPS (so no `expo-location` and no new permission).
- Audience: the **dispatch itinerary view**, the **Services board**, the **Local Dispatch board**, and a
  **workflow event**.
- Gating: **always on**, like Mark done. There is no tenant setting.
- Inherited from act facts (2026-11-02/03): this is a Pegasus fact and is **never written to legacy**.

## Design

- **Storage:** a third `basis` on `ItineraryActFact`: `'ARRIVED'`, alongside `ETA` and `DONE`. `basis` is
  `VarChar(8)` with no CHECK constraint, so **no migration** is needed (confirm in the
  `itinerary_act_facts` migration). `day` holds the driver's local day. The arrival time is that
  row's `assertedAt`, the server's clock. A row with a null `day` clears the arrival (undo).
- **Assertion shape:** add `arrived: { day: string; at: string } | null` to `ItineraryAssertion`.
  `at` comes from the ARRIVED row's own `assertedAt`. Fix `assertionFrom`, which today builds
  `current` from ETA and DONE only, so an item with only an arrival would return `null`.
- **Route:** `PUT /api/v1/onprem/longhaul/me/itinerary/acts/arrived`, body `{ key, day, arrived: isoDay | null }`.
  It reuses `assertOnOwnItem`: the caller must own the item that day, and a legacy read failure means
  fail closed (503). It has **no** `driverEtaEnabled` gate, just like DONE. Register it in OpenAPI.
- **Event:** `itinerary.act_arrived`. It is emitted in the **same transaction** as the fact row, and
  only on the not-arrived to arrived transition, so a repeat tap or an undo then redo on the same day
  does not fire twice. The undo itself emits nothing.
  Payload: `{ itemKey, sourceKind, orderNum, actCode, actName, day, arrivedAt, tripId, localJobId,
driverId, localDriverEmployeeId }`.
  - `recordFact` gains an optional `tx` so the insert and `emitDomainEvent` commit together.
  - "Repeat tap" means a current, uncleared ARRIVED already exists. A redo after an undo fires
    again, because a re-arrival should count.
- **Mobile (`apps/mobile/app/(drawer)/itinerary.tsx`):**
  - Add an "I've arrived" button in the act's action row next to "Mark done". It is hidden once the act
    is done (legacy `actual` or the driver's own done) or arrived.
  - Tapping it asks for confirmation ("Tell dispatch you've arrived at <place>?"), because the event
    can reach customers through workflows.
  - Once arrived, the row shows "Arrived 2:14 PM" and an "Undo arrived" button.
  - Add `ItineraryService.setArrived(item, day | null)`, mirroring `setDone`.
- **Dispatch itinerary (tenant-web Driver Planning → Itinerary):** `itinerary-view.ts` shows
  "Arrived h:mm a" next to the existing ETA and done text.
- **Services board (`GET /activities`, longhaul and `include=local`):**
  - After the rows load, bulk-read ARRIVED facts for the board's item keys from tenant Postgres.
    Longhaul rows use `longhaul-activity:<id>`. Local rows reuse the same key builder as
    `local-job-tokens.ts`; do not rebuild the string by hand.
  - Add `driver_arrived_at: string | null` to the row (snake_case, like the rest of the row).
  - The card shows a small "Arrived 2:14 PM" badge.
- **Local Dispatch board:**
  - Add `arrivals: Array<{ token: string; at: string }>` to `LocalJob`, read in bulk the same way for
    `local-job-token:<job>:<token>` keys.
  - The job card shows "Arrived 8:02 AM" (the earliest arrival), with the arrived tokens in its tooltip.
  - Update the tenant-web copy of the types (`api/queries/local-dispatch.ts`) at the same time.
- **Shared helper:** `lib/itinerary/act-facts.ts` gains `arrivalsByKey(db, keys)`, newest current
  ARRIVED per key. All three readers use it. A Postgres failure there makes the board drop the
  badge, not fail.

## As built: differences from the plan

- **OpenAPI:** nothing to register. `lib/openapi-spec.ts` covers the integration and workflow API
  only, and none of the `/me/itinerary` routes are in it.
- **SDK 0.77.2, not 0.78.0.** Event discovery is already live: `GET /event-catalog`, which serves
  `pegasus://reference/events`, `list_event_catalog` and `events show`. So the SDK needs no code
  change, only a CHANGELOG entry and a line in the MCP trigger guidance, the same as the 0.70.1
  precedent for `shipment.actual_weight_entered`.
- **Mobile:** "Arrived" is offered only on the act's listed day (today), never for a past or
  future day, so the event never fires late (Steve, 2026-12-10). An arrival already recorded can
  still be undone on any day. The gate is client-side; the API accepts any day. Once an act is arrived, its ETA button and text are hidden.
- **The "already arrived?" lookup** names `tenantId` explicitly, because item keys are legacy ids
  that repeat across tenants. It runs inside the interactive transaction, where tenant scoping is
  not assumed.
- **Shared key builders:** `longhaulActivityKey` (in `longhaul-activity-rows.ts`) and
  `localJobTokenKey` (in `local-job-tokens.ts`). The itinerary, the Services board and the Local
  Dispatch board all use them, so the fact keys can't drift.
- **Concurrency:** a `pg_advisory_xact_lock(hashtextextended('act-arrived:<tenant>:<key>', 0))` runs
  before the "already arrived?" read, the same pattern as esign and RingCentral. Two drivers
  tapping the same act at once therefore emit once. A Postgres-backed test in `act-facts.test.ts`
  runs lock, record and emit through the tenant-scoped client's `$transaction`.
- **Tasks unaffected (checked):** `task-facts.ts` filters on `basis: 'DONE'`.
  `driver-task-facts.ts` reads only `assertion.done`. No consumer branches on `assertion` as a
  whole; the mobile ETA modal reads `.eta` only.
- **e2e:** the `local-dispatch-board.spec.ts` fixture gains `arrivals: []`. The UI also tolerates
  the field being absent.
- **SDK format:** `ruff format --check` flags `mcp_server.py` on `origin/main` too, so the
  formatting gap predates this branch and is not a gate.
- **Contract test:** the `domain-events.test.ts` launch list now includes `itinerary.act_arrived`.
- **Don't commit:** `apps/e2e/.env.test` (this worktree's DB) and `package-lock.json` (an npm
  install flip) are local changes. Root `npm test` also rewrites `packages/domain/vitest.config.ts`
  coverage floors; restore that file.

## Verification (2026-12-09)

- `npm run typecheck` and `npm run lint` are green.
- API vitest: 395 files and 6240 tests pass, including the Postgres-backed act-facts integration.
- Mobile jest: the itinerary screen and service pass. tenant-web driver-planning: 98 files and
  1100 tests pass.
- SDK pytest: event catalog and MCP tests pass.

## Checklist

- [x] API: `FactBasis` gets `'ARRIVED'`; `assertionFrom` handles arrivals; `arrivalsByKey`; `recordFact` takes `tx`; unit tests
- [x] API: arrived route, mounted in `app.ts` (no OpenAPI: see As built); tests (own item, not own item → 404, legacy down → 503, set/clear, event once per arrival)
- [x] API: `itinerary.act_arrived` in `DOMAIN_EVENT_TYPES` (with a comment) and `event-catalog.ts` (payload schema and notes)
- [x] API: Services board rows `driver_arrived_at`; Local Dispatch board `arrivals`; tests
- [x] Copy the types: API `lib/itinerary/types.ts`, mobile `types/itinerary.ts`, tenant-web `driver-itinerary.ts` / `itinerary-view.ts` / `local-dispatch.ts` / Services row type
- [x] Mobile: `setArrived`, button + confirm + undo + "Arrived" text; jest tests
- [x] tenant-web: itinerary text, Services card badge, Local Dispatch card; tests
- [x] SDK: discovery for the new event (README/CHANGELOG, MCP resources if they list events, check for a static event list); bump 0.77.1 → 0.77.2 (see As built)
- [x] `npm run typecheck`, `npm test`, mobile jest, SDK pytest (796) + ruff check
- [x] `dolas/agents/project/*`: nothing new to record (the key builders are documented in code)
- [x] Archive the plan to `plans/completed/` before the PR; land with `workstream-finish`

## Files

- Modify: `apps/api/src/lib/itinerary/{act-facts,types}.ts`, `apps/api/src/handlers/longhaul-cloud/itinerary.ts`,
  `apps/api/src/app.ts`, the OpenAPI registration, `apps/api/src/lib/{domain-events,event-catalog}.ts`,
  the Services board handler (`activities-list.ts` + `lib/itinerary/services-board-local.ts`),
  `apps/api/src/handlers/longhaul-cloud/local-dispatch-board.ts`, `apps/api/src/lib/local-dispatch/types.ts`
- Modify: `apps/mobile/app/(drawer)/itinerary.tsx`, `apps/mobile/src/types/itinerary.ts`, the itinerary service
- Modify: tenant-web `api/queries/{driver-itinerary,local-dispatch}.ts`, `features/driver-planning/itinerary/itinerary-view.ts`,
  the Services board card, the Local Dispatch job card
- Modify: `packages/workflows-sdk-python` (version, CHANGELOG, README/MCP as needed)

## Risks / side effects

- `task-facts.ts` and `driver-task-facts.ts` filter on `basis: 'DONE'`, so ARRIVED rows don't affect
  tasks. Verify this with a test.
- Mobile clients older than this build ignore the new `assertion.arrived` field, so that's safe.
  The button needs a new app build.
- Clock: `at` is the server's receipt time. A driver who taps while offline gets a "couldn't save"
  error, the same as Mark done today. There is no offline queue.
- Two drivers on one local job see the same act: the first arrival is the one that counts, and
  `byUserId` records who tapped it.

## Owed after merge (outside the repo)

- Publish the SDK (`sdk-python-v0.77.2` tag).
- Mobile EAS build + store release.
- Staging check with a driver login: tap arrived → itinerary/Services/Local Dispatch show it; the
  event appears in the workflow event log.
