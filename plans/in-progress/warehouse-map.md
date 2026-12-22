# Warehouse map, Phase 1: publish a map through the SDK, view it in web

**Status:** Slice 0 merged (#1074, 2026-12-21). Slice 1 built on a movemanager branch, owed Windows test runs. Slice 2 in progress.
**Branch:** Slice 2 is `feat/warehouse-map-api` (worktree `../pegasus-warehouse-map-api`). Slice 0 landed from `feat/warehouse-map`, now removed.

**Goal:** a tenant describes a commercial warehouse as a data file, publishes it with
`pegasus-workflows warehouse-layout`, and staff see it in tenant-web with live MoveManager stock and
an e-ticket search. Phase 1 is read-only: it never writes to MoveManager.

**Origin:** a customer (Reliable Van & Storage, RVS) built a "Warehouse Location Chart" with Claude
Code: 17 racks, 73 bays, 313 rack positions, 21 floor zones, and a search by e-ticket. Its data was
typed from paper sheets and is not connected to MoveManager.

## Phases

1. **This plan:** read-only map, SDK publishing, e-ticket search.
2. Load RVS's current positions into MoveManager.
3. Move units from the map, with move history, and decide whether holds block a move.
4. Visual editor in tenant-web, saving through the same validate and publish path.

The rest of the commercial warehouse UI in web is a separate effort.

## Decisions

**Steve, 2026-12-21**

- Publishing goes live immediately. There is no draft or approval step; `rollback` is the undo.

- **Warehouse identity:** a key the tenant chooses (`main`), tied to one Company. MoveManager has no
  warehouse entity.
- **Leased and off-limits spots are labels only.** Whether they block a move is decided in Phase 3.
- **Loading RVS's positions is Phase 2.**
- **Publishing:** one generic role, `sdk_admin`, that can publish everything the SDK offers. There is no
  warehouse-only role. `workflow_developer` and `tenant_admin` can also publish maps.
- **Viewing:** `viewer`, `warehouse` and `tenant_admin`, plus the two publishing roles, whose `pull` and
  `locations` commands read. This is the first real grant for `warehouse`.
- **The MoveManager token gap is left alone for now** (see Risks).

## Known limit: RVS's map will look almost empty

MoveManager's P6 plan recorded PegRVS with 619 locations and about 9,500 on-hand units that have no
location. Until Phase 2, the RVS map draws correctly but shows little freight. So:

- the page always shows "N units have no location", so an empty bay is not read as free space;
- acceptance here uses seeded or test stock, not RVS's;
- **don't announce this to RVS as a replacement for their chart until Phase 2 is done.**

## Step 0: checks before any code

These read a customer's system, so they need Steve's OK. All are read-only.

**Steve, 2026-12-21: don't check RVS's locations.** They are wrong today and will be corrected before we
need them. That waives the name comparison and its "stop and agree on names" gate. Claude inferred that
the unit and duplicate-name counts are waived too, since they read the same data. Match names when
Slice 5 starts, against the corrected list.

- [~] Waived: compare the chart's 334 names (`U-4`, `M-5`, `Bin 8`, `Open floor`) with RVS's real location
  names. If they mostly differ, stop and agree on names with RVS first.
- [ ] Read RVS's `/api/v1/pegii/version`, and confirm its build serves `GET /warehouse/locations`.
      The Locations work is on movemanager `dev`; whether RVS has it is unverified.
- [~] Waived: count on-hand units with and without a location, and location names that repeat ignoring case.
- [ ] Pick the test tenant: one whose site can run the new MoveManager build (Slice 1).
- [ ] Check the format against the chart's holds and access sides. The earlier check
      (20 rack runs + 21 zones reproduce all 334 names) did not cover these.

## Design

### The layout file

Data only; no HTML, CSS or script. Coordinates are inches unless `units` says otherwise.

```json
{
  "formatVersion": 1,
  "title": "Main warehouse",
  "units": "in",
  "racks": [
    {
      "id": "U",
      "name": "{rack}-{n}",
      "access": "left",
      "runs": [{ "start": [1106, 1139], "dir": "down", "bay": [16, 41], "levels": [4, 4, 7, 7] }]
    }
  ],
  "zones": [{ "location": "Bin 8", "rect": [479, 522, 34, 23] }],
  "holds": [{ "rack": "Q", "level": 1, "label": "Leased", "kind": "leased" }],
  "features": [{ "kind": "door", "at": [944, 566], "label": "Dock 1" }]
}
```

- **Runs:** a run is a straight line of bays. `levels` has one number per bay.
- **Names:** `{n}` counts from the ground up within a bay, then moves to the next bay, and continues
  across a rack's runs. `{bay}` and `{level}` are also available, and `{n:2}` pads with zeros.
- **Holds** are structured (`rack`, optional `level`, or a `positions` list). This replaces the
  `"match": "Q ground"` string shown earlier, which would have needed its own parser.
- **`formatVersion`** is required, because published versions are kept forever.
- **Limits:** 5,000 positions, 20 levels per bay, 512 KB.

Rack, bay and level exist only in the layout. MoveManager locations stay a flat list (its decision M16).

### One renderer

- `packages/domain/src/warehouse-map` holds pure functions: `expandLayout` (layout to named
  positions plus errors and warnings) and `layoutToShapes` (positions to rectangles, lines and text).
- tenant-web draws the shapes as React SVG elements. It never injects an SVG or HTML string.
- `POST /warehouse-layouts/preview` turns the same shapes into an SVG string with all text escaped.
  The CLI writes it to a file and opens it.

So `preview` needs an API key and a connection to Pegasus, but not to the MoveManager site. This is
a change from "opens the map locally": the SDK is Python and has no JavaScript build.

### Matching names to MoveManager

- Publish reads every location for the company and matches names, ignoring case and outer spaces.
- The version stores the authored file plus a map of position name to `LOC-` code and location id. A
  later rename in MoveManager doesn't break the map.
- A position with no match is drawn as "not in MoveManager". It is linked at the next publish.
- A name that matches two locations is left unlinked, with a warning.
- **Publishing never creates or renames a location.**
- Publish needs the site to be reachable, else 503 and nothing is saved.
- Rollback copies the old version's saved links, so it works while the site is down.

**Errors (block publish):** bad format, duplicate position name, duplicate rack id, a hold naming an
unknown rack or position, a limit exceeded.
**Warnings (don't block):** positions with no location, locations not on the map, ambiguous names,
overlapping shapes.

### Storage

`WarehouseLayout`, modeled on `FeedbackForm`: `tenantId`, `layoutKey`, `companyId`, `version`,
`status`, `title`, `definition` (Json), `bindings` (Json), `report` (Json), `publishedBy`,
`createdAt`; unique on (`tenantId`, `layoutKey`, `version`). Tenant-scoped. A key keeps the company
of its first version; publishing it for another company is a 409.

### API (`/api/v1/warehouse-layouts`, API key or signed-in user)

| Route                              | Action                   | Calls the site? |
| ---------------------------------- | ------------------------ | --------------- |
| `GET /schema`                      | public                   | no              |
| `POST /preview`                    | `PublishWarehouseLayout` | no              |
| `GET /locations?company=`          | `ReadWarehouseMap`       | yes             |
| `GET /`, `/:key`, `/:key/versions` | `ReadWarehouseMap`       | no              |
| `POST /:key/validate`              | `PublishWarehouseLayout` | yes             |
| `POST /:key`                       | `PublishWarehouseLayout` | yes             |
| `POST /:key/rollback/:version`     | `PublishWarehouseLayout` | no              |
| `GET /:key/stock`                  | `ReadWarehouseMap`       | yes             |
| `GET /:key/stock/:code`            | `ReadWarehouseMap`       | yes             |
| `GET /:key/find?q=`                | `ReadWarehouseMap`       | yes             |

- `schema`, `preview` and `locations` are reserved words, refused as layout keys.
- `/schema` returns JSON Schema generated from the Zod validator, so SDK docs can't drift from it. It
  has no auth middleware and must mount on `m2mV1` beside `/event-catalog`, ahead of the handlers
  whose catch-all auth would demand a token (see the ordering comments in `app.ts`).
- `/stock` returns the unit count per linked location, plus the count of units with no location.
- Site calls go through a new `WarehouseGateway` built like `report-gateway.factory.ts`, with
  `resolvePegiiCaller(c, { companyId })` choosing the company database.
- Read locations **without** `skip`/`take`: the site then returns the full list. With `take`, it
  caps at 200, which would silently drop most of RVS's 619.

### What the user sees (tenant-web `/warehouse`)

- The floor plan with pan and zoom, bays shaded by how many of their positions hold freight.
- Click a bay or zone: each position by level, with its units, e-tickets, project and pieces.
- Search by e-ticket or location name (also `HU-` and `LOT-` codes). Matches are highlighted, and an e-ticket on hand
  without a location says so.
- Holds show their label and are left out of the free-space count.
- If the site is unreachable, the floor plan still draws, with "Live stock is unavailable".
- A warehouse picker appears when there is more than one.
- The nav entry shows only when the tenant has a published layout and the user may view it. `me`
  gains a `warehouseMap` capability, checked as an explicit `true` (`hasCapability` defaults to on).

### The `sdk_admin` role

- It holds everything `workflow_developer` and `integration_publisher` hold, plus `ReadFeedbackForms`
  (needed by `feedback-form pull`) and the two new warehouse actions. Both existing roles stay, so
  current keys keep working.
- It holds no runtime-only action: it can write workflow secrets but not read them back, and it can't
  send texts or emails, or edit orders, directly.
- **It is a powerful key.** It can upload workflow code, which then runs with the runtime's access. A
  key issued only for warehouse maps carries that too, so give it to people trusted with all SDK work.
- A test asserts `sdk_admin` holds every action the two narrower roles hold, so a later SDK feature
  granted to one of them can't be forgotten here.

## Slices: each lands on its own

### Slice 0: `sdk_admin` role (no dependencies)

- [x] `policies/30-personas/sdk-admin.cedar`, `role-options.ts` (label "SDK Admin"), the superset test,
      and a test that it is refused runtime-only actions.
- [x] tenant-web role lists that hide pages: `INTEGRATION_VIEW_ROLES` (`router.tsx`, `AppShell.tsx`) and
      `AUTOMATION_VIEW_ROLES` (`auth/role-guard.ts`); the API-key help text in `settings.developer.tsx`.
- [x] SDK README and MCP guides: name `sdk_admin` as the one role for all publishing. Ships with the
      next SDK release (add it to the 0.78.0 changelog).
- The two warehouse actions join the role in Slice 2, when they exist.

### Slice 1: MoveManager (separate repo and plan, `~/repos/movemanager`, no PR flow)

The cloud can already read locations and units. Missing: the e-ticket on those units, a search by
e-ticket, and a way to tell whether a site supports this.

- [x] Write its plan in that repo and get it approved there. _Approved by Steve 2026-12-21; search includes
      Staged units (`LocationRules.InBuildingStatuses`)._
- [ ] Add `eticket` and `piece_type` to `LocationUnitRowDto` and `WarehouseLocationQuery`.
- [ ] `GET /api/v1/pegii/warehouse/handling-units/find?eticket=|code=`: on-hand units with their
      location code. Map it inside the cloud-auth block with `.RequireAuthorization()`.
- [ ] Advertise `pegii.warehouse.map.v1` in `VersionEndpoints` when cloud auth is on.
- [ ] Tests; land on `dev`; confirm the build reaches the test tenant's site.

### Slice 2: domain + API (after Slice 1's contract is agreed; can use fakes until it lands)

- [x] `packages/domain/src/warehouse-map/`: types, `expandLayout`, `layoutToShapes`, tests first.
- [ ] Fixture: RVS's geometry with the names of other businesses removed; expect 334 positions.
      _Waits on RVS's chart file. Domain tests use an invented warehouse meanwhile._
- [x] `schema.prisma` + additive migration; `WarehouseLayout` in `TENANT_SCOPED_MODELS` (`lib/prisma.ts`).
- [x] `repositories/warehouse-layout.repository.ts`, `handlers/warehouse-layouts.ts`,
      `gateways/warehouse.gateway.ts` + pegII implementation + factory, mount in `app.ts`.
- [x] `PegiiCapabilities.WarehouseMap`. Locations, validate and publish don't need it; unit details
      and search do, and return `PEGII_API_CAPABILITY_MISSING` without it.
- [x] Actions, `cedar.schema.json`, `viewer`, `warehouse`, `workflow_developer`, `sdk_admin`. Test
      that `warehouse` alone can view the map and cannot publish.
- [x] `openapi-spec.ts`, `me.ts` capability.
- [x] Tests: tenant isolation, wrong company, over 200 locations, site down on publish and on
      rollback, two publishes at once, text escaping in the preview SVG.

**Slice 2 as built (2026-12-21):**

- **Company:** publish takes `company` (a Company code), or uses the tenant's default company.
  `resolvePegiiCaller(c, { companyId })` routes the site call to that company's database. MoveManager's
  `CompanyRoutingTests` confirm a cid token routes even on its no-auth `warehouse/*` routes.
- **Concurrency:** publish takes a transaction-scoped advisory lock per (tenant, key). It is tested on
  real Postgres with 8 concurrent publishes, and with two first publishes for different companies.
- **Unit count:** the unlocated count comes from the site's `workspace/summary`, not by listing
  `handling-units/unlocated` (about 9,500 rows at RVS).
- **Old builds:** a 404 on the location list means the site's build is too old (503
  `PEGII_CAPABILITY_MISSING`).
- **Find:** digits are an e-ticket and `HU-`/`LOT-` is a code, both answered by the site. Other text
  is matched against position names on the map, with no site call.
- **Domain types:** optional layout fields accept `undefined` explicitly, so the Zod output type
  satisfies them. A compile-time check in `warehouse-layout-schema.ts` enforces that.

### Slice 3: SDK 0.78.0 (after Slice 2 is deployed)

- [ ] `cli/warehouse_layout.py`: `init`, `locations`, `preview [--watch]`, `validate`, `publish`,
      `pull`, `versions`, `rollback`; client methods in `api.py`.
- [ ] `init` writes a starter `layout.json` and `locations.csv` with the real location names.
- [ ] MCP: tools `preview_warehouse_layout` and `validate_warehouse_layout`; resources
      `pegasus://reference/warehouse-layout` (live from `/schema`) and
      `pegasus://guide/warehouse-layout` (how to turn a drawing into a layout). **No publish tool**,
      matching today's rule that a person runs publish.
- [ ] README, CHANGELOG, `--help`, tests, version bump; tag `sdk-python-v0.78.0` after the merge is confirmed.
- [ ] The example in the docs is invented. The SDK is on public PyPI, so no RVS data goes in it.

### Slice 4: tenant-web (after Slice 2; can run beside Slice 3)

- [ ] `routes/warehouse.tsx`, `features/warehouse-map/`, `api/queries/warehouse-map.ts`,
      `router.tsx`, `AppShell.tsx`.
- [ ] Tests for shading, search, no-location message, site-down state, and hidden nav.
- [ ] Browser spec in `apps/e2e`; check at tablet width, keyboard access and dark mode.

### Slice 5: RVS

- [ ] Convert their chart to `layout.json`. Hand it to Steve, don't commit it: it names other businesses.
- [ ] Validate and publish to the RVS QA tenant. Check the profile's tenant first.
- [ ] Production publish only on Steve's go.

## Done when

- Following only the SDK's own docs, a coding agent can go from a drawing to a valid layout, and a
  person can publish it.
- The published map shows in web at once, and `rollback` restores the earlier one.
- A test unit moved in MoveManager shows in its new place after a refresh.
- Searching its e-ticket highlights that place.
- A tenant with no layout sees no change.

## Risks

- **The site build is the long pole.** Search and unit details wait on Slice 1 reaching each
  customer's site. The map and unit counts need only the Locations build.
- **Shared files.** `app.ts`, `me.ts`, `pegii-capabilities.ts` and `packages/domain/src/index.ts` are
  often changed by other PRs. #1073, which also touched them, has merged. Start Slice 2 from a fresh `main`.
- **Agents misreading drawings.** Validation catches wrong names, not a rack drawn in the wrong
  place. A person must look at the preview.
- **Existing issue, not fixed here: MoveManager's `/warehouse/*` routes don't require a token**, even
  with cloud auth on. That includes the ones that move units and import locations. Anyone who can
  reach that API on the network can call them. The desktop uses these routes, so adding a
  requirement needs its own plan. Steve, 2026-12-21: leave it for now.

- **Staged freight looks like empty space.** The site's on-hand count covers Received and InStorage, not
  Staged. A bay holding only freight staged for shipping counts 0. See Q1 in the Slice 1 plan.

## Resume here

1. **Slice 1 (movemanager):** commit 63a3e1c9 on branch `feat/warehouse-map-lookup` (pushed, not on `dev`). Owed
   before `dev`: the Warehousing integration suite and the net48 unit suite on Windows. Then merge `origin/dev`,
   archive its plan, and fast-forward `dev`.
2. **Slice 2 (this branch):** domain first, then authz, storage, gateway, routes and the preview SVG. Shared
   files (`app.ts`, `me.ts`, `pegii-capabilities.ts`, domain `index.ts`) go last.
3. **The RVS fixture waits on RVS's chart file,** which isn't on this machine. Domain tests use an invented
   warehouse until then.

Still open from Step 0: RVS's `/version`, the test tenant, and the holds/access-side check (needs the chart).
Still open for Steve: whether `documents signed` belongs in `sdk_admin`.
