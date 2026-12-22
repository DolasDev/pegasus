import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/EmptyState'
import { cn } from '@/lib/utils'
import {
  warehouseFindQueryOptions,
  warehouseLayoutQueryOptions,
  warehouseMapKeys,
  warehouseStockQueryOptions,
  type WarehouseLayoutDetail,
} from '@/api/queries/warehouse-map'
import { FloorPlan } from './FloorPlan'
import { MapLegend } from './MapLegend'
import { SearchResults } from './SearchResults'
import { SpotPanel } from './SpotPanel'
import {
  buildSpots,
  highlightedNames,
  holdSummary,
  matchNames,
  needsSite,
  siteProblem,
  totalsOf,
} from './map-model'

/** One warehouse: the plan, live counts, search, and the open spot. */
export function WarehouseMap({
  warehouse,
  picker,
}: {
  warehouse: string
  picker: React.ReactNode
}) {
  const layout = useQuery(warehouseLayoutQueryOptions(warehouse))
  if (layout.isPending) return <p className="p-6 text-sm text-muted-foreground">Loading the map…</p>
  if (!layout.data) {
    return (
      <EmptyState
        title="The map didn’t load"
        description="Check your connection and try again."
        action={
          <Button variant="outline" size="sm" onClick={() => void layout.refetch()}>
            Try again
          </Button>
        }
      />
    )
  }
  return <LoadedMap warehouse={warehouse} layout={layout.data} picker={picker} />
}

function LoadedMap({
  warehouse,
  layout,
  picker,
}: {
  warehouse: string
  layout: WarehouseLayoutDetail
  picker: React.ReactNode
}) {
  const queryClient = useQueryClient()
  const stock = useQuery(warehouseStockQueryOptions(warehouse))
  // A failed refresh keeps the last counts in the cache; don't pass them off as live.
  const live = stock.isError ? undefined : stock.data

  // Someone published while this page was open: fetch whichever half is behind.
  const stockVersion = live?.version
  useEffect(() => {
    if (stockVersion === undefined || stockVersion === layout.version) return
    void queryClient.invalidateQueries({
      queryKey:
        stockVersion > layout.version
          ? warehouseMapKeys.layout(warehouse)
          : warehouseMapKeys.stock(warehouse),
    })
  }, [queryClient, warehouse, stockVersion, layout.version])

  const spots = useMemo(() => buildSpots(layout, live), [layout, live])
  const totals = useMemo(() => totalsOf(spots), [spots])
  const holds = useMemo(() => holdSummary(spots), [spots])

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = spots.find((s) => s.id === selectedId)

  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const askSite = needsSite(query)
  const found = useQuery({ ...warehouseFindQueryOptions(warehouse, query), enabled: askSite })
  const units = useMemo(
    () => (askSite && !found.isError ? (found.data?.units ?? []) : []),
    [askSite, found.isError, found.data],
  )
  const names = useMemo(() => matchNames(spots, query), [spots, query])
  const highlighted = useMemo(() => highlightedNames(units, names), [units, names])

  const refreshing = stock.isFetching

  const show = (name: string) =>
    setSelectedId(spots.find((s) => s.positions.some((p) => p.name === name))?.id ?? null)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b px-6 py-3">
        <h1 className="text-xl font-semibold tracking-tight">{layout.title}</h1>
        {picker}
        <form
          role="search"
          className="flex min-w-56 flex-1 items-center gap-2 lg:max-w-md"
          onSubmit={(e) => {
            e.preventDefault()
            setQuery(draft.trim())
          }}
        >
          <Input
            aria-label="Search the warehouse"
            placeholder="E-ticket, HU- or LOT- code, or position"
            maxLength={100}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" variant="outline" size="icon" aria-label="Search">
            <Search size={16} />
          </Button>
          {query && (
            <Button
              variant="ghost"
              size="icon"
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setDraft('')
                setQuery('')
              }}
            >
              <X size={16} />
            </Button>
          )}
        </form>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={refreshing}
          onClick={() => void queryClient.invalidateQueries({ queryKey: warehouseMapKeys.all })}
        >
          <RefreshCw size={14} className={cn(refreshing && 'animate-spin')} />
          Refresh
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 flex-1 basis-3/5 flex-col lg:basis-auto">
          <div className="space-y-1 border-b px-6 py-2 text-sm">
            {stock.isPending && (
              <p className="text-muted-foreground">Loading live stock from MoveManager…</p>
            )}
            {stock.isError && (
              <p role="alert">
                <span className="font-medium">Live stock is unavailable.</span>{' '}
                {siteProblem(stock.error)}
              </p>
            )}
            {live && (
              <p>
                <span className="font-medium">{totals.free.toLocaleString()} free</span>
                {' · '}
                {totals.occupied.toLocaleString()} holding freight
                {totals.held > 0 && ` · ${totals.held.toLocaleString()} held`}
                {' · '}
                {live.unlocated === null
                  ? 'MoveManager didn’t say how many units have no location'
                  : `${live.unlocated.toLocaleString()} ${live.unlocated === 1 ? 'unit has' : 'units have'} no location`}
              </p>
            )}
            <MapLegend held={totals.held > 0} unlinked={totals.unlinked > 0} />
          </div>
          <div className="min-h-0 flex-1">
            <FloorPlan
              title={layout.title}
              drawing={layout.drawing}
              spots={spots}
              selectedId={selectedId}
              highlighted={highlighted}
              onSelect={setSelectedId}
            />
          </div>
        </div>

        <aside
          aria-label="Details"
          className="min-h-0 basis-2/5 space-y-6 overflow-y-auto border-t p-4 lg:w-80 lg:shrink-0 lg:basis-auto lg:border-l lg:border-t-0"
        >
          {selected && (
            <SpotPanel
              warehouse={warehouse}
              spot={selected}
              highlighted={highlighted}
              onClose={() => setSelectedId(null)}
            />
          )}
          {query && (
            <SearchResults
              query={query}
              units={units}
              names={names}
              isSearching={askSite && found.isPending}
              error={askSite ? found.error : null}
              onShow={show}
            />
          )}
          {!selected && !query && (
            <p className="text-sm text-muted-foreground">
              Choose a bay or floor area to see what’s in it.
            </p>
          )}
          {!selected && !query && holds.length > 0 && (
            <section aria-label="Held space">
              <h2 className="text-base font-semibold">Held space</h2>
              <ul className="mt-1 text-sm">
                {holds.map((h) => (
                  <li key={h.label} className="flex justify-between py-1">
                    <span>{h.label}</span>
                    <span className="text-muted-foreground">
                      {h.count} {h.count === 1 ? 'position' : 'positions'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  )
}
