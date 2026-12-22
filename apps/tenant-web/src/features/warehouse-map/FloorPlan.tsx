import { useEffect, useMemo, useRef, useState } from 'react'
import { Minus, Plus, Maximize } from 'lucide-react'
import type { LayoutDrawing, ShapeRole } from '@pegasus/domain'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { describeSpot, type Shade, type Spot } from './map-model'
import {
  nearest,
  pan,
  reveal,
  toMap,
  unitsPerPixel,
  zoom,
  ZOOM_STEP,
  type Box,
  type Direction,
  type XY,
} from './viewport'

// ---------------------------------------------------------------------------
// The floor plan as React SVG elements, from the drawing the API sends. Never an injected string:
// layout text is written by the tenant.
//
// One hue carries one thing, how much of a spot is in use. Everything else has a second mark that
// isn't colour: held = stripes, not in MoveManager = dots, a search hit = a ring with the rest
// dimmed. The colours are theme tokens, so dark mode needs nothing extra.
//
// Keyboard: the plan is one tab stop. Arrows move between spots, Enter opens one, + - 0 zoom.
// ---------------------------------------------------------------------------

export const SHADE_OPACITY: Record<Shade, number> = { none: 0, some: 0.25, most: 0.55, all: 0.9 }

const LINE_CLASS: Partial<Record<ShapeRole, string>> = {
  access: 'stroke-muted-foreground stroke-[3px]',
  'feature-wall': 'stroke-foreground stroke-[4px]',
}
const ARROWS: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
}
/** Pixels a pointer may wander and still be a click. */
const DRAG_SLOP = 5

/** The two pattern fills, shared by the plan and its legend. `size` is in user units. */
export function MapPatterns({ size, prefix }: { size: number; prefix: string }) {
  return (
    <defs>
      <pattern
        id={`${prefix}-held`}
        width={size}
        height={size}
        patternUnits="userSpaceOnUse"
        patternTransform="rotate(45)"
      >
        <rect width={size / 4} height={size} className="fill-foreground" opacity={0.55} />
      </pattern>
      <pattern id={`${prefix}-unlinked`} width={size} height={size} patternUnits="userSpaceOnUse">
        <circle cx={size / 2} cy={size / 2} r={size / 6} className="fill-muted-foreground" />
      </pattern>
    </defs>
  )
}

type Props = {
  title: string
  drawing: LayoutDrawing
  spots: Spot[]
  selectedId: string | null
  highlighted: ReadonlySet<string>
  onSelect: (id: string) => void
}

