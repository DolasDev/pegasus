// ---------------------------------------------------------------------------
// Cedar/AVP authorization — wasm backend table tests.
//
// Exercises the offline path against the same .cedar files that production
// pushes into AVP. Required invariants per the plan:
//   (a) tenant_admin allowed every action in ALL_ACTIONS
//   (b) viewer allowed reads, denied writes
//   (c) personas with full policies (sales, accountant) match their files
//   (d) empty-roles principal denied everything
//   (e) listAllowedPermissions returns the full catalog for tenant_admin
//   (f) stub personas (legacy-derived placeholders without permit clauses)
//       grant zero permissions until their policy is authored
// ---------------------------------------------------------------------------

import { describe, it, expect, beforeEach } from 'vitest'
import { ALL_ACTIONS, Actions, type ActionDef } from '../authz/actions'
import { authorize, listAllowedPermissions, _clearAuthzCache } from './authz'
import type { Principal } from './authz.types'

function principal(roleNames: string[], sub = 'sub-test'): Principal {
  return { sub, tenantId: 'tenant-test', roleNames }
}

async function isAllowed(p: Principal, action: ActionDef): Promise<boolean> {
  const d = await authorize({ principal: p, action })
  return d.allowed
}

async function allowedActionIds(p: Principal): Promise<string[]> {
  const out: string[] = []
  for (const a of ALL_ACTIONS) {
    if (await isAllowed(p, a)) out.push(a.id)
  }
  return out
}

beforeEach(() => {
  _clearAuthzCache()
  // Force the offline path even if AVP env is leaked into the test runner.
  process.env['AUTHZ_OFFLINE'] = 'true'
})

