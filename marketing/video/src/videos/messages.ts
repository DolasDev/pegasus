import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23. Leaves out chat photos.
export const messages: WebVideo = {
  id: 'Messages',
  question: 'Who told the driver about the gate code?',
  beats: [
    {
      text: 'In Pegasus Move Manager, every order has its own conversation.',
      sec: 5.5,
      shots: [['ms-thread', 0]],
      rings: [{ mark: ['ms-thread', 'row'], at: 1.6 }],
    },
    {
      text: 'Office and driver write in the same place, on the web and in the driver app.',
      sec: 7,
      shots: [['ms-thread', 0]],
      zoom: 1.5,
      on: { x: 800, y: 270 },
      rings: [{ mark: ['ms-thread', 'code'], at: 1.6 }],
      phone: { shot: 'ms-phone', ring: ['ms-phone', 'code'], ringAt: 2.8 },
    },
    {
      text: "Mention someone, and they're notified.",
      sec: 5.5,
      shots: [
        ['ms-thread', 0],
        ['ms-mention', 1.4],
      ],
      zoom: 1.9,
      on: ['ms-mention', 'list'],
      rings: [{ mark: ['ms-mention', 'list'], at: 2.2 }],
    },
    {
      text: 'Find any conversation by order number or shipper.',
      sec: 5.5,
      shots: [
        ['ms-thread', 0],
        ['ms-search', 1.6],
      ],
      zoom: 1.9,
      on: ['ms-search', 'search'],
      rings: [{ mark: ['ms-search', 'found'], at: 2.6 }],
    },
  ],
  tagline: "The answer is on the order, not in someone's phone.",
}
