# Driver Account screen (mobile)

Branch: `feat/driver-account`. Goal: a driver-only Account screen showing current balance and
pending balance.

## Context

- No API change: `getDriverMetrics()` (`GET /api/v1/me/driver/metrics`) already returns
  `financials.runningBalance` and `financials.pendingSettlement { total, count }`.
- The app navigates by drawer (no bottom tabs), so "tab" = a drawer entry between My Trips and Messages.
- Hidden from, and redirected for, Operations-only users, same as My Trips.
- Current and pending overlap (the running balance already adds this month's settlements), so the
  screen never shows a sum of the two and carries a note: "Pending settlements may already be
  included in your current balance."
- **Deferred (Steve, 2026-12-01):** the "Request Payment / Coming Soon" stub is left out because a
  visible placeholder could hold up App Store review (guideline 2.1). Steve will circle back. Before
  it goes live, decide which figure a driver can draw against.
- Reloads on focus (drawer screens stay mounted); a failed refresh replaces the balances with the
  error screen, as on the Dashboard.
- Dashboard tiles unchanged.

## Checklist (tests first)

- [x] `apps/mobile/__tests__/app/(drawer)/account.test.tsx`: loading; not linked; failure + Retry;
      both figures; financials null -> dash + Unavailable; runningBalance null; pull to refresh;
      overlap note; no request-payment placeholder
- [x] `apps/mobile/app/(drawer)/account.tsx`
- [x] `apps/mobile/src/components/__tests__/DrawerContent.test.tsx`: driver sees Account and it
      navigates; Operations-only does not; row count 4 -> 5
- [x] `apps/mobile/src/components/DrawerContent.tsx`
- [x] `apps/mobile/__tests__/app/(drawer)/layout.test.tsx`: Operations-only on account -> /labor
- [x] `apps/mobile/app/(drawer)/_layout.tsx`: screen + `onDriverScreen`
- [x] `apps/mobile/README.md`: Account entry
- [x] Gate: mobile jest, typecheck, lint; root `npm test`. Playwright N/A: no mobile specs, no API change.

## Risks

- Drivers may add current + pending (overlap above).
- Reaches drivers only with a new store build (not part of this work).
