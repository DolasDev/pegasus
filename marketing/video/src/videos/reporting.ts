import type { WebVideo } from '../WebVideo'

// Script approved by Steve 2026-12-23. Never show the dataset picker.
export const reporting: WebVideo = {
  id: 'Reporting',
  question: "How's the year going?",
  beats: [
    {
      text: "Open the dashboard and see it: invoiced this year, new orders, and what's in transit.",
      sec: 7.5,
      shots: [['rp-view', 0]],
      rings: [
        { mark: ['rp-view', 'invoiced'], at: 1.4 },
        { mark: ['rp-view', 'orders'], at: 3 },
        { mark: ['rp-view', 'transit'], at: 4.6 },
      ],
    },
    {
      text: 'Broken down by type of move.',
      sec: 4.5,
      shots: [['rp-view', 0]],
      zoom: 1.3,
      on: { x: 600, y: 600 },
    },
    {
      text: 'Move the charts around and resize them to suit how you work.',
      sec: 6.5,
      shots: [
        ['rp-edit', 0],
        ['rp-moved', 2.4],
        ['rp-sized', 4],
      ],
      taps: [
        { mark: ['rp-edit', 'handle'], at: 1.9 },
        { mark: ['rp-moved', 'corner'], at: 3.5 },
      ],
    },
    {
      text: 'Publish it for your team, and make it the page you open to.',
      sec: 7,
      shots: [
        ['rp-sized', 0],
        ['rp-new', 1.8],
        ['rp-default', 4],
      ],
      taps: [
        { mark: ['rp-sized', 'publish'], at: 1.3 },
        { mark: ['rp-new', 'star'], at: 3.5 },
      ],
      rings: [{ mark: ['rp-default', 'star'], at: 4.4 }],
    },
  ],
  tagline: 'Your numbers, without building a spreadsheet.',
}
