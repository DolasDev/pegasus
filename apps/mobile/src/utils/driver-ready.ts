// ---------------------------------------------------------------------------
// Words for the dashboard's "Ready for next load" card.
//
// The view comes from GET /api/v1/me/driver/ready, which answers with exactly
// what dispatch sees on Operations → Availability. Dispatch's own entry wins;
// the driver's update comes next; then the last stop of the latest trip.
// ---------------------------------------------------------------------------

import type { DriverReadyInput, DriverReadyView } from '../types'
import { formatEtaDate } from './driver-eta'

/** "Miami, FL", or whichever half there is, or null. */
export function formatReadyPlace(city: string | null, state: string | null): string | null {
  const parts = [city, state].filter((p): p is string => !!p)
  return parts.length ? parts.join(', ') : null
}

function formatSentAt(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** One line under the date: where it came from. */
export function readySourceLabel(view: DriverReadyView): string {
  switch (view.kind) {
    case 'confirmed':
      return 'Set by dispatch'
    case 'driver': {
      const sent = formatSentAt(view.driverReport?.reportedAt ?? null)
      return sent ? `Your update · ${sent}` : 'Your update'
    }
    case 'actual':
    case 'estimated':
    case 'spread':
      return "From your trip's last stop"
    default:
      return 'No ready date yet'
  }
}

/** When dispatch's entry is hiding the driver's update, say so — the driver
 *  shouldn't think their update was lost. Null otherwise. */
export function readyHiddenNote(view: DriverReadyView): string | null {
  if (view.kind !== 'confirmed' || !view.driverReport) return null
  const r = view.driverReport
  const place = formatReadyPlace(r.city, r.state)
  const what = place ? `${formatEtaDate(r.date)} · ${place}` : formatEtaDate(r.date)
  return `Your update (${what}) was sent. Dispatch's date takes priority.`
}

/** Client-side check before sending; the API checks the same things. */
export function readyFormError(input: DriverReadyInput): string | null {
  const city = input.city.trim()
  if (!city) return 'Enter the city.'
  if (city.includes(',')) return 'Enter just the city — the state goes in its own box.'
  if (!/^[A-Za-z]{2}$/.test(input.state.trim())) return 'Enter the 2-letter state, like TX.'
  return null
}
