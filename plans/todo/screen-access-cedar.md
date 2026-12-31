# Screen access, phases 2 and 3: Cedar actions, then tenant control

- **Status:** not started. Each phase needs its own plan and Steve's approval.
- **Branch:** none yet.
- **Goal:** Operations screens are decided by Cedar actions instead of role lists, so tenants can
  eventually control single screens.
- **Background:** phase 1, its design and Steve's decisions are in
  `plans/completed/70fc8356-screen-access-api.md`.

## Still owed from phase 1

- [ ] 1C store build (needs Steve's go), then check on a phone: a driver sees every screen; an
      Operations user who is not a driver lands on Labor; a driver who opens the app with no signal
      still sees My Trips and Labor.
- [ ] Moves, Quotes, Customers and Billing stay admin-only in the web nav (Moves also for drivers) and
      open by URL until they hold real data. Then decide who sees them, and guard the routes in
      `NOT_YET_GUARDED` (`apps/tenant-web/src/__tests__/route-features.test.ts`).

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
