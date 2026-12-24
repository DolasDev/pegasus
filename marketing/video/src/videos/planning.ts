import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23.
export const planning: WebVideo = {
  id: 'TripPlanning',
  question: 'Which shipments belong on this truck?',
  beats: [
    {
      text: 'Every shipment is in one list. Filter by zone, load date, or weight.',
      sec: 8,
      shots: [
        ['tp-list', 0],
        ['tp-filter', 2.4],
      ],
      zoom: 1.4,
      on: ['tp-filter', 'load'],
      move: 2,
      rings: [
        { mark: ['tp-filter', 'zone'], at: 3 },
        { mark: ['tp-filter', 'load'], at: 4.2 },
        { mark: ['tp-filter', 'weight'], at: 5.4 },
      ],
    },
    {
      text: "Add the ones that fit, and the trip's weight and linehaul add up as you go.",
      sec: 9,
      shots: [
        ['tp-add-0', 0],
        ['tp-add-1', 2],
        ['tp-add-2', 4],
        ['tp-added', 6],
      ],
      zoom: 1.35,
      on: { x: 1100, y: 330 },
      taps: [
        { mark: ['tp-add-0', 'add'], at: 1.6 },
        { mark: ['tp-add-1', 'add'], at: 3.6 },
        { mark: ['tp-add-2', 'add'], at: 5.6 },
      ],
      rings: [
        { mark: ['tp-added', 'weight'], at: 6.4 },
        { mark: ['tp-added', 'linehaul'], at: 7 },
      ],
    },
    {
      text: 'Choose the driver, save it, and the trip has a number.',
      sec: 7,
      shots: [
        ['tp-added', 0],
        ['tp-driver', 1.2],
        ['tp-saved', 3.6],
      ],
      zoom: 1.9,
      on: { x: 1240, y: 260 },
      taps: [{ mark: ['tp-driver', 'save'], at: 3.1 }],
      rings: [
        { mark: ['tp-driver', 'who'], at: 1.6 },
        { mark: ['tp-saved', 'link'], at: 4.2 },
      ],
    },
    {
      text: 'Then see every pack, load and delivery laid out by day.',
      sec: 6.5,
      shots: [
        ['tp-trip', 0],
        ['tp-days', 2.4],
      ],
    },
  ],
  tagline: 'Build the whole trip on one screen.',
}
