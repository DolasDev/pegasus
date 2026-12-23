# Public link pages render without the staff menu

**Branch:** fix/public-pages-no-shell
**Goal:** People who open a survey, crew or customer portal link see only that page, not the staff side menu.

## Problem

`isShellFree` in `apps/tenant-web/src/routes/__root.tsx` lists only `/` and
`/login`. The public routes `/f/$token`, `/c/$token` and `/portal/$token` hang
off the root route with no sign-in, so they render inside `AppShell`: customers
and crew leaders see the staff side menu, and on a phone the page is squeezed
beside it. All three pages already have their own full-screen layout.

## Checklist

- [x] Failing test on `RootLayout`: public link pages have no shell; staff pages keep it
- [x] Exempt `/f/`, `/c/` and `/portal/`
- [x] Correct "Succesfully" (trip saved, and the same typo on filter deleted)
- [x] Check all three pages signed out, at phone size, in a production build
- [x] Typecheck, lint, tenant-web tests

## Out of scope

Any change to the public pages themselves, the API or sign-in.
