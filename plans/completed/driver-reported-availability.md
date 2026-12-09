# Driver-reported ready date / location

**Branch:** `feat/driver-reported-availability` (worktree via `/workstream-start`)
**Goal:** The mobile driver dashboard shows the driver's Ready Date / Ready City / Ready State as the
Availability board shows it. A driver can submit their own update. That update shows on the board
with its own icon and tooltip, ranked one step below the ops manual entry.

## Decisions (Steve, 2026-12-09)

- **Precedence (strict, with a hint):** ops manual entry > **driver-reported** > activity-derived
  (actual > estimated > planned spread). When an ops entry hides a driver report, the Ready Date cell
  shows a small secondary marker. Its tooltip gives the driver's date, location and when it was
  submitted, so ops can notice it and adopt it.
- **Expiry:** same as the ops entry. It is cleared when a trip is confirmed for the driver
  (`STATUS_WRITE_SQL` `@clearReady`). There is no time-based expiry.
- **Gating:** tenant opt-in `operations.driverReadySubmission`, default OFF. The mobile app always
  SHOWS the ready info; the **Update** button appears only when the setting is on. The write route
  enforces the setting itself.
- **Fields:** date + city + state. There is no note.

## Current state (so a fresh agent needn't re-read)

- The ops override lives in tenant legacy MSSQL `DriverConfirmedAvailability`, keyed by `driver_id`.
  Its schema is ensured idempotently by `ENSURE_CONFIRMED_TABLE_SQL`
  (`handlers/longhaul-cloud/driver-confirmed-availability-schema.ts`, `COL_LENGTH … ALTER ADD`). It
  is written by the whole-row PATCH (`driver-planning-patch.ts` `UPSERT_SQL`, explicit SET list, so it
  will NOT touch new columns).
- The board's ready resolver is **client-side and duplicated**: `getReadyGuess`/`getReadyDisplay` in
  `AvailabilityViewA.tsx`, plus a separate copy in `AvailabilityViewB.tsx` (sort, state filter, cell).
  The glyph vocabulary is `features/driver-planning/utils/confidence-tier.ts`.
- `GET /onprem/longhaul/driver-planning` is already driver-scoped via `resolveLonghaulReadScope`.
- Driver-write precedent: `driver-activity-eta.ts`. Identity comes from `TenantUser.longhaulDriverId`
  (never the request). Refuse driver id `0`. Use a `.strict()` body and a NULL `updated_by` (it is a
  salesman code), and log the driver id. Narrow-column write precedent: `driver-ratings.ts`
  (`UPDLOCK, HOLDLOCK`, a column list of its own). See PATTERNS "A machine write to a planner-owned
  legacy row gets its own narrow endpoint".
- Opt-in precedent: `operations.driverEtaSubmission` → `isDriverEtaEnabled`, surfaced by
  `GET /me/driver` as `driverEtaEnabled`, with a settings card at
  `tenant-web/src/features/settings/app/DriverEta/`.

## Schema change (tenant MSSQL, additive, idempotent)

New nullable columns on `DriverConfirmedAvailability`, added in `ENSURE_CONFIRMED_TABLE_SQL`, in both
the CREATE and the `COL_LENGTH` ALTER branch:
`driver_reported_date varchar(50)`, `driver_reported_location varchar(255)` (`"ST, City"`, the same
format as `confirmed_location`), `driver_reported_at datetime`. Nothing is dropped. Old code ignores
the columns.

## Checklist (test first, then implementation)

### 1. Shared resolver (one answer for board + mobile)

- [x] Write `packages/longhaul-contracts/src/__tests__/ready-display.test.ts`. Cases: ops wins; driver
      report wins over actual/estimated/spread; `hiddenDriverReport` is set when ops shadows a driver
      report; the triple never mixes sources; legacy row with no driver fields.
- [x] Implement `packages/longhaul-contracts/src/ready-display.ts`: `resolveReadyDisplay(row)` returns
      `{ kind: 'confirmed'|'driver'|'actual'|'estimated'|'spread'|'none', date, city, state,
sourceActivity, hiddenDriverReport }`, plus `parseLocation`. Export it from `index.ts`.

### 2. API: read side

- [x] Extend `apps/api/src/handlers/longhaul-cloud/driver-planning.test.ts`: the CONFIRMED_SQL row's
      driver_reported_* → `driverReportedDate/Location/At` on each row.
- [x] Implement it in `driver-planning.ts` (CONFIRMED_SQL select, ConfirmedRow, DriverPlanningRow).
- [x] Update `driver-confirmed-availability-schema.ts` (+ its test, if one exists) to add the 3 columns.

### 3. API: driver write + mobile read

- [x] Write `apps/api/src/handlers/longhaul-cloud/driver-ready-report.test.ts`. - GET returns the resolved display for the caller's own driver only. - PUT: rejected when the setting is off (`DRIVER_READY_DISABLED`); unmapped or id `0` → 403/422;
      a strict body rejects extra keys; a bad date or state → 400. - PUT writes ONLY the driver_reported_* columns and stamps `driver_reported_at`. - The ensure-schema runs as a separate executeSql call before the write.
- [x] Implement `driver-ready-report.ts`:
      `GET /api/v1/me/driver/ready` → `{ display, driverReport, canSubmit }`.
      `PUT /api/v1/me/driver/ready { date, city, state }` → narrow `UPDLOCK,HOLDLOCK` upsert.
      `DELETE` clears the driver's own report.
      Mounted on the `/me` router (`handlers/me.ts`). NOT in OpenAPI: the spec covers the m2m
      (API-key) plane only, and the other driver-app routes (ETA, weight, paperwork) aren't in it.
