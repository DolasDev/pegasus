import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23. The board is read-only and does not
// refresh by itself: never show or say "assign", "drag" or "live".
export const localDispatch: WebVideo = {
  id: 'LocalDispatch',
  question: 'Is every local job covered today?',
  beats: [
    {
      text: "The board shows the day's local jobs, grouped by driver.",
      sec: 5.5,
      shots: [['ld-board', 0]],
    },
    {
      text: 'Jobs with no driver sit in their own column.',
      sec: 5,
      shots: [['ld-board', 0]],
      zoom: 1.7,
      on: ['ld-board', 'unassigned'],
      rings: [{ mark: ['ld-board', 'unassigned'], at: 1.3 }],
    },
    {
      text: "If a job is short a helper or a truck, it's marked in red.",
      sec: 6,
      shots: [['ld-board', 0]],
      zoom: 2.1,
      on: ['ld-board', 'shortCard'],
      rings: [{ mark: ['ld-board', 'short'], at: 1.6, color: '#DC2626' }],
    },
    {
      text: 'When the driver taps Arrived in the app, the time shows on the job.',
      sec: 7,
      shots: [['ld-board', 0]],
      zoom: 2.1,
      on: ['ld-board', 'arrivedCard'],
      rings: [{ mark: ['ld-board', 'arrived'], at: 3, color: '#059669' }],
      phone: { shot: 'phone-arrived', ring: ['phone-arrived', 'stamp'], ringAt: 1.4 },
    },
    {
      text: 'And the side panel lists the crew and trucks not on a job that day.',
      sec: 6,
      shots: [
        ['ld-board', 0],
        ['ld-pool', 2.8],
      ],
      zoom: 1.7,
      on: ['ld-pool', 'pool'],
      rings: [{ mark: ['ld-pool', 'pool'], at: 1.4 }],
    },
  ],
  tagline: 'See the gaps before the customer does.',
}
