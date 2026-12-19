// ---------------------------------------------------------------------------
// App Settings → Operations → Driver documents
//
// Whether the driver app shows a shipment's documents: the shipment screen's
// Documents tab and the To Do "upload document" action. Opt-OUT (unlike the
// other driver settings): on until a tenant admin turns it off. When off the
// tab stays tappable and says paperwork was disabled by the organization.
// App-only: office users keep full access to documents.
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

export function DriverDocumentsCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  // Opt-out: unset or null means on.
  const current = data?.operations.driverDocuments !== false
  const [draft, setDraft] = useState<boolean | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && draft !== current

  function handleSave() {
    mutation.mutate({ operations: { driverDocuments: value } }, { onSuccess: () => setDraft(null) })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver documents</CardTitle>
        <CardDescription>
          Show the Documents tab on a shipment in the driver app, where drivers see the
          shipment&apos;s documents and upload photos or scans. On by default. When off, the tab
          stays in place and tells drivers paperwork has been disabled by your organization, and To
          Do &quot;upload document&quot; tasks show the same message. Office users can still see and
          upload documents. The &quot;paperwork submitted&quot; report on a trip&apos;s Deliveries
          tab still follows &quot;Driver paperwork&quot;.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="driver-documents-enabled"
            checked={value}
            onChange={(e) => setDraft(e.target.checked)}
          />
          Drivers can see and upload shipment documents in the mobile app
        </label>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="driver-documents-save"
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
