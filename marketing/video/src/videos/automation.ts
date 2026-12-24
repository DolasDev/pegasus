import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23. Never say "build it yourself" or "drag
// and drop". Do not publish before the /f/ page loses the staff menu.
export const automation: WebVideo = {
  id: 'Automation',
  question: 'Did anyone check on that customer?',
  beats: [
    {
      text: 'Pegasus Move Manager can text your customer after the move and ask how it went.',
      sec: 6.5,
      shots: [['au-diagram', 0]],
      zoom: 1.6,
      on: ['au-diagram', 'text'],
      rings: [{ mark: ['au-diagram', 'text'], at: 1.5 }],
    },
    {
      text: 'They answer on their phone. No app, no login.',
      sec: 6,
      shots: [['au-diagram', 0]],
      zoom: 1.25,
      on: { x: 900, y: 400 },
      phone: { shot: 'au-answered', ring: ['au-answered', 'face'], ringAt: 1.8 },
    },
    {
      text: 'Each automation is drawn out, so you can see what happens at every step.',
      sec: 6.5,
      shots: [['au-diagram', 0]],
      zoom: 1.2,
      on: ['au-diagram', 'all'],
      rings: [
        { mark: ['au-diagram', 'first'], at: 1.4 },
        { mark: ['au-diagram', 'last'], at: 3 },
      ],
    },
    {
      text: 'And you can look up any order to see where it stands.',
      sec: 6.5,
      shots: [
        ['au-list', 0],
        ['au-found', 2.2],
      ],
      zoom: 1.5,
      on: ['au-found', 'key'],
      rings: [
        { mark: ['au-found', 'key'], at: 1.6 },
        { mark: ['au-found', 'row'], at: 3.2 },
      ],
    },
  ],
  tagline: 'The follow-up happens, even on your busiest day.',
  note: 'Included with an automation plan. Texting uses your RingCentral account.',
}