describe('authorize — offline (cedar-wasm)', () => {
  // sdk_admin is the one role for everything the SDK publishes. Both checks
  // derive their lists from the policies, so granting a new SDK action to
  // workflow_developer or integration_publisher fails here until sdk_admin
  // gets it too.
  describe('sdk_admin', () => {
    it('holds every action workflow_developer and integration_publisher hold', async () => {
      const held = await allowedActionIds(principal(['sdk_admin']))
      const narrower = await allowedActionIds(
        principal(['workflow_developer', 'integration_publisher']),
      )
      expect(narrower).toContain('UploadWorkflow')
      expect(narrower).toContain('PublishIntegrationConfig')
      expect(narrower.filter((id) => !held.includes(id))).toEqual([])
    })

    it('can read back the feedback forms it publishes', async () => {
      expect(await isAllowed(principal(['sdk_admin']), Actions.ReadFeedbackForms)).toBe(true)
    })

    it('can read signed documents, for `documents signing-record`', async () => {
      expect(await isAllowed(principal(['sdk_admin']), Actions.ReadSigningRecord)).toBe(true)
    })

    it('is refused every other runtime-only action', async () => {
      const held = await allowedActionIds(principal(['sdk_admin']))
      const narrower = await allowedActionIds(
        principal(['workflow_developer', 'integration_publisher']),
      )
      const runtimeOnly = (await allowedActionIds(principal(['workflow_runtime']))).filter(
        (id) => !narrower.includes(id),
      )
      expect(runtimeOnly).toEqual(
        expect.arrayContaining(['ReadWorkflowSecret', 'SendSms', 'SendEmail', 'WriteOrder']),
      )
      expect(runtimeOnly.filter((id) => held.includes(id))).toEqual(['ReadSigningRecord'])
    })
  })

  // Warehouse map (plans/in-progress/warehouse-map.md). Viewing: viewer, warehouse, tenant_admin
  // and the two publishing roles. Publishing: sdk_admin, workflow_developer, tenant_admin.
  describe('warehouse map', () => {
    it('warehouse alone can view a map and cannot publish one', async () => {
      const p = principal(['warehouse'])
      expect(await isAllowed(p, Actions.ReadWarehouseMap)).toBe(true)
      expect(await isAllowed(p, Actions.PublishWarehouseLayout)).toBe(false)
    })

    it('warehouse grants nothing else beyond the shared baseline', async () => {
      const ids = new Set(await allowedActionIds(principal(['warehouse'])))
      expect(ids).toEqual(new Set([Actions.ReadWarehouseMap.id, ...SHARED_BASELINE]))
    })

    it('viewer can view and cannot publish', async () => {
      const p = principal(['viewer'])
      expect(await isAllowed(p, Actions.ReadWarehouseMap)).toBe(true)
      expect(await isAllowed(p, Actions.PublishWarehouseLayout)).toBe(false)
    })

    it.each(['sdk_admin', 'workflow_developer', 'tenant_admin'])(
      '%s can view and publish',
      async (role) => {
        const p = principal([role])
        expect(await isAllowed(p, Actions.ReadWarehouseMap)).toBe(true)
        expect(await isAllowed(p, Actions.PublishWarehouseLayout)).toBe(true)
      },
    )

    it.each(['integration_publisher', 'workflow_runtime', 'sales', 'driver'])(
      '%s can do neither',
      async (role) => {
        const p = principal([role])
        expect(await isAllowed(p, Actions.ReadWarehouseMap)).toBe(false)
        expect(await isAllowed(p, Actions.PublishWarehouseLayout)).toBe(false)
      },
    )
  })

  it('tenant_admin is allowed every action in ALL_ACTIONS (invariant a)', async () => {
    const allowed = await allowedActionIds(principal(['tenant_admin']))
    expect(allowed.length).toBe(ALL_ACTIONS.length)
  })

  it('viewer is allowed every read action (invariant b — allow side)', async () => {
    const p = principal(['viewer'])
    const reads: ActionDef[] = [
      Actions.ReadQuote,
      Actions.ReadMove,
      Actions.ReadInvoice,
      Actions.ReadCustomer,
    ]
    for (const a of reads) {
      expect(await isAllowed(p, a), `viewer should be allowed ${a.id}`).toBe(true)
    }
  })

  it('viewer is denied every write action (invariant b — deny side)', async () => {
    const p = principal(['viewer'])
    const writes: ActionDef[] = [
      Actions.CreateQuote,
      Actions.UpdateQuote,
      Actions.DeleteQuote,
      Actions.CreateMove,
      Actions.UpdateMove,
      Actions.DeleteMove,
      Actions.CreateInvoice,
      Actions.UpdateInvoice,
      Actions.DeleteInvoice,
      Actions.CreateCustomer,
      Actions.UpdateCustomer,
      Actions.DeleteCustomer,
      Actions.InviteUser,
      Actions.UpdateUser,
      Actions.DeactivateUser,
      Actions.ReactivateUser,
      Actions.UpdateSettings,
      Actions.CreateApiClient,
      Actions.RotateApiClient,
      Actions.RevokeApiClient,
    ]
    for (const a of writes) {
      expect(await isAllowed(p, a), `viewer should be denied ${a.id}`).toBe(false)
    }
  })

  // Every authenticated principal — regardless of role — may read and upload
  // documents (50-documents-shared.cedar) and read and post in move chat
  // (55-chat-shared.cedar) and keep a labor-crew book (56-labor-shared.cedar);
  // all are unconstrained permits. This shared
  // baseline therefore shows up in every persona's allowed set below — and a
  // stray persona permit still shows up as an extra id.
  const SHARED_BASELINE = [
    Actions.ReadDocument.id,
    Actions.UploadDocument.id,
    Actions.ReadChat.id,
    Actions.PostChat.id,
    Actions.ReadLabor.id,
    Actions.WriteLabor.id,
    Actions.ReadSupport.id,
    Actions.PostSupport.id,
  ]

  it('sales matches its persona policy (invariant c)', async () => {
    const ids = new Set(await allowedActionIds(principal(['sales'])))
    expect(ids).toEqual(
      new Set([
        Actions.ReadQuote.id,
        Actions.CreateQuote.id,
        Actions.UpdateQuote.id,
        Actions.ReadCustomer.id,
        Actions.CreateCustomer.id,
        Actions.UpdateCustomer.id,
        Actions.ListMoves.id,
        Actions.ReadMove.id,
        // Reporting routes are open to every human persona; the datasets a
        // sales user actually sees are still gated by the actions above.
        Actions.ReadReportingDataset.id,
        ...SHARED_BASELINE,
      ]),
    )
  })

  it('accountant matches its persona policy (invariant c)', async () => {
    const ids = new Set(await allowedActionIds(principal(['accountant'])))
    expect(ids).toEqual(
      new Set([
        Actions.ReadInvoice.id,
        Actions.CreateInvoice.id,
        Actions.UpdateInvoice.id,
        Actions.DeleteInvoice.id,
        Actions.ReadQuote.id,
        Actions.ListMoves.id,
        Actions.ReadMove.id,
        Actions.ReadCustomer.id,
        // billing/accounting role: may also delete/archive documents.
        Actions.DeleteDocument.id,
        Actions.ReadReportingDataset.id,
        ...SHARED_BASELINE,
      ]),
    )
  })

  it('a pure placeholder persona grants only the shared baseline (invariant f)', async () => {
    // The placeholder Cedar files for the legacy-derived personas
    // (coordinator, senior_management, …) carry no permit clause of their
    // own, so assigning such a role grants nothing BEYOND the universal
    // document read/upload baseline — a stray persona permit would show up
    // here as an extra id.
    const ids = new Set(await allowedActionIds(principal(['coordinator'])))
    expect(ids).toEqual(new Set(SHARED_BASELINE))
  })

  it('operations_admin gets the shared baseline plus ONLY the assistant actions', async () => {
    // operations-admin.cedar stays a placeholder. The assistant grant lives in
    // its own feature policy (60-assistant.cedar) so it is the one, named
    // exception: Operations itself is still gated by role name, not Cedar.
    const ids = new Set(await allowedActionIds(principal(['operations_admin'])))
    expect(ids).toEqual(
      new Set([Actions.UseAssistant.id, Actions.ManageAssistantPrompt.id, ...SHARED_BASELINE]),
    )
  })

  it('the assistant is withheld from every other persona (fails closed)', async () => {
    for (const role of ['viewer', 'sales', 'accountant', 'driver', 'coordinator', 'reporting']) {
      expect(await isAllowed(principal([role]), Actions.UseAssistant)).toBe(false)
      expect(await isAllowed(principal([role]), Actions.ManageAssistantPrompt)).toBe(false)
    }
    expect(await isAllowed(principal(['tenant_admin']), Actions.UseAssistant)).toBe(true)
  })

  it('billing_manager may delete documents (billing/accounting role)', async () => {
    const ids = new Set(await allowedActionIds(principal(['billing_manager'])))
    expect(ids).toEqual(
      new Set([Actions.DeleteDocument.id, Actions.ReadReportingDataset.id, ...SHARED_BASELINE]),
    )
  })

  it('empty-roles principal gets only the shared baseline (invariant d)', async () => {
    // Fail-closed for everything role-gated; the only cross-role grant is the
    // universal document read/upload baseline (50-documents-shared.cedar).
    const ids = new Set(await allowedActionIds(principal([])))
    expect(ids).toEqual(new Set(SHARED_BASELINE))
  })

  it('decision source is "offline" when no policyStoreId is provided', async () => {
    const d = await authorize({ principal: principal(['tenant_admin']), action: Actions.ReadMove })
    expect(d.source).toBe('offline')
  })
})

