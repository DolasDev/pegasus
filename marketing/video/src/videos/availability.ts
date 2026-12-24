import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23. Films view A of the page.
export const availability: WebVideo = {
  id: 'Availability',
  question: "Who's free to load on Friday?",
  beats: [
    {
      text: "Pegasus Move Manager lists your drivers by when they're ready, and where.",
      sec: 6,
      shots: [['av-list', 0]],
      zoom: 1.3,
      on: { x: 500, y: 420 },
      rings: [
        { mark: ['av-list', 'date'], at: 1.6 },
        { mark: ['av-list', 'city'], at: 2.8 },
      ],
    },
    {
      text: 'Pick a zone and a date range, and the list narrows to the drivers who fit.',
      sec: 7,
      shots: [
        ['av-list', 0],
        ['av-narrow', 2.6],
      ],
      rings: [
        { mark: ['av-narrow', 'zone'], at: 1 },
        { mark: ['av-narrow', 'dates'], at: 1.9 },
      ],
    },
    {
      text: 'Each row shows the deliveries the driver still has to make, their equipment, and their rating.',
      sec: 7.5,
      shots: [['av-narrow', 0]],
      zoom: 1.6,
      on: { x: 900, y: 340 },
      rings: [
        { mark: ['av-narrow', 'deliveries'], at: 1.6 },
        { mark: ['av-narrow', 'equipment'], at: 3.2 },
        { mark: ['av-narrow', 'rating'], at: 4.8 },
      ],
    },
    {
      text: 'If you know better, type in your own ready date.',
      sec: 6.5,
      shots: [
        ['av-narrow', 0],
        ['av-edit', 1.8],
        ['av-saved', 4],
      ],
      zoom: 1.7,
      on: { x: 420, y: 340 },
      taps: [{ mark: ['av-narrow', 'cell'], at: 1.4 }],
      rings: [{ mark: ['av-saved', 'cell'], at: 4.4 }],
    },
  ],
  tagline: 'Find the right driver, without calling around.',
}
