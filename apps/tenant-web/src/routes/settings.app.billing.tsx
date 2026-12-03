// ---------------------------------------------------------------------------
// App Settings → Billing
//
// Online payments (plan online-payments Phase 1b) show only when the deployment
// has them on (the `payments` capability) AND the user may manage the tenant's
// payment account (tenant admins). The capability is checked as an explicit
// `true`, not usePermissions' fail-open `hasCapability`: with the flag off the
// whole /payments API is 404, so an older API must not show the card.
// ---------------------------------------------------------------------------

import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { EmptySectionCard } from '@/features/settings/app/EmptySectionCard'
import { PaymentsCard, type StripeResult } from '@/features/settings/app/Payments'
import { mePermissionsQueryOptions, usePermissions } from '@/auth/permissions'

export function AppSettingsBillingPage() {
  const perms = usePermissions()
  const { data: me } = useQuery(mePermissionsQueryOptions)
  const search = useSearch({ strict: false }) as { stripe?: StripeResult }
  const navigate = useNavigate()

  const showPayments = me?.capabilities?.payments === true && perms.has('payment_account:manage')
  if (!showPayments) return <EmptySectionCard section="Billing" />

  return (
    <div className="space-y-6">
      <PaymentsCard
        {...(search.stripe ? { stripeResult: search.stripe } : {})}
        onStripeResultHandled={() => void navigate({ to: '.', search: {}, replace: true })}
      />
    </div>
  )
}
