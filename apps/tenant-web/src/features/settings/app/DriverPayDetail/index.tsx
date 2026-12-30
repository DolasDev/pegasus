// ---------------------------------------------------------------------------
// App Settings → Operations → Driver pay detail
//
// Whether drivers can open the settlements and deductions behind their balances
// in the mobile app, read live from MoveManager. The totals are not covered by
// this setting. Opt-in: off until a tenant admin turns it on, and the app also
// needs the site's MoveManager to serve the lists
// (pegii.drivers.financials.details.v1).
// ---------------------------------------------------------------------------

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { appSettingsQueryOptions, useUpdateAppSettings } from '@/api/queries/app-settings'

export function DriverPayDetailCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  const current = data?.operations.driverPayDetail === true
  const [draft, setDraft] = useState<boolean | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && draft !== current

  function handleSave() {
    mutation.mutate({ operations: { driverPayDetail: value } }, { onSuccess: () => setDraft(null) })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver pay detail</CardTitle>
        <CardDescription>
          Let drivers open the list behind each balance on their Account screen in the mobile app:
          pending settlements, and this month&apos;s settlements, advances and deductions. It is
          read live from MoveManager. The totals always show, even when this is off. Loan balances,
          pay percentages, company revenue and office notes are never shown. Needs the MoveManager
          update that lets Pegasus read pay detail.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="driver-pay-detail-enabled"
            checked={value}
            onChange={(e) => setDraft(e.target.checked)}
          />
          Drivers can see pay detail in the mobile app
        </label>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="driver-pay-detail-save"
        >
          {mutation.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => setDraft(null)}
          disabled={!isDirty || mutation.isPending}
        >
          Reset
        </Button>
        {mutation.isError && (
          <span className="text-xs text-destructive">
            Save failed: {mutation.error instanceof Error ? mutation.error.message : 'unknown'}
          </span>
        )}
      </CardFooter>
    </Card>
  )
}
