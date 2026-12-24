import { type ReactNode, useEffect, useState } from 'react'
import { AbsoluteFill, continueRender, delayRender, Img, staticFile } from 'remotion'
import { C, Caption, mix, useP } from './parts'
import type { Line } from './script'

/** The navy stage every video plays on. Holds the first frame until Roboto loads. */
export const Backdrop = ({ children }: { children: ReactNode }) => {
  const [wait] = useState(() => delayRender('Loading Roboto'))
  useEffect(() => {
    Promise.all([400, 500, 700].map((w) => document.fonts.load(`${w} 40px Roboto`))).then(() =>
      continueRender(wait),
    )
  }, [wait])
  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(circle at 70% 40%, ${C.soft}, ${C.navy} 60%, ${C.deep})`,
        fontFamily: 'Roboto',
      }}
    >
      {children}
    </AbsoluteFill>
  )
}

/** The opening question on navy, with optional sentences under it. */
export const Question = ({ text, lines = [] }: { text: string; lines?: Line[] }) => {
  const q = useP(0.2, 0.8)
  return (
    <AbsoluteFill>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          padding: '0 160px',
          textWrap: 'balance',
          top: lines.length ? 350 : 400,
          textAlign: 'center',
          fontSize: 128,
          fontWeight: 700,
          color: C.ink,
          opacity: q,
          transform: `translateY(${mix(24, 0, q)}px)`,
        }}
      >
        {text}
      </div>
      <Caption
        lines={lines}
        size={48}
        style={{ left: 360, right: 360, top: 640, textAlign: 'center' }}
      />
    </AbsoluteFill>
  )
}

/** The end card. `at` = seconds when the name, tagline and call to action appear. */
export const Close = ({
  tagline,
  at,
  note,
}: {
  tagline: string
  at: [number, number, number]
  note?: string
}) => {
  const [a, b, c] = [useP(at[0]), useP(at[1]), useP(at[2])]
  return (
    <AbsoluteFill
      style={{ alignItems: 'center', justifyContent: 'center', textAlign: 'center', color: C.ink }}
    >
      <Img src={staticFile('logo-mark-light.png')} style={{ height: 170, opacity: a }} />
      <div style={{ fontSize: 96, fontWeight: 700, marginTop: 36, opacity: a }}>
        Pegasus Move Manager
      </div>
      <div style={{ fontSize: 52, marginTop: 20, color: '#CBD5E1', opacity: b }}>{tagline}</div>
      <div
        style={{
          marginTop: 70,
          opacity: c,
          display: 'flex',
          alignItems: 'center',
          gap: 36,
          fontSize: 44,
        }}
      >
        <span
          style={{
            background: C.accent,
            borderRadius: 14,
            padding: '20px 40px',
            fontWeight: 700,
            color: '#fff',
          }}
        >
          Request a demo
        </span>
        <span>pegasusmovemanager.com</span>
      </div>
      {note ? (
        <div style={{ position: 'absolute', bottom: 60, fontSize: 30, color: C.muted, opacity: c }}>
          {note}
        </div>
      ) : null}
    </AbsoluteFill>
  )
}
