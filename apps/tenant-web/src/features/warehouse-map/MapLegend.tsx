import { MapPatterns, SHADE_OPACITY } from './FloorPlan'
import type { Shade } from './map-model'

const SHADES: { shade: Shade; label: string }[] = [
  { shade: 'none', label: 'None' },
  { shade: 'some', label: 'Under half' },
  { shade: 'most', label: 'Half or more' },
  { shade: 'all', label: 'All' },
]

function Swatch({ opacity = 0, pattern }: { opacity?: number; pattern?: string }) {
  return (
    <svg width={18} height={14} aria-hidden className="shrink-0">
      {pattern && <MapPatterns size={6} prefix="legend" />}
      <rect x={0.5} y={0.5} width={17} height={13} className="fill-card stroke-muted-foreground" />
      <rect x={1} y={1} width={16} height={12} className="fill-chart-1" fillOpacity={opacity} />
      {pattern && <rect x={1} y={1} width={16} height={12} fill={`url(#legend-${pattern})`} />}
    </svg>
  )
}

/** What the shading and patterns mean. The marks that aren't in this map are left out. */
export function MapLegend({ held, unlinked }: { held: boolean; unlinked: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span>Positions holding freight:</span>
      {SHADES.map(({ shade, label }) => (
        <span key={shade} className="flex items-center gap-1.5">
          <Swatch opacity={SHADE_OPACITY[shade]} />
          {label}
        </span>
      ))}
      {held && (
        <span className="flex items-center gap-1.5">
          <Swatch pattern="held" />
          Held
        </span>
      )}
      {unlinked && (
        <span className="flex items-center gap-1.5">
          <Swatch pattern="unlinked" />
          Not in MoveManager
        </span>
      )}
    </div>
  )
}
