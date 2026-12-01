// ---------------------------------------------------------------------------
// App Settings → Operations → Driver weights
//
// Whether drivers may enter a shipment's actual weight from the mobile app.
// Opt-in: off until a tenant admin turns it on. When off, the app shows the
// weight read-only and the API refuses the write (403 DRIVER_WEIGHT_DISABLED).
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

export function DriverWeightCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  const current = data?.operations.driverWeightEntry === true
  const [draft, setDraft] = useState<boolean | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && draft !== current

  function handleSave() {
    mutation.mutate(
      { operations: { driverWeightEntry: value } },
      { onSuccess: () => setDraft(null) },
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver weights</CardTitle>
        <CardDescription>
          Let drivers enter a shipment&apos;s actual weight from the mobile app. It replaces the
          actual weight dispatch sees, and each entry fires the shipment.actual_weight_entered
          event. When off, drivers see the weight but can&apos;t change it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="driver-weight-entry"
            checked={value}
            onChange={(e) => setDraft(e.target.checked)}
          />
          Drivers can enter actual weights in the mobile app
        </label>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="driver-weight-save"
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
