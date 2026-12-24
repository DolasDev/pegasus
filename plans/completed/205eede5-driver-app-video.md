# Driver app showcase video (pilot)

**Branch:** `feat/driver-app-video`, own worktree. **Status:** script APPROVED by Steve 2026-12-23; silent cut built, and live on pegasusmovemanager.com (#1093). Voice and music (later steps) postponed by Steve.
**Goal:** one 70-80 s video that makes a prospect want a demo, and a repeatable way to make the next ones.
**Viewer:** owner or operations manager of a moving company that is not yet a customer.
**The one point:** you know where the job stands without calling the driver.

## Decisions

- Goal is new customers, not training (Steve, 2026-12-22).
- Company is 1-2 people, so the Remotion free licence (up to 3 people) applies.
- Avoid human labor: scripts and AI do the work; Steve approves the script and reviews cuts.
- Film the real screens, driven by scripts with invented data. Do not rebuild screens in code.
- No ElevenLabs spend without Steve's OK.

## Script (about 145 spoken words)

| Time    | On screen                                                                                       | Voice                                                                                                                               |
| ------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 0-9 s   | Text on brand navy: "Is the crew there yet?"                                                    | It's eight in the morning, and a customer wants to know if the crew is there yet. So someone in your office starts calling drivers. |
| 9-24 s  | Phone: My Itinerary, today's stops                                                              | With Pegasus Move Manager, your drivers have the day on their phone. Every stop, in order, with the address and the arrival window. |
| 24-36 s | Phone: shipment detail, special instructions                                                    | They open a job and see what dispatch sees. The gate code, the piano in the living room, the elevator booking.                      |
| 36-52 s | Phone: Arrived, then "Arrived 8:04 AM"; cut to the web Local Dispatch board with the same badge | When the crew pulls up, the driver taps Arrived. Now it's on your dispatch board, with the time. No phone call.                     |
| 52-66 s | Web Messages and phone chat, same conversation                                                  | Need to ask something? Message the driver on the job itself. The whole conversation stays with that move.                           |
| 66-76 s | Logo, "Request a demo", pegasusmovemanager.com                                                  | Pegasus Move Manager. Know where every job stands. Ask us for a demo.                                                               |

## Claims checked against origin/main (2026-12-22)

- Itinerary, addresses, arrival windows: `apps/mobile/app/(drawer)/itinerary.tsx`.
- Special instructions, survey remarks: `apps/mobile/app/shipment/[orderNum].tsx`.
- Arrived: always on, today's work only, asks the driver to confirm. So never say "one tap".
- Arrived badge on the web board: `LocalDispatchModule.tsx`. The board does not poll; it loads fresh when opened. Show a cut to the board, never a live update. Never say "instantly".
- Move chat: tenant-web `/messages` and the app; no tenant setting found.

## Leave out

- Trip accept/decline, driver ETA, weights, memos, approvals: off unless a tenant enables them.
- Document scanning "to the office": no document screen found in tenant-web. The desktop app was not checked.
- App store badges or "download now": the app is in closed testing / TestFlight.
- Any time-saved or percentage claim; any real customer name.

## Build steps

- [x] 1. Demo company data: extend the invented Rivergate Moving & Storage set with today's itinerary, one job shared by phone and board, and a chat. Same names, order number and times on both sides. Freeze the clock.
- [x] 2. Phone capture. Reuse the approach in `apps/mobile/store-assets/scripts/capture-screens.mjs`. The existing shots predate the itinerary and the new tabs, so re-shoot. React Native's confirm dialog does nothing on web, so the capture auto-confirms and the video cuts past it.
- [x] 3. Web capture of the board and Messages, from the e2e-mode build with stubs like `local-dispatch-board.spec.ts` and `move-chat.spec.ts`.
- [x] 4. Remotion project in `marketing/video/` with its own lockfile, outside the npm workspaces, so it cannot touch app dependencies or CI.
- [x] 5. Silent cut with captions and timing. **Steve reviews. No spend so far.**
- [ ] 6. With Steve's OK: ElevenLabs Starter, library voice, instrumental music. Retime the picture to the voice.
- [ ] 7. Final 16:9 render. **Steve reviews.** Then decide where to publish.

## Files

New: `marketing/video/**`, demo data and capture scripts there. No app code changes planned; stop and ask if one is needed. Rendered videos stay out of git.

## Risks

- Itinerary and the dispatch board read the legacy MoveManager database. Fine to advertise: new customers currently get MoveManager too (Steve, 2026-12-23).
- AI cannot judge pacing or sound well; Steve's two reviews are the check.
- Publishing on the site: its content policy allows self-hosted video, not third-party embeds, as it stands.

## Resume here (2026-12-23)

- Silent cut rendered: `marketing/video/out/driver-app-silent.mp4` (69.5 s, 1080p, not in git). Steve reviewed it: "good for now". PAUSED at his request 2026-12-23.
- Nothing committed or pushed. `apps/e2e/.env.test` and root `package-lock.json` are provisioning noise: never stage them.
- Known gap: the phone header's bell emoji renders blank in the Linux capture.
- Settled (Steve, 2026-12-23): new customers currently get MoveManager too, so features that read the legacy database are safe to advertise to them. Recheck if that changes.
- Voice and music (step 6) POSTPONED by Steve 2026-12-23. He asked for videos of the web features instead: see `plans/completed/205eede5-web-feature-videos.md` (scripts approved 2026-12-23).
