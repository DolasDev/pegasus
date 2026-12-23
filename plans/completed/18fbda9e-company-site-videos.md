# Company site: product videos

**Branch:** feat/company-site-videos
**Status:** built and approved by Steve 2026-12-23 ("ship it")

## Goal

Put the product videos on pegasusmovemanager.com so prospects can see the product, not only read about it.

## Scope (`apps/company-web` only, no infra change)

- [x] Operations video (87.5 s) directly under the hero; "See the platform" jumps to it.
- [x] Driver app video in its own section below the platform cards.
- [x] Reporting and Automation videos beside each other, with "Watch" links on their cards.
- [x] Web-sized mp4s (H.264, CRF 27, faststart, no audio) and poster images in `assets/`.

The six short operations videos stay off the page: the Operations video covers them.

## Constraints

- The enforced CSP allows no JavaScript and no inline styles. Use the native `<video controls>`; `media-src` falls back to `default-src 'self'`.
- `preload="none"`: nothing downloads until play.
- No `playsinline`, so iPhones play full screen.
- Copy follows the claim limits in `web-feature-videos.md` (video branch).
- Merging to main deploys the site. Do not push or open a PR until Steve approves the screenshots.

## Verification

- Serve locally with the exact CSP from `company-site-stack.ts` and Range support.
- No CSP violations, no video requests before a click, plays on click, seeking works.
- Screenshots at desktop and phone width, light and dark.

## Follow-ups (not in this pass)

- A demo request form instead of an email link.
- Phone-shaped videos, if captions are too small.
