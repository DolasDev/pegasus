import { useState } from 'react'
import { useParams, Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  getTenant,
  suspendTenant,
  reactivateTenant,
  offboardTenant,
  promoteToPlatform,
  demoteFromPlatform,
  disableWorkflows,
  enableWorkflows,
} from '@/api/tenants'
import type { TenantDetail } from '@/api/tenants'
import { TenantFormDialog } from '@/components/TenantFormDialog'
import { TenantUsersSection } from '@/components/TenantUsersSection'
import { TenantVpnSection } from '@/components/TenantVpnSection'
import { TenantTemporalNamespaceSection } from '@/components/TenantTemporalNamespaceSection'
import { TenantUsageSection } from '@/components/TenantUsageSection'
import { TenantPaymentsSection } from '@/components/TenantPaymentsSection'
import { ApiError } from '@/api/client'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function StatusBadge({ status }: { status: TenantDetail['status'] }) {
  const styles = {
    ACTIVE: 'bg-green-100 text-green-800',
    SUSPENDED: 'bg-amber-100 text-amber-800',
    OFFBOARDED: 'bg-neutral-100 text-neutral-600',
  } as const
  const labels = { ACTIVE: 'Active', SUSPENDED: 'Suspended', OFFBOARDED: 'Offboarded' } as const
  return (
    <span
      className={`inline-flex items-center rounded px-2.5 py-1 text-sm font-medium ${styles[status]}`}
    >
      {labels[status]}
    </span>
  )
}

// ---------------------------------------------------------------------------
// Info row
// ---------------------------------------------------------------------------

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-4 py-3 border-b border-border last:border-0">
      <dt className="text-sm font-medium text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{children}</dd>
    </div>
  )
}

function CopyableId({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard API may be unavailable in non-secure contexts; the user can
      // still select the visible text manually.
    }
  }
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono text-xs select-all">{value}</span>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={copied ? 'Copied' : 'Copy ID'}
        className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  )
}

// ---------------------------------------------------------------------------
// Offboard confirmation dialog
// ---------------------------------------------------------------------------

