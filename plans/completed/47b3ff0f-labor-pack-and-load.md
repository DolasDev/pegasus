# Labor on both Pack and Load

**Branch:** `feat/labor-pack-and-load` (worktree `../pegasus-labor-pack-and-load`). One PR: domain helper + mobile + tenant-web + one API test.

**Goal:** a driver (mobile shipment Labor tab) and a crew leader (web crew-link page) can put a laborer on both Pack and Load of an order in one tap.

## Steve's decisions (2026-12-21)

1. A crew leader gets "Pack + Load" only when the driver gave the crew both activities. The 2026-10-28 rule stands: a leader never adds their crew to an activity.
2. Mobile: the shipment's Labor tab only. The trip's Pickups tab does not change.
3. "Both" is a one-shot action, not stored state. Unticking on one activity leaves the other alone.

## Design (client-only: no API, database or SDK change)

- Domain `labor`: a pure helper finds an activity's Pack/Load counterparts (trimmed, case-insensitive code).
- Mobile, per crew on a Pack: "Also use for Load" adds the crew and its ticked packers to the Load. Per person, My Crew included: "Pack + Load". From a Load, the reverse.
- Web, per laborer: "Pack + Load", when the job holds both.
- On both already: an "On both" label. Several Packs or Loads: all the driver owns (web: all the crew was given), labelled "All packs + loads". No counterpart: hidden.
- Each write starts from THAT activity's own current set, so nobody already there is dropped.
- Writes run in sequence with every card locked. On a failure, re-read and name the activity that failed.
- `labor/assign`, `labor/new` and `labor/packer` screens do not change.
- Different drivers owning Pack and Load: the leader gets a link from each, so "Pack + Load" does not appear.

## Checklist

- [x] API test: the job shows both activities, including a Load given after the link was shared. A gap goes back to Steve before any API change.
- [x] Domain helper + tests
- [x] Mobile Labor tab + tests (including partial failure)
- [x] Web crew page + tests (including partial failure)
- [x] Full `npm test`, typecheck, lint, Playwright API specs (browser specs: left to PR CI)
- [x] DECISIONS / PATTERNS check, review, one PR

## Status

- The visibility test passed with no API change.
- While any save is in flight, the web page locks every card (it used to lock only the one being saved).

## Owed after merge

- Look at the crew page and the Labor tab on a real phone: button fit was not checked in a browser.
- Web goes live on deploy. Mobile needs an EAS build (no OTA path).
