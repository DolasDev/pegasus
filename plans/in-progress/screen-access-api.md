# Screen access: one server-side answer to "who sees what"

- **Status:** Phase 1 APPROVED by Steve 2026-12-30. Phases 2 and 3 need their own approval.
- **Branches:** Phase 1 is one PR per workstream: `feat/screen-access-api`,
  `feat/screen-access-web`, `feat/screen-access-mobile`, then `fix/screen-route-guards`.
- **Goal:** the API decides which screens a user gets; web and mobile show what it says.

## Resume here

1A (#1105), 1B (#1113) and 1C (#1114) are merged; 1A and 1B are live in prod since 2026-12-30. The
API record permissions PR (`fix/api-record-permissions`, section below) comes next. After it: 1D
(route guards) in its own worktree, updating this file.

**1D scope changed (Steve, 2026-12-30):** guard only Availability, Shipments, Dispatch and Warehouse.
Leave Moves, Quotes, Customers and Billing as they are on web, menu keys included, until they hold
real data. They stay in `NOT_YET_GUARDED`.

**Owed for 1C:** drivers get it only with the next store build, which needs Steve's go. Then check on a
phone: a driver sees every screen; an Operations user who is not a driver lands on Labor; a driver who
opens the app with no signal still sees My Trips and Labor.

- 1C keeps the old role logic (`apps/mobile/src/auth/laborAccess.ts`) as the fallback for a failed call.
  It was compared once with `screen-access.txt` and matched for every role.
- 1C behavior change: an Operations user whose `/me/driver` call failed sees Company on Labor. Before,
  they saw their own list with no way to switch.
- Phase 1 approval covers commit, push and PR for 1C and 1D. Phases 2 and 3 need their own.
- Parity was checked once in 1B: the 46 old role-based `AppShell` tests passed against the new nav,
  with features derived from `apps/api/src/lib/screen-access.txt`. The role-by-role check now lives
  only in that table.
- Two in-page role checks stay on `hasOperationsRole`, because they gate actions and not screens:
  the order drawer in `LocalDispatchModule.tsx`, and chat scope in `routes/messages.tsx`.
- `OPERATIONS_ROLES` stays in `packages/auth` because mobile uses it.
- The routes 1D will guard are listed in `NOT_YET_GUARDED` in
  `apps/tenant-web/src/__tests__/route-features.test.ts`.
- API tests and Playwright share one DB: never run them together, and use `--workers=1`.
- Flake seen once, not from this work: `workflow-executions.test.ts` cleanup hit a foreign key error
  in a full API run, then passed alone (3 of 3) and in the next full run. Cause not found.

## Decisions (Steve, 2026-12-30)

1. Operations screens are derived from the existing role lists first (Phase 1). Real Cedar
   actions for Operations are Phase 2.
2. Tenants do not edit who sees what today. We want to support it eventually, ideally through
   Cedar (Phase 3). Phases 1 and 2 must not block it.
3. Add the missing route guards, as a follow-up PR (1D).
4. Tenants will eventually control single screens, so Phase 2 adds one read action per screen.

## The task in my own words

Today each client works out visibility for itself, from role names, permissions, tenant
capabilities and the driver mapping. Move that decision to the API. It returns a list of
**feature keys** (`operations.planning`, `driver.trips`). Clients map their screens to a key
and never look at a role name. Hiding a screen is UX; the API's own checks are the security.

## Design

- **Shared key catalog** in `packages/auth/src/features.ts`: the typed list of keys, each with
  `whenUnknown: 'hide' | 'show'`, for when the API is older or the call failed.
- **Rules live only in the API**, `apps/api/src/lib/features.ts`. Each rule combines
  `anyRole`, `permission`, `capability` and `driver`. Example:

  ```ts
  'operations.planning': { anyRole: OPERATIONS_ROLES, capability: 'longhaul' },
  'reporting':           { permission: 'report:read', capability: 'reporting' },
  ```

  Phase 2 changes `anyRole` to `permission` here. No client changes, no store release.

- **One resolver, two endpoints.** `/me/permissions` gains `features` for web. `/me/driver`
  gains the same `features` for mobile, which already calls it at launch.
- **The tracking table** is a generated snapshot, role by feature, checked by a test. A change
  in who sees what shows up as a diff in the PR.
- The API does not depend on `@pegasus/auth` today. Keep it so: an agreement test compares the
  two key lists, as `longhaul-read-scope.agree.test.ts` does. No lock file change.

## Key catalog: today's rules, carried over

Admin = `tenant_admin`, which also holds every permission. "Ops" = `OPERATIONS_ROLES`.

| Key                                                                                                 | Rule                                            | Client |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------ |
| `moves`                                                                                             | role: admin, `driver`                           | web    |
| `quotes`, `customers`, `dispatch`, `billing`                                                        | role: admin                                     | web    |
| `settings`                                                                                          | role: admin                                     | web    |
| `messages`                                                                                          | `chat:read` + `longhaul`                        | web    |
| `reporting`                                                                                         | `report:read` + `reporting`                     | web    |
| `operations.availability`, `.planning`, `.trips`, `.shipments`, `.services`, `.itinerary`, `.labor` | role: Ops, + `longhaul`                         | web    |
| `operations.local_dispatch`                                                                         | role: Ops or `local_dispatch`, + `longhaul`     | web    |
| `warehouse`                                                                                         | `warehouse_map:read` + `warehouseMap`           | web    |
| `integrations`                                                                                      | permission behind Cedar `ReadIntegrationConfig` | web    |
| `automations`, `workflows`                                                                          | permission behind Cedar `ReadWorkflow`          | web    |
| `assistant`                                                                                         | `assistant:use` + `assistant`                   | web    |
| `support`                                                                                           | `support:read` + `support`                      | web    |
| `driver.dashboard`, `.itinerary`, `.trips`, `.account`                                              | driver, or not Ops                              | mobile |
| `labor.mine`                                                                                        | driver                                          | mobile |
| `labor.company`                                                                                     | driver or Ops                                   | mobile |

"Driver" = the `driver` role or any `/me/driver` mapping.

- **Labor is separate keys on purpose.** Web Labor is Ops only and needs the legacy database.
  Mobile Labor is for drivers or Ops and does not. One key would change one of them.
- Integrations, Automations, Workflows and Assistant move from role lists to the permission
  those lists copy. The parity test must show the same roles before the switch.
- Mobile Messages (everyone), Help and To Do (own availability checks) keep their logic.
- Dashboard, notification settings, login and public pages are open: no key.

## Phase 1: behavior-preserving move

### 1A. API (`feat/screen-access-api`)

- [x] Write `packages/auth/src/__tests__/features.test.ts` (failing)
- [x] Implement `packages/auth/src/features.ts`; export it from `index.ts`
- [x] Write `apps/api/src/lib/features.test.ts`: each rule, plus the role-by-feature snapshot
      over every `ROLE_OPTIONS` role, with and without longhaul and a driver mapping
- [x] Write `apps/api/src/lib/features.agree.test.ts`
- [x] Implement `apps/api/src/lib/features.ts`
- [x] Extend `apps/api/src/handlers/me.test.ts`: `features` on both endpoints; on `/me/driver`
      a failed permission lookup omits `features` and still returns the driver mapping
- [x] Implement in `apps/api/src/handlers/me.ts`
- [x] Extend `apps/e2e/tests/api/me-permissions.spec.ts`

### 1B. Web (`feat/screen-access-web`, after 1A is in prod)

- [x] Write `apps/tenant-web/src/auth/feature-guard.test.ts` and extend `permissions.test.tsx`
- [x] Implement `auth/feature-guard.ts` (`requireFeature`) and `hasFeature` in `permissions.ts`.
      The guard awaits the cached permissions query, so move `queryClient` out of `main.tsx`
      into `src/lib/query-client.ts`. If the call fails, apply the key's `whenUnknown`. Do not
      wave everyone through: Operations writes do not check the role (see Phase 2).
- [x] Reset the cached permissions whenever a new session starts, so a second user signing in
      without a page reload never gets the first user's screens
- [x] Extend `AppShell.test.tsx`: the nav for each role matches today's
- [x] Write a test that every route has a feature key or an entry in a short exceptions list
- [x] Switch `AppShell.tsx` and `router.tsx` to feature keys, Labor first
- [x] Remove role lists nothing uses any more
- [x] Pass the full unit and integration suites, lint and typecheck
- [x] Browser specs pass in CI; PR merged; prod deploy confirmed

### 1C. Mobile (`feat/screen-access-mobile`, after 1A is in prod)

- [x] Extend `laborAccess.test.ts`, and the drawer and layout tests, for the cases below
- [x] Read `features` from `/me/driver`; save the last answer per user in AsyncStorage
- [x] Switch `DrawerContent.tsx`, `(drawer)/_layout.tsx` and `labor.tsx` to feature keys
- [x] A fresh answer wins. If the call fails, show a driver screen when **either** the saved
      answer **or** today's role logic allows it. A saved "not a driver" must not hide trips
      from someone mapped since; a failed launch never hides them, as now.
- [x] Clear the saved answer on sign-out

- [ ] Store build and phone check (see "Resume here")

The per-setting driver flags (`driverEtaEnabled` and the rest) stay as they are.

### API record permissions (`fix/api-record-permissions`, approved 2026-12-30)

Found while planning 1D: the quote, customer, invoice and inventory routes checked only that the caller
was signed in to the tenant, so any role could read and change all of them.

- [x] Tests first: `apps/api/src/handlers/record-permissions.test.ts` runs every route as every role
      and fails for a route it does not list
- [x] Each route requires the existing Cedar action for its record: read, create, update or delete. No
      policy change. Quote finalize/accept and invoice payments are updates; inventory follows the move
- [x] Drivers read inventory only for moves they are assigned to (`lib/readable-move.ts`)
- [x] `GET /moves/:moveId/quotes` needs quote read, not just move access
- [x] `GET /dashboard/pegii` sends the invoice total only to callers who can read invoices
- [x] Dashboard shows and loads only the areas in the user's own menu

### 1D. Missing route guards (`fix/screen-route-guards`, after 1B)

- [ ] Find every link to the unguarded pages, and who follows it. Report any role that would
      lose a page it really uses before guarding it.
- [ ] Write the failing guard tests, then add `requireFeature` to Availability, Shipments,
      Quotes, Customers, Dispatch, Billing, Moves and Warehouse, detail pages included
- [ ] Empty the exceptions list for these routes

### Files

**New:** `packages/auth/src/features.ts`, `apps/api/src/lib/features.ts`,
`apps/tenant-web/src/auth/feature-guard.ts`, `apps/tenant-web/src/lib/query-client.ts`, and the
tests named above.
**Modified:** `packages/auth/src/index.ts`; `apps/api/src/handlers/me.ts`;
`apps/tenant-web/src/{main.tsx,router.tsx,components/AppShell.tsx,auth/permissions.ts,auth/role-guard.ts}`;
`apps/mobile/src/{auth/laborAccess.ts,components/DrawerContent.tsx,context/TripsContext.tsx,services/tripService.ts}`;
`apps/mobile/app/(drawer)/{_layout,labor}.tsx`; their tests; `DECISIONS.md`, `PATTERNS.md`.
`router.tsx` and `AppShell.tsx` are hot files: check `/workstream-board` before 1B and 1D.

### Behavior that does change

- On a tenant with no legacy database, an Operations URL typed by hand redirects to the
  dashboard instead of opening a page that errors.
- 1D only: the pages above stop opening by typed URL for users who lack the key.

### Risks

- A wrong rule hides a screen from people who need it. The parity tests cover every role.
- `/me/driver` gains an authorization call. If it fails, the mapping must still return.
- Role changes still need a new sign-in to show on web, as today.

### Done when

`npm test` and the Playwright suite pass; nav checked on staging as an admin, a dispatcher, a
`local_dispatch` user and a driver; mobile checked on a phone. Rollback is a revert: `features`
is an added field, and mobile falls back to today's logic without it.

### How this plan travels

`/workstream-start` seeds it into 1A, and it lands on `main` in `plans/in-progress/` with that
PR. 1B, 1C and 1D tick it off; the last to land archives it. Phases 2 and 3 move to
`plans/todo/`.

## Phase 2: real Cedar actions for Operations (separate plan and approval)

Three deploys, in this order, so no dispatcher is locked out part-way:

1. **Make the policy sync a diff.** `syncTenantPolicies` deletes every static policy and then
   recreates them, on each sync. Meanwhile Cedar-gated requests can be denied. Operations is
   immune today because it does not use Cedar; moving it to Cedar exposes it. Create first,
   then delete only what the repo no longer has.
2. **Add the actions and grants, enforce nothing.** Proposed: one read action per Operations
   screen (Steve, 2026-12-30: tenants will control single screens), plus `operations:write`,
   `local_dispatch:read` and `company_labor:manage`. A test proves that for every role the
   Cedar answer equals the role-list answer. Update both pinned permission lists
   (`authz.test.ts` and `authz-smoke.spec.ts`).
3. **Enforce.** Replace the role-name checks in the API and the `anyRole` rules in
   `lib/features.ts`.

Found while planning, to settle in the Phase 2 plan:

- **Operations writes do not check the role.** Trip save, status and cancel, activity save,
  coverage and driver planning accept any signed-in user mapped to an active legacy salesman
  (`resolveLonghaulUser`). The new write action would close this, but may lock out someone who
  relies on it. List those users on prod first.
- Drivers use some of the same routes. Row scoping stays in the handlers; Cedar only answers
  "all, or own".
- "Which users are Operations?" (chat, tasks and alert recipients) is a reverse lookup. Cedar
  answers one user at a time, so evaluate once per distinct set of roles.

## Phase 3: tenants edit access through Cedar (outline only, not scheduled)

The base exists: each provisioned tenant has its own Verified Permissions policy store.

- **Likely shape:** one Cedar policy template per feature, linked to a role. The admin screen
  is a role-by-feature grid that adds and removes links; tenants never write Cedar.
- Templates take placeholders for principal and resource only, not action, which is why it is
  one template per feature. AWS's default is 40 templates per store, adjustable.
- **Taking away a default** is the harder half. Either platform defaults become links too, or
  the grid adds `forbid` policies. Decide then; `tenant_admin` must never be able to lock
  itself out.
- Needs an audit trail, a "reset to defaults", and a sync that never touches tenant-owned
  policies. Today's sync lists only static policies, so linked ones should survive; prove it.
- Stores fall back to the repo's policies when a tenant has none. Such a tenant cannot
  customize until it is provisioned.

**What Phases 1 and 2 do to keep this open:** clients never see role names, feature rules end
up on Cedar permissions, and the sync stops deleting everything. Nothing is built for Phase 3
now.
