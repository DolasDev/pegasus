import { AbsoluteFill, Easing, interpolate, Series, useCurrentFrame } from 'remotion'
import { type Box, Browser, C, Caption, mix, Phone, Ring, s, Shots, Tap, WEB } from './parts'
import { FPS } from './script'
import { Backdrop, Close, Question } from './Shell'

// Plays any web feature video from data: one beat per spoken sentence, each a
// real screenshot with a camera position, highlights and an optional tap.

/** A mark filmed on a screenshot: [shot, mark]. */
type Mark = [shot: string, mark: string]
export type Beat = {
  text: string
  sec: number
  /** The screen's name, shown above the caption. */
  label?: string
  /** Screenshots shown in this beat: [name, seconds into the beat it appears]. */
  shots: Array<[string, number]>
  /** How close the camera gets, and the mark (or point) it centers on. */
  zoom?: number
  on?: Mark | { x: number; y: number }
  /** Seconds into the beat the camera starts to move. */
  move?: number
  rings?: Array<{ mark: Mark; at: number; color?: string }>
  taps?: Array<{ mark: Mark; at: number }>
  /** The driver's phone beside the browser. */
  phone?: { shot: string; ring?: Mark; ringAt?: number }
}
export type WebVideo = {
  id: string
  question: string
  beats: Beat[]
  tagline: string
  /** Small print on the end card. */
  note?: string
}

const QUESTION = 3.5
const CLOSE = 7
export const videoFrames = (v: WebVideo) =>
  s(QUESTION) + v.beats.reduce((n, b) => n + s(b.sec), 0) + s(CLOSE)

const ease = Easing.bezier(0.4, 0, 0.1, 1)
/** 0 to 1 from second `at`. A plain function, so it is safe inside loops. */
const p = (f: number, at: number, dur: number) =>
  interpolate(f, [s(at), s(at + dur)], [0, 1], {
    easing: ease,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  })
type Boxes = Record<string, Record<string, Box>>

const Walk = ({ beats, boxes }: { beats: Beat[]; boxes: Boxes }) => {
  const f = useCurrentFrame()
  const box = ([shot, mark]: Mark): Box => {
    const b = boxes[shot]?.[mark]
    if (!b) throw new Error(`No filmed mark ${shot}/${mark}`)
    return b
  }
  const camera = (b: Beat) => {
    if (!b.on) return { x: WEB.width / 2, y: WEB.height / 2, z: b.zoom ?? 1 }
    if (!Array.isArray(b.on)) return { ...b.on, z: b.zoom ?? 1 }
    const m = box(b.on)
    return { x: m.x + m.width / 2, y: m.y + m.height / 2, z: b.zoom ?? 1 }
  }
  let start = 0
  const starts = beats.map((b) => (start += b.sec) - b.sec)
  const i = beats.findLastIndex((_, n) => f >= s(starts[n]))
  const beat = beats[i]
  const t = f - s(starts[i])
  const from = camera(beats[Math.max(0, i - 1)])
  const to = camera(beat)
  const go = p(t, beat.move ?? 0.2, 1.1)
  // The last screen of the previous beat stays under this one, so cuts dissolve.
  const under = i > 0 ? beats[i - 1].shots.at(-1)! : null
  const list: Array<[string, number]> = [
    ...(under ? [[under[0], 1] as [string, number]] : []),
    ...beat.shots.map(([n, at], k): [string, number] => [
      n,
      k === 0 && i === 0 ? 1 : p(t, at, 0.35),
    ]),
  ].filter(([n], k, all) => all.findIndex((x) => x[0] === n) === k) as Array<[string, number]>
  const out = p(t, beat.sec - 0.35, 0.35)
  const phone = beat.phone
  return (
    <AbsoluteFill>
      <Browser
        x={240}
        y={mix(76, 36, p(f, 0, 0.8))}
        scale={1}
        opacity={p(f, 0, 0.8)}
        zoom={mix(from.z, to.z, go)}
        focus={{ x: mix(from.x, to.x, go), y: mix(from.y, to.y, go) }}
      >
        <Shots list={list} />
        {beat.rings?.map((r) => (
          <Ring
            key={r.mark.join()}
            box={box(r.mark)}
            p={p(t, r.at, 0.4) * (1 - out)}
            pad={5}
            color={r.color}
          />
        ))}
        {beat.taps?.map((x) => (
          <Tap key={x.mark.join()} box={box(x.mark)} at={starts[i] + x.at} />
        ))}
      </Browser>
      {phone ? (
        <Phone
          cx={mix(1760, 1640, p(t, 0.2, 0.7))}
          cy={458}
          scale={0.88}
          opacity={p(t, 0.2, 0.7) * (1 - out)}
        >
          <Shots list={[[phone.shot, 1]]} />
          {phone.ring ? (
            <Ring box={box(phone.ring)} p={p(t, phone.ringAt ?? 1, 0.4)} pad={5} color={C.accent} />
          ) : null}
        </Phone>
      ) : null}
      {beat.label ? (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 896,
            textAlign: 'center',
            fontSize: 28,
            fontWeight: 700,
            letterSpacing: 3,
            textTransform: 'uppercase',
            color: '#93C5FD',
            opacity: beats[i - 1]?.label === beat.label ? 1 : p(t, 0, 0.4),
          }}
        >
          {beat.label}
        </div>
      ) : null}
      <Caption
        lines={beats}
        size={54}
        style={{ left: 160, right: 160, top: beat.label ? 938 : 930, textAlign: 'center' }}
      />
    </AbsoluteFill>
  )
}

export const WebFeature = ({ video, boxes }: { video: WebVideo; boxes: Boxes }) => {
  const walk = video.beats.reduce((n, b) => n + s(b.sec), 0)
  return (
    <Backdrop>
      <Series>
        <Series.Sequence durationInFrames={QUESTION * FPS}>
          <Question text={video.question} />
        </Series.Sequence>
        <Series.Sequence durationInFrames={walk}>
          <Walk beats={video.beats} boxes={boxes} />
        </Series.Sequence>
        <Series.Sequence durationInFrames={CLOSE * FPS}>
          <Close tagline={video.tagline} at={[0.1, 1.2, 3]} note={video.note} />
        </Series.Sequence>
      </Series>
    </Backdrop>
  )
}
