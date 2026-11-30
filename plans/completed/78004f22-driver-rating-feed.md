# Driver rating feed endpoint

- **Branch:** `feat/driver-rating-feed`
- **Goal:** let a machine feed set the Availability screen's driver rating without touching any other driver field.
- **Outcome:** Part 1 shipped. Steve confirmed D3 (both personas) and D6 (billable) and DECLINED Part 2.
- **Status:** APPROVED 2026-11-30 for Part 1 (the endpoint) only. Steve did not answer D1-D7 individually, so Part 1
  used the recommended defaults (D3 both personas, D4 driver_id, D5 0-5, D6 billable, D7 read included). Part 2 (D2)
  was NOT approved: do not edit the existing PATCH or screens. Steve is contacting Atlas; no outreach work here.

## Context (verified in code 2026-11-30)

- The rating is `DriverConfirmedAvailability.rating decimal(3,2)` in the tenant's legacy MSSQL, keyed by `driver_id`.
- `PATCH /onprem/longhaul/driver-planning/:driverId` upserts the WHOLE row (omitted fields become NULL) and sits
  behind Cognito-only `tenantMiddleware` (`apps/api/src/app.ts`), so a `vnd_` key gets 401.
- `resolveLonghaulUser` must NOT be reused. `m2m-app-auth.ts` sets `userId` to the service account, and the
  resolver takes its M2M branch only when `!userId`; a key would get 422 `LONGHAUL_USER_NOT_MAPPED`.
- Both driver list GETs are Cognito-only too, so a key cannot discover driver ids today.
- **Clobber:** `AvailabilityViewA.DriverRow` seeds its form once at mount (`useState(initialForm)`, no resync) and
  every save sends every field. A tab opened before a feed run displays the NEW rating after a refetch, but the
  next edit to notes, date, WGS, etc. writes the OLD rating back.

## Decisions for Steve (recommended default first)

| #   | Decision                                   | Recommended                                                                             | Alternative                                                 |
| --- | ------------------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| D1  | Who owns the rating?                       | Feed and planners both write, last writer wins, with the Part 2 clobber fix             | Feed-owned: rating read-only in the UI                      |
| D2  | Edit the existing PATCH + screen (Part 2)? | Yes. Without it, ordinary planner edits revert feed values                              | No: the feed must re-run often enough to repair them        |
| D3  | Callers                                    | Both `integrations` (external system key) and `workflow_runtime` (SDK workflow)         | Only the one the feed uses                                  |
| D4  | Driver identifier                          | `v_longhaul_drivers.driver_id`; the feed maps its own ids                               | Server-side cross-reference (nothing exists to build it on) |
| D5  | Scale                                      | 0 to 5, max 2 decimals; the feed converts                                               | Configurable scale                                          |
| D6  | Metering                                   | Billable, one per request that changed at least one rating (the `WriteOrder` precedent) | Free                                                        |
| D7  | Read endpoint                              | Yes: a key needs driver ids and current ratings                                         | Write only                                                  |

## Contract

`PUT /api/v1/driver-ratings` — action `WriteDriverRating`

    { "ratings": [ { "driverId": 75, "rating": 4.75 }, { "driverId": 81, "rating": null } ] }

    { "data": { "updated": 1, "unchanged": 0, "unknownDriver": 1,
                "results": [ { "driverId": 75, "status": "updated" },
                             { "driverId": 81, "status": "unknown_driver" } ] } }

- 1 to 200 items, `.strict()`; `driverId` a positive int32 (0 is the placeholder driver); `rating` required, `null` clears.
- Duplicate `driverId`, bad range, or more than 2 decimals -> 400, nothing written.
- A driver not active in `v_longhaul_drivers` -> `unknown_driver`; the other items still apply. HTTP 200.
- Idempotent: equal value -> `unchanged`, no write. 403 missing action; 422 `MSSQL_NOT_CONFIGURED`;
  503 `MSSQL_UNAVAILABLE` (executor timeout/failure; safe to retry the whole batch).

`GET /api/v1/driver-ratings` — action `ReadDriverRating` (D7): active drivers as
`{ driverId, driverName, agentCode, rating }`. Uses `availabilityDriverFilter`, so the list matches the
screen. The write accepts `activeDriverFilter` (99995 is a real subcontractor). `updatedAt` was dropped: it is
the whole row's, and `GETDATE()` is site-local time.

## Implementation notes

- Mount on `m2mV1` at `/driver-ratings`, after `/internal`, never at `/`. `dualAuthMiddleware` + `requirePermission`,
  then `meterUsage` on the PUT. Metered key is a server-minted UUID; billable only when `updated > 0`.
