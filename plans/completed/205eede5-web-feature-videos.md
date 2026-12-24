# Web feature videos

**Status:** scripts APPROVED by Steve 2026-12-23. All eight silent cuts built. Reporting and Automation are live on pegasusmovemanager.com (#1093); the six operations ones are kept for follow-ups.

Goal: one short silent captioned video per web module, for prospects. Voice and music postponed (Steve, 2026-12-23).
Viewer: owner or operations manager of a moving company that is not yet a customer.
Same branch, project, invented company (Rivergate) and capture method as the driver app video. No app code changes, no spend.

## Make (8, about 35-45 s each)

1. Driver availability 2. Trip planning 3. Services board 4. Local dispatch
2. Labor crews 6. Messages 7. Reporting 8. Automation

## Hold, with reasons (checked in code 2026-12-23)

- Dispatch: the page is a title and a TODO.
- Quotes, Customers, Moves, Billing, Dashboard: read-only cloud tables showing raw ids; no create button. A MoveManager customer works these in MoveManager.
- AI assistant, customer portal and e-signing, document generation: off in production. Online payments: off everywhere.
- Warehouse map: live, but needs a published map per warehouse and a MoveManager change (Slice 1) that has not landed, so no customer site can show live stock yet.
- Settings, SSO, Developer: setup screens, no buyer message.
- Itinerary: used as a shot inside the Services video, not its own.

## Claim limits

- Local Dispatch is read-only and does not poll: never "assign", "drag", "live". Its design is parked for feedback, so this video may need re-filming.
- Reporting: only 3 datasets read MoveManager (invoiced YTD, new orders YTD, in transit); the other 3 read cloud tables that would be empty for such a customer. Show only the 3.
- Automation: authored with the SDK, sold as a plan, texting needs the customer's RingCentral. Never "build it yourself" or "drag and drop".
- Messages: chat photos merged 2026-12-23, real-file check still owed. Leave out.
- Labor: ratings are given in the driver app; web shows them.

## Build order

Shared shell first (generic scene list per video), then all 8 captures, then 8 renders, then stills review.

## Scripts (each opens on a question on navy, ends on the logo and "Ask us for a demo.")

1. **Driver availability** - "Who's free to load on Friday?" / Pegasus Move Manager lists your drivers by when they're ready, and where. / Pick a zone and a date range, and the list narrows to the drivers who fit. / Each row shows the deliveries the driver still has to make, their equipment, and their rating. / If you know better, type in your own ready date. / Find the right driver, without calling around.
2. **Trip planning** - "Which shipments belong on this truck?" / Every shipment is in one list. Filter by zone, load date, or weight. / Add the ones that fit, and the trip's weight and linehaul add up as you go. / Choose the driver, save it, and the trip has a number. / Then see every pack, load and delivery laid out by day. / Build the whole trip on one screen.
3. **Services board** - "What's packing, loading and delivering this week?" / The Services board has one line for every pack, load and delivery. / See the date, the place, the driver, and whether it's done. / Save the filters you use most, and open to them. / Click any line for the full order. / Or pick a driver and see their week, stop by stop. / One list for the whole operation.
4. **Local dispatch** - "Is every local job covered today?" / The board shows the day's local jobs, grouped by driver. / Jobs with no driver sit in their own column. / If a job is short a helper or a truck, it's marked in red. / When the driver taps Arrived in the app, the time shows on the job. / And the side panel lists the crew and trucks not on a job that day. / See the gaps before the customer does.
5. **Labor crews** - "Need packers in Tulsa tomorrow?" / Keep every labor crew your company uses in one list. / Type a city or ZIP code, and the nearest crews come first. / See how your drivers rated them, and how other companies did. / Open a crew for its packers, phone numbers and service areas. / The right crew, wherever the job is.
6. **Messages** - "Who told the driver about the gate code?" / In Pegasus Move Manager, every order has its own conversation. / Office and driver write in the same place, on the web and in the driver app. / Mention someone, and they're notified. / Find any conversation by order number or shipper. / The answer is on the order, not in someone's phone.
7. **Reporting** - "How's the year going?" / Open the dashboard and see it: invoiced this year, new orders, and what's in transit. / Broken down by type of move. / Move the charts around and resize them to suit how you work. / Publish it for your team, and make it the page you open to. / Your numbers, without building a spreadsheet.
8. **Automation** (on-screen note: "Included with an automation plan. Texting uses your RingCentral account.") - "Did anyone check on that customer?" / Pegasus Move Manager can text your customer after the move and ask how it went. / They answer on their phone. No app, no login. / Each automation is drawn out, so you can see what happens at every step. / And you can look up any order to see where it stands. / The follow-up happens, even on your busiest day.

## Other web surfaces

- Trips and Shipments lists: folded into Trip planning. Activity bell: folded into Messages.
- Integrations: hold; a read-only viewer of technical mappings. Needs a named partner story.
- Crew-leader link: hold; a phone page started from the driver app, so it suits a second driver-app video.
- Help/support: hold; a support channel, not a selling point.

## Build notes (advisor, 2026-12-23)

- After making the shell shared, re-render the driver cut: still 2085 frames and matching stills.
- Render ONE web video fully before the rest. Order: Local dispatch, Messages, Services, Labor, Reporting, Automation, Availability, Trip planning (needs stateful stubs, last).
- Capture guard also fails on "Legacy", "PegII", "undefined". Avoid agency codes 1511/1545/1505/1523/1295 and the AVL haul mode in invented data.
- Reporting: never film the dataset picker (it labels sources "Legacy system").

## Progress

- [x] Shared player and split filming code. Driver video unchanged: 2085 frames, 8 sample frames match.
- [x] 1 of 8, Local dispatch: `marketing/video/out/local-dispatch-silent.mp4` (40 s). APPROVED by Steve 2026-12-23.
- [x] The other seven, built 2026-12-23, awaiting Steve's check. All in `marketing/video/out/`.
- [x] App bug found while filming (staff menu on `/f/`, `/c/`, `/portal/`) and the "Succesfully" typo: fixed in PR #1091, live 2026-12-23. The Automation hold is cleared.
- Steve found some of the short videos sparse (2026-12-23). Combined operations video: `operations-video.md`.
