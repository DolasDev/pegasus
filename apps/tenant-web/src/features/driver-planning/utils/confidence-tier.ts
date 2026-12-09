// ---------------------------------------------------------------------------
// The single confidence vocabulary for activity dates.
//
// The same glyphs mean the same things everywhere a planner reads a date: the
// planning screen's Gantt bars (containers/Trip/components/ActivityGantt) and
// the Availability screen's delivery rows AND Ready Date column. This module
// exists because the Ready Date column used to keep its own parallel ladder,
// which drifted until `actual` rendered the checkered flag and `estimated`
// rendered the truck — the two strongest signals read backwards. Change a
// glyph here, not in a view.
// ---------------------------------------------------------------------------
import type { DriverReadyReport, ReadyDisplay } from '@pegasus/longhaul-contracts'
import type { Delivery } from '@/api/queries/driver-planning'

export interface ConfidenceTier {
  icon: string | null
  colorClass: string
  label: string
}

/** No signal worth an icon — the date renders as bare text. */
export const NO_CONFIDENCE: ConfidenceTier = { icon: null, colorClass: '', label: '' }

/**
 * The planner-entered availability date. Deliberately outside the ladder below:
 * it is not an activity date at all, so it keeps its own glyph rather than
 * borrowing one that means "the driver confirmed this activity".
 */
export const CONFIRMED_AVAILABILITY_TIER: ConfidenceTier = {
  icon: 'fa-calendar-check',
  colorClass: 'text-emerald-600',
  label: 'Confirmed availability',
}

/** "Dec 9, 3:00 PM" in the viewer's time zone, or null for a missing/bad value. */
function formatReportedAt(iso: string | null): string | null {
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

/**
 * The driver's own ready-date report from the mobile app. Ranked one step below
 * the planner's entry. Like that entry it is not an activity date, so it keeps
 * its own glyph: a phone, which says where it came from, in sky blue so it
 * isn't read as one of the emerald activity-confidence tiers.
 */
export function driverReportedTier(reportedAt: string | null): ConfidenceTier {
  const when = formatReportedAt(reportedAt)
  return {
    icon: 'fa-mobile-screen',
    colorClass: 'text-sky-600',
    label: when ? `Reported by driver · ${when}` : 'Reported by driver',
  }
}

/**
 * Tooltip for the small marker shown when a planner entry hides a driver's
 * report, so dispatch can notice the driver's update and adopt it.
 */
export function driverReportHintLabel(report: DriverReadyReport): string {
  const [, mm, dd] = report.date.slice(0, 10).split('-')
  const place = [report.state, report.city].filter(Boolean).join(', ')
  const when = formatReportedAt(report.reportedAt)
  return [
    `Driver reported ${mm}/${dd}`,
    place ? ` · ${place}` : '',
    when ? ` (${when})` : '',
    " — dispatch's date is shown",
  ].join('')
}

/**
 * The Ready Date icon for a resolved ready display (resolveReadyDisplay). The
 * planner's entry and the driver's report each keep their own glyph; the
 * activity rungs use the activity's confidence glyph. Both Availability views
 * call this, so they can't drift apart.
 */
export function getReadyTier(display: ReadyDisplay<Delivery>): ConfidenceTier {
  if (display.kind === 'confirmed') return CONFIRMED_AVAILABILITY_TIER
  if (display.kind === 'driver') return driverReportedTier(display.driverReport?.reportedAt ?? null)
  return display.source ? getConfidenceTier(display.source) : NO_CONFIDENCE
}

export function getConfidenceTier(d: Delivery): ConfidenceTier {
  // Per-tier confidence hue: deepening emerald as certainty rises, with the
  // spread tier muted as the least-certain signal.
  if (d.actualDate) {
    return { icon: 'fa-truck-moving', colorClass: 'text-emerald-700', label: 'Verified complete' }
  }
  if (d.isConfirmed) {
    return {
      icon: 'fa-flag-checkered',
      colorClass: 'text-emerald-600',
      label: 'Confirmed with driver',
    }
  }
  if (d.isCommitted) {
    return { icon: 'fa-check', colorClass: 'text-emerald-500', label: 'Driver committed' }
  }
  // Spread fallback — the date shown comes from planned dates only (no
  // estimated / actual).
  if (!d.estimatedDate && (d.plannedStart || d.plannedEnd)) {
    return {
      icon: 'fa-question',
      colorClass: 'text-muted-foreground',
      label: 'Planned spread (least certain)',
    }
  }
  // An estimated date with nothing committed behind it carries no icon —
  // matching the Gantt, where an unconfirmed ETA is drawn bare.
  return NO_CONFIDENCE
}
