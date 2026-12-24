import { AbsoluteFill, Series } from 'remotion'
import boxes from '../public/shots/boxes.json'
import { type Box, Browser, Caption, mix, Phone, Ring, Shots, Tap, useP } from './parts'
import { frames, SCENES } from './script'
import { Backdrop, Close, Question } from './Shell'

/** Grow a value's box upward so the highlight includes its field label. */
const withLabel = (b: Box): Box => ({ ...b, y: b.y - 24, height: b.height + 24 })
const LEFT = { left: 120, top: 400, width: 780 }

const Problem = () => <Question text="Is the crew there yet?" lines={SCENES.problem} />

const Itinerary = () => {
  const inn = useP(0, 0.8)
  const z = useP(5.3, 1.1)
  const pan = useP(7.4, 2.6)
  return (
    <AbsoluteFill>
      <Phone
        cx={1400}
        cy={mix(640, 540, inn)}
        opacity={inn}
        scale={mix(1.05, 1.75, z)}
        fy={mix(468, mix(280, 500, pan), z)}
      >
        <Shots list={[['phone-itinerary', 1]]} />
      </Phone>
      <Caption lines={SCENES.itinerary} style={LEFT} />
    </AbsoluteFill>
  )
}

const Job = () => {
  const back = useP(0, 0.7)
  const opened = useP(1.7, 0.35)
  const down = useP(3.4, 0.6)
  const b = boxes['phone-shipment-notes']
  const zoom = useP(4, 0.9)
  return (
    <AbsoluteFill>
      <Phone
        cx={1400}
        cy={540}
        scale={mix(mix(1.75, 1.3, back), 1.8, zoom)}
        fy={mix(mix(500, 400, back), b.notes.y + 60, zoom)}
      >
        <Shots
          list={[
            ['phone-itinerary', 1],
            ['phone-shipment-top', opened],
            ['phone-shipment-notes', down],
          ]}
        />
        <Tap box={boxes['phone-itinerary'].row} at={1.4} />
        <Ring pad={6} box={withLabel(b.notes)} p={useP(4.9, 0.4)} />
        <Ring pad={6} box={withLabel(b.survey)} p={useP(6.3, 0.4)} />
      </Phone>
      <Caption lines={SCENES.job} style={LEFT} />
    </AbsoluteFill>
  )
}

const Arrived = () => {
  const phone = boxes['phone-itinerary']
  const card = boxes['web-board'].card
  const zoom = useP(0.3, 1)
  const after = useP(3.4, 0.25)
  const cut = useP(5.7, 0.6)
  const inBoard = useP(7.4, 1.2)
  // Hooks stay up here: the phone and board below mount and unmount mid-scene.
  const stampRing = useP(3.8, 0.4)
  const badgeRing = useP(8.5, 0.4)
  return (
    <AbsoluteFill>
      {cut < 1 ? (
        <Phone
          cx={1400}
          cy={540}
          opacity={1 - cut}
          scale={mix(1.3, 1.9, zoom)}
          fy={mix(400, phone.arrived.y, zoom)}
        >
          <Shots
            list={[
              ['phone-itinerary', 1],
              ['phone-arrived', after],
            ]}
          />
          <Tap box={phone.arrived} at={2.8} />
          <Ring box={boxes['phone-arrived'].stamp} p={stampRing} pad={5} />
        </Phone>
      ) : null}
      {cut > 0 ? (
        <Browser
          x={240}
          y={36}
          scale={1}
          opacity={cut}
          zoom={mix(1, 2, inBoard)}
          focus={{ x: mix(720, card.x + 338, inBoard), y: mix(405, card.y + 60, inBoard) }}
        >
          <Shots list={[['web-board', 1]]} />
          <Ring box={boxes['web-board'].badge} p={badgeRing} color="#059669" pad={5} />
        </Browser>
      ) : null}
      {cut < 0.5 ? <Caption lines={SCENES.arrived.slice(0, 1)} style={LEFT} /> : null}
      {cut >= 0.5 ? (
        <Caption
          lines={[{ text: '', sec: 6 }, ...SCENES.arrived.slice(1)]}
          size={54}
          style={{ left: 240, right: 240, top: 930, textAlign: 'center' }}
        />
      ) : null}
    </AbsoluteFill>
  )
}

const Chat = () => {
  const inn = useP(0, 0.7)
  const m = [1, useP(2.6, 0.3), useP(4.8, 0.3), useP(7, 0.3)]
  const list = (app: string) => m.map((o, i) => [`${app}-chat-${i + 1}`, o] as [string, number])
  return (
    <AbsoluteFill>
      <Browser x={70} y={60} scale={0.87} opacity={inn} zoom={1.63} focus={{ x: 1000, y: 250 }}>
        <Shots list={list('web')} />
      </Browser>
      <Phone cx={1620} cy={540} scale={1.05} opacity={inn}>
        <Shots list={list('phone')} />
      </Phone>
      <Caption lines={SCENES.chat} size={52} style={{ left: 90, top: 880, width: 1210 }} />
    </AbsoluteFill>
  )
}

const End = () => <Close tagline="Know where every job stands." at={[0.1, 2.5, 5.5]} />

const ORDER = [
  ['problem', Problem],
  ['itinerary', Itinerary],
  ['job', Job],
  ['arrived', Arrived],
  ['chat', Chat],
  ['close', End],
] as const

export const DriverApp = () => (
  <Backdrop>
    <Series>
      {ORDER.map(([key, Scene]) => (
        <Series.Sequence key={key} durationInFrames={frames(SCENES[key])}>
          <Scene />
        </Series.Sequence>
      ))}
    </Series>
  </Backdrop>
)
