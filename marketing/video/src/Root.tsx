import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
import '@fontsource/roboto/700.css'
import { Composition } from 'remotion'
import { DriverApp } from './DriverApp'
import { FPS, TOTAL } from './script'
import { localDispatch } from './videos/local-dispatch'
import { messages } from './videos/messages'
import { services } from './videos/services'
import { labor } from './videos/labor'
import { reporting } from './videos/reporting'
import { automation } from './videos/automation'
import { availability } from './videos/availability'
import { planning } from './videos/planning'
import { operations } from './videos/operations'
import { videoFrames, WebFeature } from './WebVideo'
import localDispatchBoxes from '../public/shots/local-dispatch.json'
import messagesBoxes from '../public/shots/messages.json'
import servicesBoxes from '../public/shots/services.json'
import laborBoxes from '../public/shots/labor.json'
import reportingBoxes from '../public/shots/reporting.json'
import automationBoxes from '../public/shots/automation.json'
import availabilityBoxes from '../public/shots/availability.json'
import planningBoxes from '../public/shots/planning.json'
import operationsBoxes from '../public/shots/operations.json'

const SIZE = { width: 1920, height: 1080, fps: FPS }
const WEB = [
  { video: localDispatch, boxes: localDispatchBoxes },
  { video: messages, boxes: messagesBoxes },
  { video: services, boxes: servicesBoxes },
  { video: labor, boxes: laborBoxes },
  { video: reporting, boxes: reportingBoxes },
  { video: automation, boxes: automationBoxes },
  { video: availability, boxes: availabilityBoxes },
  { video: planning, boxes: planningBoxes },
  { video: operations, boxes: operationsBoxes },
]

export const Root = () => (
  <>
    <Composition id="DriverApp" component={DriverApp} {...SIZE} durationInFrames={TOTAL} />
    {WEB.map((props) => (
      <Composition
        key={props.video.id}
        id={props.video.id}
        component={WebFeature}
        defaultProps={props}
        {...SIZE}
        durationInFrames={videoFrames(props.video)}
      />
    ))}
  </>
)
