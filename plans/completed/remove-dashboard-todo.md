# Remove the "TO DO" card from the mobile driver dashboard

## Goal

Drop the TO DO summary card from the top of the driver Dashboard
(`apps/mobile/app/(drawer)/index.tsx`). Nothing else changes.

## Scope

- Remove the `todoEnabled ? <TouchableOpacity …TO DO…>` block.
- Remove what only it used: `useTasks` / `topTasks` / `formatDay` imports, the
  `top` variable, the `refreshTasks()` call in pull-to-refresh, and the
  `todoCard` / `todoTitle` / `todoEmpty` / `todoRow` / `todoOverdue` styles.

## Out of scope (kept)

- The To Do screen (`app/(drawer)/todo.tsx`), its drawer menu entry,
  `TasksContext`, and `src/utils/tasks.ts` (`topTasks` stays: it has its own unit test).

## Verification

- `npm run typecheck`, `npm run lint`, `npm test` in `apps/mobile`
  (Dashboard snapshot test does not cover the To Do card, so no snapshot update expected).

## Release

- Mobile-only change: users see it only after the next EAS build.
