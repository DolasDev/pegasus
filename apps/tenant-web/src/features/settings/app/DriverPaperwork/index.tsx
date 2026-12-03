// ---------------------------------------------------------------------------
// App Settings → Operations → Driver paperwork
//
// Whether drivers may say from the mobile app that a shipment's paperwork was
// submitted. Each submission creates a "Paperwork Submitted" task in MoveManager
// for the move's financial coordinator (else its dispatcher); completing it
// there tells the driver it was received. Opt-in: off until a tenant admin
// turns it on, and the app also needs the site's MoveManager to have the
// paperwork update.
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

export function DriverPaperworkCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  const current = data?.operations.driverPaperworkSubmit === true
  const [draft, setDraft] = useState<boolean | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && draft !== current

  function handleSave() {
    mutation.mutate(
      { operations: { driverPaperworkSubmit: value } },
      { onSuccess: () => setDraft(null) },
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver paperwork</CardTitle>
        <CardDescription>
          Let drivers tell the office from the mobile app that a shipment&apos;s paperwork was
          submitted to the van line. Each submission creates a &quot;Paperwork Submitted&quot; task
          in MoveManager, due that day, for the move&apos;s financial coordinator (or its dispatcher
          when there is none). Completing the task in MoveManager tells the driver the paperwork was
          received. Needs the MoveManager update that adds this task type.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="driver-paperwork-submit"
            checked={value}
            onChange={(e) => setDraft(e.target.checked)}
          />
          Drivers can report submitted paperwork in the mobile app
        </label>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="driver-paperwork-save"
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
