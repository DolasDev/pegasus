// ---------------------------------------------------------------------------
// App Settings → Operations → Driver approvals
//
// Whether drivers see a shipment's accessorial approvals, third-party services
// and crates in the mobile app, read live from MoveManager. Opt-in: off until a
// tenant admin turns it on, and the app also needs the site's MoveManager to
// serve them (pegii.orders.services.v1).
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

export function DriverApprovalsCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  const current = data?.operations.driverApprovals === true
  const [draft, setDraft] = useState<boolean | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && draft !== current

  function handleSave() {
    mutation.mutate({ operations: { driverApprovals: value } }, { onSuccess: () => setDraft(null) })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver approvals</CardTitle>
        <CardDescription>
          Show drivers a view-only Approvals tab on their shipments in the mobile app: which
          accessorial and third-party services are authorized, not authorized, COD or canceled, and
          what is being crated with its size. It is read live from MoveManager. Prices and office
          notes are never shown. Needs the MoveManager update that lets Pegasus read services.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="driver-approvals-enabled"
            checked={value}
            onChange={(e) => setDraft(e.target.checked)}
          />
          Drivers can see approvals in the mobile app
        </label>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="driver-approvals-save"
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
