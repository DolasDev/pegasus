// ---------------------------------------------------------------------------
// App Settings → Operations → Driver ready date
//
// Whether drivers may report their own ready date and location (Ready Date /
// State / City on Operations → Availability) from the mobile app. Opt-in: off
// until a tenant admin turns it on. Drivers always SEE their ready info on the
// app's dashboard; when this is off the app hides "Update" and the API refuses
// the write (403 DRIVER_READY_DISABLED). A driver's report shows on the board
// with a phone icon, one step below dispatch's own entry.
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

export function DriverReadyCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  const current = data?.operations.driverReadySubmission === true
  const [draft, setDraft] = useState<boolean | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && draft !== current

  function handleSave() {
    mutation.mutate(
      { operations: { driverReadySubmission: value } },
      { onSuccess: () => setDraft(null) },
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver ready date</CardTitle>
        <CardDescription>
          Let drivers report when and where they&apos;ll be ready for their next load from the
          mobile app. Their update shows on Availability with a phone icon. Dispatch&apos;s own
          entry still comes first. When off, drivers see their ready date but can&apos;t change it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="driver-ready-submission"
            checked={value}
            onChange={(e) => setDraft(e.target.checked)}
          />
          Drivers can report their ready date in the mobile app
        </label>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="driver-ready-save"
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
