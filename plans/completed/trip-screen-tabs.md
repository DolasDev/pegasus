# Mobile: My Trips default filter + chip fix; Trip screen tabs

Branch: `feat/trip-screen-tabs` — worktree `../pegasus-trip-screen-tabs`.

Goal: (1) My Trips opens on the first non-empty of In-Progress → Accepted → Offered → Finalized → All,
and the status chips no longer stretch vertically; (2) the Trip screen gets tabs Details / Shipments /
Pickups / Deliveries, like the shipment screen's tabs.

## Decisions (Steve, 2026-12-17)

- Pack/Load arrival window: **window only** (no date change, no "Confirmed" switch), gated by the
  same tenant setting as delivery ETAs (Driver ETAs).
- "I've arrived" on the Trip screen: **today only**, same rule as the Itinerary screen; undo of a today-recorded arrival
  allowed. This supersedes the #1052 decision "Itinerary screen only, not the Trip screen".

## Checklist

- [x] API: `PATCH /onprem/longhaul/driver/activities/:id/eta` accepts PACK / LOAD window-only
      (`DRIVER_WINDOW_ONLY_ACTIVITY_CODES` in `packages/domain`, separate from
      `DRIVER_ETA_ACTIVITY_CODES` so the `submit-eta` To Do rule doesn't nag for pack/load).
      `committed` becomes optional; required for RDEL/SITIN, refused for PACK/LOAD; PACK/LOAD refuse
      `estimated_date`. Tests in `driver-activity-eta.test.ts`.
- [x] OpenAPI: none — the driver route isn't on the public spec (not vnd_-reachable).
- [x] Mobile trips.tsx: default status pick (once, on first load; never overrides a tap; falls back
      when the selected status disappears) + chip ScrollView `flexGrow: 0`.
- [x] Mobile trip/[id].tsx: tabs + `?tab=` param (`details|shipments|pickups|deliveries`).
  - Deliveries: per shipment — `DeliveryEtaCard`s (RDEL/SITIN) + `PaperworkCard` (if enabled).
  - Pickups: per shipment — actual weight (`WeightEntryModal`, weights loaded per shipment via
    `getShipment`, since trip detail has no `shadow_weight`), PACK/LOAD window editor, "I've
    arrived" (today's itinerary items keyed `longhaul-activity:<id>`).
- [x] Mobile ETA helpers generalized for PACK/LOAD (label, tz error text, no `committed`).
- [x] Deep links: To Do `enter-eta` → `?tab=deliveries`; itinerary ETA → `?tab=pickups` for PACK/LOAD, else deliveries.
- [x] Tests (jest) for the trips default + trip tabs; typecheck; lint.
- [x] Memory `project_driver_arrived` + new `project_trip_screen_tabs`; DECISIONS.md entry; tenant-web Driver ETAs copy mentions pack/load windows.

## Risks

- Chip stretch fix is a layout fix; jest can't prove it — needs a phone check.
- Activity owned by another driver on the driver's trip → 403 `NOT_YOUR_ACTIVITY`; the editor
  shows the error text.

## Resume here (2026-12-17)

All code + tests done and green, uncommitted in the worktree: mobile 84 suites / 769 tests, tsc, eslint;
API driver-activity-eta 33 tests + longhaul-cloud/itinerary suites; domain 707 tests.
Do NOT commit `apps/e2e/.env.test` (worktree-local DB pointer).

Next: Steve reviews → phone check of the chip fix and the 4-tab bar width (adjustsFontSizeToFit on
labels) → commit/PR (`/ship` or workstream-finish) → API deploy BEFORE the EAS build (an older API
422s Pack/Load windows) → EAS release. Then archive this plan.
