# Local Dispatch — a day planning board for local moves (Operations → Local Dispatch)

**Branch:** `feat/local-dispatch-board` (worktree `../pegasus-local-dispatch-board`)
**Goal:** a new Operations screen where a dispatcher sees one service day of legacy local
dispatch jobs, organised into driver/truck lanes plus an Unassigned lane, with crew and equipment
needed vs. assigned and a pool of unused people and vehicles — read from MoveManager's
`LocalDispatchJobs` through new bridge endpoints.

**This PR = Phase 1 (read-only).** Phase 2 (edit a job's needs → the legacy `*_req` columns) and
Phase 3 (assignment writes) are separate PRs; they're outlined at the end so the design holds together.

---

## Decisions (Steve, 2026-12-06/07)

1. **Everything comes from legacy MoveManager** via purpose-built bridge endpoints
   (`/api/v1/onprem/longhaul/...` → mssql-executor). No Pegasus-native job model.
2. **Read-only first.** Phase 1 writes nothing to legacy.
3. **Needs write back to the legacy `*_req` columns** (`trucks_req`, `trailers_req`, `drivers_req`,
   `helpers_req`) in Phase 2 — not a Pegasus-side overlay — so MoveManager sees them too.

### Assumptions (flagged — say so if wrong)

- **Gate = `OPERATIONS_ROLES`** (route `requireRole` + nav child + handler check), the same as the
  Services, Itinerary and Labor screens. The `local_dispatch` role is NOT in `OPERATIONS_ROLES` today
  (`packages/auth/src/roles.ts`; enforced copy `apps/api/src/lib/longhaul-read-scope.ts`), so a
  local-dispatch-only user can't see this screen yet. Widening it needs per-child nav roles and is a
  follow-up, not this PR.
  - **Superseded before landing (Steve, 2026-12-08): "open it to local_dispatch too."** The board is
    gated on `LOCAL_DISPATCH_ROLES` = `OPERATIONS_ROLES` + `local_dispatch` (`packages/auth`, with the
    API copy and agree-test in `longhaul-read-scope`). `local_dispatch` is **not** added to
    `OPERATIONS_ROLES`, so it gains no read scope, task routing or other screen. The Operations nav
    group shows to the wider list; every other child narrows back to `OPERATIONS_ROLES`, and the group
    header takes a local-dispatch-only user to Local Dispatch (`groupLandingPath`). The order drawer
    reads through the Operations read scope, so for that user the cards are not clickable (no
    drawer); whether to widen order reads is a separate decision.
- **Lane = `driver_id1`** (plus that driver's `truck_code1`/`trailer_code1`). Legacy has no crew or
  track entity; a lane is derived, never stored.
- **Office filter = `service_branch_id`**, the same choice the Services board's local rows make
  (`lib/itinerary/services-board-local.ts` explains why).
- **No hourly timeline.** Order jobs within a lane by ETA window (see the measured facts).

---

## Context an agent needs to resume

### What legacy does (MoveManager, `~/repos/movemanager` `dev`)

- **Live table: `LocalDispatchJobs`**, one wide row per (`order_num`, `service_date`), no unique
  constraint. The `LocalDispatchJobMaster/Drivers/Helpers/JobsDetail` tables are dead conversion
  copies — never read them (GOTCHAS).
- Columns used here: `id, order_num, service_date, services, active, why_not_active, is_confirmed,
is_final, start_time, minutes, eta_minimum, eta_maximum, service_branch_id, OriginLocation1,
DestinationLocation1, notes, date_modified, modified_by_code`;
  needs `trucks_req trailers_req containers_req drivers_req helpers_req`;
  assigned counts `truck_cnt trailer_cnt container_cnt driver_cnt helper_cnt`;
  slots `driver_id1/2` (+ `truck_code1/2`, `truck_desc1/2`, `trailer_code1/2`, `trailer_desc1/2`,
  `driver_help_cnt1/2`), `helper_id1..10` (+ `helper_desc1..10`),
  `EquipmentVendor1..5`/`EquipmentVendordesc1..5`; display strings `equipment`, `drivers`, `helpers`.
- **People: `crews`** (key `employee_id`, which is what `driver_id*`/`helper_id*` hold — NOT the
  longhaul `driver_id` space). `crew_class` H/D/W/L/C/O, `is_local_drv`, `active`, `vehicle`/`trailer`
  defaults, `cld_class`, `agency_code`, `branch_id`.
- **Vehicles: `vehicles`**, code `rvs_num` (= the job's `truck_code*`/`trailer_code*`),
  `vehicle_class` '1' truck / '2' trailer / '3' auto, `active`, `inuse`, `dot` (Y/N only), `exp_date`,
  `ins_date`.
- Legacy has **no dated time-off table** and **no double-booking checks**.
- Jobs nobody has saved yet are not rows; legacy fills them in from the sale via per-customer logic
  or `sp_GetLocalDispatchJobsDateRange '<from>','<to>','<agency>'` (body not in the repo).
- Writes (Phase 2+): `TriggerLocalDispatchUpdate` stays enabled indefinitely and cascades into
  `sales`/`dispatch_log`/`CrewServices` when `is_confirmed`/`is_final` are in the UPDATE's SET list —
  never put them in a SET. See movemanager `docs/db-logic-migration.md` and pegasus GOTCHAS.

### Measured on prod (read-only, 2026-12-06; NW, QMM, RVS; last 90 days + next 30)

|                                                  | NW                     | QMM                    | RVS               |
| ------------------------------------------------ | ---------------------- | ---------------------- | ----------------- |
| Jobs (active) / per day avg, max                 | 1,731 (1,616) / 16, 34 | 1,741 (1,600) / 17, 37 | 518 (481) / 6, 14 |
| `trucks_req` set / `helpers_req` set             | 684 / 644              | **0 / 0**              | 48 / 54           |
| `driver_id1` set / `helper_id1` set              | 1,556 / 1,075          | 1,128 / 497            | 480 / 20          |
| `truck_code1` set (all match `vehicles.rvs_num`) | 755                    | 226                    | 397               |
| `start_time` = 08:00 (the default)               | 96%                    | 93%                    | 100%              |
| `minutes` set                                    | 97                     | 0                      | 1                 |
| `eta_minimum` set                                | 79%                    | 64%                    | 99%               |
| Driver-days with 2+ jobs                         | 185                    | 112                    | 80                |

Consequences, all designed in below:

- **Needs are mostly empty** (QMM never sets them; sales `est_men`/`trucks` are also 0 at NW+QMM) →
  show "need not set" instead of a false shortfall; Phase 2 lets dispatchers fill them.
- **No usable time of day** → lanes ordered by ETA window, not a Gantt.
- **Several jobs per driver per day is normal** → never treat a same-day repeat as a conflict.
- **`crew_class` / `is_local_drv` are unreliable**: at NW, 53 people working as helpers have no class;
  at QMM, 35 people driving jobs aren't `is_local_drv='Y'` → the pool can't filter on them (so it
  can't reuse `listLocalDrivers`).
- **Jobs are saved 1–7 days ahead** (`date_created` → `service_date`, past 90 days):
  NW 0d 100 · 1d 301 · 2–3d 282 · 4–7d 670 · 8–14d 239; QMM 1d 886 · 2–3d 272 · 4–7d 270 (163 saved
  _after_ the date); RVS 1d 188 · 2–3d 188 · 4–7d 130. Saved rows for the coming week (2026-12-07):
  NW 22, 21, 7, 15, 15, 9; QMM 14, 14, 2, 4, 4. So beyond ~2 days most of a day's work is **not yet a
  row** → the board must show unsaved jobs (statement 4 is required, not optional).
- **`sp_GetLocalDispatchJobsDateRange(@BeginJobDate, @EndJobDate, @AccountCode)` is SELECT-only on all
  three DBs** (no INSERT/UPDATE/DELETE/EXEC/temp tables in `OBJECT_DEFINITION`). It returns only
  `order_num AS Id` from `sales`, matched on the planned dates (`pack_date`, `load_date`, `wrap_date`,
  `extra_date`, `carton_plan`, `del_date`, …) for the agency code (`oa_id`/`da_id`/`haul_id`).
  Bodies differ per DB (NW 3.2 KB, QMM 12 KB with `branches.sister_agency_code` handling, RVS 4 KB
  with numeric `import_export` codes) — **call it, never port it**. It needs an agency code: the
  tenant may have several (`branches.agency_code`) — step 0 settles which.
- **Assignment fill is low, so "not on a job" ≠ "free"**: `truck_code1` is set on ~44% of NW jobs and
  ~13% of QMM jobs; helpers on 66% / 32% / 4% (NW/QMM/RVS). The pool must be labelled "not on a job in
  MoveManager", and warnings come only from positive duplicates, never from absence.
- **QMM is slow**: a 90-day self-join timed out at the executor's 15s. Time the full board batch there.
- Test/QA tenants' databases weren't reachable over the tunnel at the time — test against prod
  data read-only, or staging, before relying on them.

### Pegasus bridge (how to add an endpoint)

- tenant-web (newer path): `apps/tenant-web/src/api/queries/*.ts` → `apiFetch('/api/v1/onprem/longhaul/...')`
  with TanStack Query (precedent: `api/queries/driver-itinerary.ts`, `routes/ItineraryModule.tsx`).
- API: register the handler on the tenant router in `apps/api/src/app.ts` beside
  `/onprem/longhaul/local-drivers` (~L662); handler in `apps/api/src/handlers/longhaul-cloud/`.
- SQL: `executeSql(connectionString, sql, { params, timeoutMs })`
  (`apps/api/src/lib/mssql-executor-client.ts`). **Lambda concurrency is low — one multi-statement
  batch per request, read `recordsets[i]`** (PATTERNS). Connection string from
  `Tenant.mssqlConnectionString`; missing → 422 `MSSQL_NOT_CONFIGURED`; executor failure → 503
  `LEGACY_UNAVAILABLE` (match `local-drivers.ts`).
- Gate: `hasOperationsRole` (`lib/longhaul-read-scope.ts`) → 403 otherwise.
- Legacy traps: unset times are `1900-01-01 00:00`, not NULL; no `STRING_SPLIT` on tenant DBs (split in
  JS — `lib/itinerary/local-job-tokens.ts` already does services tokens); `char` columns pad — trim.
- Per-client SQL differences live in `lib/longhaul-client-config.ts` (`Tenant.longhaulClient`).

---

## Design (Phase 1)

### API — `GET /api/v1/onprem/longhaul/local-dispatch/board?date=YYYY-MM-DD[&branchId=N]`

Operations roles only. One batch, three statements:

1. **jobs** — `LocalDispatchJobs` for `service_date = @date` (+ `service_branch_id = @branchId`),
   active and inactive (inactive returned with `whyNotActive` so the UI can show them collapsed),
   all slot/need/count columns above, joined to `sales` for shipper name and origin/destination city
   (columns to confirm in step 0), driver and helper names via `crews` (fall back to the slot's
   `*_desc`). Row cap like `services-board-local.ts` (max 34–37/day today; cap at 500, flag `truncated`).
2. **crew pool** — active `crews` who either worked a local job in the last 60 days (driver or
   helper slot) or are on today's jobs, regardless of `crew_class`; return class, `is_local_drv`,
   default truck/trailer, `cld_class`, and `lastWorked` date. Scoped by branch when one is given
   (step 0 decides: `crews.branch_id` vs. agency).
3. **vehicles** — active `vehicles` with class 1/2 (plus blank/NULL class, shown as "unclassified"),
   `rvs_num`, a description (columns to confirm in step 0), `inuse`, `exp_date`, `ins_date`.

### API — `GET /api/v1/onprem/longhaul/local-dispatch/unsaved?date=YYYY-MM-DD&branchId=NN`

A **separate endpoint** (step 0: the proc costs ~2–3 s per agency code on QMM; all 9 QMM codes in one
batch hit the executor's 15 s limit) — so `branchId` is **required** and the board fetches it as its own
query, never blocking the lanes. Operations roles only.
`SELECT @agency = agency_code FROM branches WHERE branch_id = @branchId`, then
`INSERT @ids EXEC sp_GetLocalDispatchJobsDateRange @date, @date, @agency` into a table variable (no
database writes; the proc is SELECT-only on all three DBs; QMM's version handles the sister agency
itself), then return the `sales` rows for those order numbers that have **no** `LocalDispatchJobs`
row for `@date`: order #, shipper, origin/destination city + state, which planned dates fall on
`@date` (`pack_date`→PACK, `wrap_date`→WP, `load_date`→LOAD, `extra_date`→EXTRA, `carton_plan`→CTN,
`del_date`→RDEL, `auto_load_date`→ALD, `auto_del_date`→ADEL — shown as service chips),
`est_men`/`trucks` (usually 0). These go in the "Not yet dispatched" lane. Unknown branch → 400;
proc missing (`OBJECT_ID` null) → `{ data: null, unavailable: true }` (banner, not a failure).
No office selected → the lane shows "Pick an office to see orders not yet dispatched".

Response (zod schema, contract copied to tenant-web like the itinerary does):
`{ date, branchId, jobs: LocalJob[], crew: CrewPoolMember[], vehicles: PoolVehicle[], unsavedJobs?: UnsavedJob[], meta: { truncated } }`
where `LocalJob = { id, orderNum, shipperName, services: string[], active, whyNotActive, confirmed, final, eta: {min,max}|null, origin, destination, notes, needs: {trucks,trailers,drivers,helpers}|null-per-field (0 → null = "not set"), assigned: {drivers:[{slot, employeeId, name, truck:{code,desc}|null, trailer:{code,desc}|null, helpCount}], helpers:[{slot, employeeId, name}], vendors:[{code,desc}]}, dateModified }`.

### tenant-web — `/driver-planning/local-dispatch`, nav "Local Dispatch"

- `api/queries/local-dispatch.ts` — types + `localDispatchBoardQueryOptions(date, branchId)`.
- `features/driver-planning/local-dispatch/board-view.ts` — **pure** functions (unit-tested):
  - lanes: group jobs by `driver_id1`; lane header = driver, job count, distinct helpers, and a truck/
    trailer **only when every job in the lane has the same one** (a driver's 2–3 jobs can each carry a
    different `truck_code1`) — truck and trailer always show on the job card; jobs ordered by ETA min,
    then order number; saved jobs with no driver → **Unassigned** lane; unsaved orders → **Not yet
    dispatched** lane; both first.
  - needs vs. assigned per job: `helpers 2/3`, `trucks 1/1`; a need of 0/NULL → "not set" (muted),
    never "short".
  - day summary: jobs, unassigned jobs, jobs short on a set need, jobs with no need set.
  - pool: crew and vehicles **not on any of today's jobs in MoveManager** (label it exactly so — low
    fill means this is not availability), grouped Drivers / Helpers & labor /
    Unclassified, sorted by `lastWorked`; vehicles grouped Trucks / Trailers / Unclassified.
  - soft warnings (badges, never errors), raised only from positive duplicates: same truck in two lanes; one person in two lanes; a person
    who is both a driver and a helper; ETA windows overlapping inside one lane; truck plate/insurance
    expired (only when the date is set).
- `features/driver-planning/routes/LocalDispatchModule.tsx` — `PageHeader`, day nav (‹ Today ›
  - `DatePicker`), office select (reference-data branches, as Services does), summary strip, a
    horizontally scrolling row of lane columns (job cards: order #, shipper, services chips, ETA,
    origin → destination, needs-vs-assigned, confirmed/final badges, helpers), a collapsible pool panel,
    inactive jobs collapsed at the end. A card opens the order in the shared `ShipmentDetail` drawer
    (the Itinerary/Services pattern). Loading/empty/error states with `EmptyState`.
- Router: `/driver-planning/local-dispatch` with `requireRole(...OPERATIONS_ROLES)`; nav child in
  `components/AppShell.tsx` `OPERATIONS_CHILDREN`.
- No drag-and-drop in Phase 1 (no DnD library is installed; picking one is a Phase 3 decision).

---

## Checklist — Phase 1 (this PR)

- [x] **0. Schema/behaviour probe (read-only, prod NW/QMM/RVS)** — done 2026-12-07 via `asm-exec`
      with `{{resolve:secretsmanager:pegasus/prod/database-url}}` (NOT `scripts/probe-local-dispatch-jobs.ts`,
      which calls `get-secret-value`). Findings in "Step 0 findings" below.

### Step 0 findings

- **Names:** `driver_desc1` / `helper_descN` / `truck_desc1` are filled whenever the id/code is
  (NW 509/509, 367/367, 246/246; QMM and RVS likewise) → use the slot's `*_desc`, no `crews` join for
  job names. The `drivers`/`helpers` columns are abbreviated display strings (first name + initial).
- **`vehicles`:** key `id` (int), code `rvs_num`; describe with `vehicle_type` + `make` + `caryear`;
  also `plate_num`, `branch_id`, `agency_code`, `inuse`, `exp_date`, `ins_date`, `dot`, `vehicle_class`.
- **`crews`:** name `employee_first`/`employee_last`; scoping `branch_id` + `agency_code`.
  `crews.branch_id` uses the same codes as `LocalDispatchJobs.service_branch_id` (NW 02/03/05/…,
  QMM 10/20/25/70, RVS 01) → filter pool and vehicles by `branch_id = @branchId`.
- **`branches`:** `branch_id` → `agency_code` (RVS pads it: `'20130    '` — trim). QMM has sister
  agencies (`sister_agency_code`), handled inside QMM's proc.
- **`sales`** has every planned-date column the proc matches on, plus `est_men`, `trucks`, and
  shipper/consignee city + state, on all three DBs.
- **Legacy calls the proc with the user's organization code** (`SaleMaintenanceForm.vb`
  `Local Dispatch Jobs(Today,<CurrentUser.Organization.Code>)`), one agency at a time.
- **Unsaved orders** (proc minus saved rows), today..+3: NW 9, 9, 10, 9 (vs. saved 22, 22, 7, 15);
  RVS 0, 0, 1, 1; QMM 0 for the three agencies tried (QMM saves the day before).
- **Timing:** single-statement reads ~0.8–1.7 s incl. Lambda invoke; the proc ~2–3 s per agency code
  on QMM, ~0.2 s on NW/RVS; all QMM codes in one batch > 15 s → the unsaved read is its own endpoint,
  one office at a time.
- **Crew pool** (active, on a local job in the last 60 days): NW 181, QMM 57, RVS 25 — small enough
  for the board batch.

### Checklist, continued

- [x] 1. API SQL builders `apps/api/src/lib/local-dispatch/board-sql.ts` + test (11) (board batch: three
      statements, params, branch filter on/off; unsaved statement: agency lookup, proc-missing guard).
      Contract in `lib/local-dispatch/types.ts`.
- [x] 2. Row mappers `apps/api/src/lib/local-dispatch/board-rows.ts` + test (9) (trim char padding,
      00:00 ETA → null, 0 needs → null, slots → arrays skipping 0 ids, names from `*_desc`,
      services split via `local-job-tokens.ts`).
- [x] 3. Both handlers in ONE file `apps/api/src/handlers/longhaul-cloud/local-dispatch-board.ts` + test
      (19): role → query → connection order (403 and 400 never touch the legacy DB), 422
      `MSSQL_NOT_CONFIGURED`, 503 `LEGACY_UNAVAILABLE`, `truncated`; unsaved: branchId required, unknown
      office 400, proc missing → `unavailable: true`. Both respond `{ data: … }` (the client's
      `apiFetch` unwraps `data`). Mounted in `app.ts` beside `/local-drivers`.
- [x] 4. OpenAPI: **no change, by precedent** — the spec's coverage test covers only `m2mV1`
      (API-key) routes; the tenant `/onprem/longhaul/*` reads aren't in `GET /openapi.json`.
- [x] 5. `apps/tenant-web/src/api/queries/local-dispatch.ts` + test (3).
- [x] 6. `features/driver-planning/local-dispatch/board-view.ts` + test (15): lanes, ordering, needs
      "not set" vs. short, pool exclusion, every warning, Unassigned and Not-yet-dispatched lanes,
      mixed trucks in one lane → no truck in the header, no warning from an empty slot.
- [x] 7. `features/driver-planning/routes/LocalDispatchModule.tsx` + test (7): lanes, needs, pool,
      day paging, office filter → unsaved lane, drawer, empty and error states. `styles.css`: the
      container joins the Services/Itinerary layout, height-pin and drawer rules.
- [x] 8. Router `/driver-planning/local-dispatch` (`requireRole(...OPERATIONS_ROLES)`) + nav child
      "Local Dispatch" + `AppShell.test.tsx`. Then widened to `LOCAL_DISPATCH_ROLES` (see
      Assumptions): handler, route, nav (per-child roles + `groupLandingPath`), cards inert without
      an Operations role; tests in `packages/auth`, the API handler + agree-test, `role-guard`,
      `AppShell` and the module. auth 36, api 6,116, tenant-web 1,869; browser spec re-run green.
- [x] 9. typecheck + lint clean (api, tenant-web); api 387 files / 6,113 tests, tenant-web 180 /
      1,858. Three more checks, since jsdom lays nothing out and the local stack can't reach a legacy DB:
  - **Browser:** `apps/e2e/tests/browser/local-dispatch-board.spec.ts` (`@local-only`, stubbed
    endpoints, an invented fixture sized like NW "All offices": 22 jobs, 180 crew, 400 vehicles) —
    lanes scroll sideways inside the board, never the page; the panel stays on screen; a card opens
    the drawer inside the pinned root. Passed with the Services drawer spec as a control; the
    screenshot looked right.
  - **Real rows:** the board SQL ran read-only on prod NW/QMM/RVS (1.1–2.5 s; unsaved 1.2–2.9 s), and
    real rows went through the real mappers + board-view. That **removed the plate/insurance expiry
    warnings**: RVS's active trucks show insurance expired in 2022, so they'd have been on nearly
    every card.
  - **Warning noise**, 14 past days, all offices: warnings on 12.8% of NW jobs (25/196; mostly
    arrival-window overlap in one driver's lane), 8.1% of QMM (17/211; people in two lanes, driver
    and helper the same day), 12.5% of RVS (6/48). Slowest batch 1.9 s. The person-in-two-lanes
    wording now says "their own lane" / "Y's lane" / "the Unassigned lane".
  - Still owed: a look at the deployed board on a real tenant.
- [x] 10. `dolas/agents/project/GOTCHAS.md` — "Legacy local dispatch data: what is (and isn't) filled
      in". No new PATTERN.

## Files

Create:

- `apps/api/src/lib/local-dispatch/board-sql.ts` (+ `.test.ts`)
- `apps/api/src/lib/local-dispatch/board-rows.ts` (+ `.test.ts`)
- `apps/api/src/handlers/longhaul-cloud/local-dispatch-board.ts` (+ `.test.ts`)
- `apps/tenant-web/src/api/queries/local-dispatch.ts` (+ `.test.ts`)
- `apps/tenant-web/src/features/driver-planning/local-dispatch/board-view.ts` (+ `.test.ts`)
- `apps/tenant-web/src/features/driver-planning/routes/LocalDispatchModule.tsx` (+ `.test.tsx`)
- `apps/e2e/tests/browser/local-dispatch-board.spec.ts`
- `plans/todo/local-dispatch-writes.md` (Phases 2 and 3)

Modify:

- `apps/api/src/app.ts` (mount)
- `apps/tenant-web/src/router.tsx` (route)
- `apps/tenant-web/src/components/AppShell.tsx` (+ `__tests__/AppShell.test.tsx`) (nav child)
- `apps/tenant-web/src/features/driver-planning/styles.css` (if the board reuses the lane look)
- `dolas/agents/project/GOTCHAS.md`

## Risks / side effects

- **Read-only** — no legacy writes, no triggers fired. The only legacy load is one batched SELECT per
  board load; keep `staleTime` sensible and don't poll.
- Pool query could be large on NW (1,000+ active `crews` rows, many junk) — the "worked in 60 days"
  rule keeps it bounded; check the row count in step 0.
- `sp_GetLocalDispatchJobsDateRange` differs per tenant DB (verified SELECT-only on NW/QMM/RVS
  2026-12-07); re-check `OBJECT_DEFINITION` for any new tenant before enabling.
- Per-client differences (NW/QMM/RVS) — if step 0 finds any, route them through `longhaul-client-config.ts`.
- Not an SDK/integrations surface (internal Operations screen), so no SDK discoverability work.

---

## Phases 2 and 3 — moved

Editing needs (Phase 2) and assignment writes (Phase 3) moved to `plans/todo/local-dispatch-writes.md`
when Phase 1 shipped.