function OffboardDialog({ tenant, onClose }: { tenant: TenantDetail; onClose: () => void }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [apiError, setApiError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => offboardTenant(tenant.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tenants'] })
      void navigate({ to: '/tenants' })
    },
    onError: (err) => {
      setApiError(err instanceof ApiError ? err.message : 'An unexpected error occurred.')
    },
  })

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => {
        if (e.currentTarget === e.target) onClose()
      }}
    >
      <div className="w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
        <div className="px-6 py-4 border-b border-border">
          <h2 className="text-base font-semibold text-foreground">Offboard tenant</h2>
        </div>
        <div className="px-6 py-4 space-y-3">
          <p className="text-sm text-foreground">
            You are about to offboard <span className="font-semibold">{tenant.name}</span>. This
            will:
          </p>
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted-foreground">
            <li>Set the tenant status to Offboarded immediately.</li>
            <li>Block all API and portal access for this tenant's users.</li>
            <li>Retain all data (soft delete — no records are removed).</li>
          </ul>
          <p className="text-sm font-medium text-destructive">
            This action cannot be undone through the portal.
          </p>
          {apiError && (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {apiError}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 px-6 py-4 border-t border-border">
          <button
            onClick={onClose}
            disabled={mutation.isPending}
            className="rounded-md border border-border px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
            className="rounded-md bg-destructive px-4 py-2 text-sm font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {mutation.isPending ? 'Offboarding…' : 'Offboard tenant'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Status action button + inline error
// ---------------------------------------------------------------------------

function StatusActions({ tenant }: { tenant: TenantDetail }) {
  const queryClient = useQueryClient()
  const [actionError, setActionError] = useState<string | null>(null)

  const suspendMutation = useMutation({
    mutationFn: () => suspendTenant(tenant.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['tenant', tenant.id], updated)
      void queryClient.invalidateQueries({ queryKey: ['tenants'] })
      setActionError(null)
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'An unexpected error occurred.')
    },
  })

  const reactivateMutation = useMutation({
    mutationFn: () => reactivateTenant(tenant.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['tenant', tenant.id], updated)
      void queryClient.invalidateQueries({ queryKey: ['tenants'] })
      setActionError(null)
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'An unexpected error occurred.')
    },
  })

  const isPending = suspendMutation.isPending || reactivateMutation.isPending

  if (tenant.status === 'OFFBOARDED') {
    return (
      <p className="text-sm text-muted-foreground">
        This tenant has been offboarded. Status cannot be changed.
      </p>
    )
  }

  return (
    <div className="space-y-2">
      {tenant.status === 'ACTIVE' && (
        <div className="flex items-center gap-3">
          <button
            onClick={() => suspendMutation.mutate()}
            disabled={isPending}
            className="rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {suspendMutation.isPending ? 'Suspending…' : 'Suspend'}
          </button>
          <p className="text-sm text-muted-foreground">
            Blocks all API and portal access for this tenant until reactivated.
          </p>
        </div>
      )}
      {tenant.status === 'SUSPENDED' && (
        <div className="flex items-center gap-3">
          <button
            onClick={() => reactivateMutation.mutate()}
            disabled={isPending}
            className="rounded-md border border-green-300 bg-green-50 px-4 py-2 text-sm font-medium text-green-800 hover:bg-green-100 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {reactivateMutation.isPending ? 'Reactivating…' : 'Reactivate'}
          </button>
          <p className="text-sm text-muted-foreground">Restores normal access for this tenant.</p>
        </div>
      )}
      {actionError && <p className="text-sm text-destructive">{actionError}</p>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Platform tenant — promote/demote
//
// Singleton flag: at most one tenant is ever flagged. Promoting auto-demotes
// the previous holder on the server (single transaction), but we surface that
// in the confirm dialog so the operator is never surprised.
// ---------------------------------------------------------------------------

function PromotePlatformDialog({ tenant, onClose }: { tenant: TenantDetail; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [apiError, setApiError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => promoteToPlatform(tenant.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['tenant', tenant.id], updated)
      void queryClient.invalidateQueries({ queryKey: ['tenants'] })
      onClose()
    },
    onError: (err) => {
      setApiError(err instanceof ApiError ? err.message : 'An unexpected error occurred.')
    },
  })

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => {
        if (e.currentTarget === e.target) onClose()
      }}
    >
      <div className="w-full max-w-md rounded-lg border border-border bg-card shadow-xl">
        <div className="px-6 py-4 border-b border-border">
          <h2 className="text-base font-semibold text-foreground">Promote to platform tenant</h2>
        </div>
        <div className="px-6 py-4 space-y-3">
          <p className="text-sm text-foreground">
            Promote <span className="font-semibold">{tenant.name}</span> to the platform tenant?
            This will:
          </p>
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted-foreground">
            <li>
              Mark this tenant&rsquo;s workflow uploads as <span className="font-mono">GLOBAL</span>
              , making them visible to every other tenant&rsquo;s workflow library.
            </li>
            <li>
              Demote any other tenant currently flagged as the platform tenant. At most one tenant
              can hold this role at a time.
            </li>
          </ul>
          <p className="text-sm text-muted-foreground">
            Existing workflows already uploaded by this tenant keep their original visibility — only
            new uploads inherit the change.
          </p>
          {apiError && (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {apiError}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 px-6 py-4 border-t border-border">
          <button
            onClick={onClose}
            disabled={mutation.isPending}
            className="rounded-md border border-border px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {mutation.isPending ? 'Promoting…' : 'Promote'}
          </button>
        </div>
      </div>
    </div>
  )
}

function PlatformTenantSection({ tenant }: { tenant: TenantDetail }) {
  const queryClient = useQueryClient()
  const [promoteOpen, setPromoteOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const demoteMutation = useMutation({
    mutationFn: () => demoteFromPlatform(tenant.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['tenant', tenant.id], updated)
      void queryClient.invalidateQueries({ queryKey: ['tenants'] })
      setActionError(null)
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'An unexpected error occurred.')
    },
  })

  return (
    <>
      <section className="space-y-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold text-foreground">Platform tenant</h2>
          <span
            className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium ${
              tenant.isPlatformTenant
                ? 'bg-violet-100 text-violet-800'
                : 'bg-neutral-100 text-neutral-600'
            }`}
            data-testid="platform-tenant-badge"
          >
            {tenant.isPlatformTenant ? 'Platform tenant' : 'Not platform tenant'}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">
          The platform tenant owns the <span className="font-mono">GLOBAL</span> automation library
          shown to every other tenant. Anything this tenant uploads via{' '}
          <span className="font-mono">/api/v1/workflows</span> becomes visible platform-wide. At
          most one tenant can hold this role; promoting another tenant automatically demotes the
          current holder.
        </p>
        {tenant.isPlatformTenant ? (
          <div className="flex items-center gap-3">
            <button
              onClick={() => demoteMutation.mutate()}
              disabled={demoteMutation.isPending}
              className="rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {demoteMutation.isPending ? 'Demoting…' : 'Demote'}
            </button>
            <p className="text-sm text-muted-foreground">
              Stops new uploads from this tenant being marked{' '}
              <span className="font-mono">GLOBAL</span>. Existing GLOBAL rows are unaffected.
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <button
              onClick={() => setPromoteOpen(true)}
              disabled={tenant.status !== 'ACTIVE'}
              className="rounded-md border border-violet-300 bg-violet-50 px-4 py-2 text-sm font-medium text-violet-800 hover:bg-violet-100 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Promote to platform tenant
            </button>
            <p className="text-sm text-muted-foreground">
              {tenant.status === 'ACTIVE'
                ? 'Future automation uploads from this tenant become GLOBAL.'
                : 'Tenant must be ACTIVE to be promoted.'}
            </p>
          </div>
        )}
        {actionError && <p className="text-sm text-destructive">{actionError}</p>}
      </section>

      {promoteOpen && (
        <PromotePlatformDialog tenant={tenant} onClose={() => setPromoteOpen(false)} />
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// Workflow kill switch — per-tenant disable/enable all workflow execution
// ---------------------------------------------------------------------------

function WorkflowKillSwitchSection({ tenant }: { tenant: TenantDetail }) {
  const queryClient = useQueryClient()
  const [actionError, setActionError] = useState<string | null>(null)

  const disableMutation = useMutation({
    mutationFn: () => disableWorkflows(tenant.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['tenant', tenant.id], updated)
      void queryClient.invalidateQueries({ queryKey: ['tenants'] })
      setActionError(null)
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'An unexpected error occurred.')
    },
  })

  const enableMutation = useMutation({
    mutationFn: () => enableWorkflows(tenant.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['tenant', tenant.id], updated)
      void queryClient.invalidateQueries({ queryKey: ['tenants'] })
      setActionError(null)
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'An unexpected error occurred.')
    },
  })

  const isPending = disableMutation.isPending || enableMutation.isPending

  return (
    <section className="space-y-3">
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold text-foreground">Automation runs</h2>
        <span
          className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium ${
            tenant.workflowsDisabled ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'
          }`}
          data-testid="workflow-kill-switch-badge"
        >
          {tenant.workflowsDisabled ? 'Disabled' : 'Enabled'}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">
        When disabled, all new automation and workflow runs (manual, event-triggered, and scheduled)
        are refused immediately. Existing <span className="font-mono">RUNNING</span> executions are
        allowed to finish, and long-running workflows already in progress keep running (their timers
        still fire). Toggle this switch to block or unblock new runs for this tenant without
        offboarding them.
      </p>
      {tenant.workflowsDisabled ? (
        <div className="flex items-center gap-3">
          <button
            onClick={() => enableMutation.mutate()}
            disabled={isPending}
            className="rounded-md border border-green-300 bg-green-50 px-4 py-2 text-sm font-medium text-green-800 hover:bg-green-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {enableMutation.isPending ? 'Enabling…' : 'Enable new automation and workflow runs'}
          </button>
          <p className="text-sm text-muted-foreground">Resumes normal automation runs.</p>
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <button
            onClick={() => disableMutation.mutate()}
            disabled={isPending}
            className="rounded-md border border-red-300 bg-red-50 px-4 py-2 text-sm font-medium text-red-800 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {disableMutation.isPending ? 'Disabling…' : 'Disable new automation and workflow runs'}
          </button>
          <p className="text-sm text-muted-foreground">
            Blocks all new runs. Running executions and in-progress workflows continue.
          </p>
        </div>
      )}
      {actionError && <p className="text-sm text-destructive">{actionError}</p>}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function TenantDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string }
  const queryClient = useQueryClient()
  const [editOpen, setEditOpen] = useState(false)
  const [offboardOpen, setOffboardOpen] = useState(false)

  const {
    data: tenant,
    isPending,
    isError,
    error,
  } = useQuery({
    queryKey: ['tenant', id],
    queryFn: () => getTenant(id),
  })

  // When edit succeeds, the dialog calls queryClient.invalidateQueries(['tenants']).
  // We also need to refresh this detail query, so do it on dialog close if we
  // just had an open edit session.
  function handleEditClose() {
    setEditOpen(false)
    void queryClient.invalidateQueries({ queryKey: ['tenant', id] })
  }

  if (isPending) {
    return <div className="py-12 text-center text-sm text-muted-foreground">Loading…</div>
  }

  if (isError) {
    return (
      <div className="space-y-4">
        <Link to="/tenants" className="text-sm text-muted-foreground hover:text-foreground">
          ← Back to tenants
        </Link>
        <div className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error instanceof Error ? error.message : 'Failed to load tenant.'}
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="space-y-6 max-w-2xl">
        {/* Back link */}
        <Link
          to="/tenants"
          className="inline-block text-sm text-muted-foreground hover:text-foreground"
        >
          ← Back to tenants
        </Link>

        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold text-foreground">{tenant.name}</h1>
            <StatusBadge status={tenant.status} />
          </div>
          {tenant.status !== 'OFFBOARDED' && (
            <button
              onClick={() => setEditOpen(true)}
              className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
            >
              Edit
            </button>
          )}
        </div>

        {/* Info grid */}
        <div className="rounded-md border border-border bg-card px-4">
          <dl>
            <Row label="Tenant ID">
              <CopyableId value={tenant.id} />
            </Row>
            <Row label="Slug">
              <span className="font-mono text-xs">{tenant.slug}</span>
            </Row>
            <Row label="Plan">{tenant.plan.charAt(0) + tenant.plan.slice(1).toLowerCase()}</Row>
            <Row label="Contact name">
              {tenant.contactName ?? <em className="text-muted-foreground">—</em>}
            </Row>
            <Row label="Contact email">
              {tenant.contactEmail ? (
                <a
                  href={`mailto:${tenant.contactEmail}`}
                  className="text-primary underline-offset-2 hover:underline"
                >
                  {tenant.contactEmail}
                </a>
              ) : (
                <em className="text-muted-foreground">—</em>
              )}
            </Row>
            <Row label="Created">{formatDate(tenant.createdAt)}</Row>
            <Row label="Last updated">{formatDate(tenant.updatedAt)}</Row>
            {tenant.deletedAt && <Row label="Offboarded">{formatDate(tenant.deletedAt)}</Row>}
          </dl>
        </div>

        {/* Status management */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Status management</h2>
          <StatusActions tenant={tenant} />
        </section>

        {/* Platform tenant */}
        {tenant.status !== 'OFFBOARDED' && <PlatformTenantSection tenant={tenant} />}

        {/* Workflow execution kill switch */}
        {tenant.status !== 'OFFBOARDED' && <WorkflowKillSwitchSection tenant={tenant} />}

        {/* Users */}
        {tenant.status !== 'OFFBOARDED' && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-foreground">Users</h2>
            <TenantUsersSection tenantId={id} />
          </section>
        )}

        {/* VPN */}
        {tenant.status !== 'OFFBOARDED' && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-foreground">WireGuard VPN</h2>
            <TenantVpnSection tenantId={id} />
          </section>
        )}

        {/* Temporal namespace (Phase 3b) — the tenant's own namespace for Automations */}
        {tenant.status !== 'OFFBOARDED' && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-foreground">Temporal namespace</h2>
            <TenantTemporalNamespaceSection tenantId={id} />
          </section>
        )}

        {/* Usage — billable automated actions, automation plan, statements */}
        {tenant.status !== 'OFFBOARDED' && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-foreground">Usage</h2>
            <TenantUsageSection tenantId={id} />
          </section>
        )}

        {/* Online payments — Stripe connected account + platform fee */}
        {tenant.status !== 'OFFBOARDED' && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-foreground">Online payments</h2>
            <TenantPaymentsSection tenantId={id} />
          </section>
        )}

        {/* Danger zone */}
        {tenant.status !== 'OFFBOARDED' && (
          <section className="space-y-3 rounded-md border border-destructive/30 p-4">
            <h2 className="text-sm font-semibold text-destructive">Danger zone</h2>
            <div className="flex items-center gap-3">
              <button
                onClick={() => setOffboardOpen(true)}
                className="rounded-md border border-destructive/50 bg-destructive/5 px-4 py-2 text-sm font-medium text-destructive hover:bg-destructive/10"
              >
                Offboard tenant
              </button>
              <p className="text-sm text-muted-foreground">
                Permanently blocks access and marks this tenant as offboarded. Irreversible.
              </p>
            </div>
          </section>
        )}
      </div>

      {editOpen && <TenantFormDialog mode="edit" tenant={tenant} onClose={handleEditClose} />}

      {offboardOpen && <OffboardDialog tenant={tenant} onClose={() => setOffboardOpen(false)} />}
    </>
  )
}
