# Trip dispatcher → sales cascade: close the create / added-order gaps + NW backfill

## Problem

NW reported that changing a trip's dispatcher in web Ops Planning sometimes does not reach the legacy
sales record (`sales.operations_id` / `operations_name`). Reported orders: 491172 and 491535 (2026-12-01).

Diagnosis (2026-12-10, read-only against prod NW):

- The DB trigger `TriggerTripMasterUpdate`, which once did this, is **disabled** (`is_disabled = 1` since 2023-01).
- The only live propagation is `computeTripSavePlan`. It cascades only on **PUT**, only when the dispatcher
  differs from the stored one, and only to orders already on the trip before the save. So:
  1. **create** (`POST /trips`) never stamps, whether the dispatcher was defaulted or explicitly picked;
  2. an order **added** in the same save as a dispatcher change is skipped;
  3. an order **added later** (dispatcher unchanged) is never stamped.
- Both reported orders: trip created by POST on 11/30 and accepted 30 s later, with no PUT until 12/03.
  `dispatch_log` shows no `OP ID` change until a person fixed them by hand on 12/03.
- **Mismatch ≠ bug.** 222 of the 345 mismatched trip-orders over 180 days were set to the trip
  dispatcher and then _deliberately_ reassigned (a hand-off to another dispatcher or to CPD 9000, usually by
  the trip dispatcher), per `dispatch_log` `OP ID` rows. The fix must not re-stamp existing orders on an
  ordinary re-save.

## Change (apps/api)

`computeTripSavePlan` → `dispatcherCascade.orderNums` becomes:

- **create**: every order on the trip;
- **update, dispatcher changed**: every order in the final set (existing ∪ newly added);
- **update, dispatcher unchanged**: only orders **newly added** in this save.

No cascade when the dispatcher code is null on create or when it is unchanged, and nothing to add. The
existing null-on-change behavior is kept. The handler's cascade SQL is unchanged (per-order upsert).
Compare the dispatcher numerically: `TripMaster.dispatcher_id` is int, and the picker sends string codes.

Fix the stale "TripMaster has no triggers" header comment (it has one, disabled).

Tests: unit tests on `computeTripSavePlan` for all three gaps plus "re-save with unchanged dispatcher
does not touch existing orders".

## Backfill (scripts/backfill-trip-dispatcher-cascade.ts)

Per tenant, dry-run by default, `--apply` to write. Targets: orders on non-finalized trips
(TripStatus 1-4) whose `sales.operations_id` ≠ trip `dispatcher_id`, AND **no `dispatch_log` `OP ID`
row since the trip was created** (nobody touched it since the trip was built). The DB URL comes via
`asm-exec`; the script never calls get-secret-value. NW today: 10 orders on 9 trips, 0 "assigned" memos.
Side effects per row (TriggerSalesUpdate): open OPS tasks move to the new dispatcher, plus one
`dispatch_log` `OP ID` row.

Run after the code fix deploys.

## Outcome

- Code: `planDispatcherCascade` in `apps/api/src/lib/longhaul-trip-save.ts` + 9 unit tests (6 fail on
  the old code). Typecheck, lint, and API suites (619 tests) green.
- Backfill: `scripts/backfill-trip-dispatcher-cascade.ts`. The guard is "no `OP ID` change since the
  order JOINED the trip", not since the trip was created, so that an order added later and never
  stamped (494012) is caught. NW dry run (2026-12-10): 10 orders on 9 open trips, 0 memos, no
  order on two open trips. 491455 (international order, trip 16641 Accepted since August) is held
  with `--exclude` pending Steve's yes.
- QMM / RVS: no TripMaster trigger, and no trips created in the last 90 days, so in practice the
  behavior change is NW-only today.
- Not addressed: MoveManager's full-row sale save can put back a stale `operations_id`.
  `dispatch_log` shows 25 set-then-reverted cases in 180 days, 4 of them within an hour.
  `dispatch_log.username` is `sales.labor_names`, so who reverted it isn't reliable.
