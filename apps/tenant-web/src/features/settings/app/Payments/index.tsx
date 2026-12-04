// ---------------------------------------------------------------------------
// App Settings → Billing → Online payments
//
// A tenant admin sets up the Stripe account their customers' payments settle
// to. Pegasus never collects bank or identity details: "Set up" and "Continue
// setup" send the admin to Stripe's own hosted onboarding, which returns here
// with ?stripe=return (finished or left) or ?stripe=refresh (the link expired).
// The page passes that in as `stripeResult`:
//   return  → re-read the account from Stripe, so the status is current
//   refresh → get a fresh link and go straight back to Stripe
//
// Tenants who already use Stripe sign in with their Stripe login during
// onboarding and reuse their details; they still get a separate account for
// Pegasus (plan online-payments D12).
// ---------------------------------------------------------------------------

import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PaymentAccountStatus } from '@pegasus/domain'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  paymentAccountQueryOptions,
  useCreateOnboardingLink,
  useSyncPaymentAccount,
} from '@/api/queries/payments'

export type StripeResult = 'return' | 'refresh'

const STATUS_BADGE: Record<
  PaymentAccountStatus,
  { label: string; variant: 'muted' | 'info' | 'warning' | 'success' }
> = {
  NOT_STARTED: { label: 'Not set up', variant: 'muted' },
  ONBOARDING: { label: 'Setup in progress', variant: 'info' },
  RESTRICTED: { label: 'Action needed', variant: 'warning' },
  ACTIVE: { label: 'Active', variant: 'success' },
}

const STATUS_TEXT: Record<PaymentAccountStatus, string> = {
  NOT_STARTED:
    'Let customers pay online by card or bank transfer. Payments go straight to your own Stripe account and out to your bank; Pegasus never holds the money. Setup happens on Stripe, where you enter your business and bank details. If you already use Stripe, sign in there to reuse your details.',
  ONBOARDING:
    'You started setting up with Stripe but haven’t finished. Continue where you left off.',
  RESTRICTED:
    'Stripe needs more information, or is still reviewing your details, before you can take payments or receive payouts.',
  ACTIVE: 'Your Stripe account can take payments and pay out to your bank.',
}

/** `individual.verification.document` → `Individual › verification document`. */
export function describeRequirement(id: string): string {
  const text = id
    .replace(/^external_account$/, 'bank account')
    .split('.')
    .map((part) => part.replace(/_/g, ' '))
    .join(' › ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'unknown error'
}

export interface PaymentsCardProps {
  /** Set when Stripe's hosted onboarding sent the admin back to this page. */
  stripeResult?: StripeResult
  /** Called once `stripeResult` has been acted on, so the page can drop the query param. */
  onStripeResultHandled?: () => void
  /** Leaves Pegasus for Stripe. Injectable for tests. */
  redirect?: (url: string) => void
}

export function PaymentsCard({
  stripeResult,
  onStripeResultHandled,
  redirect = (url) => window.location.assign(url),
}: PaymentsCardProps) {
  const { data: account, isLoading, isError, error } = useQuery(paymentAccountQueryOptions)
  const link = useCreateOnboardingLink()
  const sync = useSyncPaymentAccount()

  function goToStripe() {
    link.mutate(undefined, { onSuccess: (l) => redirect(l.url) })
  }

  // Act on Stripe's return once, even under StrictMode's double effect.
  const handled = useRef(false)
  useEffect(() => {
    if (!stripeResult || handled.current) return
    handled.current = true
    if (stripeResult === 'return') sync.mutate()
    else goToStripe()
    onStripeResultHandled?.()
  }, [stripeResult])

  const status = account?.status ?? 'NOT_STARTED'
  const badge = STATUS_BADGE[status]
  const busy = link.isPending || sync.isPending

  return (
    <Card data-testid="payments-card">
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>Online payments</CardTitle>
          {account && (
            <Badge variant={badge.variant} data-testid="payments-status">
              {badge.label}
            </Badge>
          )}
          {account?.livemode === false && (
            <Badge variant="outline" data-testid="payments-test-mode">
              Test mode
            </Badge>
          )}
        </div>
        <CardDescription>{STATUS_TEXT[status]}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-3 text-sm">
        {isLoading && <p className="text-muted-foreground">Loading…</p>}
        {isError && (
          <p className="text-destructive" data-testid="payments-load-error">
            Couldn’t load your payments setup: {errorText(error)}
          </p>
        )}
        {account && account.requirementsDue.length > 0 && status !== 'ACTIVE' && (
          <div data-testid="payments-requirements">
            <p className="font-medium">Stripe still needs:</p>
            <ul className="ml-5 list-disc text-muted-foreground">
              {account.requirementsDue.map((r) => (
                <li key={r}>{describeRequirement(r)}</li>
              ))}
            </ul>
          </div>
        )}
        {account?.disabledReason && status !== 'ACTIVE' && (
          <p className="text-muted-foreground" data-testid="payments-disabled-reason">
            Stripe’s reason: {describeRequirement(account.disabledReason)}
          </p>
        )}
        {account?.stripeSyncedAt && (
          <p className="text-xs text-muted-foreground">
            Last checked with Stripe {new Date(account.stripeSyncedAt).toLocaleString()}
          </p>
        )}
      </CardContent>

      <CardFooter className="flex-wrap gap-2">
        {account && status !== 'ACTIVE' && (
          <Button type="button" onClick={goToStripe} disabled={busy} data-testid="payments-setup">
            {link.isPending
              ? 'Opening Stripe…'
              : status === 'NOT_STARTED'
                ? 'Set up online payments'
                : 'Continue setup'}
          </Button>
        )}
        {account?.dashboardUrl && (
          <a
            href={account.dashboardUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'outline' })}
            data-testid="payments-dashboard"
          >
            Open Stripe dashboard
          </a>
        )}
        {account && status !== 'NOT_STARTED' && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => sync.mutate()}
            disabled={busy}
            data-testid="payments-sync"
          >
            {sync.isPending ? 'Checking…' : 'Refresh status'}
          </Button>
        )}
        {link.isError && (
          <span className="text-xs text-destructive" data-testid="payments-link-error">
            Couldn’t open Stripe: {errorText(link.error)}
          </span>
        )}
        {sync.isError && (
          <span className="text-xs text-destructive" data-testid="payments-sync-error">
            Couldn’t check with Stripe: {errorText(sync.error)}
          </span>
        )}
      </CardFooter>
    </Card>
  )
}