- Connection string from `tenant.mssqlConnectionString`; never log it.
- Run `ENSURE_CONFIRMED_TABLE_SQL` in its own `executeSql` call (parse-time column resolution), then the batch.
- Batch SQL: `SET XACT_ABORT ON` + transaction; table variable from parameterized `VALUES`, each rating
  `CAST(@rN AS decimal(3,2))` (200 items = 400 params, under SQL Server's 2,100). No `OPENJSON`: no precedent here and
  tenant DB compatibility levels are unverified. Read matching rows with `UPDLOCK, HOLDLOCK`; UPDATE only where
  different (NULL-safe via `EXISTS (SELECT a EXCEPT SELECT b)`), INSERT where absent, SELECT per-item status.
- UPDATE touches only `rating`, `updated_by = NULL` (M2M precedent), `updated_at`. Log apiClientId and counts.

## Checklist

### Part 1 — endpoint

- [x] Failing tests: validation, per-item statuses, idempotency, key auth, 403, 422/503, "no other column changes"
- [x] `WriteDriverRating` / `ReadDriverRating` + `DriverRating` resource in actions, Cedar schema; grants per D3
- [x] Handler, SQL, mount, metering entry
- [x] Run the SQL against a real SQL Server (mocked `executeSql` cannot prove locking or NULL semantics)
- [x] OpenAPI; SDK `list_driver_ratings` / `set_driver_ratings` (dry-run captured), MCP, README, CHANGELOG, 0.70.0
- [x] PATTERNS / GOTCHAS / DECISIONS
- [ ] `~/repos/pegasus-workflows/CLAUDE.md` (separate repo)
- [ ] Post-merge: publish SDK via tag; confirm AVP stores synced; staging check, then one NW driver with approval

### Part 2 — clobber fix (only if D2 = yes; edits existing paths)

- [ ] PATCH: an absent `rating` leaves the stored value; explicit `null` still clears
- [ ] Views A and B: send `rating` only when the user edited it; resync unedited rows after refetch
- [ ] Tests for both. Tabs on the old bundle keep clobbering until reloaded

### Not in this plan

- Operations role gate on the existing PATCH (it has none: any user mapped to an active salesman can edit any driver)
- The Atlas feed workflow itself (blocked, below)

## Files

Create: `apps/api/src/handlers/driver-ratings.ts` + test.
Modify: `apps/api/src/app.ts`; `authz/actions.ts`, `authz/cedar.schema.json`,
`authz/policies/30-personas/{integrations,workflow-runtime}.cedar`; `lib/openapi-spec.ts` + test;
`lib/usage/billable-actions.ts` + test; `middleware/meter-usage.test.ts`;
`apps/tenant-web/src/routes/settings.developer.usage.tsx`;
`packages/workflows-sdk-python/{README.md,CHANGELOG.md,pyproject.toml,uv.lock,pegasus_workflows/api.py,pegasus_workflows/cli/mcp_server.py,pegasus_workflows/testing/__init__.py,tests/*}`;
`dolas/agents/project/{PATTERNS,GOTCHAS,DECISIONS}.md`; `docs/atlas-world-group-api/README.md` (findings below).
Part 2: `handlers/longhaul-cloud/driver-planning-patch.ts` + test; tenant-web `api/queries/driver-planning.ts`,
`availability/AvailabilityView{A,B}.tsx` + tests.

**Risks:** Cedar files are merge magnets, so serialize. A wrong id mapping rates the wrong driver: dry-run the first load.

## Verification (2026-11-30)

`src/__tests__/driver-ratings.integration.test.ts` proves real `vnd_` auth, Cedar grants, tenant lookup
and metering through `m2mV1`. `npm test`, typecheck, lint and the SDK suite pass; Playwright 37 passed,
43 skipped (none covers this route).

The real SQL was run through `mssql-executor`'s `execute` on SQL Server 2022 (throwaway container and
script): per-driver statuses, planner columns preserved, unchanged rows untouched, replay, clear, all
501 two-decimal values round-trip, a 200-item batch, and 12 concurrent batches with no error, duplicate
or partial write. Tenant SQL Server versions were not checked.

## Atlas findings (2026-11-30, QA only)

- `questionnaire-v1 GET /API/Questionnaire` returns survey rows with `driver1`, `driver1_Name`, `q3_Drivers_Perf`,
  `q6_Rate_Move_Ovrl`, `q7_Rate_Dvr_Ovrl`; filters include `Driver`, `Hauler`, date ranges, `RateDriverOverall`.
- Live: **401** on that real path; control `agents-v1` 200 with the same key. Grant gap. The README lists it only in
  `unlimited` (all but move4u); we are not on that.
- No aggregate driver score in the 25 exported specs. `RadsData-v1` and `yembo-v2` are in the catalog but not exported.
- `shipment-management-v1` (granted) has per-order `packLoadFeedBack`, `deliveryFeedBack`, `anticipatedMoveScore`:
  untyped strings, meaning unverified, no bulk listing.
- Unknown: q7's scale, `driver1`'s id space and its mapping to ours, which agents' rows we would see, prod access.
- Doc fix owed: README says questionnaire-v1 uses name/email/phone HEADER params; its spec declares none.
- Ask Atlas: grant questionnaire-v1 (QA and prod); q7 scale; `driver1` id definition; row visibility; rate limit.
- If granted: a scheduled workflow reads by date window, dedupes by `reg_Number`, averages q7 over a window with a
  minimum response count, maps ids, calls `set_driver_ratings`. Drop shipper PII (address, email, phone) immediately.
