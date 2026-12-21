// ---------------------------------------------------------------------------
// App Settings → Operations → Driver trip accept / decline
//
// Whether drivers may Accept or Decline a trip Offered to them in the mobile
// app. Both are provisional: the trip's planner approves or rejects them on the
// trip screen, and only an approved Accept moves the trip to Accepted. Opt-in:
// off until a tenant admin turns it on.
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

export function DriverTripAcceptCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  const current = data?.operations.driverTripAccept === true
  const [draft, setDraft] = useState<boolean | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && draft !== current

  function handleSave() {
    mutation.mutate(
      { operations: { driverTripAccept: value } },
      { onSuccess: () => setDraft(null) },
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver trip accept / decline</CardTitle>
        <CardDescription>
          Let drivers Accept or Decline a trip offered to them in the mobile app. Their answer is
          provisional: the trip&apos;s planner is notified and approves or rejects it on the trip
          screen, and the driver is told the outcome. Only an approved Accept moves the trip to
          Accepted. The planner must have a Pegasus login linked to their MoveManager user;
          otherwise drivers are asked to contact dispatch.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="driver-trip-accept-enabled"
            checked={value}
            onChange={(e) => setDraft(e.target.checked)}
          />
          Drivers can accept or decline offered trips in the mobile app
        </label>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="driver-trip-accept-save"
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
