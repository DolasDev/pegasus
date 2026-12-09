// ---------------------------------------------------------------------------
// App Settings → Operations → Driver memos
//
// Whether drivers may write MoveManager order memos from the mobile app to the
// order's ops, customer service or finance coordinator, and see the memos
// drivers sent on that order (never the order's other memos). Opt-in: off
// until a tenant admin turns it on, and the app also needs the site's
// MoveManager to take memos from Pegasus (pegii.memos.v1).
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

export function DriverMemosCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  const current = data?.operations.driverMemos === true
  const [draft, setDraft] = useState<boolean | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && draft !== current

  function handleSave() {
    mutation.mutate({ operations: { driverMemos: value } }, { onSuccess: () => setDraft(null) })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver memos</CardTitle>
        <CardDescription>
          Let drivers write a memo on a shipment from the mobile app to the order&apos;s ops,
          customer service or finance coordinator. The memo lands on the order in MoveManager and in
          that coordinator&apos;s &quot;Memos I need to acknowledge&quot;, with the subject
          &quot;DRIVER MEMO - &lt;driver name&gt;&quot;. Drivers see only the memos drivers sent on
          the order, and whether each one was acknowledged, never the order&apos;s other memos.
          Needs the MoveManager update that lets Pegasus add memos.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="driver-memos-enabled"
            checked={value}
            onChange={(e) => setDraft(e.target.checked)}
          />
          Drivers can write order memos in the mobile app
        </label>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="driver-memos-save"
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
