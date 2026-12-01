# Driver actual-weight entry (mobile) + `shipment.actual_weight_entered`

**Branch:** `feat/driver-actual-weight`

**Goal:** a driver enters the actual weight of a shipment in the mobile app; each
successful save emits the domain event `shipment.actual_weight_entered`.

## Decisions (Steve, 2026-12-01)

1. Tenant opt-in, default OFF: `operations.driverWeightEntry` (Settings → App → Operations).
2. Event `shipment.actual_weight_entered`, driver entries ONLY. The dispatcher's shadow
   PATCH is untouched and fires nothing. Payload `{orderNum, weight, previousWeight, driverId, ...}`.
3. MoveManager's BranchBookedWeightPolicy is NOT enforced (the web editor doesn't either).
4. Any driver on the order may enter: the shipment screen's read rule (longhaul activity /
   trip driver, order-assigned, or active local job).

## Design

- `PATCH /api/v1/onprem/longhaul/driver/shipments/:orderNum/weight` `{ weight: positive int }`.
  UPDATE `sales.weight` only, never INSERT, no OUTPUT clause (`sales` has triggers).
- Identity = TenantUser's two legacy ids. An Operations role does not widen the write.
- Ownership SQL is shared with shipments-list (extract `driverOwnsOrderSql`; one rule, two callers).
- MSSQL and the Postgres outbox cannot share a transaction. Emit on EVERY successful save; a
  failed emit answers 500 so the driver retries (the write is idempotent). Emitting only on a
  change would lose the event for good on that retry.
- Trip roll-up recomputed for the order's trips; best-effort (logged), because the weight is saved.
- `/me/driver` carries `driverWeightEnabled`; mobile treats an absent flag as OFF.
- Mobile "Actual weight" read `pegasus_shadow.weight`, which only tenant-web builds
  (reshapeShipment) - it was always blank. Read the API's `shadow_weight`.

## Files

- [x] api: handlers/longhaul-cloud/driver-shipment-weight.ts (+test), lib/longhaul-order-ownership.ts,
      shipments-list.ts (use it), app.ts, lib/app-settings.ts (+test), handlers/me.ts (+test),
      lib/domain-events.ts (+test)
- [x] tenant-web: api/workflows.ts, api/queries/app-settings.ts, features/settings/app/DriverWeight (+test), its host
- [x] mobile: types, tripService (+test), WeightEntryModal (+test), app/shipment/[orderNum].tsx (+test)
- [x] SDK 0.70.1: README, mcp_server.py, CHANGELOG, pyproject; docs: DECISIONS / GOTCHAS

## Status

Implemented. Checks: `npm test` 16/16 tasks (API 5779, tenant-web 1804, mobile 636), SDK 705,
typecheck + lint clean. `npm run e2e`: 37 passed, 43 skipped; every browser spec seen was
skipped, so there is no browser coverage of the settings card. The UPDATE was run on SQL Server
2022 with an AFTER UPDATE trigger (throwaway table). NOT run on a real database: the ownership
query, and the real `sales` triggers. No device check of the mobile UI.

## Owed after merge

SDK tag, mobile build, an admin ticking the setting, the authoring repo's CLAUDE.md
(`~/repos/pegasus-workflows`, outside this repo). Real SQL Server check on staging.
