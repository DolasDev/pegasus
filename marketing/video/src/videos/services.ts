import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23.
export const services: WebVideo = {
  id: 'Services',
  question: "What's packing, loading and delivering this week?",
  beats: [
    {
      text: 'The Services board has one line for every pack, load and delivery.',
      sec: 5.5,
      shots: [['sv-board', 0]],
    },
    {
      text: "See the date, the place, the driver, and whether it's done.",
      sec: 6,
      shots: [['sv-board', 0]],
      rings: [
        { mark: ['sv-board', 'done'], at: 1.5, color: '#059669' },
        { mark: ['sv-board', 'arrived'], at: 3 },
      ],
    },
    {
      text: 'Save the filters you use most, and open to them.',
      sec: 6,
      shots: [
        ['sv-board', 0],
        ['sv-save', 1.9],
      ],
      zoom: 1.5,
      on: ['sv-save', 'dialog'],
      move: 1.9,
      taps: [{ mark: ['sv-board', 'save'], at: 1.4 }],
    },
    {
      text: 'Click any line for the full order.',
      sec: 5.5,
      shots: [
        ['sv-board', 0],
        ['sv-order', 1.8],
      ],
      zoom: 1.4,
      on: { x: 1200, y: 280 },
      move: 1.9,
      taps: [{ mark: ['sv-board', 'row'], at: 1.3 }],
    },
    {
      text: 'Or pick a driver and see their week, stop by stop.',
      sec: 6,
      shots: [
        ['sv-week', 0],
        ['sv-later', 3.2],
      ],
      taps: [{ mark: ['sv-week', 'pick'], at: 1.6 }],
    },
  ],
  tagline: 'One list for the whole operation.',
}
