import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { Adoption } from '@/api/portal'

// ---------------------------------------------------------------------------
// Adopt a signature: TYPED (the name, shown in the same OFL script font the
// signed copy uses) or DRAWN (finger or mouse). A drawing is sent as vector
// strokes, points normalised to 0..1 of the pad, never as an image: the
// renderer redraws them in the signed PDF (apps/api document-render/stamp).
// ---------------------------------------------------------------------------

/** Same font file the renderer embeds (public/fonts, OFL; see its LICENSE). */
export const SCRIPT_FONT_FACE = `@font-face { font-family: 'Pegasus Signature'; src: url('/fonts/GreatVibes-Regular.ttf') format('truetype'); font-display: swap; }`
export const SCRIPT_FONT = "'Pegasus Signature', cursive"

const PAD_ASPECT = 3.5
const MAX_POINTS = 2000
const MAX_STROKES = 60

export function SignaturePreview({
  adoption,
  className,
}: {
  adoption: Adoption
  className?: string
}) {
  if (adoption.method === 'typed') {
    return (
      <span className={className} style={{ fontFamily: SCRIPT_FONT, color: '#0b2a6f' }}>
        {adoption.name}
      </span>
    )
  }
  const path = adoption.strokes
    .map((s) =>
      s
        .map(
          ([x, y], i) =>
            `${i === 0 ? 'M' : 'L'}${(x * adoption.aspect * 100).toFixed(1)} ${(y * 100).toFixed(1)}`,
        )
        .join(' '),
    )
    .join(' ')
  return (
    <svg
      viewBox={`0 0 ${adoption.aspect * 100} 100`}
      className={className}
      preserveAspectRatio="xMinYMid meet"
      role="img"
      aria-label="Your drawn signature"
    >
      <path
        d={path}
        fill="none"
        stroke="#0b2a6f"
        strokeWidth={4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function DrawPad({ onChange }: { onChange: (a: Adoption | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const strokes = useRef<[number, number][][]>([])
  const drawing = useRef(false)
  const [count, setCount] = useState(0)

  const points = () => strokes.current.reduce((n, s) => n + s.length, 0)

  const redraw = () => {
    const c = canvas.current
    const ctx = c?.getContext('2d')
    if (!c || !ctx) return
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.strokeStyle = '#0b2a6f'
    ctx.lineWidth = Math.max(2, c.height * 0.03)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const s of strokes.current) {
      ctx.beginPath()
      s.forEach(([x, y], i) =>
        i === 0 ? ctx.moveTo(x * c.width, y * c.height) : ctx.lineTo(x * c.width, y * c.height),
      )
      if (s.length === 1) ctx.lineTo(s[0]![0] * c.width + 0.5, s[0]![1] * c.height)
      ctx.stroke()
    }
  }

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const ratio = globalThis.devicePixelRatio || 1
    c.width = c.clientWidth * ratio
    c.height = c.clientHeight * ratio
    redraw()
  }, [])

  const at = (e: PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)]
  }

  const publish = () => {
    setCount(strokes.current.length)
    onChange(
      strokes.current.length > 0
        ? { method: 'drawn', aspect: PAD_ASPECT, strokes: strokes.current.map((s) => [...s]) }
        : null,
    )
  }

  return (
    <div className="space-y-2">
      <canvas
        ref={canvas}
        className="w-full touch-none rounded-md border bg-white"
        style={{ aspectRatio: `${PAD_ASPECT}` }}
        aria-label="Draw your signature"
        onPointerDown={(e) => {
          if (points() >= MAX_POINTS || strokes.current.length >= MAX_STROKES) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drawing.current = true
          strokes.current.push([at(e)])
          redraw()
        }}
        onPointerMove={(e) => {
          if (!drawing.current || points() >= MAX_POINTS) return
          strokes.current.at(-1)!.push(at(e))
          redraw()
        }}
        onPointerUp={() => {
          if (!drawing.current) return
          drawing.current = false
          publish()
        }}
      />
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>Draw with your finger or mouse.</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={count === 0}
          onClick={() => {
            strokes.current = []
            redraw()
            publish()
          }}
        >
          Clear
        </Button>
      </div>
    </div>
  )
}

export function SignatureAdopt({
  defaultName,
  onChange,
}: {
  defaultName: string
  onChange: (a: Adoption | null) => void
}) {
  const [mode, setMode] = useState<'typed' | 'drawn'>('typed')
  const [name, setName] = useState(defaultName)
  const [drawn, setDrawn] = useState<Adoption | null>(null)

  useEffect(() => {
    const typed = name.trim()
      ? ({ method: 'typed', name: name.trim().slice(0, 100) } as const)
      : null
    onChange(mode === 'typed' ? typed : drawn)
    // report on input changes only
  }, [mode, name, drawn])

  return (
    <div className="space-y-3">
      <style>{SCRIPT_FONT_FACE}</style>
      <Tabs value={mode} onValueChange={(v) => setMode(v as 'typed' | 'drawn')}>
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="typed">Type</TabsTrigger>
          <TabsTrigger value="drawn">Draw</TabsTrigger>
        </TabsList>
        <TabsContent value="typed" className="space-y-2">
          <Label htmlFor="esign-name">Your full name</Label>
          <Input
            id="esign-name"
            value={name}
            maxLength={100}
            autoComplete="name"
            onChange={(e) => setName(e.target.value)}
          />
          {name.trim() && (
            <div className="rounded-md border bg-white px-3 py-2 text-3xl">
              <SignaturePreview adoption={{ method: 'typed', name: name.trim() }} />
            </div>
          )}
        </TabsContent>
        <TabsContent value="drawn">
          <DrawPad onChange={setDrawn} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
