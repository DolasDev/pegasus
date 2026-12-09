// ---------------------------------------------------------------------------
// The driver's Ready Date / Ready State / Ready City: one resolver for every
// surface that shows it.
//
// Operations → Availability (both views) and the mobile driver dashboard must
// give the same answer. Before this module each Availability view kept its own
// copy of the ladder, and they had already drifted. The API runs this for the
// driver app; tenant-web runs it on the planning rows.
//
// The ladder, strongest first:
//   1. confirmed — the ops/planner manual entry (DriverConfirmedAvailability
//      confirmed_date / confirmed_location).
//   2. driver    — the driver's own update from the mobile app
//      (driver_reported_date / driver_reported_location).
//   3. actual / estimated / spread — read off the chronologically final
//      activity on the driver's latest committed trip.
//
// The triple never mixes sources: date, state and city all come from the rung
// that won. A rung with a date but no location shows no location rather than
// borrowing one from a lower rung.
// ---------------------------------------------------------------------------

/** The fields of a planning activity (shipment or delivery) the ladder reads. */
export interface ReadyActivity {
  plannedStart: string | null
  plannedEnd: string | null
  estimatedDate: string | null
  actualDate: string | null
  city: string | null
  state: string | null
}

/** The fields of a driver-planning row the ladder reads. The driver-report
 *  fields are optional so a row from an older API still resolves. */
export interface ReadyInputRow<A extends ReadyActivity> {
  confirmedAvailableDate: string | null
  confirmedAvailableLocation: string | null
  driverReportedDate?: string | null
  driverReportedLocation?: string | null
  driverReportedAt?: string | null
  /** One row per shipment (its final activity), ascending by effective date. */
  shipments: readonly A[]
  /** Legacy RDEL list, ascending by effective date. Used when there are no shipments. */
  deliveries: readonly A[]
}

export type ReadyKind = 'confirmed' | 'driver' | 'actual' | 'estimated' | 'spread' | 'none'

/** The driver's own submitted ready date/location. */
export interface DriverReadyReport {
  date: string
  state: string | null
  city: string | null
  /** When the driver submitted it (ISO), or null if unknown. */
  reportedAt: string | null
}

export interface ReadyDisplay<A extends ReadyActivity> {
  kind: ReadyKind
  date: string | null
  state: string | null
  city: string | null
  /** The activity the date came from (activity rungs only); it supplies the
   *  board's confidence icon. Null for the confirmed and driver rungs. */
  source: A | null
  /** The driver's report, whenever one exists. It is set even when an ops
   *  entry outranks it (`kind === 'confirmed'`), so the board can hint at it. */
  driverReport: DriverReadyReport | null
}

/** Pull `STATE` and `City` out of the canonical "ST, City" storage format.
 *  A string without a leading 2-letter code goes entirely into `city`. */
export function parseReadyLocation(value: string | null | undefined): {
  state: string
  city: string
} {
  if (!value) return { state: '', city: '' }
  const parts = value.split(',').map((p) => p.trim())
  const head = parts[0] ?? ''
  if (/^[A-Za-z]{2}$/.test(head)) {
    return { state: head.toUpperCase(), city: parts.slice(1).join(', ') }
  }
  return { state: '', city: value }
}

/** Inverse of parseReadyLocation: "ST, City", or whichever half is present. */
export function formatReadyLocation(state: string, city: string): string {
  const s = state.trim().toUpperCase()
  const c = city.trim()
  if (s && c) return `${s}, ${c}`
  return s || c
}

/** Activity cities come from the legacy DB in upper case ("EL PASO"). */
export function titleCaseCity(value: string | null | undefined): string {
  if (!value) return ''
  return value
    .toLowerCase()
    .split(/\s+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ''))
    .join(' ')
}

function driverReportOf<A extends ReadyActivity>(row: ReadyInputRow<A>): DriverReadyReport | null {
  if (!row.driverReportedDate) return null
  const { state, city } = parseReadyLocation(row.driverReportedLocation)
  return {
    date: row.driverReportedDate,
    state: state || null,
    city: city || null,
    reportedAt: row.driverReportedAt ?? null,
  }
}

function activityDisplay<A extends ReadyActivity>(
  row: ReadyInputRow<A>,
  driverReport: DriverReadyReport | null,
): ReadyDisplay<A> {
  // The chronologically FINAL activity on the driver's latest committed trip:
  // the trailing shipment (each shipment row is its own final activity), else
  // the trailing RDEL delivery.
  const last = row.shipments[row.shipments.length - 1] ?? row.deliveries[row.deliveries.length - 1]
  const state = last?.state ?? null
  const city = last?.city ? titleCaseCity(last.city) : null
  const source = last ?? null
  const base = { state, city, source, driverReport }

  if (last?.actualDate) return { kind: 'actual', date: last.actualDate, ...base }
  if (last?.estimatedDate) return { kind: 'estimated', date: last.estimatedDate, ...base }
  const spread = last?.plannedEnd ?? last?.plannedStart ?? null
  if (spread) return { kind: 'spread', date: spread, ...base }
  return { kind: 'none', date: null, ...base }
}

export function resolveReadyDisplay<A extends ReadyActivity>(
  row: ReadyInputRow<A>,
): ReadyDisplay<A> {
  const driverReport = driverReportOf(row)

  if (row.confirmedAvailableDate) {
    const { state, city } = parseReadyLocation(row.confirmedAvailableLocation)
    return {
      kind: 'confirmed',
      date: row.confirmedAvailableDate,
      state: state || null,
      city: city || null,
      source: null,
      driverReport,
    }
  }

  if (driverReport) {
    return {
      kind: 'driver',
      date: driverReport.date,
      state: driverReport.state,
      city: driverReport.city,
      source: null,
      driverReport,
    }
  }

  return activityDisplay(row, driverReport)
}
