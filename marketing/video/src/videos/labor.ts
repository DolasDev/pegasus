import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23. Ratings are given in the driver app; the
// web only shows them.
export const labor: WebVideo = {
  id: 'Labor',
  question: 'Need packers in Tulsa tomorrow?',
  beats: [
    {
      text: 'Keep every labor crew your company uses in one list.',
      sec: 5,
      shots: [['lb-list', 0]],
    },
    {
      text: 'Type a city or ZIP code, and the nearest crews come first.',
      sec: 6.5,
      shots: [
        ['lb-list', 0],
        ['lb-near', 1.6],
      ],
      rings: [
        { mark: ['lb-near', 'search'], at: 1 },
        { mark: ['lb-near', 'miles'], at: 2.8 },
      ],
    },
    {
      text: 'See how your drivers rated them, and how other companies did.',
      sec: 6.5,
      shots: [['lb-near', 0]],
      zoom: 1.9,
      on: ['lb-near', 'company'],
      rings: [
        { mark: ['lb-near', 'company'], at: 1.5 },
        { mark: ['lb-near', 'all'], at: 3.2 },
      ],
    },
    {
      text: 'Open a crew for its packers, phone numbers and service areas.',
      sec: 6.5,
      shots: [
        ['lb-near', 0],
        ['lb-crew', 1.6],
        ['lb-packers', 3.6],
      ],
      zoom: 1.2,
      on: { x: 1100, y: 480 },
      move: 1.7,
      taps: [{ mark: ['lb-near', 'first'], at: 1.1 }],
    },
  ],
  tagline: 'The right crew, wherever the job is.',
}
