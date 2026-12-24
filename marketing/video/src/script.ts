// The approved script (Steve, 2026-12-23), one entry per spoken sentence.
// Seconds are placeholders for the silent cut; retime to the voice once recorded.
export const FPS = 30
export type Line = { text: string; sec: number }
export const SCENES = {
  problem: [
    {
      text: "It's eight in the morning, and a customer wants to know if the crew is there yet.",
      sec: 5.5,
    },
    { text: 'So someone in your office starts calling drivers.', sec: 3.5 },
  ],
  itinerary: [
    { text: 'With Pegasus Move Manager, your drivers have the day on their phone.', sec: 5.5 },
    { text: 'Every stop, in order, with the address and the arrival window.', sec: 6 },
  ],
  job: [
    { text: 'They open a job and see what dispatch sees.', sec: 4 },
    { text: 'The gate code, the piano in the living room, the elevator booking.', sec: 7 },
  ],
  arrived: [
    { text: 'When the crew pulls up, the driver taps Arrived.', sec: 6 },
    { text: "Now it's on your dispatch board, with the time.", sec: 6 },
    { text: 'No phone call.', sec: 3 },
  ],
  chat: [
    { text: 'Need to ask something? Message the driver on the job itself.', sec: 7 },
    { text: 'The whole conversation stays with that move.', sec: 6 },
  ],
  close: [
    { text: 'Pegasus Move Manager.', sec: 2.5 },
    { text: 'Know where every job stands.', sec: 3 },
    { text: 'Ask us for a demo.', sec: 4.5 },
  ],
} satisfies Record<string, Line[]>
export const frames = (lines: Line[]) => Math.round(lines.reduce((n, l) => n + l.sec, 0) * FPS)
export const TOTAL = Object.values(SCENES).reduce((n, l) => n + frames(l), 0)