describe('authorize — driver crew-scoped ABAC', () => {
  const CREW = 'crew-member-1'
  const driver = (): Principal => ({ ...principal(['driver']), crewMemberId: CREW })

  it('allows ListMoves — the coarse feature gate', async () => {
    expect(await isAllowed(driver(), Actions.ListMoves)).toBe(true)
  })

  it('allows ReadMove when the move is assigned to the driver crew member', async () => {
    const d = await authorize({
      principal: driver(),
      action: Actions.ReadMove,
      resource: { type: 'Move', id: 'move-1', attrs: { assignedCrewMembers: [CREW, 'crew-x'] } },
    })
    expect(d.allowed).toBe(true)
  })

  it('denies ReadMove when the move is not assigned to the driver crew member', async () => {
    const d = await authorize({
      principal: driver(),
      action: Actions.ReadMove,
      resource: { type: 'Move', id: 'move-2', attrs: { assignedCrewMembers: ['crew-x'] } },
    })
    expect(d.allowed).toBe(false)
  })

  it('denies ReadMove when the move has no assigned crew (empty attrs)', async () => {
    const d = await authorize({
      principal: driver(),
      action: Actions.ReadMove,
      resource: { type: 'Move', id: 'move-3', attrs: {} },
    })
    expect(d.allowed).toBe(false)
  })

  it('denies ReadMove when the driver principal has no crewMemberId', async () => {
    const d = await authorize({
      principal: principal(['driver']),
      action: Actions.ReadMove,
      resource: { type: 'Move', id: 'move-4', attrs: { assignedCrewMembers: [CREW] } },
    })
    expect(d.allowed).toBe(false)
  })

  it('denies move writes — a driver holds neither CreateMove nor UpdateMove', async () => {
    expect(await isAllowed(driver(), Actions.CreateMove)).toBe(false)
    expect(await isAllowed(driver(), Actions.UpdateMove)).toBe(false)
  })

  it('denies ReadReportingDataset — a driver must not read tenant-wide aggregates', async () => {
    // driver's ListMoves is a COARSE feature gate; the real scoping is a
    // handler DB filter (handlers/moves.ts limits a driver to their own crew
    // assignments). Reporting datasets authorize on the Cedar action alone, so
    // granting report:read here would hand a driver tenant-wide move counts via
    // moves-by-status and the longhaul views. Keep this denied unless a dataset
    // ever carries per-principal row scoping of its own.
    expect(await isAllowed(driver(), Actions.ReadReportingDataset)).toBe(false)
  })

  it('still allows tenant_admin to read a move regardless of crew assignment', async () => {
    const d = await authorize({
      principal: principal(['tenant_admin']),
      action: Actions.ReadMove,
      resource: { type: 'Move', id: 'move-5', attrs: { assignedCrewMembers: ['crew-x'] } },
    })
    expect(d.allowed).toBe(true)
  })
})

