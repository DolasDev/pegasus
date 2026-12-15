# Trip Gantt activity popup — center on screen

**Type:** fix · **Slug:** trip-gantt-popup-center

## Problem

On the Operations → Trip screen, clicking an activity bar on the Gantt chart opens the
date-edit popover (`ActivityGantt.tsx`). It is anchored to the bar with floating-ui
(`useFloating` + `offset(5)`, no `flip`/`shift`), so for bars low on the page it renders
below the activity and runs partially off screen.

## Change

`apps/tenant-web/src/features/driver-planning/containers/Trip/components/ActivityGantt/ActivityGantt.tsx`

- Stop anchoring the popover to the bar: remove `useFloating`/`offset` and the
  `ref={isSelectedActivity ? refs.setReference : null}` wiring.
- Render the popover in place (NOT portaled — driver-planning styles are scoped under
  `.driver-planning-root`; same pattern as ConfirmDialog) with fixed centering:
  `position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%)`,
  `width: max-content` (`left: 50%` would cap shrink-to-fit at half the viewport), and
  z-index 40 (below ConfirmDialog's 50/51). No
  `max-height`/`overflow`: the date pickers render their calendar inline (not portaled),
  and a scroll container would clip it.
- `PopoverShell` merges a passed `className` with its own instead of replacing it.
- Keep existing open/close behavior ("close"/"save" dismiss; clicking another bar
  switches) and all form content unchanged. No backdrop — current behavior has none.
- Centering styles live in `ActivityGantt.module.css` (a `.centeredPopover` class), not in
  the shared `PopoverShell`.
- Deviation from the approved plan: dropped the `max-height: 90vh` + scroll and the
  `<body>` portal. Both would have broken things (calendar clipped; styles unscoped).

## Tests (TDD)

`ActivityGantt.test.tsx`: clicking an activity renders the popover
`document.body` (with the centering class and no floating-ui inline styles; read-only view still opens nothing.

## Verify

`npm run typecheck` + tenant-web vitest; manual check on a long trip, clicking a bar near
the bottom of the chart.
