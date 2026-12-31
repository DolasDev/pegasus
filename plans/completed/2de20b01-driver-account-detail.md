# Driver Account screen: balance detail

**Status:** plan and revisions R1-R3 approved by Steve 2026-12-30. Sections A, B and C built and checked. movemanager is on `dev` and its Alpha pipeline passed (reported by Steve 2026-12-31). Archived with the pegasus PR.
**Goal:** the mobile Account screen explains the driver's current and pending balances.
**Branches:** pegasus `feat/driver-account-detail`; movemanager `feat/driver-pay-detail`, which lands as a fast-forward push to `dev`, with its own plan `plans/in-progress/driver-pay-detail.md` in that repo.

## Resume here

- **Where:** worktree `~/repos/pegasus-driver-account-detail`, branch `feat/driver-account-detail`, merged with `origin/main` at 70fc8356 (#1115). This file is the live copy; the one in `~/.claude/plans/` is superseded. movemanager: worktree `~/repos/movemanager-driver-pay-detail`, branch `feat/driver-pay-detail`, last commit 45a84f1f.
- **Status:** A, B and C `[x]`. This file was archived in the pegasus PR.
- **Next action:** Steve decides when the pegasus PR merges, because merging deploys. Before any company turns the setting on: confirm its site lists `pegii.drivers.financials.details.v1` on `/version` (not confirmed for any site yet), then compare one real driver with MoveManager to the cent. After that: phone check, store privacy forms, store build.
- **Uncommitted work:** only install noise in `package-lock.json` and `apps/e2e/.env.test`, which must never be committed. The movemanager worktree is clean.
- **In flight:** the pegasus PR. movemanager be8f5bf5 is on `dev`, pushed 2026-12-30 after Steve reported the Windows tests passed.
- **Waiting on:** the merge decision and the site update.
- **Also for Steve:** the privacy page wording added in section 3.2 and section 4 (own pay figures), and the store privacy forms, which probably need "financial info" ticked.
- **Decisions this session:**
  - Steve skipped the domain reference round, approved the NW labels, and allowed local movemanager commits before the Windows run.
  - **Activity grouping (Steve):** two sections, "Advances & payments" (type `advance_payment`) and "Other deductions" (every other type), each with a subtotal equal to its breakdown line. The types below are groups inside the second section. This replaces the "Other deduction" label in D4 and R3 on the app screen; the API value stays `other`.
  - **Labels for the app, by API `type`:** `escrow` Escrow; `insurance` Insurance; `license_fees` License fees; `rental_leasing` Rental & leasing; `tolls` Tolls; `fuel_mileage_taxes` Fuel & mileage taxes; `packing_materials` Packing materials; `equipment_maintenance` Equipment maintenance; `uniforms` Uniforms; `claims` Claims; `admin_charge` Admin charge; `other` and any unknown value Miscellaneous. `type` is an open string, because sites update separately from the cloud.
  - Work out the two Activity subtotals from the pay-detail rows. The breakdown comes from a separate request, so neither the screen nor its tests may assert that the two are equal.
  - A malformed list from a site is refused with a 503, because a dropped row would not add up.
  - NW's code map is in movemanager's `DriverDeductionTypes.cs`, not `CompanyConfigurationCatalog`, which is shared with the desktop.
- **Gotchas:**
  - `npm test` in `apps/api` rewrites the coverage floors in `apps/api/vitest.config.ts`. Don't commit that: `git show HEAD:apps/api/vitest.config.ts > apps/api/vitest.config.ts`.
  - The app's metrics call (`apps/mobile/src/services/driverMetrics.ts`) does not validate fields, so app versions already on phones ignore `balanceBreakdown`.
  - `driverPayDetailEnabled` does not check for a longhaul driver id. A crew-only login gets 404 `DRIVER_NOT_LINKED` from pay-detail, as it already does from metrics.
  - movemanager net8 tests on Linux: SDK in `~/.dotnet`, restore with `--configfile ~/.nuget/nugetorg-only.config`, set `PEGASUS_TEST_MSSQL` to the `i2-mssql` container. Two provisioning tests fail there with `Invalid object name 'PegNW.dbo.sales'`; they failed before this work.
  - NW reads: profile `dolas-pegasus-prod` (SSO expires), `asm-exec` with `{{resolve:secretsmanager:pegasus/prod/database-url}}`, tenant slug `nelson-westerberg`, then invoke the `MssqlExecutorFn` Lambda with the payload on stdin. Never print or save the connection string. Wide queries time out at 15 seconds.
  - Interrupting the API tests can leave rows in `tariff_versions` that fail the next run's tariff tests; delete the non-seed rows in this worktree's own database.
  - Leave `~/repos/movemanager` alone: it is behind `origin/dev` and has someone else's edit to `plans/completed/3bdf1728-retire-hub-auth.md`.
- **Verified after merging #1115:** root `npm test` 16 of 16 packages, typecheck and lint, e2e 61 passed and 30 skipped (specs that need a deployed target, a legacy database, admin-web or screenshot baselines), security review with no findings. movemanager API tests 415 of 415, infrastructure 701 of 703 (the two above).
- **Running the checks:** use `npm test -- --continue --concurrency=3`. At the default concurrency, with other sessions busy, unrelated tests time out.
- **Verification still owed:** the new screens on a phone; a real cloud-to-site call (each side is tested only against hand-written payloads); one real driver compared with MoveManager to the cent after release. Companies other than NW are unchecked. A tenant with several companies: confirm the driver id belongs to its default company before turning the setting on.

## Decisions

| #   | Decision                                                                                                                                                                                | Source                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| D1  | Company on/off setting `operations.driverPayDetail`, default OFF, enforced by the API as well as the app                                                                                | Steve asked for the setting; default is a proposal (matches other opt-in driver features) |
| D2  | The setting covers the itemized lists only. Escrow, month-end and the balance breakdown always show: totals only, and escrow and month-end are already on the Dashboard                 | Proposed                                                                                  |
| D3  | No loan balances, no pay percentages, anywhere in either API response                                                                                                                   | Steve                                                                                     |
| D4  | Loan, levy, court-order and unrecognized deductions show as "Other deduction" with date and amount. Dropping them would stop the list adding up. Includes tractor payments and interest | Steve                                                                                     |
| D5  | Never returned: company revenue/net, GL codes, staff comments/remarks, vendor, approver, FEIN/1099, other drivers                                                                       | Proposed in research; no objection                                                        |
| D6  | Out of scope: recently paid list, medical/training dates, equipment                                                                                                                     | Not selected                                                                              |

## Revisions after Step 0 (approved by Steve 2026-12-30)

- **R1. Split the outgoing line in two.** Breakdown = opening + settlements - advances & payments - other deductions. "Advances & payments" is `screen_code IN ('A','P')`, the legacy app's own debit types, so it holds at every company. At NW those are exactly the `expense1_code='D'` (`CMO/ADVANCES`) rows: $38.3M of the $43.3M debited in 12 months. Needs one more sum on the existing on-prem endpoint.
- **R2. Group the lists.** Busiest driver-month: 270 debits, 182 settlements; most pending: 105. Group deductions by type and settlements by order, each with a subtotal, expandable. 2,189 of 6,908 orders have several settlements for the same driver.
- **R3. Labels need the company's own expense codes.** `screen_code` alone is too broad (M covers 25 different codes) and `drvexpensecodes` is maintained per company. Map NW's codes now; other companies get only "Advances & payments", "Escrow" and "Other deduction" until their codes are checked.
  - NW codes shown as "Other deduction": 2 interest, 9 tractor payments, 30 loans, 21 garnishments, 17 drug testing, 18 motor vehicle report, 19 background check, 28 rule violation, and any unknown code.

## What the driver sees

    CURRENT BALANCE            $1,234.56
      Opening balance          $  400.00
      Settlements this month   $1,500.00
      Advances & payments     -$  500.00
      Other deductions        -$  165.44
      See this month's activity >          (setting on)
    PENDING BALANCE            $2,500.00
      2 awaiting payout
      See pending settlements >            (setting on)
    ESCROW HELD                $8,000.00
      This month's escrow is already taken out of your current balance.
    LAST MONTH-END (Nov 2026)  $  400.00

- Pending row: order #, shipper, origin > destination state, load/delivery dates, gross, escrow withheld, net.
- Activity: settlements grouped by order (entry date, order #, shipper, gross), then advances & payments and other deductions grouped by type (date, order # if any, amount). Groups show a subtotal and expand.
- Missing values are left out, never shown as 0. Missing sections are hidden. Negative rows (reversals) keep their sign.
- The existing "pending may already be included" note stays.

- "Opening balance" has no date: the API sends no month with the breakdown, and working one out on the phone would be wrong around a month end.

## Reconciliation rules (each list adds up to its total)

| List                                          | Rows                                                                | Amount             |
| --------------------------------------------- | ------------------------------------------------------------------- | ------------------ |
| Pending                                       | `active='Y'`, `transfer_date IS NULL`, `entry_date` in last 90 days | `net_due_driver`   |
| Activity: settlements                         | `entry_date` this month, any status or active flag                  | `gross_due_driver` |
| Activity: advances & payments, and deductions | `debit_date` this month, any active flag                            | `debit_amt`        |

Use the existing `DriverFinancialsPeriods`; do not re-derive dates. No row cap, since a cut-off list would not add up. The details response carries its own totals, so a posting between two requests can't show a mismatch.

## Contracts

**On-prem, existing** `GET /api/v1/pegii/drivers/{id}/financials`: add `balanceBreakdown: { opening, settlements, advancesAndPayments, otherDeductions } | null` (null when there is no current-month row). Needs one new sum (advances & payments); other deductions = all debits minus that.

**On-prem, new** `GET /api/v1/pegii/drivers/{id}/financials/details`, capability `pegii.drivers.financials.details.v1`, same bridge-only `AuthPolicies.DriverFinancials`:

    { driverId, asOf,
      pending:  { total, items: [{ settlementNumber, orderNumber, shipper, originState, destinationState, loadDate, deliveryDate, gross, escrow, net }] },
      activity: { year, month, settlementsTotal, deductionsTotal,
                  settlements: [{ settlementNumber, date, orderNumber, shipper, gross }],
                  deductions:  [{ id, date, type, orderNumber, amount }] } }

`type` is a fixed set mapped from `screen_code`/`expense1_code`, decided on-prem so raw codes and descriptions never leave the site. NW's code map applies to NW only (it lives in `DriverDeductionTypes.cs`, apart from the desktop's shared company configuration); elsewhere only `advance_payment`, `escrow` and `other`. Unknown maps to `other`.

**Cloud** `GET /api/v1/me/driver/metrics`: pass `balanceBreakdown` through (null from older sites).
**Cloud, new** `GET /api/v1/me/driver/pay-detail`: driver id only from the caller's `TenantUser`. 404 `DRIVER_NOT_LINKED`, 403 `DRIVER_PAY_DETAIL_DISABLED`, 503 `PAY_DETAIL_NOT_AVAILABLE` when the site lacks the capability or can't be reached, or answers with a malformed list (a dropped row would not add up).
**Cloud** `GET /api/v1/me/driver`: add `driverPayDetailEnabled` = setting AND site capability.

## Step 0 results: NW prod, 12 months to 2026-12-30 (read-only, aggregates)

- 12,832 settlements, 121 drivers. Order # and shipper 100%, states 96-97%, load date 83%, delivery date 60%. Pending rows (331): load 77%, delivery 68%. Keep all fields; leave out missing ones.
- `gross_due_driver - retainage_amt = net_due_driver` on every row (0 mismatches). Escrow per row is safe to show.
- 738 settlements (6%) are negative: signed rows are common.
- `settlement_num` is unique. 1,648 orders have several drivers, each on their own rows: always filter by `driver_id`.
- 40,940 debits. Many are `active<>'Y'` (nearly all A rows), and they count in the balance: never filter debits on `active`.
- Order number is on escrow debits only (8,096, the same count as settlements with escrow).
- A second expense on a debit is used 3 times in a year: label from the first.
- Two settlements have CAD as the alternate currency: ignore.
- `P` is not separately confirmed as a payout; R1's label is right either way.
- Other companies: not checked. Repeat this before each one turns the setting on, including the types of the columns the list SQL reads (`settlement_num`, `driver_csc`, `csc_num`, `debit_num` must be `int`).

## Checklist (tests first)

**A. movemanager**

- [x] Tests: breakdown sums to `runningBalance`; null without a month row
- [x] Implement the advances & payments sum and `balanceBreakdown` in `DriverFinancials`, contract, endpoint
- [x] Tests: type mapping per company; the R3 "Other deduction" codes and unknown codes become `other`; a non-NW company gets only the three generic types
- [x] Implement the mapping in `Pegasus.Domain/DriverFinancials`
- [x] Tests (`[SqlServerFact]`): each list adds up to the existing total; other drivers excluded; 90-day and month edges; inactive and negative rows
- [x] Implement the details repository
- [x] Tests: endpoint auth (desktop token gets 403), response has no forbidden keys, capability listed
- [x] Implement the endpoint and capability

**B. pegasus API**

- [x] Tests, then code: DTO, mapper, `getFinancialDetails` on the gateway, capability constant
- [x] Tests, then code: setting (default off) and `driverPayDetailEnabled`
- [x] Tests, then code: `/me/driver/pay-detail`, covering every refusal and no forbidden keys

**C. pegasus web and mobile**

- [x] Tests, then code: tenant-web Operations settings card
- [x] Tests, then code: Account breakdown, escrow, month-end; older-site payload still renders
- [x] Tests, then code: pay-detail screen (pending / activity), grouped with subtotals and tested at 270 rows, loading, empty, error + Retry; links hidden when off
- [x] Privacy policy: check it covers pay information shown in the app; update if not
- [x] DECISIONS, GOTCHAS (Step 0 results), mobile README
- [x] `npm test`, typecheck, lint, API and browser e2e; security review
- [x] Archive plan; PR opened (merge is a separate decision)

## Files

**movemanager:** `Pegasus/Pegasus.Domain/DriverFinancials/*`, `Pegasus.Infrastructure/Repositories/DriverFinancialsRepository.cs` plus a new details repository and row configurations, `Pegasus.Api/Contracts/DriverFinancialsContracts.cs`, `Pegasus.Api/Endpoints/{DriverFinancialsEndpoints,VersionEndpoints}.cs`, `Pegasus.Api/Program.cs`, matching net8 tests.
**apps/api/src:** `gateways/driver.gateway.ts`, `gateways/pegii-driver.gateway.ts`, `gateways/pegii/pegii-driver.{dto,mapper}.ts`, `lib/pegii-capabilities.ts`, `lib/app-settings.ts`, new `lib/driver-pay-detail.ts`, new `handlers/me-driver-pay-detail.ts`, `handlers/me.ts`, tests.
**apps/tenant-web/src:** new `features/settings/app/DriverPayDetail/`, `routes/settings.app.operations.tsx`, `api/queries/app-settings.ts`; `public/privacy.html` if needed.
**apps/mobile:** `app/(drawer)/account.tsx`, new `app/pay-detail.tsx`, `app/_layout.tsx`, `src/services/{driverMetrics,tripService}.ts`, new `src/services/payDetail.ts`, new `src/utils/{pay-detail,pay-format}.ts`, `src/context/TripsContext.tsx`, `src/types/{index,longhaul}.ts`, tests, README.
**Not touched:** Prisma schema, infra, SDK (driver routes are not an integration surface).

## Release order

1. movemanager reaches the sites and `/version` lists the new capability.
2. pegasus merges and deploys. Drivers see no change: setting off, old app.
3. Compare one real driver with the MoveManager screens; figures must match to the cent.
4. Mobile store build. Escrow and month-end show at once, the breakdown once the site is updated.
5. Each company turns the setting on when ready.

## Risks

- A wrong figure costs drivers' trust: hence Step 0 and the adds-up tests.
- Pending uses net and activity uses gross, so one settlement shows two amounts. Label them "Net" and "Gross".
- Crew-based drivers have no `drivers` record, so escrow is hidden for them.
- Rollback: turn the setting off. The other changes only add fields.
