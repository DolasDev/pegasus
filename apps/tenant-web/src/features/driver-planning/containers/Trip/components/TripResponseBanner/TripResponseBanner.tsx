// ---------------------------------------------------------------------------
// Trip screen banner for a driver's Accept / Decline
// (plans/*/driver-trip-accept-decline.md).
//
// A driver's answer to an Offered trip is provisional: it waits here for the
// trip's planner, who approves or rejects it with an optional note to the
// driver. Approving an Accept moves the trip to Accepted (the API runs the same
// status change a dispatcher's accept does), so the screen reloads after an
// answer. Everyone else sees the banner read-only.
//
// Also shown after the planner approved a Decline, while that driver is still
// on the trip: the cue to reassign it (D8).
// ---------------------------------------------------------------------------

import { useCallback, useEffect, useState } from 'react'
import { API, type TripResponseRow } from '@/features/driver-planning/utils/api'
import { Button } from '../../../../components/Button'

/** MasterTripStatus.status_id for Offered. */
const OFFERED = 2

interface Props {
  tripId: number
  /** The trip's current driver id (a response for another driver is history). */
  driverId: number | null | undefined
  driverName?: string | null
  /** The trip's status id: a pending response only applies while it is Offered (2). */
  statusId?: number | null
  /** Called after the planner answers (an approved Accept changed the trip). */
  onDecided: () => void
}

export function TripResponseBanner({ tripId, driverId, driverName, statusId, onDecided }: Props) {
  const [rows, setRows] = useState<TripResponseRow[] | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setRows(await API.fetchTripResponses(tripId))
    } catch {
      // The banner is extra: a failed read (feature off, no access) shows nothing.
      setRows([])
    }
  }, [tripId])

  useEffect(() => {
    void load()
  }, [load])

  const latest = rows?.[0]
  if (!latest || latest.driverId !== driverId) return null
  // A dispatcher who changed the status first made the response moot; the API
  // would answer 409 (superseded), so don't offer the buttons.
  const pending = latest.status === 'pending' && statusId === OFFERED
  const declineStands =
    latest.kind === 'decline' && latest.status === 'approved' && statusId === OFFERED
  if (!pending && !declineStands) return null

  const who = driverName || `Driver ${latest.driverId}`
  const verb = latest.kind === 'accept' ? 'accepted' : 'declined'
  const when = new Date(latest.createdAt).toLocaleString()

  async function answer(approve: boolean) {
    if (!latest) return
    setBusy(true)
    setError(null)
    try {
      const trimmed = note.trim()
      if (approve) await API.approveTripResponse(latest.id, trimmed || undefined)
      else await API.rejectTripResponse(latest.id, trimmed || undefined)
      setNote('')
      await load()
      onDecided()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to answer')
      await load()
    } finally {
      setBusy(false)
    }
  }

  if (declineStands) {
    return (
      <div
        className="mt-4 rounded border border-amber-300 bg-amber-50 p-3 text-sm"
        data-target="trip-response-banner"
      >
        <b>{who} declined this trip</b> and the decline was approved
        {latest.reason ? ` (reason: ${latest.reason})` : ''}. Reassign the trip with Edit planning.
      </div>
    )
  }

  return (
    <div
      className="mt-4 rounded border border-sky-300 bg-sky-50 p-3 text-sm"
      data-target="trip-response-banner"
    >
      <div>
        <b>
          {who} {verb} this trip
        </b>{' '}
        on {when}.{' '}
        {latest.kind === 'accept'
          ? 'The trip stays Offered until the planner approves.'
          : 'The trip stays Offered to them until the planner approves the decline.'}
      </div>
      {latest.reason && (
        <div className="mt-1" data-target="trip-response-reason">
          <b>Reason:</b> {latest.reason}
        </div>
      )}
      {latest.canDecide ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="text"
            className="min-w-64 flex-1 rounded border px-2 py-1"
            placeholder={
              latest.kind === 'decline'
                ? 'Note to the driver (e.g. an incentive or a change to the trip)'
                : 'Note to the driver (optional)'
            }
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={busy}
            data-target="trip-response-note"
          />
          <Button
            data-target="trip-response-approve"
            disabled={busy}
            onClick={() => void answer(true)}
          >
            {latest.kind === 'accept' ? 'Approve acceptance' : 'Approve decline'}
          </Button>
          <Button
            data-target="trip-response-reject"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            {latest.kind === 'accept' ? 'Reject acceptance' : 'Reject decline (keep offered)'}
          </Button>
        </div>
      ) : (
        <div className="mt-1 text-muted-foreground">Waiting for the trip&apos;s planner.</div>
      )}
      {error && (
        <div className="mt-1 text-destructive" data-target="trip-response-error">
          {error}
        </div>
      )}
    </div>
  )
}