export function FloorPlan({ title, drawing, spots, selectedId, highlighted, onSelect }: Props) {
  const home = useMemo<Box>(() => {
    const [x, y, width, height] = drawing.viewBox
    return { x, y, width, height }
  }, [drawing])
  const [view, setView] = useState(home)
  useEffect(() => setView(home), [home])

  const [activeId, setActiveId] = useState<string | null>(null)
  const tabStop = spots.some((s) => s.id === activeId) ? activeId : (spots[0]?.id ?? null)

  const svgRef = useRef<SVGSVGElement>(null)
  const screenBox = (): Box => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  }

  // React attaches wheel listeners as passive, which can't stop the page scrolling.
  useEffect(() => {
    const svg = svgRef.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = svg.getBoundingClientRect()
      const box = { x: r.left, y: r.top, width: r.width, height: r.height }
      const client = { x: e.clientX, y: e.clientY }
      setView((v) => zoom(v, home, Math.exp(-e.deltaY / 500), toMap(v, box, client)))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [home])

  // One pointer drags, two pinch. The pointer is captured only once it has really moved, so a
  // plain click still lands on the spot under it.
  const pointers = useRef(new Map<number, XY>())
  const pressedAt = useRef<XY>({ x: 0, y: 0 })
  const dragging = useRef(false)

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 1) {
      pressedAt.current = { x: e.clientX, y: e.clientY }
      dragging.current = false
    }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const before = pointers.current.get(e.pointerId)
    if (!before) return
    const now = { x: e.clientX, y: e.clientY }
    if (!dragging.current) {
      const far = Math.hypot(now.x - pressedAt.current.x, now.y - pressedAt.current.y) > DRAG_SLOP
      if (!far && pointers.current.size === 1) return
      dragging.current = true
    }
    svgRef.current!.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, now)
    const box = screenBox()
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1]
    if (other) {
      const was = Math.hypot(before.x - other.x, before.y - other.y)
      const is = Math.hypot(now.x - other.x, now.y - other.y)
      const middle = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 }
      if (was > 0) setView((v) => zoom(v, home, is / was, toMap(v, box, middle)))
    } else {
      setView((v) => {
        const k = unitsPerPixel(v, box)
        return pan(v, home, (before.x - now.x) * k, (before.y - now.y) * k)
      })
    }
  }
  const onPointerEnd = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === '+' || e.key === '=') setView((v) => zoom(v, home, ZOOM_STEP))
    else if (e.key === '-') setView((v) => zoom(v, home, 1 / ZOOM_STEP))
    else if (e.key === '0') setView(home)
    else if ((e.key === 'Enter' || e.key === ' ') && tabStop) onSelect(tabStop)
    else if (ARROWS[e.key] && tabStop) {
      const next = nearest(spots, tabStop, ARROWS[e.key]!)
      if (next) {
        setActiveId(next.id)
        setView((v) => reveal(v, home, next.rect))
        const drawn = svgRef.current?.querySelectorAll<SVGElement>('[data-spot]') ?? []
        ;[...drawn].find((el) => el.dataset['spot'] === next.id)?.focus()
      }
    } else return
    e.preventDefault()
  }

  // Text and patterns scale with the plan, whatever its units (inches, feet or metres).
  const base = Math.max(home.width, home.height) / 60
  const spotById = new Map(spots.map((s) => [s.id, s]))
  const isHit = (s: Spot) => s.positions.some((p) => highlighted.has(p.name))
  const anyHit = spots.some(isHit)
  const zoneFont = (text: string) => {
    const zone = spotById.get(`zone:${text}`)
    if (!zone) return base
    return Math.min(base, zone.rect.height * 0.8, (zone.rect.width * 1.6) / text.length)
  }

  return (
    <div className="relative h-full min-h-0 w-full">
      <svg
        ref={svgRef}
        role="group"
        aria-label={`Floor plan of ${title}`}
        viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
        className="h-full w-full cursor-grab touch-none select-none active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onPointerLeave={onPointerEnd}
        onKeyDown={onKeyDown}
      >
        <MapPatterns size={base * 0.45} prefix="map" />
        {drawing.shapes.map((shape, i) => {
          if (shape.type === 'line') {
            return (
              <line
                key={i}
                x1={shape.x1}
                y1={shape.y1}
                x2={shape.x2}
                y2={shape.y2}
                vectorEffect="non-scaling-stroke"
                className={cn('pointer-events-none', LINE_CLASS[shape.role])}
              />
            )
          }
          if (shape.type === 'text') return null
          const spot = shape.id === undefined ? undefined : spotById.get(shape.id)
          if (!spot) {
            return (
              <rect
                key={i}
                x={shape.x}
                y={shape.y}
                width={shape.width}
                height={shape.height}
                className={cn(
                  'pointer-events-none',
                  shape.role === 'feature-door' ? 'fill-foreground' : 'fill-muted-foreground',
                )}
              />
            )
          }
          const words = describeSpot(spot)
          const box = spot.rect
          return (
            <g
              key={spot.id}
              data-spot={spot.id}
              data-shade={spot.shade ?? 'unknown'}
              data-hit={isHit(spot) || undefined}
              role="button"
              aria-label={words}
              aria-pressed={spot.id === selectedId}
              tabIndex={spot.id === tabStop ? 0 : -1}
              opacity={anyHit && !isHit(spot) ? 0.35 : 1}
              className="group cursor-pointer outline-none"
              onFocus={() => setActiveId(spot.id)}
              onClick={() => onSelect(spot.id)}
            >
              <title>{words}</title>
              <rect {...box} className="fill-card" />
              <rect
                {...box}
                className="fill-chart-1"
                fillOpacity={spot.shade ? SHADE_OPACITY[spot.shade] : 0}
              />
              {spot.unlinked > 0 && (
                <rect
                  {...box}
                  fill="url(#map-unlinked)"
                  opacity={spot.unlinked === spot.positions.length ? 1 : 0.5}
                />
              )}
              {spot.held > 0 && (
                <rect
                  {...box}
                  fill="url(#map-held)"
                  opacity={spot.held === spot.positions.length ? 1 : 0.4}
                />
              )}
              <rect
                {...box}
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeDasharray={spot.kind === 'zone' && spot.id !== selectedId ? '4 3' : undefined}
                className={cn(
                  'stroke-muted-foreground stroke-1 group-hover:stroke-foreground group-hover:stroke-2',
                  'group-focus-visible:stroke-foreground group-focus-visible:stroke-[4px]',
                  spot.id === selectedId && 'stroke-foreground stroke-[3px]',
                )}
              />
              {isHit(spot) && (
                <rect
                  x={box.x - base * 0.2}
                  y={box.y - base * 0.2}
                  width={box.width + base * 0.4}
                  height={box.height + base * 0.4}
                  rx={base * 0.2}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                  className="pointer-events-none stroke-foreground stroke-[3px]"
                />
              )}
            </g>
          )
        })}
        {/* Labels last, with a halo, so they read over any fill. */}
        {drawing.shapes.map((shape, i) =>
          shape.type === 'text' ? (
            <text
              key={i}
              x={shape.x}
              y={shape.y}
              fontSize={
                shape.role === 'zone-label'
                  ? zoneFont(shape.text)
                  : shape.role === 'rack-label'
                    ? base * 1.2
                    : base
              }
              strokeWidth={base * 0.25}
              textAnchor="middle"
              dominantBaseline="central"
              aria-hidden={shape.role === 'feature-label' ? undefined : true}
              className={cn(
                'pointer-events-none fill-foreground stroke-background [paint-order:stroke]',
                shape.role === 'rack-label' && 'font-semibold',
              )}
            >
              {shape.text}
            </text>
          ) : null,
        )}
      </svg>
      <div className="absolute right-3 top-3 flex flex-col gap-1">
        <Button
          variant="outline"
          size="icon"
          aria-label="Zoom in"
          title="Zoom in (+)"
          onClick={() => setView((v) => zoom(v, home, ZOOM_STEP))}
        >
          <Plus size={16} />
        </Button>
        <Button
          variant="outline"
          size="icon"
          aria-label="Zoom out"
          title="Zoom out (-)"
          onClick={() => setView((v) => zoom(v, home, 1 / ZOOM_STEP))}
        >
          <Minus size={16} />
        </Button>
        <Button
          variant="outline"
          size="icon"
          aria-label="Show the whole warehouse"
          title="Show the whole warehouse (0)"
          onClick={() => setView(home)}
        >
          <Maximize size={16} />
        </Button>
      </div>
    </div>
  )
}
