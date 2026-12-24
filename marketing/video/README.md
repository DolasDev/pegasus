# Marketing videos

Product videos made from the **real** Pegasus screens. Scripts drive the actual driver app and office
web app in a browser with invented data, and Remotion (React to video) adds zooms, taps and captions.
Standalone on purpose: its own lockfile, outside the npm workspaces, so it cannot affect the apps or CI.

| File                  | What it is                                                                              |
| --------------------- | --------------------------------------------------------------------------------------- |
| `src/script.ts`       | The approved script and timing                                                          |
| `capture/story.mjs`   | Invented names, addresses and orders. Review with `capture/web/*.mjs` to audit a video. |
| `capture/capture.mjs` | Films the screens into `public/shots` (not committed)                                   |
| `src/DriverApp.tsx`   | The driver video's scenes                                                               |
| `src/videos/*.ts`     | One web feature video each: approved script, camera moves and highlights                |
| `capture/web/*.mjs`   | Films the screens for the matching web video                                            |
| `src/WebVideo.tsx`    | Plays any web video from its data file                                                  |

## Rebuild

From the repo root, build both apps (repeat after any app change):

    (cd apps/mobile && npm run store:export)
    (cd apps/tenant-web && node ../../node_modules/.bin/vite build --mode e2e)

Never deploy an `--mode e2e` build. Then, in `marketing/video`:

    npm install --workspaces=false
    npm run capture
    npm run capture:web                                 # after capture: reuses a phone screen
    npm run stills -- LocalDispatch /tmp/stills 12 24   # single frames, seconds
    npm run sheet -- /tmp/stills /tmp/sheet.png         # those frames on one page
    npm run render                                      # every video, into out/
    npm run render -- Labor Messages                    # just these
    npm run studio                            # scrub it in a browser
    npm run site                                        # website versions, into apps/company-web

pegasusmovemanager.com shows Operations, the driver app, Reporting and Automation. Merging a change to
`apps/company-web` puts it live, and each new version adds its full size to the repo for good.

## Rules

- Every claim must be true of the product with default settings. Opt-in driver features stay off.
- The dispatch board does not refresh itself: cut to it, never show it updating live.
- "Arrived" asks the driver to confirm. That native dialog does not exist in a browser build, so the
  video cuts from the tap to the real "after" screen. Do not say "one tap".
- Automation's survey page was filmed with the staff menu hidden, before the app fix (#1091, live
  2026-12-23). A build from current `main` needs no hiding.
- Operations follows one order across every screen: its data is all in `capture/web/longhaul-week.mjs`.
- Do not call React hooks inside conditional JSX in a scene: stills pass, but the full render crashes.
- Remotion is free for companies of up to 3 people; beyond that it needs a paid licence.
