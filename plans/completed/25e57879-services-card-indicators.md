# Services card: actual weight and labor indicators

**Status:** completed · approved by Steve 2026-12-30 · **Branch:** `feat/services-card-indicators` · **Drafted:** 2026-12-30

## Goal

On Operations → Services, show on each card whether the order has an actual
weight and who is assigned as labor, without opening the order.

## Today

- The card shows the estimated weight as text. It has no labor information.
- Planning's shipment card already has the scale icon: green with the weight, or
  gold for "No Actual Weight" (`ShipmentCard`, #683).
- Labor on longhaul activities is saved in Postgres (`ActivityLaborCrew`,
  `ActivityLaborPacker`, `ActivityLaborMember`), keyed by activity id.
- Local jobs carry their helpers in legacy `LocalDispatchJobs.helper_id1..10` /
  `helper_desc1..10`. The Local Dispatch board already reads them.

## Behavior

**Actual weight:** the same icon, colors and wording as Planning, beside the
estimated weight, on longhaul and local rows. It shows even when there is no
estimate. Null or 0 means not weighed. The source is `sales.weight`, which both
the order drawer and the driver app (#1006) write.

**Labor:** a people icon with a count, shown only when someone is assigned. Its
tooltip lists the names:

- Longhaul: each crew's name with its selected packers, then My Crew members.
  The count is people (packers + members). A crew with no packers picked shows
  the icon without a count.
- Local: the job's helpers. Drivers are not counted; they are already on the card.
  Helpers belong to the job, so every service row of that job shows them.

## Decisions

1. **Labor icon only when assigned** (Steve, 2026-12-30). A gold
   "none" icon would flag activities that need no labor.
2. **Labor only for Operations callers** (`scope.kind === 'all'`). The endpoint also
   serves driver-scoped callers, and a trip's driver can see an activity assigned
   to another driver. The labor route would not show them its crew.
3. **Names only.** No phone, email or CID leaves the API; a driver's My Crew
   details are private to that driver.
4. **Tooltips use `title`**, like the Arrived badge. Card cells are
   `overflow: hidden`, which would clip `HoverToolTip`. Each icon also gets an
   accessible label, so color is not the only signal.
5. **Crew name** is the company-list nickname if set, else the crew's own name.
   Drivers' private nicknames are not used.

## Response contract (additive)

Each row of `GET /onprem/longhaul/activities` gains:

- `actual_weight: number | null`
- `labor: { crews: [{ name, packers: string[] }], people: string[] } | null`
  (`people` = My Crew members or local helpers; null = none, not permitted, or
  the read failed)

## Checklist

Each test is written first and seen to fail.

API, weight

- [x] Tests: `activities-list.test.ts`, `services-board-local.test.ts` (weight set, null, 0, numeric string; order with no `sales` row)
- [x] `activities-list.ts`: `OUTER APPLY (SELECT TOP (1) sal.weight FROM sales ...)` aliased `actual_weight`. Not the view's own `weight` column, which means something else. Normalize to a number or null.
- [x] `services-board-local.ts`: add `weight` to the existing `so` apply, and `actual_weight` to the row

API, local helpers

- [x] Refactor, own commit, under green tests: extract the helper-slot loop in `local-dispatch/board-rows.ts` into a function both boards use
- [x] Tests: `services-board-local.test.ts` (0 and `'0'` slots empty, padded names, helpers on every token of a job)
- [x] `services-board-local.ts`: select the ten helper slots; fill `labor.people`

API, longhaul labor

- [x] Tests: new `lib/labor-on-activities.test.ts`; more cases in `activities-list.test.ts` (including adding the labor models to its `db` mock, or the fail-soft catch would hide a TypeError)
  - names only; removed packers and members who worked the job still show
  - a local job id equal to an activity id gets no longhaul labor
  - a driver-scoped caller gets `labor: null` and no labor query runs
  - a failed labor read still returns the board
- [x] `lib/labor-on-activities.ts`: one batched lookup by activity ids, using the tenant-scoped `c.get('db')` (activity ids repeat across tenants), with explicit `select`s
- [x] `activities-list.ts`: attach it to non-local rows, after the result-limit check, alongside the arrivals read; log a warning on failure

Web

- [x] Tests: `ActivityCard/index.test.tsx` (weighed, unweighed, no estimate, labor, no labor, crew without packers)
- [x] `ActivityCard`: scale icon in the weight cell; labor icon in the last cell beside Arrived. Line 2 keeps its seven cells, so the header still lines up.
- [x] Tests: `redux/activities/activities.test.ts` (a saved weight updates every row of that order; a failed save or a note-only save changes nothing)
- [x] `redux/activities`: add a reducer that sets `actual_weight` by order. `patchShipmentShadow` in `redux/shipments` dispatches it after the API call succeeds, and only when the change includes `weight` (its existing `applyShipmentShadow` runs before the save and also carries notes). Otherwise the icon would stay gold until the next fetch.

Finish

- [x] Extend `apps/e2e/tests/browser/services-shipment-detail.spec.ts`: both icons visible, not clipped
- [x] Look at it in a real browser: narrow window, long names, and a row with both labor and Arrived. If the last cell is cut off, let the icon stay and the Arrived text shorten.
- [x] `npm run typecheck`, `npm run lint`, `npm test`, then `cd apps/e2e && npm run e2e` (applies: API endpoint and visible UI change)
- [x] Update `PATTERNS.md` / `GOTCHAS.md` if anything new was learned; review the diff; one PR through the merge queue

## Files

- Modify in `apps/api/src`: `handlers/longhaul-cloud/activities-list.ts`,
  `lib/itinerary/services-board-local.ts`, `lib/local-dispatch/board-rows.ts`, and their tests
- Create in `apps/api/src`: `lib/labor-on-activities.ts` and its test
- Modify in `apps/tenant-web/src/features/driver-planning`:
  `containers/Activities/components/ActivityCard/` (component, CSS, test),
  `redux/activities/` (slice, test), `redux/shipments/index.ts`
- Modify: `apps/e2e/tests/browser/services-shipment-detail.spec.ts`

## Found while building

- At 900px the labor icon pushed the Arrived badge out of its cell entirely. The two
  now share a flex row where the badge shortens; an e2e case pins it.
- Not checked: query time against a real tenant database. Compare on staging.

## Not included

- The Local Dispatch board, including weight on it: parked for design feedback
- "Needs labor" or "short" warnings, and sorting or filtering by weight or labor
- Editing labor from the card
- Schema, Cedar, dependency and SDK changes. This is a web-board endpoint, not an
  integrations or workflows feature.

## Risks

- **Slower board:** one more `sales` lookup per longhaul row (capped at 1,001; Planning
  does the same) and one batched labor lookup. Compare response times on staging.
- **Rollback:** revert the PR. All changes are additive and there is no migration.
