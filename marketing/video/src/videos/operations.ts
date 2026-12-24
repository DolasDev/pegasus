import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23. One order, start to finish. The Local
// dispatch board is read-only and does not refresh by itself: never show or say
// "assign", "drag" or "live". Labor ratings are given in the driver app.
const GREEN = '#059669'
export const operations: WebVideo = {
  id: 'Operations',
  question: 'A customer is moving to Nashville this Friday. Is everything covered?',
  beats: [
    {
      label: 'Driver availability',
      text: "Start with the driver. See who's ready by Friday, and where.",
      sec: 6.5,
      shots: [
        ['op-av-list', 0],
        ['op-av-narrow', 2.2],
      ],
      rings: [
        { mark: ['op-av-narrow', 'dates'], at: 2.6 },
        { mark: ['op-av-narrow', 'city'], at: 4 },
      ],
    },
    {
      label: 'Driver availability',
      text: 'Check the deliveries they still have to make, their equipment, and their rating.',
      sec: 6,
      shots: [['op-av-narrow', 0]],
      zoom: 1.2,
      on: { x: 660, y: 330 },
      rings: [
        { mark: ['op-av-narrow', 'deliveries'], at: 1.4 },
        { mark: ['op-av-narrow', 'equipment'], at: 2.7 },
        { mark: ['op-av-narrow', 'rating'], at: 4 },
      ],
    },
    {
      label: 'Trip planning',
      text: "Add the shipments that fit, and the trip's weight and linehaul add up as you go.",
      sec: 8,
      shots: [
        ['op-tp-add-0', 0],
        ['op-tp-add-1', 1.9],
        ['op-tp-add-2', 3.6],
        ['op-tp-added', 5.3],
      ],
      zoom: 1.05,
      on: { x: 745, y: 400 },
      taps: [
        { mark: ['op-tp-add-0', 'add'], at: 1.5 },
        { mark: ['op-tp-add-1', 'add'], at: 3.2 },
        { mark: ['op-tp-add-2', 'add'], at: 4.9 },
      ],
      rings: [
        { mark: ['op-tp-added', 'weight'], at: 5.7 },
        { mark: ['op-tp-added', 'linehaul'], at: 6.2 },
      ],
    },
    {
      label: 'Trip planning',
      text: 'Choose the driver, save it, and the trip has a number.',
      sec: 6,
      shots: [
        ['op-tp-added', 0],
        ['op-tp-driver', 1],
        ['op-tp-saved', 3.2],
      ],
      zoom: 1.9,
      on: { x: 1240, y: 260 },
      taps: [{ mark: ['op-tp-driver', 'save'], at: 2.8 }],
      rings: [
        { mark: ['op-tp-driver', 'who'], at: 1.4 },
        { mark: ['op-tp-saved', 'link'], at: 3.7 },
      ],
    },
    {
      label: 'Services',
      text: 'Every pack, load and delivery is on one board, with its date and driver.',
      sec: 6.5,
      shots: [['op-sv-board', 0]],
      rings: [
        { mark: ['op-sv-board', 'pack'], at: 2.4 },
        { mark: ['op-sv-board', 'load'], at: 3.4 },
      ],
    },
    {
      label: 'Services',
      text: 'Click any line for the full order.',
      sec: 5,
      shots: [
        ['op-sv-board', 0],
        ['op-sv-order', 1.4],
      ],
      zoom: 1.4,
      on: { x: 1200, y: 420 },
      move: 1.5,
      taps: [{ mark: ['op-sv-board', 'load'], at: 1 }],
    },
    {
      label: 'Labor',
      text: 'Need a crew in Nashville? Type the city, and the nearest ones come first.',
      sec: 7,
      shots: [
        ['op-lb-list', 0],
        ['op-lb-near', 2],
      ],
      rings: [
        { mark: ['op-lb-near', 'search'], at: 2.2 },
        { mark: ['op-lb-near', 'first'], at: 3.8 },
      ],
    },
    {
      label: 'Labor',
      text: 'See how your drivers rated them, and how other companies did.',
      sec: 5.5,
      shots: [['op-lb-near', 0]],
      zoom: 1.9,
      on: ['op-lb-near', 'company'],
      rings: [
        { mark: ['op-lb-near', 'company'], at: 1.4 },
        { mark: ['op-lb-near', 'all'], at: 2.9 },
      ],
    },
    {
      label: 'Local dispatch',
      text: "See the day's local jobs by driver, and the ones with no driver yet.",
      sec: 7,
      shots: [['op-ld-board', 0]],
      rings: [{ mark: ['op-ld-board', 'unassigned'], at: 3.4 }],
    },
    {
      label: 'Local dispatch',
      text: "Short a helper or a truck? It's marked in red.",
      sec: 5.5,
      shots: [['op-ld-board', 0]],
      zoom: 2.1,
      on: ['op-ld-board', 'shortCard'],
      rings: [{ mark: ['op-ld-board', 'short'], at: 1.5, color: '#DC2626' }],
    },
    {
      label: 'Local dispatch',
      text: 'When the driver taps Arrived in the app, the time shows on the job.',
      sec: 7,
      shots: [['op-ld-board', 0]],
      zoom: 2.1,
      on: ['op-ld-board', 'arrivedCard'],
      rings: [{ mark: ['op-ld-board', 'arrived'], at: 3, color: GREEN }],
      phone: { shot: 'op-phone-arrived', ring: ['op-phone-arrived', 'stamp'], ringAt: 1.4 },
    },
    {
      label: 'Messages',
      text: 'And when the driver needs the gate code, the answer is right on the order.',
      sec: 7,
      shots: [['op-ms-thread', 0]],
      zoom: 1.5,
      on: { x: 760, y: 340 },
      rings: [{ mark: ['op-ms-thread', 'code'], at: 1.8 }],
      phone: { shot: 'op-phone-chat', ring: ['op-phone-chat', 'code'], ringAt: 3 },
    },
  ],
  tagline: 'Your whole operation, in one place.',
}
