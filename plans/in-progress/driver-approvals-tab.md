# Driver Approvals tab (mobile order screen)

**Repo:** pegasus · **Branch:** `feat/driver-approvals-tab` (worktree via `/workstream-start feat driver-approvals-tab <this file>`)
**Goal:** a view-only **Approvals** tab on the mobile order screen: accessorial approvals, third-party services and crate details, read live from MoveManager.
**Depends on:** movemanager `GET /api/v1/pegii/orders/{n}/services`, capability `pegii.orders.services.v1` (`movemanager-order-services-endpoint.md`)
**Status:** approved by Steve 2026-12-21 (all defaults). movemanager endpoint landed on `dev` (081e64db). Implemented; PR pending.

## Decisions (recommended defaults, Steve to confirm)

| #   | Question                        | Default                                                                                                                                                                                                                          |
| --- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Statuses beyond the three named | Show all six: Authorized, Not authorized, Canceled, **COD**, **Shipper will handle**, **Pending** (legacy "Request Authorization")                                                                                               |
| D2  | Pending rows                    | One collapsed line, "7 not decided yet", that opens the list. NW averages 7 per order and about 95% are untouched account defaults, including a pending "Crating" placeholder that would sit beside the real, authorized crating |
| D3  | Third-party quotes (`isQuote`)  | Show with a "Quote" tag                                                                                                                                                                                                          |
| D4  | Tab layout                      | With Approvals on: two rows of up to three (a row of five is too narrow for the word). Without it: one row, as today                                                                                                             |
| D5  | Tenant setting                  | Opt-in `operations.driverApprovals`, default off, like the other driver features                                                                                                                                                 |
| D6  | Office notes                    | Not shown: free text, may hold pricing or internal remarks                                                                                                                                                                       |
| D7  | What counts as third-party      | On a third-party service order, **or** marked "3rd Party Service" on the order itself (shown without a vendor)                                                                                                                   |
| D8  | Crates with no approval row     | Show under "Other crates" with **no badge**: the data can't say whether they were approved. All 191 of RVS's crates are like this, so hiding them would leave RVS drivers with none                                              |
| D9  | Crate sizes                     | "Est Dims" shown as **Item**, "Act Dims" as **Crate** (MoveManager computes it as estimated + 3 in). Confirm that reading                                                                                                        |

Fixed: no prices, costs or who-pays anywhere in the response.

## What the driver sees

```
ACCESSORIAL APPROVALS
  Shuttle                        [Authorized]
  Origin 1
  Extra Pickup                   [Not authorized]
  > 7 not decided yet

THIRD-PARTY SERVICES
  <vendor name> · Dec 28
  Crating                        [Authorized]
  Qty 1 · Origin
  Glass Top · Dining
  Item 40 x 30 x 5 in · Crate 43 x 33 x 8 in · Slat

OTHER CRATES
  Mirror · Bedroom
  Qty 1 · Size not recorded
```

- Quantity is left out when not recorded, never "0". Differing origin and destination counts are both shown.
- Badges carry text, not colour alone.
- "Other crates" are ones entered on MoveManager's Crates screen with no approval row (D8).
- States: loading, empty ("No approvals or third-party services on this order"), error with "Try again". Pull/reopen refetches.

## Design

- **Route:** `GET /api/v1/onprem/longhaul/driver/shipments/:orderNum/approvals`. Order: valid number → mapped driver → tenant setting → ownership (`driverOwnsOrder`) → gateway. Same codes as memos: `DRIVER_NOT_MAPPED`, `NOT_YOUR_SHIPMENT`, plus 403 `DRIVER_APPROVALS_DISABLED`, 503 `APPROVALS_NOT_AVAILABLE` when the site lacks the capability or can't be reached.
- **Gateway:** `getOrderServices(orderNumber)` on a new `OrderServicesGateway` (interface, pegII implementation, factory, DTO), following `memo.gateway`. It parses the site's reply with Zod.
- **Shaping is pure domain code** in `packages/domain/src/approvals/`: group into the three sections, attach crates, order by status, format quantity and dimensions. An unknown status code falls back to the site's `statusLabel`.
- **Shared helpers instead of a third copy:** move the order/driver/ownership check out of `driver-shipment-memos.ts`, and the site capability probe out of `driver-memos.ts`, into shared libs. Memos adopts them with its tests unchanged.
- **Flag:** `/me/driver` adds `driverApprovalsEnabled` = setting AND capability. A `?tab=approvals` link falls back to Details when it is false.
- **Not touched:** no Prisma table or migration (read-only, nothing stored), no domain event, no SDK change (driver routes are not an integration surface and are not in OpenAPI, same as memos).