- [x] Integration check of the SQL against a real SQL Server container (as PATTERNS requires for
      driver-ratings). Run each statement through the executor's `execute`.

### 4. API: setting + expiry

- [x] Tests first: `app-settings` (new `driverReadySubmission`, default false), `me.ts`
      (`driverReadyEnabled` on `/me/driver`), `trips-write` (clearReady ALSO nulls driver_reported_*).
- [x] Implement: - `lib/app-settings.ts` with `isDriverReadyEnabled`. - The `/me/driver` flag. - `trips-write.ts`: the driver columns are cleared via `sp_executesql` behind a
      `COL_LENGTH` guard INSIDE the existing transaction (changed from the planned separate
      ensure call: no extra round trip, and a missing column can't roll back the status change).

### 5. tenant-web board

- [x] Tests first: - `confidence-tier.test.ts`: new `DRIVER_REPORTED_TIER`. It uses a distinct glyph (proposed
      `fa-mobile-screen`, `text-sky-600`, label "Reported by driver · <submitted at>"). It is not
      a truck, flag or check, which already mean activity confidence. - `AvailabilityViewA` tests: `data-ready-tier="driver"`, icon + tooltip, sort and state filter
      follow the driver report, and the hidden-report hint marker shows when ops shadows it. - The same for View B.
- [x] Implement: - `confidence-tier.ts`. - `api/queries/driver-planning.ts` (row type). - Replace both views' local `getReadyGuess`/`getReadyDisplay`/`parseLocation` with
      `resolveReadyDisplay` from `@pegasus/longhaul-contracts`. This removes the View A/B drift. - Add the hint marker (a small muted `fa-mobile-screen` next to the ops icon, with a tooltip).
- [x] Settings card `features/settings/app/DriverReady/` (copy of DriverEta), test first.

### 6. Mobile

- [x] Tests first: - `services/driverReady.test.ts` (GET/PUT wire mapping). - A dashboard test: the "Ready" card shows date + City, ST + source label; the Update button only
      when `driverReadyEnabled`; the submit form validates the date and 2-letter state, then
      refreshes. - Update `Dashboard.snapshot.test.tsx`.
- [x] Implement: - `src/services/driverReady.ts`, `src/types`. - A `ReadyCard` component on `app/(drawer)/index.tsx`, with a date picker plus city/state inputs
      in a modal sheet. - The `/me/driver` flag in the auth/driver context. - Pull-to-refresh reloads it.
- [x] The source label shown to the driver: "Set by dispatch" / "Your update · <date>" / "From your
      last stop". When dispatch overrides the driver, the driver also sees "Your update (<date>) is
      pending dispatch review".

### 7. Docs + landing

- [x] PATTERNS.md: note the shared ready resolver (one ladder for board + mobile).
- [x] GOTCHAS.md: the trip-confirm clear and new-column compile trap.
- [x] OpenAPI: NOT added. The spec covers the m2m (API-key) plane; `/me/driver/*` is
      user-plane like the other driver-app routes (ETA, weight, paperwork), none of which are in it.
- [x] Archive the plan to `plans/completed/` before the PR. Then `/workstream-finish`.

## Verified

- Real SQL Server 2022 (throwaway container, statements extracted from source and run through
  `apps/mssql-executor` `execute`), 14/14 PASS. Covered: trip confirm on a table WITHOUT the
  columns commits, ensure is idempotent, driver insert/update, planner PATCH and driver PUT don't
  clobber each other, CONFIRMED_SQL reads the columns, trip confirm clears both and keeps the
  roster, DELETE clears only the report.

## Side effects / risks

- **Trip confirm rollback.** The new columns in `STATUS_WRITE_SQL` could abort trip status changes on
  un-migrated tenants. Mitigation: the separate ensure call, plus a test.
- **Resolver refactor.** Moving the board's ladder into a shared module touches sort, filter, saved
  filters and the cell in two views. Existing `data-ready-tier` tests must stay green, and a new
  `driver` tier value is added.
- **Ops PATCH** never touches driver columns, so ops saves can't erase a driver report (only trip
  confirm clears it).
- **Old mobile builds:** the new routes and `/me/driver` field are additive, so nothing breaks.
- **SDK:** not an integrations/workflows feature, so no SDK bump. A `driver.ready_reported` event
  for workflows is a possible follow-up and is out of scope.
- **Owed after merge:** a mobile build + store release, enabling the setting per tenant (NW first),
  and a staging check with a driver-mapped login.

## Outcome (2026-12-09)

All checklist items done on `feat/driver-reported-availability`. Tests: longhaul-contracts 25,
api (touched suites) green + full suite, tenant-web driver-planning 1167 + settings 53, mobile 697. Real SQL Server 2022 check 14/14. Departures from the plan, all recorded above:
trip-confirm clear uses guarded `sp_executesql` instead of a separate ensure call; no OpenAPI;
the mobile card reads `canSubmit` from its own GET; View B now keys its loose ops-state parse
on the ops DATE being present (as View A always did), so a date-less stale ops location can no
longer hide a driver report.

Owed after merge: mobile build + store release; turn on `operations.driverReadySubmission`
per tenant (NW first); staging check with a driver-mapped login (send an update, see the phone
glyph on Availability, confirm a trip and see both cleared).
