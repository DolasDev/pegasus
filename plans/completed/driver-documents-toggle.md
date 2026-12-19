# Tenant toggle to turn off the driver app's Documents tab

## Goal

A tenant admin can turn off the shipment screen's Documents ("Docs") tab in the driver
app. The tab stays selectable; when off it shows
"Paperwork has been disabled by your organization." instead of the documents list and upload.

## Decisions (approved 2026-12-18)

- **Default ON (opt-out).** New `operations.driverDocuments: boolean | null`; only an
  explicit `false` turns it off. Unlike every other driver flag (opt-in, fail-closed),
  this one is enabled whenever it is unset, settings can't be read, or the field is missing.
- **UI-only.** The documents API stays as it is: it is shared with office users and can't
  tell a driver caller apart. Older app builds ignore the toggle.
- **To Do "Upload document" action** shows the same message instead of the upload sheet when off.
- **Trip-screen "paperwork submitted" card** (Deliveries tab) is unaffected; it keeps its own
  `driverPaperworkSubmit` setting.

## Changes

### API

- `lib/app-settings.ts`: `driverDocuments` in OperationsSchema; `isDriverDocumentsEnabled`
  = `!== false`. Test in `app-settings.test.ts`.
- `handlers/me.ts` `/me/driver`: `driverDocumentsEnabled`, `true` in the no-user branch and
  when settings are unreadable. Test in `me.test.ts`.

### Tenant web

- `api/queries/app-settings.ts`: `driverDocuments?: boolean | null`.
- New `features/settings/app/DriverDocuments` card ("Driver documents": "Drivers can see and
  upload shipment documents in the mobile app", checkbox reads `!== false`) + test; mounted in
  `routes/settings.app.operations.tsx`. Worded to be distinct from "Driver paperwork".

### Mobile

- `types/longhaul.ts`, `services/tripService.ts` (`?? true`) + test.
- `app/shipment/[orderNum].tsx`: `documentsEnabled` starts `true` and only an explicit
  `false` from `/me/driver` turns it off (no flash, no stuck-off on a failed fetch). When off,
  render the message instead of mounting `DocumentsTab` (no document fetch); `?tab=documents`
  links land on the message.
- `app/(drawer)/todo.tsx`: same gate for the `upload-document` action.
- Update mapping-shape mocks (`TripsContext.test.tsx`, `trip-detail-tabs.test.tsx`, etc.) and
  add shipment-screen and To Do tests for the disabled path.

## Out of scope

- SDK/OpenAPI: `/me/driver` driver flags aren't on those surfaces.

## Verification

- typecheck, lint, and tests for api (with local Postgres), tenant-web, and mobile.

## Release

- API + tenant-web deploy via CI; the mobile part reaches drivers with the next EAS build.