## Files

| File                                                                                                                                                                   | Change                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/domain/src/approvals/index.ts` + tests; `src/index.ts`                                                                                                       | new; export                                                             |
| `apps/api/src/lib/pegii-capabilities.ts`                                                                                                                               | `OrdersServices: 'pegii.orders.services.v1'`                            |
| `apps/api/src/gateways/order-services.gateway.ts`, `pegii-order-services.gateway.ts`, `order-services-gateway.factory.ts`, `pegii/pegii-order-services.dto.ts` + tests | new                                                                     |
| `apps/api/src/lib/driver-shipment-access.ts`, `lib/site-capability.ts`                                                                                                 | new (extracted); `driver-shipment-memos.ts`, `driver-memos.ts` use them |
| `apps/api/src/handlers/longhaul-cloud/driver-shipment-approvals.ts` + test; `app.ts`                                                                                   | new; register route                                                     |
| `apps/api/src/lib/app-settings.ts`, `handlers/me.ts` + tests                                                                                                           | setting, flag                                                           |
| `apps/tenant-web/src/features/settings/app/DriverApprovals/index.tsx` + test; `routes/settings.app.operations.tsx`; `api/queries/app-settings.ts`                      | settings card                                                           |
| `apps/mobile/src/services/approvalsService.ts`, `src/components/approvals/ApprovalsTab.tsx` + tests                                                                    | new                                                                     |
| `apps/mobile/app/shipment/[orderNum].tsx`, `src/types/longhaul.ts`, `src/services/tripService.ts` + tests                                                              | tab, two-row bar, flag                                                  |
| `dolas/agents/project/DECISIONS.md`                                                                                                                                    | the decisions above                                                     |

## Checklist (tests first)

- [x] 1. Domain shaping: sections, crate attach, crate with no service, missing quantity/dimensions, each status, unknown code.
- [x] 2. Gateway: capability missing, 404, malformed reply, happy path.
- [x] 3. Extract shared helpers; the memos suite passes unchanged.
- [x] 4. Handler: each refusal, someone else's order, site down, happy path, no money or notes keys.
- [x] 5. Setting + `/me/driver` flag: off by default; false when the site lacks the capability.
- [x] 6. Tenant-web card.
- [x] 7. Mobile service, tab and shipment screen: tab hidden when off, `?tab=approvals` fallback, every state.
- [ ] 8. Typecheck, lint, tests; DECISIONS; archive plan; PR through the merge queue.

## Release order

1. movemanager endpoint reaches the sites, and `/version` lists the capability.
2. pegasus PR merges and deploys. Nothing changes for drivers: the setting is off.
3. Staging check against a real order with a crate, compared with the MoveManager screen.
4. Mobile EAS release.
5. Turn it on for NW, then the others.

## Risks

- **Accessorial quantity is almost never recorded** (NW 2%, RVS 0%, QMM under 1%), so drivers will mostly see description and status there. Third-party quantity is 95% filled. An office habit, not something this feature can fix.
- 16% of NW crates lack dimensions and show "Size not recorded".
- The cloud can be built against fixtures before the site ships, but must not be enabled until step 1.
- A driver may read "Pending" as permission. The badge must not look like Authorized.
- The tab needs the site online. It shows an error when the site is down, never stale approvals.
