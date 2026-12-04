import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  getTenantPayments,
  setPlatformFee,
  formatBps,
  type AdminPaymentAccount,
  type PaymentAccountStatus,
  type TenantPaymentsState,
} from '@/api/payments'
import { ApiError } from '@/api/client'

// ---------------------------------------------------------------------------
// Tenant online payments (plan online-payments Phase 1b): the tenant's Stripe
// connected account and Pegasus's platform fee on each charge. The fee is
// per-tenant data, default 0 + 0, and only platform admins set it (plan D9).
// It lives on the account row, so it can be set once the tenant has started
// Stripe onboarding.
// ---------------------------------------------------------------------------

const INPUT_CLASS =
  'w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40'
const BUTTON_CLASS =
  'rounded-md border border-primary bg-primary/5 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/10 disabled:opacity-40 disabled:cursor-not-allowed'

const STATUS_LABEL: Record<PaymentAccountStatus, string> = {
  NOT_STARTED: 'Not set up',
  ONBOARDING: 'Onboarding',
  RESTRICTED: 'Restricted',
  ACTIVE: 'Active',
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message
  return err instanceof Error ? err.message : 'unknown error'
}

function FeeForm({ tenantId, account }: { tenantId: string; account: AdminPaymentAccount }) {
  const qc = useQueryClient()
  const [bps, setBps] = useState(String(account.feeBps))
  const [flat, setFlat] = useState(String(account.feeFlatCents))
  const mutation = useMutation({
    mutationFn: () => setPlatformFee(tenantId, { feeBps: Number(bps), feeFlatCents: Number(flat) }),
    onSuccess: (updated) => {
      qc.setQueryData<TenantPaymentsState>(['tenant-payments', tenantId], (prev) =>
        prev ? { ...prev, account: updated } : prev,
      )
    },
  })

  const dirty = bps !== String(account.feeBps) || flat !== String(account.feeFlatCents)
  const valid = /^\d+$/.test(bps) && /^\d+$/.test(flat)

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault()
        mutation.mutate()
      }}
    >
      <p className="text-sm">
        Platform fee per charge:{' '}
        <span className="font-medium" data-testid="payments-current-fee">
          {formatBps(account.feeBps)} + {formatCents(account.feeFlatCents)}
        </span>
      </p>
      <div className="grid max-w-md grid-cols-2 gap-3">
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>Basis points (100 = 1%, max 1000)</span>
          <input
            className={INPUT_CLASS}
            inputMode="numeric"
            value={bps}
            onChange={(e) => setBps(e.target.value)}
            data-testid="payments-fee-bps"
          />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>Flat cents (max 5000)</span>
          <input
            className={INPUT_CLASS}
            inputMode="numeric"
            value={flat}
            onChange={(e) => setFlat(e.target.value)}
            data-testid="payments-fee-flat"
          />
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          className={BUTTON_CLASS}
          disabled={!dirty || !valid || mutation.isPending}
          data-testid="payments-fee-save"
        >
          {mutation.isPending ? 'Saving…' : 'Save fee'}
        </button>
        {!valid && <span className="text-xs text-destructive">Whole numbers only.</span>}
        {mutation.isError && (
          <span className="text-xs text-destructive" data-testid="payments-fee-error">
            {errorText(mutation.error)}
          </span>
        )}
      </div>
    </form>
  )
}

export function TenantPaymentsSection({ tenantId }: { tenantId: string }) {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['tenant-payments', tenantId],
    queryFn: () => getTenantPayments(tenantId),
  })

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (isError) {
    return (
      <p className="text-sm text-destructive" data-testid="payments-load-error">
        {errorText(error)}
      </p>
    )
  }
  if (!data?.configured) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="payments-off">
        Online payments are off in this environment.
      </p>
    )
  }
  const account = data.account
  if (!account) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="payments-none">
        This tenant hasn’t started Stripe setup. The platform fee can be set once they have; until
        then it is 0.
      </p>
    )
  }

  return (
    <div className="space-y-3 rounded-md border border-border p-4" data-testid="payments-account">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <dt className="text-muted-foreground">Status</dt>
        <dd data-testid="payments-status">
          {STATUS_LABEL[account.status]}
          {!account.livemode && ' (test mode)'}
        </dd>
        <dt className="text-muted-foreground">Stripe account</dt>
        <dd className="font-mono text-xs">{account.stripeAccountId}</dd>
        <dt className="text-muted-foreground">Charges / payouts</dt>
        <dd>
          {account.chargesEnabled ? 'on' : 'off'} / {account.payoutsEnabled ? 'on' : 'off'}
        </dd>
        <dt className="text-muted-foreground">Requirements due</dt>
        <dd>{account.requirementsDue.length}</dd>
      </dl>
      <FeeForm key={account.updatedAt} tenantId={tenantId} account={account} />
    </div>
  )
}
