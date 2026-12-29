# Chat files: send pictures and files in chat, from web and the driver app

**Branch:** Phase 1 (API + web) was `feat/chat-files`, merged as #1090. Phase 2 (driver app) was `feat/chat-files-mobile`, merged as #1097.
**Goal:** users can attach photos and files to messages in move rooms and driver (Dispatch) rooms.
**Approved:** Steve, 2026-12-22 ("go with your recommendations").
**Status:** Phase 1 live on staging and prod since 2026-12-23 (#1090). Real files checked on prod by Steve, 2026-12-25. Phase 2 code merged
2026-12-25 (#1097); store build and phone check owed.

## Resume here

**Where:** worktree `/home/steve/repos/pegasus-chat-files-mobile`, branch `feat/chat-files-mobile`, last commit `6baa5244`
(feat(mobile): take the location out of photos sent in chat), Postgres port 5482. That branch is squash-merged as
`82392f62` and gone from origin, so new work needs a fresh worktree off `origin/main`. The Phase 1 worktree is torn down.

**Status:** all code is on `main`. Jest, typecheck, lint and CI passed. Nothing has run on a phone, and no store build
contains this yet, so drivers don't have it.

**Privacy page:** the chat wording went live with #1101 on 2026-12-28. Steve approved the Labor and Help wording
(sections 3.8 and 3.9) on 2026-12-29; it is on branch `docs/labor-help-privacy`. Merging needs his go and puts the page
live, so set both dates to the day it merges (the draft says December 29, 2026).

**Next action, once that is merged:** check the store privacy forms against the page, then a store build with the
"Mobile release" workflow (`.github/workflows/mobile-release.yml`, manual dispatch), then the phone check. A release goes
to testers' phones: get Steve's go first.

**Privacy follow-ups:**

- A note to customer companies about both updates is suggested, because section 12 promises notice of material changes.
- The page says people can ask us to correct or delete their details in a shared crew record. Neither the app nor the
  Labor API can delete a shared `Crew`, so a request means manual database work.
- AI triage of help requests is on only in staging. Add it to the page before turning it on in production.

**Uncommitted work:** `apps/e2e/.env.test` in each worktree, which is that worktree's own Postgres port and is never
committed.

**In flight:** nothing. For `82392f62`, Deploy (run 51700460531) and CI (run 51700460535) both succeeded.

**Phone check owed** (real iPhone and Android, new store build):

1. Take photo asks for the camera once, and the photo arrives with a thumbnail.
2. Photo library: an iPhone HEIC and an Android HEIC both arrive as JPEG with a thumbnail. If one arrives as a file with
   no thumbnail, conversion failed and `expo-image-manipulator` is needed (a new dependency: ask first).
3. A PDF from File opens on the other side under its own name.
4. Send a photo in airplane mode, close the app, turn the signal on, reopen: it goes out once.
5. Android: Scan in Documents still opens without asking for the camera.
6. Receiving: a photo from the office shows a thumbnail and opens larger; a PDF opens.
7. A photo that is only in iCloud can be picked and sent.
8. Refuse the camera once, then tap Take photo again: it asks again or points to Settings.
9. With the camera's location tag on, send a photo from Android and download it in the web app: it has no location.
10. Discard a photo message that is waiting for signal: it goes away and is never sent.

**Decisions and dead ends**

- The GPS position is cleared from every JPEG and HEIC sent in chat (Steve, 2026-12-25), so the privacy page's "no location"
  stays true. `src/chat/photoLocation.ts` zeroes it in place; a photo that can't be processed isn't sent. Checked on real
  JPEGs with Pillow: GPS gone, rotation kept. Not checked on a real HEIC.
- `atob` is not used to read a photo's type: nothing showed that Hermes has it, and Jest on Node would hide that.
- iCloud-only photos: the picker's image path sets `isNetworkAccessAllowed` itself (`ImageUtils.swift`), so
  `shouldDownloadFromNetwork` was not set. Unproven until step 7.
- A file message whose upload fails doesn't hold back later texts, so messages can arrive out of order.

**Teardown:** `scripts/rm-worktree.sh chat-files-mobile`, once this plan has been copied out and Steve agrees. It was kept in
case the phone check finds something. When everything is done, move the plan to `plans/completed/`.

**Gotchas**

- A local test run with coverage, including the pre-push hook, raises the floors in `apps/api/vitest.config.ts` and
  `packages/domain/vitest.config.ts`. `git restore` them; Phase 1 kept them out of the PR.
- The converter runs on the S3 upload event, not on finalize, so chat photos get previews with no extra call. The bucket's
  CORS rules allow PUT from any origin.
- Until the store build ships, drivers see only the stand-in text for a message with just files, and no sign of the files when
  the message also has text.

## Decisions

**Steve, 2026-12-22**

- Unblock Android's `CAMERA` permission so "Take photo" works in chat (Phase 2).
- Files sent in a move's chat do NOT appear in that move's Documents tab.
- Limits: 10 files per message, 25 MB each. Photos, PDF, Word, Excel, text, CSV. No video.

**Design**

- **Bytes are `Document` rows** under the existing key layout
  (`{tenant}/{entityType}/{entityId}/{docId}/original/{file}`), so the converter makes thumb/web JPEGs unchanged.
  `entityType = 'chat'`, `entityId = 'shipment-<orderNum>'` or `'driver-<userId>'`. Never `'shipment'`: that would
  put them in the Documents tab and in `lib/tasks/driver-task-facts.ts`.
- **No room id at upload.** The first post creates a move's room, so an upload is reserved against the room ref
  and the caller, after the access check. For a move with no room, check the order exists, as posting does.
- **New table `chat_attachments`** (`ChatAttachment`): `id`, `tenantId`, `messageId`, `documentId` (unique),
  `position`. Written in the message transaction. Clients see the attachment id, never S3 fields.
- **Chat routes are the only way to a chat file.** `ReadDocument`/`UploadDocument` are granted to every principal
  and `handlers/documents.ts` looks up by id alone, so a driver-room photo would be readable tenant-wide. Every
  generic `/:documentId` route (get, download-url, finalize, delete, archive) must 404 for `entityType = 'chat'`.
- **No URLs in messages.** Presigned GETs last 5 minutes and the thread poll fetches only newer messages. Send
  metadata; clients ask for a URL per attachment and ask again while a thumbnail is pending.
- **Reuse `ReadChat` / `PostChat`.** No Cedar changes.
- **Upload on send, not on pick**, to limit abandoned `PENDING_UPLOAD` rows (nothing cleans those up).

**HEIC (corrects what Steve was told in chat)**

The converter lists `image/heic` as transcodable, but installed sharp 0.35.5 reports only `.avif` for its heif
format, with no HEVC decoder. The existing test covers only the MIME list, not a real file. So:

- Driver app sends JPEG (Phase 2).
- Web accepts HEIC but shows it as a downloadable file, not a thumbnail.
- Confirm with a real iPhone HEIC in Phase 1. The same gap affects the Documents feature; report it, don't fix it here.

## API contract

- `POST /api/v1/chat/rooms/:entityType/:entityId/attachments/upload-url` `{ filename, mimeType, sizeBytes }`
  → 201 `{ uploadId, uploadUrl, expiresInSeconds }`. `PostChat` + room access.
- `POST …/messages` gains optional `attachmentUploadIds: string[]` (max 10, no duplicates). `body` may be empty only
  when there is at least one. Before the transaction, for each id: the document is `chat`, in this tenant, for this
  room ref, uploaded by the caller, still `PENDING_UPLOAD`, and `headObject` finds it at the declared size.
  In the transaction: create the rows and set the documents `ACTIVE`. The unique `documentId` settles races.
  - The replay check stays first, so a resend returns the stored message.
  - The existing `P2002` catch assumes a duplicate `clientMessageId`; it must also handle a reused upload (409).
  - Both post paths need this: move rooms and `postToDriverRoom`.
- Message DTO gains `attachments: [{ id, filename, mimeType, sizeBytes, kind: 'image' | 'file' }]` and
  `bodyIsPlaceholder: boolean`.
  - A message with no text gets a server-made `body` ("Photo", "3 photos" or the filename), so shipped app builds
    don't show an empty bubble. New clients hide the body when `bodyIsPlaceholder` is true.
  - The inbox preview uses the same text. `null` still means deleted.
- `GET /api/v1/chat/attachments/:id/url?variant=thumb|web|original` → `{ url, variant, variantStatus?, expiresInSeconds }`.
  - Loads attachment → message → room, then runs `assertAccess`. 404 if the message is deleted.
  - Unlike Documents, never fall back to the original for thumb/web: return `url: null` with `pending` or
    `unavailable`. Originals always use an `attachment` disposition with a sanitized filename.
- `DELETE /messages/:id` also soft-deletes the documents and returns `attachments: []`.
- **Allowed types: an explicit list**, not the Documents prefixes (`image/` admits SVG, `text/` admits HTML):
  jpeg, png, webp, gif, heic, heif, pdf, doc, docx, xls, xlsx, plain text, csv.

## Phase 1: API + web (one PR)

- [x] 1. Domain (`packages/domain/src/chat`): limits, type list, `validateChatAttachment`, empty body allowed only with
      files, `attachmentPlaceholder`. Unit tests.
- [x] 2. `schema.prisma` + migration, `ChatAttachment` in `TENANT_SCOPED_MODELS` (`lib/prisma.ts`).
- [x] 3. `lib/documents-s3.ts`: optional download filename for the `attachment` disposition.
- [x] 4. `handlers/documents.ts`: 404 for chat documents on every `/:documentId` route. Test each one.
- [x] 5. `repositories/chat.repository.ts` + `handlers/chat.ts`: the contract above. Tests in `chat.test.ts`:
      other tenant, other room, other uploader, reused upload, missing object, wrong size, over 10, deleted message,
      driver not on the move, non-Operations user on a driver-room file, replay with files.
- [x] 6. `lib/openapi-spec.ts`.
- [x] 7. Web: `api/queries/chat.ts`, `thread-state.ts`, `useChatThread.ts` (upload then post; retry reuses finished
      uploads), `Composer.tsx` (paperclip, drop, paste, remove, errors), `MessageList.tsx` (thumbnails, file tiles,
      larger view). The S3 PUT is a plain `fetch` with no auth header.
- [x] 8. `packages/infra/lib/stacks/frontend-stack.ts`: add the documents bucket host to `img-src` and `connect-src`
      (report-only today). No snapshot holds this header; asserted in `frontend-stack.test.ts`.
- [x] 9. Extend `apps/e2e/tests/browser/move-chat.spec.ts` (it mocks the chat API).
      Local suite run 2026-12-22 with `WEB_URL` set: 54 passed, 30 skipped, the new spec among the passes.
- [x] 10. Real-file check of HEIC, JPEG and PDF through the converter.
      Done 2026-12-22 with the real handler and a faked S3: JPEG and PDF give both copies; an HEVC-coded HEIC
      (libheif's sample) fails, "Support for this compression format has not been built in: HEVC". A real
      iPhone HEIC, a photo and a PDF passed on prod (Steve, 2026-12-25).
- [x] 11. Typecheck, lint, tests; DECISIONS / GOTCHAS / PATTERNS; then stop for Steve's go to push.

## Phase 2: driver app (second PR, after Phase 1 is live)

- [x] `app.json`: take `CAMERA` out of `blockedPermissions`; make the camera text cover chat photos. Check with
      `npx expo config --type introspect --json`. Android 9 and older still can't take photos, because the picker also
      needs the blocked `WRITE_EXTERNAL_STORAGE`; hide the option there.
- [x] `services/permissions.ts`: camera becomes a real Android permission, asked only from the Take photo tap. It must
      not trigger the existing permission nudges.
- [x] "+" menu: Take photo, Photo library, File. The Android library picker has no permission gate in our version.
- [~] Code done, phone check owed. Always send JPEG for photos. Verify on iOS HEIC and an Android HEIC; `expo-image-manipulator` isn't installed.
- [x] Outbox: copy files to durable app storage before queueing (the picker cache can be purged), store `uploadId` once
      uploaded, request a new URL after expiry, read the real byte size (Content-Length is signed), delete copies on
      send, discard and refusal cleanup. Old entries without files must still load.
- [x] `ChatThreadView.tsx`: thumbnails, file tiles, larger view, pending state.
- [~] Jest tests done. Owed: a store build, and a check on a real iPhone and Android phone.
- [ ] Store privacy forms: check whether chat photos change the declared data.

### Phase 2 files

- New: `src/chat/files.ts` (types, checks, durable copies), `src/chat/pickFiles.ts` (camera, library, file picker),
  `src/chat/photoLocation.ts` (removes GPS),
  `src/chat/attachmentUrls.ts` (short-lived URL cache), `src/components/chat/Attachments.tsx`,
  `src/components/chat/Composer.tsx` (moved out of `ChatThreadView`), and their tests.
- Changed: `app.json`, `services/permissions.ts`, `services/chatService.ts`, `components/AddDocumentModal.tsx`,
  `app/settings.tsx`, `chat/outbox.ts`, `chat/thread-state.ts`, `chat/useChatThread.ts`, `chat/ChatContext.tsx`,
  `components/chat/ChatThreadView.tsx`, `jest.setup.js`, GOTCHAS, `DEPLOYMENT_GUIDE.md`, `store-assets/listing`.
- No API, web or dependency change, so the Playwright suite does not apply.

### What the installed picker does (read from its source, expo-image-picker 55)

- iOS returns a HEIC as raw `.heic` at any quality unless asked for the `Compatible` representation.
- Android re-encodes when quality < 1, but still reports the ORIGINAL name, type and size, and writes JPEG bytes into
  `.webp`/`.gif` files. So the type comes from the file's first bytes and the size from the file itself.
- Android copies the EXIF tags, GPS included, into the re-encoded photo.

## Risks

- The API must be live before either client. All API changes are additive.
- Office users can already send files to drivers whose app can't show them (see Gotchas).

## Out of scope

Video, cleanup of abandoned uploads, copying a chat file into Documents, fixing HEIC in Documents, movemanager desktop.
