// ---------------------------------------------------------------------------
// Local Dispatch (Operations → Local Dispatch) route module: a read-only day
// board of legacy MoveManager local dispatch jobs.
//
//   • Lanes: "Not yet dispatched" (orders with local work and no saved job —
//     only once an office is picked, because the legacy proc is slow per
//     agency), "Unassigned" (saved, no driver), then one lane per driver.
//   • Each card: order, shipper, services, arrival window, places, needs vs.
//     assigned, the truck/trailer, helpers, and soft warnings.
//   • A side panel: crew and vehicles NOT on a job in MoveManager that day —
//     labelled that way on purpose (low assignment fill ≠ availability).
//
// Selecting a card selects its order, and the shared ShipmentDetail drawer
// opens as it does on Services and Itinerary; leaving the screen clears it.
//
// Gated on the `operations.local_dispatch` feature (router `beforeLoad` + nav): the
// Operations roles plus `local_dispatch`. The API enforces the same gate. The order drawer
// is Operations-only (its reads use the Operations read scope), so for a
// `local_dispatch`-only user the cards are not clickable.
// Plan: plans/completed/92c5c48e-local-dispatch-board.md.
// ---------------------------------------------------------------------------
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSelector } from 'react-redux'
import { AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { hasOperationsRole } from '@pegasus/auth'
import { getSession } from '@/auth/session'
import {
  localDispatchBoardQueryOptions,
  localDispatchUnsavedQueryOptions,
  type CrewPoolMember,
  type LocalJob,
  type PoolVehicle,
  type UnsavedLocalJob,
} from '@/api/queries/local-dispatch'
import type { LonghaulShipmentRow } from '@pegasus/longhaul-contracts'
import { ShipmentDetail } from '../containers/ShipmentDetail'
import { selectShipment } from '../redux/shipments'
import { useAppDispatch } from '../redux/hooks'
import type { RootState } from '../redux/store'
import { addDays, formatDay, localDay } from '../itinerary/itinerary-view'
import {
  buildLanes,
  daySummary,
  arrivalBadge,
  formatEta,
  formatPlace,
  inactiveLabel,
  jobWarnings,
  needLines,
  poolView,
  type Lane,
} from '../local-dispatch/board-view'

const SELECT_CLASS =
  'h-9 min-w-[14rem] rounded-md border border-input bg-background px-2 text-sm disabled:cursor-not-allowed disabled:opacity-50'

function Route({ origin, destination }: Pick<LocalJob, 'origin' | 'destination'>) {
  const from = formatPlace(origin)
  const to = formatPlace(destination)
  if (!from && !to) return null
  return (
    <span className="block text-xs text-muted-foreground">
      {from ?? '—'} → {to ?? '—'}
    </span>
  )
}

/** Opens an order in the drawer; null when the user may not open orders. */
type OpenOrder = ((orderNum: number) => void) | null

/**
 * A card that opens its order when the user may (a button), and is a plain
 * block when they may not. `local_dispatch`-only users get the board but not
 * the order drawer, whose reads are scoped to the Operations roles.
 */
function CardShell({
  orderNum,
  onOpen,
  className,
  testId,
  children,
}: {
  orderNum: number
  onOpen: OpenOrder
  className: string
  testId: string
  children: ReactNode
}) {
  if (!onOpen) {
    return (
      <div className={`w-full rounded-md p-2 text-left ${className}`} data-testid={testId}>
        {children}
      </div>
    )
  }
  return (
    <button
      type="button"
      className={`w-full rounded-md p-2 text-left hover:bg-muted/50 ${className}`}
      onClick={() => onOpen(orderNum)}
      data-testid={testId}
    >
      {children}
    </button>
  )
}

function JobCard({
  job,
  warnings,
  onOpen,
}: {
  job: LocalJob
  warnings: string[]
  onOpen: OpenOrder
}) {
  const eta = formatEta(job)
  const arrived = arrivalBadge(job)
  const lines = needLines(job)
  const equipment = job.drivers.flatMap((d) =>
    [d.truck, d.trailer].filter((e): e is NonNullable<typeof e> => e !== null),
  )
  const secondDriver = job.drivers[1]
  return (
    <CardShell
      orderNum={job.orderNum}
      onOpen={onOpen}
      className="border bg-background shadow-sm"
      testId="local-job-card"
    >
      <span className="flex items-start justify-between gap-2">
        <span className="text-sm font-medium">
          #{job.orderNum}
          {job.shipperName ? ` · ${job.shipperName}` : ''}
        </span>
        <span className="flex shrink-0 gap-1">
          {arrived && (
            <Badge
              variant="outline"
              className="border-emerald-600 text-emerald-700"
              title={`Driver arrived (mobile app): ${arrived.title}`}
              data-testid="local-job-arrived"
            >
              {arrived.label}
            </Badge>
          )}
          {job.final ? <Badge>Final</Badge> : job.confirmed ? <Badge>Confirmed</Badge> : null}
        </span>
      </span>
      <span className="mt-1 flex flex-wrap gap-1">
        {job.services.map((s) => (
          <Badge key={s} variant="outline">
            {s}
          </Badge>
        ))}
        {eta && <span className="text-xs text-muted-foreground">Arrive {eta}</span>}
      </span>
      <Route origin={job.origin} destination={job.destination} />
      {secondDriver && (
        <span className="block text-xs">
          2nd driver: {secondDriver.name ?? `#${secondDriver.employeeId}`}
        </span>
      )}
      {equipment.length > 0 && (
        <span className="block text-xs">
          {equipment
            .map((e) => (e.description ? `${e.code} (${e.description})` : e.code))
            .join(' · ')}
        </span>
      )}
      {job.helpers.length > 0 && (
        <span className="block text-xs">
          Helpers: {job.helpers.map((h) => h.name ?? `#${h.employeeId}`).join(', ')}
        </span>
      )}
      {lines.length > 0 && (
        <span className="mt-1 flex flex-wrap gap-2 text-xs" data-testid="local-job-needs">
          {lines.map((l) => (
            <span
              key={l.kind}
              className={
                l.short
                  ? 'font-medium text-destructive'
                  : l.need === null
                    ? 'text-muted-foreground'
                    : ''
              }
              title={l.need === null ? 'No need set in MoveManager' : undefined}
            >
              {l.label} {l.assigned}/{l.need ?? '–'}
            </span>
          ))}
        </span>
      )}
      {warnings.length > 0 && (
        <span className="mt-1 block space-y-0.5" data-testid="local-job-warnings">
          {warnings.map((w) => (
            <span key={w} className="flex items-center gap-1 text-xs text-amber-700">
              <AlertTriangle className="h-3 w-3 shrink-0" />
              {w}
            </span>
          ))}
        </span>
      )}
    </CardShell>
  )
}

function UnsavedCard({ job, onOpen }: { job: UnsavedLocalJob; onOpen: OpenOrder }) {
  return (
    <CardShell
      orderNum={job.orderNum}
      onOpen={onOpen}
      className="border border-dashed bg-background"
      testId="unsaved-job-card"
    >
      <span className="block text-sm font-medium">
        #{job.orderNum}
        {job.shipperName ? ` · ${job.shipperName}` : ''}
      </span>
      <span className="mt-1 flex flex-wrap gap-1">
        {job.services.map((s) => (
          <Badge key={s} variant="outline">
            {s}
          </Badge>
        ))}
      </span>
      <Route origin={job.origin} destination={job.destination} />
      {(job.estimatedMen || job.estimatedTrucks) && (
        <span className="block text-xs text-muted-foreground">
          Estimate: {job.estimatedMen ? `${job.estimatedMen} men` : ''}
          {job.estimatedMen && job.estimatedTrucks ? ', ' : ''}
          {job.estimatedTrucks ? `${job.estimatedTrucks} trucks` : ''}
        </span>
      )}
    </CardShell>
  )
}

function LaneColumn({
  lane,
  warnings,
  onOpen,
}: {
  lane: Lane
  warnings: Map<number, string[]>
  onOpen: OpenOrder
}) {
  const equipment = [lane.truck, lane.trailer].filter((e) => e !== null).map((e) => e!.code)
  const count = lane.kind === 'unsaved' ? lane.unsaved.length : lane.jobs.length
  return (
    <section
      className="flex w-72 shrink-0 flex-col gap-2 rounded-md bg-muted/40 p-2"
      aria-label={lane.title}
      data-testid="local-dispatch-lane"
    >
      <header>
        <h3 className="text-sm font-semibold">
          {lane.title} <span className="font-normal text-muted-foreground">({count})</span>
        </h3>
        {equipment.length > 0 && <p className="text-xs">{equipment.join(' · ')}</p>}
        {lane.kind === 'unsaved' && (
          <p className="text-xs text-muted-foreground">
            Local work on the order, no dispatch job saved yet.
          </p>
        )}
      </header>
      {lane.unsaved.map((u) => (
        <UnsavedCard key={u.orderNum} job={u} onOpen={onOpen} />
      ))}
      {lane.jobs.map((j) => (
        <JobCard key={j.id} job={j} warnings={warnings.get(j.id) ?? []} onOpen={onOpen} />
      ))}
    </section>
  )
}

function PoolGroup<T>({
  title,
  items,
  itemKey,
  render,
}: {
  title: string
  items: T[]
  itemKey: (t: T) => string | number
  render: (t: T) => string
}) {
  if (items.length === 0) return null
  return (
    <div>
      <h4 className="text-xs font-semibold">
        {title} <span className="font-normal text-muted-foreground">({items.length})</span>
      </h4>
      <ul className="mt-1 space-y-0.5 text-xs">
        {items.map((t) => (
          <li key={itemKey(t)}>{render(t)}</li>
        ))}
      </ul>
    </div>
  )
}

const personLabel = (m: CrewPoolMember) =>
  m.lastWorked ? `${m.name} · last ${formatDay(m.lastWorked)}` : m.name
const personKey = (m: CrewPoolMember) => m.employeeId
const vehicleLabel = (v: PoolVehicle) => (v.description ? `${v.code} · ${v.description}` : v.code)
const vehicleKey = (v: PoolVehicle) => v.code

/** A stable empty list, so the selector doesn't hand back a new array on every store update. */
const NO_OFFICES: ReadonlyArray<{ value: string; label: string }> = []

export function LocalDispatchModule() {
  const dispatch = useAppDispatch()
  useEffect(
    () => () => {
      dispatch(selectShipment(null) as any)
    },
    [dispatch],
  )

  const today = localDay()
  const [date, setDate] = useState(today)
  const [branchId, setBranchId] = useState<string | null>(null)
  const [showPool, setShowPool] = useState(true)

  const offices = useSelector(
    (state: RootState) =>
      (state.common.filterOptions?.office ?? NO_OFFICES) as ReadonlyArray<{
        value: string
        label: string
      }>,
  )
  const board = useQuery(localDispatchBoardQueryOptions(date, branchId))
  const unsaved = useQuery(localDispatchUnsavedQueryOptions(date, branchId))

  const jobs = useMemo(() => board.data?.jobs ?? [], [board.data])
  const unsavedJobs = useMemo(() => unsaved.data?.data ?? [], [unsaved.data])
  const lanes = useMemo(() => buildLanes(jobs, unsavedJobs), [jobs, unsavedJobs])
  const warnings = useMemo(() => jobWarnings(lanes), [lanes])
  const summary = useMemo(() => daySummary(jobs, unsavedJobs), [jobs, unsavedJobs])
  const pool = useMemo(() => (board.data ? poolView(board.data) : null), [board.data])
  const inactive = jobs.filter((j) => !j.active)

  // The order drawer reads through the Operations read scope, so only those
  // roles get it; a `local_dispatch`-only user sees the board without it.
  const canOpenOrders = hasOperationsRole(getSession()?.roleNames)
  const openOrder: OpenOrder = canOpenOrders
    ? (orderNum) => dispatch(selectShipment({ order_num: orderNum } as LonghaulShipmentRow) as any)
    : null

  return (
    <div className="LocalDispatchModule__container">
      <div
        className="App__left-column flex min-w-0 flex-col space-y-3"
        data-target="local-dispatch-module"
      >
        <PageHeader title="Local Dispatch" />

        <div className="flex flex-wrap items-end gap-4">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Previous day"
              onClick={() => setDate((d) => addDays(d, -1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <input
              type="date"
              aria-label="Service day"
              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Next day"
              onClick={() => setDate((d) => addDays(d, 1))}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={date === today}
              onClick={() => setDate(today)}
            >
              Today
            </Button>
          </div>
          <label className="space-y-1 text-sm">
            <span className="block text-xs text-muted-foreground">Office</span>
            <select
              aria-label="Office"
              className={SELECT_CLASS}
              value={branchId ?? ''}
              onChange={(e) => setBranchId(e.target.value || null)}
            >
              <option value="">All offices</option>
              {offices.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" variant="outline" size="sm" onClick={() => setShowPool((s) => !s)}>
            {showPool ? 'Hide crew & equipment' : 'Show crew & equipment'}
          </Button>
        </div>

        <p className="text-sm font-medium" data-testid="local-dispatch-day">
          {formatDay(date)}
          {date === today ? ' · Today' : ''}
        </p>

        {board.isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : board.isError ? (
          <p className="text-sm text-destructive" role="alert">
            {(board.error as Error).message || 'Could not load the board.'}
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground" data-testid="local-dispatch-summary">
              {summary.jobs} jobs · {summary.unassigned} without a driver · {summary.short} short of
              a set need · {summary.needsNotSet} with no crew or truck need set
              {branchId ? ` · ${summary.unsaved} not yet dispatched` : ''}
              {summary.inactive ? ` · ${summary.inactive} canceled or postponed` : ''}
            </p>
            {board.data?.meta.truncated && (
              <p className="text-sm text-destructive" role="alert">
                Too many jobs to show them all — pick an office.
              </p>
            )}
            {!branchId ? (
              <p className="text-xs text-muted-foreground">
                Pick an office to see orders not yet dispatched.
              </p>
            ) : unsaved.isError ? (
              <p className="text-xs text-destructive" role="alert">
                Could not load orders not yet dispatched.
              </p>
            ) : unsaved.data?.unavailable ? (
              <p className="text-xs text-muted-foreground">
                Orders not yet dispatched can't be listed for this database.
              </p>
            ) : null}

            <div className="flex min-h-0 flex-1 gap-3">
              {lanes.length === 0 ? (
                <div className="flex-1">
                  <EmptyState
                    title="No local jobs"
                    description="Nothing is dispatched for this day."
                  />
                </div>
              ) : (
                <div className="flex min-w-0 flex-1 gap-3 overflow-x-auto pb-2">
                  {lanes.map((lane) => (
                    <LaneColumn key={lane.key} lane={lane} warnings={warnings} onOpen={openOrder} />
                  ))}
                </div>
              )}
              {showPool && pool && (
                <aside
                  className="w-64 shrink-0 space-y-3 overflow-y-auto rounded-md border p-2"
                  aria-label="Crew and equipment"
                >
                  <div>
                    <h3 className="text-sm font-semibold">Not on a job in MoveManager</h3>
                    <p className="text-xs text-muted-foreground">
                      Not the same as available: many jobs have no crew or truck recorded.
                    </p>
                  </div>
                  <PoolGroup
                    title="Drivers"
                    items={pool.drivers}
                    itemKey={personKey}
                    render={personLabel}
                  />
                  <PoolGroup
                    title="Helpers & labor"
                    items={pool.helpers}
                    itemKey={personKey}
                    render={personLabel}
                  />
                  <PoolGroup
                    title="Unclassified crew"
                    items={pool.unclassified}
                    itemKey={personKey}
                    render={personLabel}
                  />
                  <PoolGroup
                    title="Trucks"
                    items={pool.trucks}
                    itemKey={vehicleKey}
                    render={vehicleLabel}
                  />
                  <PoolGroup
                    title="Trailers"
                    items={pool.trailers}
                    itemKey={vehicleKey}
                    render={vehicleLabel}
                  />
                  <PoolGroup
                    title="Other vehicles"
                    items={pool.otherVehicles}
                    itemKey={vehicleKey}
                    render={vehicleLabel}
                  />
                </aside>
              )}
            </div>

            {inactive.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">
                  Canceled or postponed ({inactive.length})
                </summary>
                <ul className="mt-1 space-y-1">
                  {inactive.map((j) => (
                    <li key={j.id}>
                      {openOrder ? (
                        <button
                          type="button"
                          className="text-left text-xs hover:underline"
                          onClick={() => openOrder(j.orderNum)}
                        >
                          #{j.orderNum}
                          {j.shipperName ? ` · ${j.shipperName}` : ''} — {inactiveLabel(j)}
                        </button>
                      ) : (
                        <span className="text-xs">
                          #{j.orderNum}
                          {j.shipperName ? ` · ${j.shipperName}` : ''} — {inactiveLabel(j)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
      {canOpenOrders && <ShipmentDetail />}
    </div>
  )
}