describe('listAllowedPermissions — offline', () => {
  it('returns the full permission catalog for tenant_admin (invariant e)', async () => {
    const perms = await listAllowedPermissions(principal(['tenant_admin']), undefined, undefined)
    expect(new Set(perms)).toEqual(new Set(ALL_ACTIONS.map((a) => a.permission)))
  })

  it('returns the viewer read set plus the shared baseline', async () => {
    const perms = await listAllowedPermissions(principal(['viewer']), undefined, undefined)
    expect(new Set(perms)).toEqual(
      new Set([
        Actions.ReadQuote.permission,
        Actions.ListMoves.permission,
        Actions.ReadMove.permission,
        Actions.ReadInvoice.permission,
        Actions.ReadPortalLink.permission,
        Actions.ReadCustomer.permission,
        Actions.ReadWorkflow.permission,
        Actions.ReadIntegrationConfig.permission,
        Actions.ReadIntegrationProjection.permission,
        Actions.ReadFeedbackForms.permission,
        Actions.ReadWarehouseMap.permission,
        Actions.RateShipment.permission,
        Actions.ReadTariff.permission,
        Actions.ReadReportingDataset.permission,
        // Universal document baseline (upload is a write, but granted to all).
        Actions.ReadDocument.permission,
        Actions.UploadDocument.permission,
        Actions.ReadChat.permission,
        Actions.PostChat.permission,
        Actions.ReadLabor.permission,
        Actions.WriteLabor.permission,
        Actions.ReadSupport.permission,
        Actions.PostSupport.permission,
      ]),
    )
  })

  it('returns only the shared baseline for an empty-roles principal', async () => {
    const perms = await listAllowedPermissions(principal([]), undefined, undefined)
    expect(new Set(perms)).toEqual(
      new Set([
        Actions.ReadDocument.permission,
        Actions.UploadDocument.permission,
        Actions.ReadChat.permission,
        Actions.PostChat.permission,
        Actions.ReadLabor.permission,
        Actions.WriteLabor.permission,
        Actions.ReadSupport.permission,
        Actions.PostSupport.permission,
      ]),
    )
  })
})

describe('authorize — cache invalidation on roleNames change', () => {
  // Regression: the cache used to key on (sub, action, ...) only. Reassigning
  // roles to the same sub then returned the previous decision until the 60s
  // TTL expired — silently masking demotions for up to a minute. The cache
  // now includes a sorted roleNames hash so role flips invalidate immediately.
  it('serves a fresh decision when the same sub flips from no-roles to tenant_admin', async () => {
    const sub = 'sub-cache-flip'
    const noRoles = principal([], sub)
    const adminRoles = principal(['tenant_admin'], sub)

    const denied = await authorize({ principal: noRoles, action: Actions.CreateMove })
    expect(denied.allowed).toBe(false)

    const allowed = await authorize({ principal: adminRoles, action: Actions.CreateMove })
    expect(allowed.allowed).toBe(true)
  })

  it('serves a fresh decision when the same sub flips from tenant_admin back to no-roles', async () => {
    const sub = 'sub-cache-demote'
    const adminRoles = principal(['tenant_admin'], sub)
    const noRoles = principal([], sub)

    const allowed = await authorize({ principal: adminRoles, action: Actions.CreateMove })
    expect(allowed.allowed).toBe(true)

    // The demotion. With the old key the cache would have returned `allowed`
    // for up to 60s — the bug this regression test pins.
    const denied = await authorize({ principal: noRoles, action: Actions.CreateMove })
    expect(denied.allowed).toBe(false)
  })

  it('treats roleNames as a set — order does not change the cache key', async () => {
    const sub = 'sub-role-order'
    // Same set, different order → same logical principal → same cache slot.
    const a = principal(['local_dispatch', 'sales'], sub)
    const b = principal(['sales', 'local_dispatch'], sub)

    const first = await authorize({ principal: a, action: Actions.ReadMove })
    const second = await authorize({ principal: b, action: Actions.ReadMove })
    expect(first.allowed).toBe(true)
    expect(second.allowed).toBe(true)
  })
})
