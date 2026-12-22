import type { FoundUnit } from '@/api/queries/warehouse-map'
import { placementOf, siteProblem } from './map-model'
import { UnitLine } from './SpotPanel'

const MAX_NAMES = 50

const LinkButton = ({ name, onClick }: { name: string; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    className="rounded-sm text-sm font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
  >
    {name}
  </button>
)

/** What a search found: units (from the site), then position names (from the map). */
export function SearchResults({
  query,
  units,
  names,
  isSearching,
  error,
  onShow,
}: {
  query: string
  units: FoundUnit[]
  names: string[]
  isSearching: boolean
  error: unknown
  onShow: (positionName: string) => void
}) {
  const nothing = !isSearching && !error && units.length === 0 && names.length === 0
  return (
    <section aria-label="Search results" className="space-y-3">
      <h2 className="text-base font-semibold">Results for “{query}”</h2>
      <div aria-live="polite" className="text-sm text-muted-foreground">
        {isSearching && 'Searching MoveManager…'}
        {nothing && 'Nothing in this warehouse matches.'}
      </div>
      {error != null && (
        <p role="alert" className="text-sm text-muted-foreground">
          Freight search is unavailable. {siteProblem(error)}
        </p>
      )}
      {units.length > 0 && (
        <ul className="divide-y">
          {units.map((u) => {
            const placement = placementOf(u)
            return (
              <li key={u.huCode} className="space-y-1 py-2">
                <UnitLine unit={u} />
                {placement === 'on-map' && (
                  <LinkButton name={u.position!} onClick={() => onShow(u.position!)} />
                )}
                {placement === 'not-on-map' && (
                  <p className="text-sm">At {u.locationCode}, which isn’t on this map</p>
                )}
                {placement === 'no-location' && (
                  <p className="text-sm">In the building, but it has no location</p>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {names.length > 0 && (
        <div>
          <h3 className="text-xs font-medium text-muted-foreground">Positions</h3>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {names.slice(0, MAX_NAMES).map((n) => (
              <LinkButton key={n} name={n} onClick={() => onShow(n)} />
            ))}
            {names.length > MAX_NAMES && (
              <span className="text-sm text-muted-foreground">
                and {names.length - MAX_NAMES} more
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
