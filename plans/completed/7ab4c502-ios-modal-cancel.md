# iOS: Cancel on the new-memo modal ignores the tap

Branch: `fix/ios-modal-cancel`
Goal: one tap on Cancel (or Send) closes/sends a memo while the keyboard is up.
Approval: Steve, 2026-12-30: "If you are able to identify it go ahead and fix".

## Cause

`MemoComposeModal` is rendered inside the shipment screen's `<ScrollView>`. That
ScrollView has no `keyboardShouldPersistTaps`, so while the keyboard is up it
claims any tap that is not on a text input, in the responder capture phase
(`ScrollView.js`, `_handleStartShouldSetResponderCapture`), and only dismisses
the keyboard. Responder capture follows the React tree, not the native one, so
it reaches into the Modal. The modal's own ScrollView is already "handled", but
the ancestor captures first.

Two more screens hold a text-input modal inside such a ScrollView: the trip
screen (PaperworkSubmitModal, plus the inline TripResponseCard input) and the
dashboard (ReadyEditorModal). Same cause, same one-line fix.

Read from React Native source, not reproduced on a device.

## Steps

- [x] Write failing assertions: `apps/mobile/__tests__/app/shipment-memos.test.tsx`,
      `trip-detail-tabs.test.tsx`, `src/components/__tests__/Dashboard.snapshot.test.tsx`
- [x] Set `keyboardShouldPersistTaps="handled"` in `apps/mobile/app/shipment/[orderNum].tsx`,
      `app/trip/[id].tsx`, `app/(drawer)/index.tsx`
- [x] Record the trap in `dolas/agents/project/GOTCHAS.md`
- [x] Full mobile tests + root `npm test`, PR, merge queue

## Risks

- `fireEvent.press` skips the responder system, so jest can only assert the prop.
- Tapping empty space on these screens still dismisses the keyboard ("handled").
- No API or web change, so the Playwright suite does not apply.
- Owed: iPhone check and an EAS build; drivers get nothing until a build ships.
