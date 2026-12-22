import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ApiError } from '@/api/client'
import { warehousesQueryOptions } from '@/api/queries/warehouse-map'
import { EmptyState } from '@/components/EmptyState'
import { WarehouseMap } from '@/features/warehouse-map/WarehouseMap'

// ---------------------------------------------------------------------------
// /warehouse: a tenant's published warehouse map with live MoveManager stock, read-only
// (plans/in-progress/warehouse-map.md). `?map=<key>` picks a warehouse; the picker lists every
// published one, whichever company it belongs to.
// ---------------------------------------------------------------------------

export function WarehousePage() {
  const search = useSearch({ strict: false }) as { map?: string }
  const navigate = useNavigate()
  const { data, error, isPending } = useQuery(warehousesQueryOptions())

  if (isPending) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (!data) {
    const denied = error instanceof ApiError && error.status === 403
    return (
      <EmptyState
        title={denied ? 'You don’t have access to warehouse maps' : 'Warehouse maps didn’t load'}
        description={
          denied ? 'Ask an administrator for the Warehouse role.' : 'Reload the page to try again.'
        }
      />
    )
  }
  const current = data.find((w) => w.key === search.map) ?? data[0]
  if (!current) {
    return (
      <EmptyState
        title="No warehouse map yet"
        description="A map appears here once someone publishes one with the pegasus-workflows SDK."
      />
    )
  }

  const picker = data.length > 1 && (
    <select
      aria-label="Warehouse"
      className="h-10 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      value={current.key}
      onChange={(e) => void navigate({ to: '/warehouse', search: { map: e.target.value } })}
    >
      {data.map((w) => (
        <option key={w.key} value={w.key}>
          {data.some((o) => o !== w && o.title === w.title) ? `${w.title} (${w.key})` : w.title}
        </option>
      ))}
    </select>
  )

  return (
    <div className="-m-6 h-[calc(100%+3rem)] min-h-0">
      {/* Keyed: the selection, search and zoom belong to one warehouse. */}
      <WarehouseMap key={current.key} warehouse={current.key} picker={picker} />
    </div>
  )
}
