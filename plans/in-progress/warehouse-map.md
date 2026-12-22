# Warehouse map, Phase 1: publish a map through the SDK, view it in web

**Status:** Slices 0, 2 and 4 merged and deployed. Slice 1 is built on a movemanager branch and owes Windows test runs. Slice 3 (SDK 0.78.0) is in the PR that carries this line; its PyPI tag follows the merge. Slice 5 is not started.
**Branch:** each slice gets its own branch and worktree off `main`. Slice 0 came from `feat/warehouse-map` (#1074) and Slice 2 from `feat/warehouse-map-api` (#1082).

**Goal:** a tenant describes a commercial warehouse as a data file, publishes it with
`pegasus-workflows warehouse-layout`, and staff see it in tenant-web with live MoveManager stock and
an e-ticket search. Phase 1 is read-only: it never writes to MoveManager.

**Origin:** a customer (Reliable Van & Storage, RVS) built a "Warehouse Location Chart" with Claude
Code: 17 racks, 73 bays, 313 rack positions, 21 floor zones, and a search by e-ticket. Its data was
typed from paper sheets and is not connected to MoveManager.

## Resume here

_Checkpoint 2026-12-22._

**Where**

- Worktree `/home/steve/repos/pegasus-warehouse-map-sdk`, branch `feat/warehouse-map-sdk` off `origin/main`
  (205eede5), DB container `pegasus-pg-warehouse-map-sdk` on port 5462. `apps/e2e/.env.test` stays modified there
  (provisioning noise; never commit it).
- `/home/steve/repos/pegasus-warehouse-map-web` is finished (#1084, #1088 merged). Remove it **last**, from the
  primary checkout, once no session or terminal is inside it: `scripts/rm-worktree.sh warehouse-map-web`,
  then `git branch -D feat/warehouse-map-web`. The `-api` worktree is already gone.

**Status**

- [x] **Slice 0**, the `sdk_admin` role: #1074 (49c06d92). Deployed to staging and prod.
- [~] **Slice 1** (movemanager): commit 63a3e1c9 on `feat/warehouse-map-lookup`, pushed to ADO, NOT on
  `dev`. Worktree `/home/steve/repos/movemanager-warehouse-map`; one uncommitted plan edit there.
- [x] **Slice 2**: #1082 (e67ce599), deployed to staging and prod. Only the RVS fixture item is open.
- [~] **Slice 3** (SDK 0.78.0): merged with the PR that carries this line. Owed: the `sdk-python-v0.78.0` tag, and `locations`/`validate`/`publish` against a real site.
- [x] **Slice 4** (tenant-web `/warehouse`): #1084 (5a7163a7), deployed to staging and prod 2026-12-22.
- [ ] **Slice 5** (RVS): not started.

**Next action**

1. ~~Test the real `isCapabilityOn`~~ _Done 2026-12-22: 5 tests in `permissions.test.tsx`._
2. ~~Rerun the two warehouse E2E specs~~ _Done 2026-12-22: 3 API and 2 browser tests pass._
   - Recipe: `apps/e2e/README.md`, "Browser specs". `@pegasus/domain` must be built too, or the API won't start.
   - Filter by path (`tests/browser/warehouse-map`). Plain `warehouse` matches this worktree's folder name and
     runs the whole suite.
   - Start `vite preview` with plain `node`: the project settings deny `exec` and `kill`.
3. ~~Land `fix/warehouse-map-scale`~~ _Done 2026-12-22: #1088 (205eede5), deployed._
4. Push `feat/warehouse-map-sdk`, open its PR and merge it. Only after the merge commit is confirmed, tag it
   `sdk-python-v0.78.0`: the tag publishes to public PyPI.

**Uncommitted work**

- The movemanager plan edit described under Slice 1. It's uncommitted because this session's worktree
  guard blocks git outside its own worktree. Commit it on `feat/warehouse-map-lookup` when landing
  Slice 1.

**In flight**

#1084 is merged and deployed (run 51154295665). #1082 is merged and deployed, and every watcher has finished. To re-check:

```
gh pr view 1082 --json state
gh run view 50934558014 --json conclusion
```

**Decisions owed by Steve** (none blocks what's deployed)

1. ~~**Company scope:**~~ _Answered 2026-12-22: tenant-wide._
   - Today any user with `ReadWarehouseMap` can name any active company of the tenant (`?company=`, body
     `company`). That matches every other cloud read.
   - Only desktop sessions restrict by `CompanyMembership` (`services/desktop-session.ts`
     `desktopCompanyRefusal`).
   - Should maps be restricted the same way? It decides Slice 4's nav and company picker.
2. ~~**Format v1 semantics**~~ _Answered 2026-12-22: confirmed._ **Format v1 semantics, chosen without RVS's chart.** Confirm before Slice 3 publishes the format in the
   public SDK:
   - `access` is the side relative to the run's direction of travel; y grows downwards.
   - Feature kinds are `door|label|wall|column`; hold kinds are `leased|off-limits|other`; `units` is
     `in|ft|cm|m`.
3. ~~**`ft` and `m` drawings**~~ _Answered 2026-12-22: scale with the map._ Built on `fix/warehouse-map-scale`:
   - Margin is 1/30 and markers 1/60 of the map's longest side; preview text is 1/60 and lines are in pixels.
   - Coordinates within 1e-6 count as touching. Before, a rack in metres gave false overlap warnings and
     a broken access line.
4. Also open:
   - Should `documents signed` (`ReadSigningRecord`) be in `sdk_admin`? It's currently left out, Claude's
     call.
   - May we read RVS's `/api/v1/pegii/version`? It needs Steve's OK.
   - Which test tenant?
   - Where is RVS's chart file? It isn't on this machine.

**Decisions made this session**

- **Steve, 2026-12-22: company scope stays tenant-wide.** Any user with `ReadWarehouseMap` sees every
  company's maps, like other cloud reads. No `CompanyMembership` filter; Slice 4's picker lists all
  published layouts.
- **Steve, 2026-12-22: format v1 confirmed as is** (`access` relative to run direction, y down; feature
  kinds `door|label|wall|column`; hold kinds `leased|off-limits|other`; units `in|ft|cm|m`). Slice 3 is
  unblocked.

- **Steve, 2026-12-21:** don't check RVS locations. They are wrong now and will be fixed before Slice 5.
  Name matching happens at Slice 5.
- **Steve:** search includes Staged units; location counts don't.
- **Validate contract:** `POST /:key/validate` returns 200 `{valid:false, errors, warnings}` for a bad
  layout, like the feedback-form and integration validate routes. Publish returns 400.
- **Publish concurrency:** publish takes a transaction-scoped advisory lock per (tenant, key).
  - The FeedbackForm pattern (compute max+1, rely on the unique index) would fail one of two concurrent
    publishes.
  - "A key keeps its first company" is a read-then-write and must not race.
  - The lock file is allowlisted in `apps/api/src/__tests__/db-access-guard.test.ts`.
- **Unlocated count:** read from the site's `warehouse/workspace/summary` (`unlocated_units`), never by
  listing `handling-units/unlocated` (about 9,500 rows at RVS).
- **Optional fields:** the domain layout types allow `| undefined` on optional fields, so Zod's output type
  satisfies them under `exactOptionalPropertyTypes`. A compile-time check in
  `apps/api/src/lib/warehouse-layout-schema.ts` enforces it.

**How Steve wants commands run (2026-12-22)**

- Make slow commands finish sooner: split test suites into independent parts and run them at the same time
  in one tool call. Still run every test and check, just as often.
- Aim for about a minute for a measuring or checking script, unless a reliable answer needs longer.
- Don't overload the machine, risk the project or weaken the results to save time. The API tests and the
  E2E suite share this worktree's database, so don't run those two together.
- Before deleting something you didn't create, look at what it contains, and ask first if it holds anything
  Steve didn't mention.

**Gotchas**

- **E2E floor:** CI ran 53 tests on its last three merge-queue runs; Slice 4 adds 5, so 58 expected, floor 50.
- **Local E2E can't test roles** on dual-auth routes (`dolas/agents/project/GOTCHAS.md`, last entry).
- **Pre-push hook:** it runs `turbo run typecheck test --affected` and times out jsdom tests when other
  worktrees load the machine. Check `/proc/loadavg` and push only when the 1- and 5-minute averages are
  both below 8. Never `--no-verify`.
- **Auto-merge drops:** it switched itself off after a branch update or push on both #1074 and #1082. If a
  PR sits `CLEAN` with an empty merge queue, re-run `gh pr merge <n> --auto --squash`.
- **Audit gate flips:** the `audit-ci` gate in Lint flipped twice on 2026-12-21 (#1075, #1080) with no
  code change. If Lint fails on an audit, fix it on its own branch first.
- **Coverage floors:** test runs auto-bump `apps/api/vitest.config.ts` and
  `packages/domain/vitest.config.ts`. Discard them with `git checkout --`; never commit them.
- **Pinned viewer lists:** three tests list viewer's exact permissions: `apps/api/src/lib/authz.test.ts`,
  `apps/api/src/handlers/me.test.ts` and `apps/e2e/tests/api/authz-smoke.spec.ts` (which only runs in the
  staging gate). Update all three when changing viewer.
- **Resource types:** a new Cedar resource type also goes in the `ResourceType` union in
  `apps/api/src/authz/actions.ts`. vitest doesn't typecheck, so only `tsc` catches it.
- **Locked to one worktree:** this session's worktree guard refuses git in any other worktree.
  `EnterWorktree` only switches into worktrees it created; leave with ExitWorktree (keep) first.

**Verification still owed**

- **Slice 1, before `dev`:** run the Warehousing integration suite (7 new tests in
  `Pegasus.Tests.Integration.Warehousing/Application/WarehouseLocationQueryTests.cs`) and the net48 unit
  suite on Windows (`.\DOLAS` with PegNW).
  - API tests (376) passed on Linux.
  - The domain rule passed in a scratch net8 harness.
- **Slice 2:** unit details and search return 503 until Slice 1 reaches a site.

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
- [x] Add `eticket` and `piece_type` to `LocationUnitRowDto` and `WarehouseLocationQuery`.
- [x] `GET /api/v1/pegii/warehouse/handling-units/find?eticket=|code=`: on-hand units with their
      location code. Map it inside the cloud-auth block with `.RequireAuthorization()`.
- [x] Advertise `pegii.warehouse.map.v1` in `VersionEndpoints` when cloud auth is on.
- [~] Tests; land on `dev`; confirm the build reaches the test tenant's site. _API tests pass (376);
  Warehousing integration + net48 unit suites owed on Windows. All in 63a3e1c9, not on `dev`._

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

- [x] `cli/warehouse_layout.py`: `init`, `locations`, `preview [--watch]`, `validate`, `publish`,
      `pull`, `versions`, `rollback`; client methods in `api.py`.
- [x] `init` writes a starter `layout.json` and `locations.csv` with the real location names.
- [x] MCP: tools `preview_warehouse_layout` and `validate_warehouse_layout`; resources
      `pegasus://reference/warehouse-layout` (live from `/schema`) and
      `pegasus://guide/warehouse-layout` (how to turn a drawing into a layout). **No publish tool**,
      matching today's rule that a person runs publish.
- [~] README, CHANGELOG, `--help`, tests, version bump (done); tag `sdk-python-v0.78.0` after the merge is confirmed.
- [x] The example in the docs is invented. The SDK is on public PyPI, so no RVS data goes in it.

**Slice 3 as built (2026-12-22):**

- Also has `warehouse-layout list`. `init` and `pull` refuse to replace a `layout.json` without `--force`.
- `WarehouseLayoutInvalid` carries the API's `errors` and `warnings`; a plain `PegasusApiError` drops them.
- The MCP tools take a credential `profile`, because `list_profiles` never returns a key.
- Checked against a local API: every command. **Not checked:** a successful `locations`, `validate` or
  `publish`, which need a MoveManager site. Those were checked only for a clear "site not reachable" error,
  and with a fake client.

### Slice 4: tenant-web (after Slice 2; can run beside Slice 3)

- [x] `routes/warehouse.tsx`, `features/warehouse-map/`, `api/queries/warehouse-map.ts`,
      `router.tsx`, `AppShell.tsx`.
- [x] Tests for shading, search, no-location message, site-down state, and hidden nav.
- [x] Browser spec in `apps/e2e`; check at tablet width, keyboard access and dark mode.
- [x] API E2E spec for the warehouse-layouts routes (owed from Slice 2).

**Slice 4 as built (2026-12-22):**

- **Name search is local.** The page matches position names itself and calls `/find` only for an
  e-ticket or an `HU-`/`LOT-` code, so names still work while the site is down.
- **Unknown is never drawn as empty.** Unlinked positions are dotted, and with no live stock nothing is
  shaded and no free count is shown.
- **No polling.** Each stock read lists every location at the site, so there is a Refresh button. If
  stock reports a newer layout version, the page reloads the layout.
- **Nav:** `isCapabilityOn` (explicit `true`), because `hasCapability` fails open.
- **Not verified:** live stock, unit details and e-ticket search against a real site. That needs Slice 1
  at a site and a published layout.
- **`ft`/`m` drawing sizes:** fixed after this slice, on `fix/warehouse-map-scale`.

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
