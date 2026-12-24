import type { CSSProperties, ReactNode } from 'react'
import { Easing, Img, interpolate, staticFile, useCurrentFrame } from 'remotion'
import { FPS, type Line } from './script'

export const C = {
  navy: '#0F172A',
  deep: '#020817',
  soft: '#1E293B',
  accent: '#3B82F6',
  ink: '#F8FAFC',
  muted: '#94A3B8',
  green: '#34D399',
}
export const s = (sec: number) => Math.round(sec * FPS)
const ease = Easing.bezier(0.4, 0, 0.1, 1)
/** 0 to 1 across [from, from + dur] seconds. */
export const useP = (from: number, dur = 0.7) =>
  interpolate(useCurrentFrame(), [s(from), s(from + dur)], [0, 1], {
    easing: ease,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  })
export const mix = (a: number, b: number, p: number) => a + (b - a) * p

export type Box = { x: number; y: number; width: number; height: number }
export const PHONE = { width: 432, height: 936 }
export const WEB = { width: 1440, height: 810 }

/** The current sentence. Each fades in as it would be spoken. */
export const Caption = ({
  lines,
  style,
  size = 60,
}: {
  lines: Line[]
  style: CSSProperties
  size?: number
}) => {
  const f = useCurrentFrame()
  let start = 0
  return (
    <div style={{ position: 'absolute', ...style }}>
      {lines.map((l, i) => {
        const a = start
        start += s(l.sec)
        if (f < a || f >= start) return null
        const last = i === lines.length - 1
        const o = interpolate(
          f,
          last ? [a, a + 9] : [a, a + 9, start - 7, start],
          last ? [0, 1] : [0, 1, 1, 0],
          { extrapolateRight: 'clamp' },
        )
        return (
          <div
            key={l.text}
            style={{
              opacity: o,
              fontSize: size,
              lineHeight: 1.2,
              fontWeight: 500,
              color: C.ink,
              textWrap: 'balance',
            }}
          >
            {l.text}
          </div>
        )
      })}
    </div>
  )
}

const Shot = ({ name, opacity = 1 }: { name: string; opacity?: number }) => (
  <Img
    src={staticFile(`shots/${name}.png`)}
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity }}
  />
)
/** Real screenshots stacked; each later one covers the earlier at its opacity. */
export const Shots = ({ list }: { list: Array<[string, number]> }) => (
  <>{list.map(([n, o]) => (o > 0 ? <Shot key={n} name={n} opacity={o} /> : null))}</>
)

export const Ring = ({
  box,
  p,
  color = C.accent,
  pad = 8,
}: {
  box: Box
  p: number
  color?: string
  pad?: number
}) => (
  <div
    style={{
      position: 'absolute',
      left: box.x - pad,
      top: box.y - pad,
      width: box.width + pad * 2,
      height: box.height + pad * 2,
      borderRadius: 12,
      border: `3px solid ${color}`,
      opacity: p,
      transform: `scale(${mix(1.12, 1, p)})`,
      boxSizing: 'border-box',
    }}
  />
)
export const Tap = ({ box, at }: { box: Box; at: number }) => {
  const show = useP(at - 0.5, 0.3)
  const press = useP(at, 0.45)
  return (
    <div
      style={{
        position: 'absolute',
        left: box.x + box.width / 2 - 24,
        top: box.y + box.height / 2 - 24,
        width: 48,
        height: 48,
        borderRadius: 24,
        background: 'rgba(59,130,246,.35)',
        border: `2px solid ${C.accent}`,
        boxSizing: 'border-box',
        opacity: show * (1 - press),
        transform: `scale(${mix(1, 1.7, press)})`,
      }}
    />
  )
}

/** A phone whose screen point (fx, fy) sits at stage point (cx, cy). */
export const Phone = ({
  cx,
  cy,
  fx = 216,
  fy = 468,
  scale,
  children,
  opacity = 1,
}: {
  cx: number
  cy: number
  fx?: number
  fy?: number
  scale: number
  children: ReactNode
  opacity?: number
}) => (
  <div
    style={{
      position: 'absolute',
      left: cx - fx * scale,
      top: cy - fy * scale,
      width: PHONE.width,
      height: PHONE.height,
      transform: `scale(${scale})`,
      transformOrigin: '0 0',
      opacity,
    }}
  >
    <div
      style={{
        position: 'absolute',
        inset: -11,
        borderRadius: 50,
        background: '#0b1120',
        border: '2px solid #475569',
        boxShadow: '0 30px 70px rgba(0,0,0,.5)',
      }}
    />
    <div
      style={{
        position: 'absolute',
        inset: 0,
        borderRadius: 38,
        overflow: 'hidden',
        background: C.navy,
      }}
    >
      {children}
    </div>
  </div>
)

/** A browser window; the view zooms inside it so the frame never moves. */
export const Browser = ({
  x,
  y,
  scale,
  zoom = 1,
  focus = { x: 720, y: 405 },
  children,
  opacity = 1,
}: {
  x: number
  y: number
  scale: number
  zoom?: number
  focus?: { x: number; y: number }
  children: ReactNode
  opacity?: number
}) => {
  const clamp = (v: number, full: number) => Math.min(0, Math.max(full - full * zoom, v))
  const tx = clamp(WEB.width / 2 - focus.x * zoom, WEB.width)
  const ty = clamp(WEB.height / 2 - focus.y * zoom, WEB.height)
  return (
    <div
      style={{
        position: 'absolute',
        left: x,
        top: y,
        width: WEB.width,
        transform: `scale(${scale})`,
        transformOrigin: '0 0',
        borderRadius: 14,
        overflow: 'hidden',
        boxShadow: '0 30px 70px rgba(0,0,0,.5)',
        opacity,
      }}
    >
      <div
        style={{
          height: 34,
          background: '#CBD5E1',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          paddingLeft: 16,
        }}
      >
        {[0, 1, 2].map((i) => (
          <div key={i} style={{ width: 11, height: 11, borderRadius: 6, background: '#94A3B8' }} />
        ))}
      </div>
      <div
        style={{ position: 'relative', height: WEB.height, overflow: 'hidden', background: '#fff' }}
      >
        <div
          style={{
            position: 'absolute',
            width: WEB.width,
            height: WEB.height,
            transform: `translate(${tx}px,${ty}px) scale(${zoom})`,
            transformOrigin: '0 0',
          }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
