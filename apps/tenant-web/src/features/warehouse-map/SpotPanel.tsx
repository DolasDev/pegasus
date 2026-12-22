import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { warehouseUnitsQueryOptions, type WarehouseUnit } from '@/api/queries/warehouse-map'
import { siteProblem, type Spot, type SpotPosition } from './map-model'

/** An open floor area can hold hundreds of units; the rest are counted. */
const MAX_UNITS = 100

export function UnitLine({ unit }: { unit: WarehouseUnit }) {
  const project = [unit.projectCode, unit.projectName].filter(Boolean).join(' ')
  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-medium">
          {unit.eticket !== null ? `E-ticket ${unit.eticket}` : unit.huCode}
        </span>
        {unit.status === 'Staged' && <Badge variant="outline">Staged</Badge>}
      </div>
      <p className="text-xs text-muted-foreground">
        {[
          project,
          `${unit.pieceCount} ${unit.pieceCount === 1 ? 'piece' : 'pieces'}`,
          unit.pieceType,
          unit.eticket !== null ? unit.huCode : null,
          unit.lotCode,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </div>
  )
}

function countText(p: SpotPosition): string {
  if (p.code === null) return 'Not in MoveManager'
  if (p.units === null) return 'Count unavailable'
  return p.units === 0 ? 'Empty' : `${p.units} ${p.units === 1 ? 'unit' : 'units'}`
}

function PositionRow({
  warehouse,
  position,
  highlighted,
}: {
  warehouse: string
  position: SpotPosition
  highlighted: boolean
}) {
  // Empty and unlinked positions have nothing to ask the site for.
  const wanted = position.code !== null && (position.units ?? 0) > 0
  const units = useQuery({
    ...warehouseUnitsQueryOptions(warehouse, position.code ?? ''),
    enabled: wanted,
  })
  return (
    <li className={highlighted ? 'border-l-4 border-foreground py-3 pl-3' : 'py-3'}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium">
          {position.name}
          {position.level !== null && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {position.level === 1 ? 'Ground' : `Level ${position.level}`}
            </span>
          )}
        </span>
        <span className="text-xs text-muted-foreground">{countText(position)}</span>
      </div>
      {position.hold && (
        <Badge variant="outline" className="mt-1">
          {position.hold.label}
        </Badge>
      )}
      {wanted && units.isPending && (
        <p className="mt-1 text-xs text-muted-foreground">Loading units…</p>
      )}
      {wanted && units.isError && (
        <p className="mt-1 text-xs text-muted-foreground">
          Unit details are unavailable. {siteProblem(units.error)}
        </p>
      )}
      {units.data && (
        <div className="mt-2 space-y-2">
          {units.data.slice(0, MAX_UNITS).map((u) => (
            <UnitLine key={u.huCode} unit={u} />
          ))}
          {units.data.length > MAX_UNITS && (
            <p className="text-xs text-muted-foreground">
              and {units.data.length - MAX_UNITS} more units
            </p>
          )}
        </div>
      )}
    </li>
  )
}

/** One bay or floor zone, top level first, as you'd see it standing in front of it. */
export function SpotPanel({
  warehouse,
  spot,
  highlighted,
  onClose,
}: {
  warehouse: string
  spot: Spot
  highlighted: ReadonlySet<string>
  onClose: () => void
}) {
  return (
    <section aria-label={spot.label}>
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{spot.label}</h2>
        <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </Button>
      </div>
      <ul className="divide-y">
        {spot.positions.toReversed().map((p) => (
          <PositionRow
            key={p.name}
            warehouse={warehouse}
            position={p}
            highlighted={highlighted.has(p.name)}
          />
        ))}
      </ul>
    </section>
  )
}
